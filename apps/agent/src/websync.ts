import { createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { isSecretPath } from "./projects.js";
import { placeIn, type WebProjectsClient } from "./webprojects.js";

/**
 * Two-way sync between this computer and the browser for projects of Crea con BitPull (owner's decision, 2026-12-05).
 *
 * A project opened here (bitpull_web_project_open) keeps a link file in its folder (.bitpull/web-project.json): the
 * project's id, the revision last in step with BitPull and the files as they were then (path → hash). While BitPull
 * runs on this computer:
 * - changes made here are sent a few seconds after the last one (the folder is watched), as a new revision from the
 *   one the computer had; changes made in the browser come here every ~30 seconds;
 * - when both sides changed the same file, nothing is lost: BitPull keeps the computer's copy as a version ("From the
 *   computer") and the browser's files stay; here the computer's changed files are kept in .bitpull/sync-conflicts/,
 *   the folder takes the browser's files, and the person is told in both places;
 * - never sent: secret files (.env*, .dev.vars, keys…), hidden files, dependencies, build output, and anything over
 *   the web projects' limits (300 files, 2 MB a file, 10 MB a project).
 * "Sync with the browser" is on by default after opening, and can be turned off per project.
 */

export const LINK_FILE = join(".bitpull", "web-project.json");
export const CONFLICTS_DIR = join(".bitpull", "sync-conflicts");
/** The limits of web projects on the server (webprojects.ts WEB_LIMITS). */
export const SYNC_LIMITS = { files: 300, fileBytes: 2 * 1024 * 1024, projectBytes: 10 * 1024 * 1024 };
export const SYNC_EVERY_MS = 30_000;
const DEBOUNCE_MS = 3_000;
/** Never synced: dependencies, build output, caches (as the cloud copies). */
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", ".next", ".nuxt", ".output", ".svelte-kit", ".vercel", ".wrangler", ".turbo", ".parcel-cache", ".cache", "coverage", "vendor", "__pycache__", ".venv", "venv", "target", ".git", ".expo"]);

export interface WebLink {
  id: string;
  name: string;
  kind: string;
  site: string | null;
  siteUrl: string | null;
  workspace?: string | null;
  /** The project's revision last in step with BitPull (-1: unknown, compare the files). */
  rev?: number;
  /** path → hash of the files as they were then. */
  files?: Record<string, string>;
  /** "Sync with the browser" (default on). */
  sync?: boolean;
  syncedAt?: string;
  /** The last conflict, until the person closes it. */
  conflict?: { version: number | null; at: string; backup: string; files: string[] } | null;
}

export interface WebSyncClient extends WebProjectsClient {
  webSyncState(id: string): Promise<{ rev: number; computerRev: number | null; conflict: { version: number } | null }>;
  webSyncPush(id: string, base: number, files: { path: string; data: string | null; binary: boolean }[]): Promise<{ ok: boolean; rev: number }>;
  webSyncClearConflict?(id: string): Promise<unknown>;
}

type Local = { data: string; binary: boolean; hash: string; bytes: number };
/** The hash BitPull's server uses for a file's content (webprojects.ts blobHash). */
export const fileHash = (data: string, binary: boolean) => createHash("sha256").update(binary ? "b:" : "t:").update(data).digest("hex");

/** A path the web project can hold (as the server's cleanPath), and that is not secret. */
export function syncable(rel: string): boolean {
  const p = rel.split(sep).join("/");
  if (!p || p.length > 200 || p.split("/").length > 8) return false;
  if (p === LINK_FILE.split(sep).join("/") || p.startsWith(".bitpull/sync-conflicts/")) return false;
  if (isSecretPath(p) || /(^|\/)(\.env(\..*)?|\.dev\.vars)$/i.test(p)) return false;
  if (p.split("/").slice(0, -1).some((d) => SKIP_DIRS.has(d))) return false;
  // BitPull's own settings of the project (.bitpull/seo.json…) travel with it; other hidden files never.
  if (/^\.bitpull\/[a-z0-9-]{1,40}\.json$/.test(p)) return true;
  for (const part of p.split("/")) {
    if (!part || part === "." || part === ".." || /[\0<>:"|?*\u0000-\u001f]/.test(part)) return false;
    if (part.startsWith(".") && part !== ".well-known") return false;
  }
  return true;
}

const decoder = new TextDecoder("utf-8", { fatal: true });
function encode(buf: Buffer): { data: string; binary: boolean } {
  if (!buf.includes(0)) {
    try {
      return { data: decoder.decode(buf), binary: false };
    } catch {
      /* not text */
    }
  }
  return { data: buf.toString("base64"), binary: true };
}

export async function readLink(folder: string): Promise<WebLink | null> {
  try {
    const l = JSON.parse(await readFile(join(folder, LINK_FILE), "utf8")) as WebLink;
    return l && typeof l.id === "string" && /^[0-9a-f-]{36}$/.test(l.id) ? l : null;
  } catch {
    return null;
  }
}
export async function writeLink(folder: string, link: WebLink) {
  await mkdir(join(folder, ".bitpull"), { recursive: true });
  await writeFile(join(folder, LINK_FILE), JSON.stringify(link, null, 2));
}

/** The folder's files that sync, and the ones left out because they are too big. */
export async function scanFolder(folder: string): Promise<{ files: Map<string, Local>; tooBig: string[] }> {
  const files = new Map<string, Local>();
  const tooBig: string[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const abs = join(dir, e.name);
      const rel = relative(folder, abs).split(sep).join("/");
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (e.name.startsWith(".") && e.name !== ".well-known" && e.name !== ".bitpull") continue;
        await walk(abs, depth + 1);
      } else if (e.isFile() && syncable(rel)) {
        const st = await stat(abs).catch(() => null);
        if (!st) continue;
        if (st.size > SYNC_LIMITS.fileBytes) {
          tooBig.push(rel);
          continue;
        }
        const enc = encode(await readFile(abs));
        files.set(rel, { ...enc, hash: fileHash(enc.data, enc.binary), bytes: st.size });
      }
    }
  };
  await walk(folder, 0);
  return { files, tooBig };
}

export type SyncResult = { state: "off" | "same" | "sent" | "received" | "both" | "conflict" | "error"; sent?: number; received?: number; error?: string; skipped?: string[] };

/** One round for one folder: what changed on each side since the last agreement, then send, take, or keep both. */
export async function syncFolder(client: WebSyncClient, folder: string, now = () => new Date()): Promise<SyncResult> {
  const link = await readLink(folder);
  if (!link || link.sync === false) return { state: "off" };
  const base = link.files ?? {};
  const { files: local, tooBig } = await scanFolder(folder);
  const mine = new Set([...local].filter(([p, f]) => base[p] !== f.hash).map(([p]) => p));
  // Gone from here (a file grown over the limit is not "gone": it stays as it is on BitPull).
  for (const p of Object.keys(base)) if (!local.has(p) && syncable(p) && !tooBig.includes(p)) mine.add(p);
  if (local.size > SYNC_LIMITS.files) return { state: "error", error: "project_too_many_files", skipped: tooBig };
  const total = [...local.values()].reduce((n, f) => n + f.bytes, 0);
  if (total > SYNC_LIMITS.projectBytes) return { state: "error", error: "project_too_large", skipped: tooBig };

  const st = await client.webSyncState(link.id);
  let theirs: Map<string, Local> | null = null;
  let rev = link.rev ?? -1;
  let received = 0;
  if (st.rev !== rev) {
    const p = await client.webProject(link.id);
    const again = await client.webSyncState(link.id);
    // Changed while reading: next round.
    if (again.rev !== st.rev) return { state: "same", skipped: tooBig };
    theirs = new Map(p.files.map((f) => [f.path, { data: f.data, binary: f.binary, hash: fileHash(f.data, f.binary), bytes: 0 }]));
    const changed = new Set<string>();
    for (const [path, f] of theirs) if (base[path] !== f.hash) changed.add(path);
    for (const path of Object.keys(base)) if (!theirs.has(path)) changed.add(path);
    // Both sides changed the same file differently: a conflict, decided by the server (it keeps both).
    const clash = [...changed].some((path) => mine.has(path) && local.get(path)?.hash !== theirs!.get(path)?.hash);
    if (!clash) {
      for (const path of changed) {
        if (!syncable(path)) continue;
        const abs = placeIn(folder, path);
        if (!abs) continue;
        const f = theirs.get(path);
        if (f) {
          if (local.get(path)?.hash === f.hash) continue;
          await mkdir(dirname(abs), { recursive: true });
          await writeFile(abs, f.binary ? Buffer.from(f.data, "base64") : f.data);
        } else if (!mine.has(path)) await rm(abs, { force: true });
        received++;
      }
      const next: Record<string, string> = {};
      for (const [path, f] of theirs) next[path] = f.hash;
      link.files = next;
      link.rev = rev = st.rev;
      // What is still only here goes up from the browser's revision.
      for (const path of [...mine]) if ((local.get(path)?.hash ?? null) === (next[path] ?? null)) mine.delete(path);
    }
  }
  if (!mine.size) {
    if (received) {
      link.syncedAt = now().toISOString();
      await writeLink(folder, link);
    } else if (link.rev !== st.rev) {
      link.rev = st.rev;
      await writeLink(folder, link);
    }
    return { state: received ? "received" : "same", received, skipped: tooBig };
  }
  const send = [...mine].sort().map((path) => {
    const f = local.get(path);
    return f ? { path, data: f.data, binary: f.binary } : { path, data: null, binary: false };
  });
  if (send.length > SYNC_LIMITS.files) return { state: "error", error: "project_too_many_files", skipped: tooBig };
  try {
    const r = await client.webSyncPush(link.id, rev, send);
    const next = { ...(link.files ?? {}) };
    for (const f of send) {
      if (f.data === null) delete next[f.path];
      else next[f.path] = local.get(f.path)!.hash;
    }
    link.files = next;
    link.rev = r.rev;
    link.syncedAt = now().toISOString();
    await writeLink(folder, link);
    return { state: received ? "both" : "sent", sent: send.length, received, skipped: tooBig };
  } catch (err) {
    const e = err as { status?: number; code?: string; message?: string };
    if (e.status !== 409 || e.code !== "sync_conflict") return { state: "error", error: e.code ?? e.message ?? String(err), skipped: tooBig };
  }
  // Conflict: the server kept the computer's copy as a version. Here the changed files are kept aside, then the
  // folder takes the browser's files.
  const stamp = now().toISOString().replace(/[:.]/g, "-");
  const backup = join(CONFLICTS_DIR, stamp);
  for (const path of mine) {
    const abs = placeIn(folder, path);
    const to = placeIn(folder, join(backup, path));
    if (!abs || !to || !local.has(path)) continue;
    await mkdir(dirname(to), { recursive: true });
    await copyFile(abs, to).catch(() => undefined);
  }
  const p = await client.webProject(link.id);
  const after = await client.webSyncState(link.id);
  const server = new Map(p.files.map((f) => [f.path, f]));
  for (const [path, f] of server) {
    if (!syncable(path)) continue;
    const abs = placeIn(folder, path);
    if (!abs || local.get(path)?.hash === fileHash(f.data, f.binary)) continue;
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, f.binary ? Buffer.from(f.data, "base64") : f.data);
  }
  // Files only here (now kept aside and in the version) leave the folder, so they are not sent again.
  for (const path of local.keys()) {
    const abs = !server.has(path) && mine.has(path) ? placeIn(folder, path) : null;
    if (abs) await rm(abs, { force: true });
  }
  link.files = Object.fromEntries(p.files.map((f) => [f.path, fileHash(f.data, f.binary)]));
  link.rev = after.rev;
  link.syncedAt = now().toISOString();
  link.conflict = { version: after.conflict?.version ?? null, at: now().toISOString(), backup: backup.split(sep).join("/"), files: [...mine].sort().slice(0, 50) };
  await writeLink(folder, link);
  return { state: "conflict", sent: 0, received: server.size, skipped: tooBig };
}

export type FolderStatus = { folder: string; id: string; name: string; workspace: string | null; sync: boolean; syncedAt: string | null; conflict: WebLink["conflict"]; last: SyncResult | null; at: string | null };

/**
 * Keeps every linked folder among the authorised ones in step while BitPull runs: a round every 30 seconds, and a
 * few seconds after a change in the folder.
 */
export class WebSyncManager {
  private timer: NodeJS.Timeout | null = null;
  private watchers = new Map<string, FSWatcher>();
  private pending = new Map<string, NodeJS.Timeout>();
  private running = new Map<string, Promise<SyncResult>>();
  private last = new Map<string, { result: SyncResult; at: string }>();

  constructor(
    private o: { folders: () => string[]; client: () => WebSyncClient | null; everyMs?: number; watch?: boolean; onConflict?: (folder: string, link: WebLink) => void },
  ) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.syncAll(), this.o.everyMs ?? SYNC_EVERY_MS);
    this.timer.unref?.();
    setTimeout(() => void this.syncAll(), 5_000).unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const w of this.watchers.values()) w.close();
    this.watchers.clear();
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }

  /** The authorised folders linked to a web project. */
  async linked(): Promise<{ folder: string; link: WebLink }[]> {
    const out = [];
    for (const folder of this.o.folders()) {
      const link = await readLink(folder);
      if (link) out.push({ folder, link });
    }
    return out;
  }

  async syncAll() {
    const client = this.o.client();
    if (!client) return;
    const linked = await this.linked();
    const on = new Set(linked.filter((l) => l.link.sync !== false).map((l) => l.folder));
    if (this.o.watch !== false) this.watchFolders(on);
    for (const folder of on) await this.sync(folder).catch(() => undefined);
  }

  /** One folder now (rounds of the same folder never overlap). */
  sync(folder: string): Promise<SyncResult> {
    const busy = this.running.get(folder);
    if (busy) return busy;
    const client = this.o.client();
    if (!client) return Promise.resolve({ state: "error", error: "not_logged_in" });
    const run = (async () => {
      const before = await readLink(folder);
      let result: SyncResult;
      try {
        result = await syncFolder(client, folder);
      } catch (err) {
        result = { state: "error", error: (err as { code?: string }).code ?? (err as Error).message };
      }
      this.last.set(folder, { result, at: new Date().toISOString() });
      if (result.state === "conflict") {
        const link = await readLink(folder);
        if (link && link.conflict?.at !== before?.conflict?.at) this.o.onConflict?.(folder, link);
      }
      return result;
    })().finally(() => this.running.delete(folder));
    this.running.set(folder, run);
    return run;
  }

  private watchFolders(folders: Set<string>) {
    for (const [f, w] of this.watchers) if (!folders.has(f)) (w.close(), this.watchers.delete(f));
    for (const folder of folders) {
      if (this.watchers.has(folder)) continue;
      try {
        const w = watch(folder, { recursive: true }, (_e, name) => {
          const rel = String(name ?? "").split(sep).join("/");
          if (!rel || rel.startsWith(".bitpull/") || rel.split("/").some((p) => SKIP_DIRS.has(p) || p === ".git")) return;
          clearTimeout(this.pending.get(folder));
          this.pending.set(folder, setTimeout(() => (this.pending.delete(folder), void this.sync(folder).catch(() => undefined)), DEBOUNCE_MS));
        });
        w.on("error", () => (w.close(), this.watchers.delete(folder)));
        this.watchers.set(folder, w);
      } catch {
        // No recursive watching here (older Linux): the 30-second rounds still send the changes.
      }
    }
  }

  async status(): Promise<FolderStatus[]> {
    return (await this.linked()).map(({ folder, link }) => {
      const l = this.last.get(folder);
      return { folder, id: link.id, name: link.name, workspace: link.workspace ?? null, sync: link.sync !== false, syncedAt: link.syncedAt ?? null, conflict: link.conflict ?? null, last: l?.result ?? null, at: l?.at ?? null };
    });
  }

  /** "Sync with the browser" on or off for one linked folder; on syncs at once. */
  async setSync(folder: string, on: boolean) {
    const link = await readLink(folder);
    if (!link) throw new Error("not_a_web_project");
    link.sync = on;
    await writeLink(folder, link);
    if (on) await this.sync(folder).catch(() => undefined);
    return (await this.status()).find((s) => s.folder === folder) ?? null;
  }

  /** The person saw the conflict: closed here and in the browser. */
  async clearConflict(folder: string) {
    const link = await readLink(folder);
    if (!link) throw new Error("not_a_web_project");
    link.conflict = null;
    await writeLink(folder, link);
    await this.o.client()?.webSyncClearConflict?.(link.id).catch(() => undefined);
    return { ok: true };
  }
}
