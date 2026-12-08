/**
 * Windows: Docker Desktop runs jobs in a virtual machine with its own memory, often 2 GB, whatever the PC has. On the
 * owner's PC every 1080p Blender frame was killed while saving (2026-12-08). The owner decided that the app fixes it by
 * itself when it is installed or updated: once per app version, before any job starts here.
 *
 * - WSL 2 backend (the usual one): `memory=` in %UserProfile%\.wslconfig, [wsl2] section. A value the person wrote
 *   is kept (they chose it); BitPull writes or raises only its own line, marked with a comment.
 * - Hyper-V backend: Docker Desktop's own setting (MemoryMiB in its settings file).
 * Then Docker Desktop is restarted, unless other WSL systems are running (they would be stopped too): then it applies
 * at the next restart of Docker Desktop or Windows, and the app says so.
 *
 * Never verified on a real Windows PC by the AI that wrote it: the steps are Docker's and Microsoft's documented ones.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir, platform, totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Config } from "./config.js";

const exec = promisify(execFile);
const MARK = "# Set by BitPull: memory Docker can give jobs. Change or remove it if you like.";

export interface DockerMemoryState {
  /** App version this was checked for: checked again only after an update. */
  version: string;
  backend: "wsl2" | "hyperv" | "unknown";
  /** Memory Docker had, and the memory it should have, in MB. */
  haveMb: number | null;
  wantMb: number;
  /** done: Docker has it now; restart: it applies after Docker Desktop or Windows restarts; person: the person's own
   * limit was kept; ok: nothing to do; unknown: Docker did not answer. */
  result: "done" | "restart" | "person" | "ok" | "unknown" | "failed";
  at: string;
}

/** Memory Docker should have: most of the PC, leaving Windows at least 3 GB (at least 2 GB, in whole GB). */
export function wantedDockerMb(hostMb: number): number {
  const gb = Math.floor(Math.min(hostMb * 0.85, hostMb - 3072) / 1024);
  return Math.max(2, gb) * 1024;
}

/** .wslconfig with `memory=` set to `gb` in [wsl2], unless the person set it: then null. */
export function withWslMemory(text: string, gb: number): string | null {
  const lines = text.split(/\r?\n/);
  let section = "";
  let at = -1;
  let ours = false;
  let sectionAt = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    const m = /^\[(.+)\]$/.exec(l);
    if (m) {
      section = m[1]!.toLowerCase();
      if (section === "wsl2") sectionAt = i;
      continue;
    }
    if (section === "wsl2" && /^memory\s*=/i.test(l)) {
      at = i;
      ours = (lines[i - 1] ?? "").trim() === MARK;
    }
  }
  if (at >= 0 && !ours) return null;
  if (at >= 0) {
    lines[at] = `memory=${gb}GB`;
    return lines.join("\r\n");
  }
  if (sectionAt >= 0) {
    lines.splice(sectionAt + 1, 0, MARK, `memory=${gb}GB`);
    return lines.join("\r\n");
  }
  const body = text.trim() ? `${text.replace(/\s+$/, "")}\r\n\r\n` : "";
  return `${body}[wsl2]\r\n${MARK}\r\nmemory=${gb}GB\r\n`;
}

async function dockerInfo(): Promise<{ memMb: number; wsl: boolean } | null> {
  try {
    const { stdout } = await exec("docker", ["info", "--format", "{{.MemTotal}}|{{.OperatingSystem}}|{{.KernelVersion}}"], { timeout: 20_000, windowsHide: true });
    const [mem, os, kernel] = stdout.trim().split("|");
    const memMb = Math.floor(Number(mem) / 1024 / 1024);
    if (!Number.isFinite(memMb) || memMb <= 0) return null;
    return { memMb, wsl: /docker desktop/i.test(os ?? "") && /microsoft|wsl/i.test(kernel ?? "") };
  } catch {
    return null;
  }
}

const run = (cmd: string, args: string[], timeout = 120_000) => exec(cmd, args, { timeout, windowsHide: true }).then(() => true, () => false);

async function waitForDocker(ms = 240_000): Promise<number | null> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const info = await dockerInfo();
    if (info) return info.memMb;
    await new Promise((r) => setTimeout(r, 5000));
  }
  return null;
}

/** Restarts Docker Desktop (with the WSL virtual machine when `wsl`): `docker desktop` from 4.37, else the program. */
async function restartDockerDesktop(wsl: boolean): Promise<boolean> {
  const exe = join(process.env.ProgramFiles ?? "C:\\Program Files", "Docker", "Docker", "Docker Desktop.exe");
  const stopped = (await run("docker", ["desktop", "stop"], 180_000)) || (await run("taskkill", ["/IM", "Docker Desktop.exe", "/F"]));
  if (!stopped) return false;
  if (wsl) await run("wsl", ["--shutdown"]);
  const started = (await run("docker", ["desktop", "start"], 240_000)) || (existsSync(exe) && (await run("cmd", ["/c", "start", "", exe])));
  return started && (await waitForDocker()) !== null;
}

/** Other WSL systems running now (Ubuntu…): restarting WSL would stop them. */
async function otherWslRunning(): Promise<boolean> {
  try {
    const { stdout } = await exec("wsl", ["--list", "--running", "--quiet"], { timeout: 20_000, windowsHide: true, encoding: "buffer" });
    // wsl.exe writes UTF-16.
    const names = (stdout as unknown as Buffer).toString("utf16le").split(/\r?\n/).map((n) => n.replace(/\0/g, "").trim()).filter(Boolean);
    return names.some((n) => !/^docker-desktop(-data)?$/i.test(n));
  } catch {
    return true;
  }
}

/** Docker Desktop's own memory setting (Hyper-V backend): the file and key that hold it, if any. */
async function hypervSetting(): Promise<{ file: string; key: string; data: Record<string, unknown> } | null> {
  const dir = join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "Docker");
  for (const [name, key] of [["settings-store.json", "MemoryMiB"], ["settings.json", "memoryMiB"]] as const) {
    try {
      const data = JSON.parse(await readFile(join(dir, name), "utf8")) as Record<string, unknown>;
      if (typeof data[key] === "number") return { file: join(dir, name), key, data };
    } catch {
      /* not this one */
    }
  }
  return null;
}

/**
 * Once per app version on Windows, before lending starts: gives Docker the memory jobs need. Returns what happened, to
 * save in the settings and show in the app. Never throws.
 */
export async function fixDockerMemory(cfg: Config, version: string, os = platform()): Promise<DockerMemoryState | null> {
  if (os !== "win32" || process.env.VITEST || !cfg.lending.containers) return null;
  if (cfg.dockerMemory?.version === version && cfg.dockerMemory.result !== "unknown") return null;
  const wantMb = wantedDockerMb(Math.floor(totalmem() / 1024 / 1024));
  const state = (result: DockerMemoryState["result"], backend: DockerMemoryState["backend"], haveMb: number | null): DockerMemoryState => ({ version, backend, haveMb, wantMb, result, at: new Date().toISOString() });
  try {
    const info = await dockerInfo();
    if (!info) return state("unknown", "unknown", null);
    if (info.memMb >= wantMb - 1024) return state("ok", info.wsl ? "wsl2" : "hyperv", info.memMb);
    if (info.wsl) {
      const file = join(process.env.USERPROFILE ?? homedir(), ".wslconfig");
      const text = await readFile(file, "utf8").catch(() => "");
      const next = withWslMemory(text, wantMb / 1024);
      if (next === null) return state("person", "wsl2", info.memMb);
      if (next !== text) await writeFile(file, next);
      if (await otherWslRunning()) return state("restart", "wsl2", info.memMb);
      return state((await restartDockerDesktop(true)) ? "done" : "restart", "wsl2", info.memMb);
    }
    const setting = await hypervSetting();
    if (!setting) return state("unknown", "hyperv", info.memMb);
    setting.data[setting.key] = wantMb;
    await writeFile(setting.file, JSON.stringify(setting.data, null, 2));
    return state((await restartDockerDesktop(false)) ? "done" : "restart", "hyperv", info.memMb);
  } catch {
    return state("failed", "unknown", null);
  }
}
