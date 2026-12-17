import { execFile } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { open as openFile } from "node:fs/promises";
import { mkdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { CoordinatorClient } from "./client.js";

/**
 * "BitPull in the browser" (owner's decision, 2026-12-02): the whole app — Projects, the agent, terminal,
 * chat, preview, publishing — on a machine BitPull rents for the person, paid with bought credits, used
 * from any browser at app.bitpull.cloud with nothing to install.
 *
 * It is BitPull's own app on that machine, joined to the browser with the same encrypted channel as a phone
 * (remote.ts): the machine prepares the pairing link and the person's browser, logged in to BitPull,
 * opens it. The person's work (their sites and projects) is kept between sessions as a private snapshot in
 * BitPull's object store, restored at the next start. The machine never lends to anyone.
 *
 * The snapshot is encrypted (2026-12-04) with a key that only the person's browser holds: the browser hands it to
 * this machine over the encrypted channel once it joins ("unlock"), and only then is the work restored. BitPull's
 * server and object store see ciphertext. The space is paid like any space: 1 credit per GB per 30 days.
 */

export interface WorkspaceTask {
  workspace: true;
  id: string;
  restore: string | null;
  save: string | null;
  idleMinutes: number;
  maxHours: number;
}

/** What is kept between sessions: the person's work, never the machine's keys or its BitPull login. */
export const KEPT = ["BitPull Sites", "projects", ".bitpull/chats", ".bitpull/projects", ".bitpull/skills", ".gitconfig"];

// ---- the snapshot, encrypted in parts (it can be gigabytes): "BPWS1\n", then [4-byte length][12-byte iv][part+tag] ---
const MAGIC = Buffer.from("BPWS1\n");
const PART = 16 * 1024 * 1024;
export async function encryptFile(src: string, dst: string, key: Buffer) {
  const inp = await openFile(src, "r");
  const out = await openFile(dst, "w");
  try {
    await out.write(MAGIC);
    const buf = Buffer.alloc(PART);
    for (;;) {
      const { bytesRead } = await inp.read(buf, 0, PART, null);
      if (!bytesRead) break;
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const ct = Buffer.concat([c.update(buf.subarray(0, bytesRead)), c.final(), c.getAuthTag()]);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(ct.length);
      await out.write(Buffer.concat([len, iv, ct]));
    }
  } finally {
    await inp.close();
    await out.close();
  }
}
/** Decrypts a snapshot; an old one saved before encryption (no header) is copied as it is. Returns false for a wrong key. */
export async function decryptFile(src: string, dst: string, key: Buffer | null) {
  const inp = await openFile(src, "r");
  const out = await openFile(dst, "w");
  try {
    const head = Buffer.alloc(MAGIC.length);
    await inp.read(head, 0, MAGIC.length, 0);
    if (!head.equals(MAGIC)) {
      // Saved before 2026-12-04, not encrypted: restored as it is (and encrypted at the next save).
      let pos = 0;
      const buf = Buffer.alloc(PART);
      for (;;) {
        const { bytesRead } = await inp.read(buf, 0, PART, pos);
        if (!bytesRead) break;
        await out.write(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
      return true;
    }
    if (!key) return false;
    let pos = MAGIC.length;
    const len = Buffer.alloc(4);
    for (;;) {
      const { bytesRead } = await inp.read(len, 0, 4, pos);
      if (bytesRead < 4) break;
      const n = len.readUInt32BE(0);
      const iv = Buffer.alloc(12);
      await inp.read(iv, 0, 12, pos + 4);
      const ct = Buffer.alloc(n);
      await inp.read(ct, 0, n, pos + 16);
      const d = createDecipheriv("aes-256-gcm", key, iv);
      d.setAuthTag(ct.subarray(n - 16));
      try {
        await out.write(Buffer.concat([d.update(ct.subarray(0, n - 16)), d.final()]));
      } catch {
        return false;
      }
      pos += 16 + n;
    }
    return true;
  } finally {
    await inp.close();
    await out.close();
  }
}

// ---- the key, given by the person's browser over the encrypted channel ------------------------------------
type Unlock = { key: string; /** Yes to start from empty when the saved work belongs to another browser's key. */ fresh?: boolean; copy?: { id: string; key: string; name?: string } };
let unlocked: Unlock | null = null;
let onUnlock: ((u: Unlock) => Promise<unknown>) | null = null;
/** What the browser sees (GET /api/workspace): this is a cloud machine, and whether it still waits for the key. */
export function workspaceState() {
  return { workspace: !!process.env.BITPULL_CLOUD_AGENT, locked: !!process.env.BITPULL_CLOUD_AGENT && !unlocked };
}
/** The browser hands over the snapshot's key (and, for "Open with the terminal", a cloud copy and its key). */
export async function workspaceUnlock(body: unknown) {
  const b = (body ?? {}) as Unlock;
  if (typeof b.key !== "string" || Buffer.from(b.key, "base64").length !== 32) throw new Error("bad_key");
  if (b.copy && (typeof b.copy.id !== "string" || typeof b.copy.key !== "string")) throw new Error("bad_copy");
  if (unlocked) return { ok: true, already: true };
  unlocked = b;
  const r = (await onUnlock?.(b)) as { wrongKey?: boolean } | undefined;
  // Work saved with another browser's key: still waiting, so that the right key can come (or "start from empty").
  if (r?.wrongKey) unlocked = null;
  return { ok: true, ...r };
}
/** Tests: back to locked. */
export function resetWorkspaceKey() {
  unlocked = null;
  onUnlock = null;
}

const sh = (cmd: string, args: string[], cwd: string, timeoutMs = 30 * 60_000) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).slice(-800))) : resolve(String(out)))));

export interface WorkspaceDeps {
  client: Pick<CoordinatorClient, "cloud">;
  home: string;
  /** The app's own panel on this machine (port and token), as the person's browser will use it. */
  panel: { port: number; token: string };
  http?: typeof fetch;
  /** How often the machine reports (tests use less). */
  beatMs?: number;
  /** Stops the app before the work is saved. */
  stopApp: () => Promise<void>;
}

async function panel(d: WorkspaceDeps, method: string, path: string, body?: unknown) {
  const res = await (d.http ?? fetch)(`http://127.0.0.1:${d.panel.port}${path}`, { method, headers: { "x-bitpull-token": d.panel.token, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`panel ${path}: HTTP ${res.status}`);
  return res.json() as Promise<any>;
}

/** Restores the person's work from the last session, if there is one (decrypted with the browser's key). */
export async function restore(url: string | null, home: string, http: typeof fetch = fetch, key: Buffer | null = null) {
  if (!url) return false;
  const res = await http(url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok || !res.body) return false;
  const box = join(tmpdir(), "bitpull-workspace-in.bin");
  const file = join(tmpdir(), "bitpull-workspace-in.tgz");
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(box));
  const ok = await decryptFile(box, file, key);
  await rm(box, { force: true });
  if (!ok) { await rm(file, { force: true }); throw new Error("wrong_key"); }
  await sh("tar", ["-xzf", file, "-C", home], home);
  await rm(file, { force: true });
  return true;
}

/**
 * Saves the person's work for the next session, encrypted with the browser's key; first BitPull says whether the
 * person can pay for its space (1 credit per GB per 30 days). Returns the size, or -2 when it was not paid for.
 */
export async function save(url: string | null, home: string, http: typeof fetch = fetch, key: Buffer | null = null, quote?: (bytes: number) => Promise<{ ok: boolean }>) {
  if (!url || !key) return 0;
  const present: string[] = [];
  for (const p of KEPT) if (await stat(join(home, p)).then(() => true, () => false)) present.push(p);
  if (!present.length) return 0;
  const file = join(tmpdir(), "bitpull-workspace-out.tgz");
  const plainFile = join(tmpdir(), "bitpull-workspace-out.tgz.plain");
  await sh("tar", ["-czf", plainFile, "--exclude=node_modules", "--exclude=.wrangler", "--exclude=dist", "-C", home, ...present], home);
  await encryptFile(plainFile, file, key);
  await rm(plainFile, { force: true });
  const size = (await stat(file)).size;
  if (quote && !(await quote(size).catch(() => ({ ok: false }))).ok) { await rm(file, { force: true }); return -2; }
  const res = await http(url, { method: "PUT", body: Readable.toWeb(createReadStream(file)) as never, headers: { "content-length": String(size) }, duplex: "half", signal: AbortSignal.timeout(60 * 60_000) } as RequestInit);
  await rm(file, { force: true });
  if (!res.ok) throw new Error(`save failed: HTTP ${res.status}`);
  return size;
}

/**
 * The machine's life: restore the work, turn on the browser channel and report its pairing link, then
 * report every few seconds; when the person stops it, or nobody used it for idleMinutes, save and end.
 */
export async function runWorkspace(task: WorkspaceTask, d: WorkspaceDeps): Promise<"stopped" | "idle"> {
  await mkdir(join(d.home, "projects"), { recursive: true });
  // The work comes back only when the person's browser gives the key; a cloud copy too, when asked for.
  let key: Buffer | null = null;
  onUnlock = async (u) => {
    const given = Buffer.from(u.key, "base64");
    let restored = false;
    // With the wrong key nothing is saved at the end: the work of the other browser is not written over.
    try { if (!u.fresh) restored = await restore(task.restore, d.home, d.http, given); } catch (err) { if ((err as Error).message === "wrong_key") return { restored: false, wrongKey: true }; }
    key = given;
    let copy: unknown = null;
    if (u.copy) {
      const safe = (u.copy.name || "project").replace(/[^\w.\- ]+/g, "-").slice(0, 60) || "project";
      copy = await panel(d, "POST", "/api/cloud-copies/adopt", { folder: join(d.home, "cloud-copies", safe), id: u.copy.id, key: u.copy.key }).catch((err) => ({ error: (err as Error).message }));
    }
    return { restored, copy };
  };
  await panel(d, "POST", "/api/remote/settings", { enabled: true });
  const pair = await panel(d, "POST", "/api/remote/pair", { name: "BitPull cloud" });
  let lastUse = Date.now();
  let first = true;
  let pairedAt = Date.now();
  let link = pair.link as string;
  for (;;) {
    const st = await panel(d, "GET", "/api/remote").catch(() => null);
    if (st?.connected) lastUse = Date.now();
    const body: Record<string, unknown> = { status: "running", events: first ? [{ kind: "notice", text: "BitPull is ready in the browser." }] : [] };
    // A pairing link lasts ten minutes: a fresh one every eight, while no browser joined yet.
    if (!st?.phones?.length && Date.now() - pairedAt > 8 * 60_000) {
      link = ((await panel(d, "POST", "/api/remote/pair", { name: "BitPull cloud" }).catch(() => ({ link }))) as { link: string }).link;
      pairedAt = Date.now();
      body.result = { pair: link };
    }
    if (first) body.result = { pair: link };
    first = false;
    const r = (await d.client.cloud("POST", "/machine/beat", body).catch(() => ({}))) as { stop?: boolean };
    const idle = Date.now() - lastUse > task.idleMinutes * 60_000;
    if (r.stop || idle) {
      await d.client.cloud("POST", "/machine/beat", { status: "running", events: [{ kind: "notice", text: "Saving your work…" }] }).catch(() => null);
      // A cloud copy opened here sends its last changes back to the person's computer first.
      await panel(d, "POST", "/api/cloud-copies/sync-all", {}).catch(() => undefined);
      await d.stopApp().catch(() => undefined);
      const bytes = await save(task.save, d.home, d.http, key, (n) => d.client.cloud("POST", "/machine/snapshot-quote", { bytes: n }) as Promise<{ ok: boolean }>).catch(() => -1);
      const text = bytes === -2 ? "Your work was not kept: not enough bought credits for its space (1 credit per GB per 30 days)." : !key ? "Nothing was saved: the browser never opened this machine." : bytes >= 0 ? "Your work is saved, encrypted, for next time." : "Your work could not be saved.";
      await d.client.cloud("POST", "/machine/beat", { status: "running", ...(bytes > 0 ? { snapshotBytes: bytes } : {}), events: [{ kind: "notice", text }] }).catch(() => null);
      return r.stop ? "stopped" : "idle";
    }
    await new Promise((ok) => setTimeout(ok, d.beatMs ?? 10_000));
  }
}

/** `bitpull cloud-workspace`: only on a machine BitPull rents for "BitPull in the browser". */
export async function cloudWorkspaceMain(): Promise<number> {
  const token = process.env.BITPULL_TOKEN;
  if (!token || !process.env.BITPULL_CLOUD_AGENT) throw new Error("bitpull cloud-workspace runs only on a BitPull cloud machine.");
  delete process.env.BITPULL_TOKEN;
  const { loadConfig, saveConfig, bitpullHome } = await import("./config.js");
  const cfg = await loadConfig();
  cfg.token = token;
  cfg.lending.enabled = false;
  await saveConfig(cfg);
  const client = new CoordinatorClient(cfg.coordinatorUrl, token);
  const task = (await client.cloud("GET", "/machine/task")) as WorkspaceTask;
  const home = homedir();
  const { startNode } = await import("./node.js");
  const { startControlServer } = await import("./control.js");
  const ctx = { config: cfg, client, save: () => saveConfig(cfg) };
  const node = await startNode(ctx, bitpullHome());
  const control = await startControlServer(ctx, node);
  const port = (control.address() as { port: number }).port;
  const how = await runWorkspace(task, {
    client,
    home,
    panel: { port, token: ctx.config.controlToken },
    stopApp: async () => {
      control.close();
      await node.stop();
    },
  });
  await client.cloud("POST", "/machine/done", { status: "finished" }).catch(() => null);
  console.log(`BitPull in the browser ended (${how}).`);
  return 0;
}
