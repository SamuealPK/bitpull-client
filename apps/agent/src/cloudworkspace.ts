import { execFile } from "node:child_process";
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
 * from any browser at bitpull.cloud/app with nothing to install.
 *
 * It is BitPull's own app on that machine, joined to the browser with the same encrypted channel as a phone
 * (remote.ts): the machine prepares the pairing link and the person's browser, logged in to BitPull,
 * opens it. The person's work (their sites and projects) is kept between sessions as a private snapshot in
 * BitPull's object store, restored at the next start. The machine never lends to anyone.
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

/** Restores the person's work from the last session, if there is one. */
export async function restore(url: string | null, home: string, http: typeof fetch = fetch) {
  if (!url) return false;
  const res = await http(url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok || !res.body) return false;
  const file = join(tmpdir(), "bitpull-workspace-in.tgz");
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file));
  await sh("tar", ["-xzf", file, "-C", home], home);
  await rm(file, { force: true });
  return true;
}

/** Saves the person's work for the next session. */
export async function save(url: string | null, home: string, http: typeof fetch = fetch) {
  if (!url) return 0;
  const present: string[] = [];
  for (const p of KEPT) if (await stat(join(home, p)).then(() => true, () => false)) present.push(p);
  if (!present.length) return 0;
  const file = join(tmpdir(), "bitpull-workspace-out.tgz");
  await sh("tar", ["-czf", file, "--exclude=node_modules", "--exclude=.wrangler", "--exclude=dist", "-C", home, ...present], home);
  const size = (await stat(file)).size;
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
      await d.stopApp().catch(() => undefined);
      const bytes = await save(task.save, d.home, d.http).catch(() => -1);
      await d.client.cloud("POST", "/machine/beat", { status: "running", ...(bytes >= 0 ? { snapshotBytes: bytes } : {}), events: [{ kind: "notice", text: bytes >= 0 ? "Your work is saved for next time." : "Your work could not be saved." }] }).catch(() => null);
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
  await restore(task.restore, home).catch(() => false);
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
