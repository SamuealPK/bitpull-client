import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Remote development in Projects (gap analysis, 2026-12-11), like Cursor's SSH, WSL and dev container support:
 * the files are opened as a folder, and the commands of the agent and of Run run where the project lives.
 * - WSL (Windows): a folder opened as \\wsl$\<distro>\… or \\wsl.localhost\<distro>\… runs its commands inside that
 *   Linux with wsl.exe, found by itself.
 * - SSH: `bitpull remote ssh user@host:/path` mounts the server's folder with sshfs (macOS: macFUSE + sshfs; Linux:
 *   sshfs; Windows: SSHFS-Win) under ~/BitPull Remote and marks it, so commands run on the server with ssh (the
 *   person's own keys and ~/.ssh/config; BitPull keeps no password).
 * - Dev container: a project with .devcontainer/devcontainer.json, once `bitpull remote devcontainer on`, runs its
 *   commands inside the container with the Dev Containers CLI (started by itself the first time).
 * The mark is .bitpull/remote.json in the project.
 */
export type Remote = { kind: "ssh"; host: string; dir: string } | { kind: "wsl"; distro: string; dir: string } | { kind: "devcontainer" };

export const REMOTE_FILE = join(".bitpull", "remote.json");
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** A WSL folder's distribution and Linux path, from its Windows path. */
export function wslPath(cwd: string): { distro: string; dir: string } | null {
  const m = /^\\\\(?:wsl\$|wsl\.localhost)\\([^\\]+)(\\.*)?$/i.exec(cwd);
  return m ? { distro: m[1]!, dir: (m[2] || "\\").replace(/\\/g, "/") } : null;
}

export async function remoteOf(cwd: string): Promise<Remote | null> {
  const w = wslPath(cwd);
  if (w) return { kind: "wsl", ...w };
  const r = await readFile(join(cwd, REMOTE_FILE), "utf8").then((t) => JSON.parse(t) as Remote, () => null);
  if (r?.kind === "ssh" && /^[A-Za-z0-9_.@-]{1,200}$/.test(r.host) && typeof r.dir === "string") return r;
  if (r?.kind === "devcontainer" && existsSync(join(cwd, ".devcontainer", "devcontainer.json"))) return r;
  return null;
}

/** The program and arguments that run a shell command where the project lives; null = on this computer. */
export function remoteCommand(remote: Remote | null, cwd: string, command: string): { file: string; args: string[] } | null {
  if (!remote) return null;
  if (remote.kind === "wsl") return { file: "wsl.exe", args: ["-d", remote.distro, "--cd", remote.dir, "--", "sh", "-lc", command] };
  if (remote.kind === "ssh") return { file: "ssh", args: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", remote.host, `cd ${quote(remote.dir)} && ${command}`] };
  return { file: process.platform === "win32" ? "npx.cmd" : "npx", args: ["-y", "@devcontainers/cli@0", "exec", "--workspace-folder", cwd, "sh", "-lc", command] };
}

/** Starts the dev container if it is not running (the first command waits for it). */
export async function devcontainerUp(cwd: string): Promise<void> {
  await run(process.platform === "win32" ? "npx.cmd" : "npx", ["-y", "@devcontainers/cli@0", "up", "--workspace-folder", cwd], { timeout: 30 * 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
}

async function mark(dir: string, r: Remote) {
  await mkdir(join(dir, ".bitpull"), { recursive: true });
  await writeFile(join(dir, REMOTE_FILE), JSON.stringify(r, null, 2) + "\n");
}

/** `bitpull remote ssh user@host:/path`: mounts the folder with sshfs and marks it; returns the local folder. */
export async function mountSsh(target: string): Promise<string> {
  const m = /^([A-Za-z0-9_.@-]{1,200}):(\/.*)$/.exec(target.trim());
  if (!m) throw new Error("Write it as user@host:/path/of/the/project");
  const [, host, dir] = m as unknown as [string, string, string];
  const local = join(homedir(), "BitPull Remote", `${host}${dir}`.replace(/[^A-Za-z0-9_.@-]+/g, "-"));
  await mkdir(local, { recursive: true });
  try {
    await run("sshfs", [`${host}:${dir}`, local, "-o", "reconnect,ServerAliveInterval=15"], { timeout: 60_000 });
  } catch (e) {
    throw new Error(`sshfs could not mount ${host}:${dir} (${(e as Error).message.split("\n")[0]}). Install sshfs (macOS: macFUSE and sshfs; Linux: the sshfs package; Windows: SSHFS-Win) and check that "ssh ${host}" works without a password prompt (an SSH key).`);
  }
  // The mark lives on the server too (it is the same folder), so every computer that mounts it knows.
  await mark(local, { kind: "ssh", host, dir });
  return local;
}

export async function setDevcontainer(cwd: string, on: boolean): Promise<void> {
  if (!on) {
    await writeFile(join(cwd, REMOTE_FILE), "{}\n").catch(() => undefined);
    return;
  }
  if (!existsSync(join(cwd, ".devcontainer", "devcontainer.json"))) throw new Error("This project has no .devcontainer/devcontainer.json.");
  await mark(cwd, { kind: "devcontainer" });
  await devcontainerUp(cwd);
}
