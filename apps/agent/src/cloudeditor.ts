import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { CoordinatorClient } from "./client.js";
import { downloadWebProject } from "./webprojects.js";
import { readLink, WebSyncManager, type WebSyncClient } from "./websync.js";

/**
 * A machine BitPull rents for one person to use VS Code or Cursor on a project of Crea con BitPull (owner's decision,
 * 2026-12-23), paid with their bought credits. The machine's start command (the server's EDITOR_CMD) opens SSH with
 * the person's public key; this program brings the project there, keeps it in sync both ways, says whether somebody
 * is connected, and ends when the person stops it. The project always stays on BitPull: nothing is lost with the machine.
 */

/** Open connections to port 22, from Linux's own list (state 01: established). */
export function sshConnections(table: string): number {
  return table.split("\n").filter((l) => {
    const [, local, , state] = l.trim().split(/\s+/);
    return !!local && local.endsWith(":0016") && state === "01";
  }).length;
}

export interface EditorDeps {
  cloud: (method: string, path: string, body?: unknown) => Promise<unknown>;
  sync: () => Promise<{ state: string; error?: string }>;
  connected: () => Promise<number>;
  beatMs?: number;
}
export async function runEditor(d: EditorDeps): Promise<void> {
  let said = "";
  for (;;) {
    const r = await d.sync().catch((err: Error) => ({ state: "error", error: err.message }));
    // A change that does not reach BitPull is said once, not every ten seconds.
    const trouble = r.state === "error" ? `Not saved to BitPull: ${r.error ?? "error"}` : r.state === "conflict" ? "The same file was changed here and in the browser: the browser's stays, this one is in .bitpull/sync-conflicts." : "";
    const events = trouble && trouble !== said ? [{ kind: "error", text: trouble }] : [];
    said = trouble;
    // "waiting": nobody is connected. After BitPull's idle minutes the machine stops, and the credits with it.
    const status = (await d.connected().catch(() => 1)) ? "running" : "waiting";
    const beat = (await d.cloud("POST", "/machine/beat", { status, ...(events.length ? { events } : {}) }).catch(() => null)) as { stop?: boolean } | null;
    if (beat?.stop) {
      await d.sync().catch(() => null);
      return;
    }
    await new Promise((ok) => setTimeout(ok, d.beatMs ?? 10_000));
  }
}

/** `bitpull cloud-editor`: only on a machine BitPull rents for this. */
export async function cloudEditorMain(): Promise<number> {
  const token = process.env.BITPULL_TOKEN;
  if (!token || !process.env.BITPULL_CLOUD_AGENT) throw new Error("bitpull cloud-editor runs only on a BitPull cloud machine.");
  delete process.env.BITPULL_TOKEN;
  const { loadConfig } = await import("./config.js");
  const client = new CoordinatorClient((await loadConfig()).coordinatorUrl, token);
  const task = (await client.cloud("GET", "/machine/task")) as { editor?: boolean; project: string; folder: string };
  if (!task.editor) throw new Error("This machine has no project to open.");
  // After a restart of the container the folder is still there.
  if (!(await readLink(task.folder))) await downloadWebProject(client, task.project, homedir(), task.folder);
  const manager = new WebSyncManager({ folders: () => [task.folder], client: () => client as unknown as WebSyncClient });
  manager.start();
  const table = async (f: string) => sshConnections(await readFile(f, "utf8").catch(() => ""));
  await runEditor({
    cloud: (m, p, b) => client.cloud(m as "GET", p, b),
    sync: () => manager.sync(task.folder),
    connected: async () => (await table("/proc/net/tcp")) + (await table("/proc/net/tcp6")),
  });
  manager.stop();
  await client.cloud("POST", "/machine/done", { status: "finished" }).catch(() => null);
  return 0;
}

/** Opens a folder in VS Code or Cursor on this computer; false when its command is not installed. */
export function openInEditor(editor: "code" | "cursor", folder: string): Promise<boolean> {
  return new Promise((ok) => {
    // On Windows both commands are .cmd files, which only a shell starts; the folder comes from siteSlug: no special characters of its own.
    const win = process.platform === "win32";
    const p = spawn(win ? `${editor}.cmd` : editor, [win ? `"${folder}"` : folder], { stdio: "ignore", shell: win });
    p.once("error", () => ok(false));
    p.once("exit", (code) => ok(code === 0));
  });
}
