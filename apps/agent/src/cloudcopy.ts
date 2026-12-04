import { createCipheriv, createDecipheriv, createECDH, createHash, hkdfSync, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { bitpullHome, type Config } from "./config.js";
import { ensureRemoteKeys, type RemoteSettings } from "./remote.js";

/**
 * Cloud copies of this computer's projects (owner's decision, 2026-12-04): a project the person chooses is kept,
 * encrypted here, in BitPull's object store, so it can be worked on from the phone (bitpull.cloud/app) while this
 * computer is off or offline. When the computer is back online it takes what was changed from the phone.
 *
 * - Every file is encrypted here with the copy's own key (AES-256-GCM, a random nonce each time). The list of
 *   files (paths, sizes, hashes) is encrypted the same way. BitPull keeps ciphertext, sizes and versions only.
 * - The key is sealed for each of the person's paired phones (ECDH P-256 between this computer's key and the
 *   phone's, as /app/computers does, then HKDF with the copy's id): the phone opens it even with this computer off.
 * - Only the project's own files: what Git ignores, dependencies and build output stay here.
 * - A change made on both sides to the same file keeps both: the phone's version is saved next to it
 *   ("name.from-phone.ext") and the person decides.
 */

const run = promisify(execFile);
export const CLOUD_INFO = "bitpull-cloud-copy-v1";
/** Never copied: dependencies, build output, caches and secrets. */
const SKIP_DIRS = new Set([".git", "node_modules", ".next", ".nuxt", "dist", "build", "out", ".cache", ".turbo", ".parcel-cache", "coverage", "vendor", "__pycache__", ".venv", "venv", "env", "target", ".gradle", ".idea", ".DS_Store", ".svelte-kit", ".vercel", ".wrangler", ".expo"]);
const SKIP_FILES = /^(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_rsa.*|\.DS_Store|Thumbs\.db)$/i;
export const COPY_LIMITS = { files: 5000, fileBytes: 10 * 1024 * 1024 };

export interface CloudCopySaved {
  /** Absolute real path of the project's folder. */
  folder: string;
  id: string;
  /**
   * A copy that belongs to another computer, opened here for a while (a cloud machine started from the phone):
   * this machine writes its changes back but never touches the copy's keys, and never deletes it.
   */
  guest?: boolean;
}
/** What was last in step with the cloud, per copy (kept beside the config, not in it: it can be long). */
interface SyncState {
  id: string;
  /** The project's name, as the phone shows it. */
  name?: string;
  key: string;
  rev: number;
  /** path → { hash of the plain file, blob id, size } as last agreed with the cloud. */
  files: Record<string, { h: string; b: string; s: number }>;
  chat?: string | null;
  /** The phones the key was sealed for (their public keys). */
  sealedFor: string[];
  /** Files written here from the phone's version, waiting to be looked at (both sides had changed them). */
  conflicts?: string[];
  /** Opened here from another computer's copy (see CloudCopySaved.guest). */
  guest?: boolean;
}
export interface Manifest {
  v: 1;
  name: string;
  files: Record<string, { h: string; b: string; s: number }>;
  chat?: string | null;
  at: string;
  by: "computer" | "phone";
}
type CopyRow = { id: string; nodeId: string; name: string; keys: { pub: string; box: string }[]; rev: number; bytes: number; updatedBy: string; updatedAt: string; manifest?: string | null };

/** The calls this needs from BitPull's server (CoordinatorClient.copyCall). */
export interface CloudApi {
  copyCall<T>(method: string, path: string, body?: unknown): Promise<T>;
}

// ---- encryption ---------------------------------------------------------------------------------------------

export function seal(key: Buffer, plain: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
}
export function open(key: Buffer, box: Buffer): Buffer {
  const d = createDecipheriv("aes-256-gcm", key, box.subarray(0, 12));
  d.setAuthTag(box.subarray(box.length - 16));
  return Buffer.concat([d.update(box.subarray(12, box.length - 16)), d.final()]);
}
/** The key that seals a copy's key for one phone: ECDH between this computer and the phone, then HKDF with the copy id. */
export function wrapKeyFor(computerPriv: string, phonePub: string, copyId: string): Buffer {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(computerPriv, "base64"));
  const shared = ecdh.computeSecret(Buffer.from(phonePub, "base64"));
  return Buffer.from(hkdfSync("sha256", shared, Buffer.from(copyId), Buffer.from(CLOUD_INFO), 32));
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

// ---- the project's files ----------------------------------------------------------------------------------

/** The project's own files (Git's list when it is a repository, otherwise a walk without dependencies and output). */
export async function projectFiles(folder: string): Promise<string[]> {
  let list: string[] | null = null;
  try {
    const { stdout } = await run("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: folder, maxBuffer: 64 * 1024 * 1024 });
    list = stdout.split("\0").filter(Boolean);
  } catch {
    list = null;
  }
  if (!list) {
    list = [];
    const walk = async (dir: string) => {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (list!.length > COPY_LIMITS.files) return;
        if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) await walk(join(dir, e.name)); }
        else if (e.isFile()) list!.push(relative(folder, join(dir, e.name)).split(sep).join("/"));
      }
    };
    await walk(folder);
  }
  return list.filter((p) => !p.split("/").some((part) => SKIP_DIRS.has(part)) && !SKIP_FILES.test(p.split("/").pop() ?? "")).slice(0, COPY_LIMITS.files);
}

// ---- the copies -------------------------------------------------------------------------------------------

const statePath = (id: string) => join(bitpullHome(), "cloud-copies", `${id}.json`);
async function loadState(id: string): Promise<SyncState | null> {
  try { return JSON.parse(await readFile(statePath(id), "utf8")) as SyncState; } catch { return null; }
}
async function saveState(s: SyncState) {
  await mkdir(dirname(statePath(s.id)), { recursive: true });
  await writeFile(statePath(s.id), JSON.stringify(s), { mode: 0o600 });
}

export class CloudCopySync {
  private busy = new Set<string>();
  /** What the last sync did, per folder, for the screen. */
  readonly status = new Map<string, { at: string; ok: boolean; message?: string; files?: number; bytes?: number; conflicts?: string[] }>();

  constructor(
    private cfg: () => Config,
    private save: (cfg: Config) => Promise<void>,
    private api: () => CloudApi | null,
    private fetcher: typeof fetch = fetch,
  ) {}

  list(): CloudCopySaved[] {
    return this.cfg().cloudCopies ?? [];
  }
  of(folder: string) {
    return this.list().find((c) => c.folder === folder) ?? null;
  }

  /** The phones the key is sealed for: the person's paired phones (Use from your phone). */
  private async remoteKeys(): Promise<RemoteSettings> {
    const cfg = this.cfg();
    const r = ensureRemoteKeys(cfg.remote ?? { enabled: false, phones: [] });
    if (r !== cfg.remote) { cfg.remote = r; await this.save(cfg); }
    return r;
  }
  private async sealedKeys(copyId: string, key: Buffer) {
    const r = await this.remoteKeys();
    return { keys: r.phones.map((p) => ({ pub: p.pub, box: seal(wrapKeyFor(r.priv!, p.pub, copyId), key).toString("base64") })), pubs: r.phones.map((p) => p.pub).sort() };
  }

  /** Turns the cloud copy on for a folder: a new copy and its first upload. */
  async enable(folder: string, name: string) {
    const api = this.api();
    if (!api) throw new Error("login_required");
    if (this.of(folder)) return this.sync(folder);
    const key = randomBytes(32);
    const created = await api.copyCall<CopyRow>("POST", "/v1/cloud-copies", { nodeId: this.cfg().nodeId, name: seal(key, Buffer.from(name)).toString("base64"), keys: [] });
    const sealed = await this.sealedKeys(created.id, key);
    await api.copyCall("PATCH", `/v1/cloud-copies/${created.id}`, { keys: sealed.keys });
    await saveState({ id: created.id, name, key: key.toString("base64"), rev: 0, files: {}, sealedFor: sealed.pubs });
    const cfg = this.cfg();
    cfg.cloudCopies = [...(cfg.cloudCopies ?? []).filter((c) => c.folder !== folder), { folder, id: created.id }];
    await this.save(cfg);
    return this.sync(folder);
  }

  /**
   * Another computer's copy, opened here with its key (given by the person's phone over the encrypted channel):
   * its files are written into `folder`, and from now on this machine sends its changes back like that computer
   * would. Used by the cloud machine "Open with the terminal".
   */
  async adopt(folder: string, id: string, keyB64: string) {
    const api = this.api();
    if (!api) throw new Error("login_required");
    const key = Buffer.from(keyB64, "base64");
    if (key.length !== 32) throw new Error("bad_key");
    const remote = await api.copyCall<CopyRow>("GET", `/v1/cloud-copies/${id}`);
    const name = remote.name ? open(key, Buffer.from(remote.name, "base64")).toString("utf8") : "Project";
    const m: Manifest = remote.manifest ? JSON.parse(open(key, Buffer.from(remote.manifest, "base64")).toString("utf8")) : { v: 1, name, files: {}, at: "", by: "computer" };
    await mkdir(folder, { recursive: true });
    const got = await this.download(api, id, Object.values(m.files).map((f) => f.b));
    for (const [p, f] of Object.entries(m.files)) {
      const box = got.get(f.b);
      if (!box || p.split("/").some((part) => part === "..")) continue;
      await mkdir(dirname(join(folder, p)), { recursive: true });
      await writeFile(join(folder, p), open(key, box));
    }
    await saveState({ id, name, key: keyB64, rev: remote.rev, files: m.files, chat: m.chat ?? null, sealedFor: [], guest: true });
    const cfg = this.cfg();
    cfg.cloudCopies = [...(cfg.cloudCopies ?? []).filter((c) => c.folder !== folder), { folder, id, guest: true }];
    if (!cfg.folders.includes(folder)) cfg.folders = [...cfg.folders, folder];
    await this.save(cfg);
    return { name, files: Object.keys(m.files).length };
  }

  /** Turns it off: the copy is deleted from BitPull (the files here stay as they are). A guest copy is only let go. */
  async disable(folder: string) {
    const c = this.of(folder);
    if (!c) return;
    if (!c.guest) await this.api()?.copyCall("DELETE", `/v1/cloud-copies/${c.id}`).catch(() => undefined);
    await rm(statePath(c.id), { force: true });
    const cfg = this.cfg();
    cfg.cloudCopies = (cfg.cloudCopies ?? []).filter((x) => x.folder !== folder);
    await this.save(cfg);
    this.status.delete(folder);
  }

  private async upload(api: CloudApi, id: string, boxes: Buffer[]): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < boxes.length; i += 100) {
      const part = boxes.slice(i, i + 100);
      const { blobs } = await api.copyCall<{ blobs: { id: string; url: string }[] }>("POST", `/v1/cloud-copies/${id}/uploads`, { sizes: part.map((b) => b.length) });
      await Promise.all(blobs.map(async (b, j) => {
        const res = await this.fetcher(b.url, { method: "PUT", body: new Uint8Array(part[j]!) });
        if (!res.ok) throw new Error(`upload failed: ${res.status}`);
      }));
      ids.push(...blobs.map((b) => b.id));
    }
    return ids;
  }
  private async download(api: CloudApi, id: string, blobIds: string[]): Promise<Map<string, Buffer>> {
    const out = new Map<string, Buffer>();
    for (let i = 0; i < blobIds.length; i += 500) {
      const { blobs } = await api.copyCall<{ blobs: { id: string; url: string }[] }>("POST", `/v1/cloud-copies/${id}/downloads`, { ids: blobIds.slice(i, i + 500) });
      await Promise.all(blobs.map(async (b) => {
        const res = await this.fetcher(b.url);
        if (!res.ok) throw new Error(`download failed: ${res.status}`);
        out.set(b.id, Buffer.from(await res.arrayBuffer()));
      }));
    }
    return out;
  }

  /**
   * One round for a folder: first what the phone changed comes here (files the computer did not change too are
   * written; a file changed on both sides keeps both), then what changed here goes up. Safe to call often.
   */
  async sync(folder: string): Promise<{ ok: boolean; uploaded: number; received: number; conflicts: string[] }> {
    const api = this.api();
    const c = this.of(folder);
    if (!api || !c) return { ok: false, uploaded: 0, received: 0, conflicts: [] };
    if (this.busy.has(folder)) return { ok: true, uploaded: 0, received: 0, conflicts: [] };
    this.busy.add(folder);
    try {
      const r = await this.round(api, folder, c.id);
      this.status.set(folder, { at: new Date().toISOString(), ok: true, files: r.files, bytes: r.bytes, ...(r.conflicts.length ? { conflicts: r.conflicts } : {}) });
      return { ok: true, uploaded: r.uploaded, received: r.received, conflicts: r.conflicts };
    } catch (err) {
      this.status.set(folder, { at: new Date().toISOString(), ok: false, message: (err as Error).message });
      throw err;
    } finally {
      this.busy.delete(folder);
    }
  }

  private async round(api: CloudApi, folder: string, id: string) {
    const st = await loadState(id);
    if (!st) throw new Error("cloud_copy_state_missing");
    let key = Buffer.from(st.key, "base64");
    // Phones paired since the key was sealed get it too. A phone removed must not read what comes next: the
    // copy gets a new key (after taking the phone's last changes with the old one) and is uploaded again.
    // A guest copy (opened on a cloud machine) never touches the keys: they belong to the person's computer.
    let sealed = st.guest ? { keys: [], pubs: [...st.sealedFor] } : await this.sealedKeys(id, key);
    const removed = st.guest ? [] : st.sealedFor.filter((p) => !sealed.pubs.includes(p));
    if (!st.guest && !removed.length && sealed.pubs.join() !== [...st.sealedFor].sort().join()) {
      await api.copyCall("PATCH", `/v1/cloud-copies/${id}`, { keys: sealed.keys });
      st.sealedFor = sealed.pubs;
    }
    let rotate = removed.length > 0;
    const conflicts: string[] = [];
    let received = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await api.copyCall<CopyRow>("GET", `/v1/cloud-copies/${id}`);
      // 1. What the phone changed comes here.
      if (remote.rev !== st.rev && remote.manifest) {
        const m = JSON.parse(open(key, Buffer.from(remote.manifest, "base64")).toString("utf8")) as Manifest;
        const want: string[] = [];
        for (const [p, f] of Object.entries(m.files)) if (st.files[p]?.h !== f.h) want.push(f.b);
        const got = want.length ? await this.download(api, id, want) : new Map<string, Buffer>();
        for (const [p, f] of Object.entries(m.files)) {
          const before = st.files[p];
          if (before?.h === f.h) continue;
          const box = got.get(f.b);
          if (!box) continue;
          const data = open(key, box);
          const here = await readFile(join(folder, p)).catch(() => null);
          const hereHash = here ? sha(here) : null;
          if (hereHash === f.h) { st.files[p] = f; continue; }
          // Changed here too since the last agreement: both kept, the person decides.
          if (here && hereHash !== before?.h) {
            const dot = p.lastIndexOf(".");
            const side = dot > p.lastIndexOf("/") ? `${p.slice(0, dot)}.from-phone${p.slice(dot)}` : `${p}.from-phone`;
            await mkdir(dirname(join(folder, side)), { recursive: true });
            await writeFile(join(folder, side), data);
            conflicts.push(p);
            continue;
          }
          await mkdir(dirname(join(folder, p)), { recursive: true });
          const tmp = join(folder, `${p}.bitpull-tmp`);
          await writeFile(tmp, data);
          await rename(tmp, join(folder, p));
          st.files[p] = f;
          received++;
        }
        // Deleted on the phone and not changed here: deleted here too.
        for (const p of Object.keys(st.files)) {
          if (m.files[p]) continue;
          const here = await readFile(join(folder, p)).catch(() => null);
          if (here && sha(here) === st.files[p]!.h) { await rm(join(folder, p), { force: true }); received++; }
          delete st.files[p];
        }
        st.chat = m.chat ?? null;
        st.rev = remote.rev;
      }
      if (rotate) {
        const fresh = randomBytes(32);
        if (st.chat) {
          try {
            const box = (await this.download(api, id, [st.chat])).get(st.chat);
            st.chat = box ? (await this.upload(api, id, [seal(fresh, open(key, box))]))[0]! : null;
          } catch { st.chat = null; }
        }
        key = fresh;
        st.key = fresh.toString("base64");
        st.files = {};
        sealed = await this.sealedKeys(id, key);
        await api.copyCall("PATCH", `/v1/cloud-copies/${id}`, { keys: sealed.keys, name: seal(key, Buffer.from(st.name ?? (await this.nameOf(folder)))).toString("base64") });
        st.sealedFor = sealed.pubs;
        await saveState(st);
        rotate = false;
      }
      // 2. What changed here goes up.
      const paths = await projectFiles(folder);
      const next: Record<string, { h: string; b: string; s: number }> = {};
      const toUpload: { p: string; h: string; s: number; box: Buffer }[] = [];
      for (const p of paths) {
        const full = join(folder, p);
        const info = await stat(full).catch(() => null);
        if (!info?.isFile() || info.size > COPY_LIMITS.fileBytes) continue;
        const data = await readFile(full).catch(() => null);
        if (!data) continue;
        const h = sha(data);
        const prev = st.files[p];
        if (prev?.h === h) next[p] = prev;
        else toUpload.push({ p, h, s: data.length, box: seal(key, data) });
      }
      const same = !toUpload.length && Object.keys(next).length === Object.keys(st.files).length && remote.rev === st.rev && remote.manifest;
      if (same) { await saveState(st); return { uploaded: 0, received, conflicts, files: Object.keys(next).length, bytes: remote.bytes }; }
      const ids = toUpload.length ? await this.upload(api, id, toUpload.map((x) => x.box)) : [];
      toUpload.forEach((x, i) => (next[x.p] = { h: x.h, b: ids[i]!, s: x.s }));
      const manifest: Manifest = { v: 1, name: st.name ?? (await this.nameOf(folder)), files: next, chat: st.chat ?? null, at: new Date().toISOString(), by: "computer" };
      try {
        const put = await api.copyCall<{ rev: number; bytes: number }>("PUT", `/v1/cloud-copies/${id}/manifest`, {
          baseRev: remote.rev,
          manifest: seal(key, Buffer.from(JSON.stringify(manifest))).toString("base64"),
          blobs: [...Object.values(next).map((f) => f.b), ...(st.chat ? [st.chat] : [])],
          by: "computer",
        });
        st.files = next;
        st.rev = put.rev;
        st.conflicts = [...new Set([...(st.conflicts ?? []), ...conflicts])];
        await saveState(st);
        return { uploaded: toUpload.length, received, conflicts, files: Object.keys(next).length, bytes: put.bytes };
      } catch (err) {
        // The phone saved in between: read it again and merge.
        if ((err as { status?: number }).status === 409) continue;
        throw err;
      }
    }
    throw new Error("cloud_copy_busy");
  }

  private async nameOf(folder: string) {
    return folder.split(/[\\/]/).filter(Boolean).pop() ?? "Project";
  }

  /** Every copy, now and then: while this computer is online it stays in step. */
  async syncAll() {
    for (const c of this.list()) await this.sync(c.folder).catch(() => undefined);
  }
}
