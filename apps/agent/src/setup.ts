import { execFile, spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { arch, homedir, platform, totalmem } from "node:os";
import { delimiter, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { modelsFor, type Platform } from "@bitpull/core";
import { installLemonade, lemonade, lemonadeAsset, lemonadeExe } from "./lemonade.js";
import { DOCKER_LOGIN_BROKEN, lastSandboxCheck } from "./sandbox.js";
import { ollamaModels } from "./worker.js";

const exec = promisify(execFile);

/** Windows install folders of Docker Desktop and Ollama (system-wide, per-user, other drives). */
function windowsCandidates() {
  const pf = [process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], "C:\\Program Files"].filter(Boolean) as string[];
  const local = process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
  return {
    dockerBin: [...pf.map((p) => join(p, "Docker", "Docker", "resources", "bin")), join(local, "Programs", "Docker", "Docker", "resources", "bin"), join(local, "Docker", "Docker", "resources", "bin")],
    dockerApp: [...pf.map((p) => join(p, "Docker", "Docker", "Docker Desktop.exe")), join(local, "Programs", "Docker", "Docker", "Docker Desktop.exe"), join(local, "Docker", "Docker", "Docker Desktop.exe")],
    ollama: [join(local, "Programs", "Ollama"), ...pf.map((p) => join(p, "Ollama"))],
  };
}

/** The PATH Windows has now, from the registry: programs installed after BitPull started are found too. */
export async function windowsRegistryPath(): Promise<string[]> {
  const read = async (key: string) => {
    try {
      const { stdout } = await exec("reg", ["query", key, "/v", "Path"], { timeout: 5000, windowsHide: true });
      const m = /Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(stdout);
      return (m?.[1] ?? "").trim().replace(/%([^%]+)%/g, (_, v: string) => process.env[v] ?? `%${v}%`).split(";").filter(Boolean);
    } catch {
      return [];
    }
  };
  return [...(await read("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment")), ...(await read("HKCU\\Environment"))];
}

/**
 * Apps opened by double-click get a minimal PATH on macOS (no /usr/local/bin, no Homebrew), and on
 * Windows keep the PATH of when they started, so docker or ollama would not be found. Adds the
 * standard install locations; on Windows also re-reads the current PATH from the registry.
 */
export function extendPath(more: string[] = []) {
  const home = homedir();
  const extra =
    platform() === "win32"
      ? [...windowsCandidates().dockerBin, ...windowsCandidates().ollama]
      : [
          "/usr/local/bin",
          "/opt/homebrew/bin",
          "/Applications/Docker.app/Contents/Resources/bin",
          join(home, ".orbstack", "bin"),
          join(home, ".docker", "bin"),
          "/usr/local/sbin",
          "/usr/bin",
          "/bin",
        ];
  const current = (process.env.PATH ?? "").split(delimiter);
  process.env.PATH = [...current, ...[...more, ...extra].filter((p) => p && !current.includes(p))].join(delimiter);
}

/** Re-detects installed programs: called by "Check again" and before every setup check. */
export async function refreshPath() {
  extendPath(platform() === "win32" ? await windowsRegistryPath() : []);
}

/** Docker runs, but BitPull's isolation check could not use it: the reason, for the user. */
function sandboxProblem(): string | null {
  const sb = lastSandboxCheck();
  const docker = sb && !sb.sandbox ? sb.tried.find((t) => t.startsWith("docker:")) : undefined;
  if (!docker) return null;
  return docker.includes(DOCKER_LOGIN_BROKEN) ? DOCKER_LOGIN_BROKEN : `Docker runs but failed BitPull's isolation check: ${docker.slice(0, 300)}`;
}

/** Why the last check of each program failed, shown to the user and to their AI. */
const lastErrors: Record<string, string> = {};

async function has(cmd: string, args: string[] = ["--version"], label = cmd): Promise<boolean> {
  try {
    // First runs on Windows can be slow (antivirus scan of the executable).
    await exec(cmd, args, { timeout: 20_000, windowsHide: true });
    delete lastErrors[label];
    return true;
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string; killed?: boolean };
    lastErrors[label] = e.code === "ENOENT" ? `${cmd} not found in PATH` : e.killed ? `${cmd} did not answer in time` : (e.stderr || e.message).trim().split("\n")[0]!.slice(0, 300);
    return false;
  }
}

export interface Installer {
  id: "docker" | "ollama" | "apple-container" | "nvidia";
  /** What the button does: download and open the official installer, open a web page, or show a command. */
  kind: "download" | "page" | "command";
  url?: string;
  fileName?: string;
  command?: string;
}

/** The official installer of each tool for this computer's system and processor. */
export function installersFor(os = platform(), cpu = arch()): Record<string, Installer> {
  const mac = cpu === "arm64" ? "arm64" : "amd64";
  if (os === "darwin") {
    return {
      docker: { id: "docker", kind: "download", url: `https://desktop.docker.com/mac/main/${mac}/Docker.dmg`, fileName: "Docker.dmg" },
      ollama: { id: "ollama", kind: "download", url: "https://ollama.com/download/Ollama.dmg", fileName: "Ollama.dmg" },
      ...(cpu === "arm64" ? { "apple-container": { id: "apple-container", kind: "page", url: "https://github.com/apple/container/releases" } as Installer } : {}),
    };
  }
  if (os === "win32") {
    return {
      docker: { id: "docker", kind: "download", url: "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe", fileName: "Docker Desktop Installer.exe" },
      ollama: { id: "ollama", kind: "download", url: "https://ollama.com/download/OllamaSetup.exe", fileName: "OllamaSetup.exe" },
      nvidia: { id: "nvidia", kind: "page", url: "https://www.nvidia.com/Download/index.aspx" },
    };
  }
  return {
    docker: { id: "docker", kind: "command", command: "curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker $USER", url: "https://docs.docker.com/engine/install/" },
    ollama: { id: "ollama", kind: "command", command: "curl -fsSL https://ollama.com/install.sh | sh", url: "https://ollama.com/download/linux" },
    nvidia: { id: "nvidia", kind: "page", url: "https://www.nvidia.com/Download/index.aspx" },
  };
}

/** A model that runs comfortably with this much memory. */
export function recommendedModel(ramGb: number): { name: string; sizeGb: number } {
  if (ramGb >= 16) return { name: "qwen3.5:9b", sizeGb: 6.6 };
  if (ramGb >= 8) return { name: "qwen3.5:4b", sizeGb: 3.4 };
  return { name: "qwen3-vl:2b", sizeGb: 1.9 };
}

export interface Task {
  id: string;
  label: string;
  state: "running" | "done" | "failed";
  progress?: number;
  detail?: string;
}

/** Long operations started from the dashboard (downloads, model pulls), with their progress. */
const tasks = new Map<string, Task>();
export const listTasks = () => [...tasks.values()];

export async function setupStatus(ollamaUrl: string) {
  const os = platform();
  const ramGb = Math.round(totalmem() / 1024 ** 3);
  await refreshPath();
  const dockerCli = await has("docker", ["--version"], "docker");
  const dockerApp =
    (os === "darwin" && existsSync("/Applications/Docker.app")) || (os === "win32" && windowsCandidates().dockerApp.some((p) => existsSync(p)));
  const dockerInstalled = dockerCli || dockerApp;
  const dockerRunning = dockerCli && (await has("docker", ["info", "--format", "{{.ServerVersion}}"], "docker-engine"));
  const ollamaRunning = (await fetch(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false));
  const ollamaInstalled =
    ollamaRunning ||
    (await has("ollama")) ||
    (os === "darwin" && existsSync("/Applications/Ollama.app")) ||
    (os === "win32" && windowsCandidates().ollama.some((d) => existsSync(join(d, "ollama.exe"))));
  return {
    os,
    arch: arch(),
    ramGb,
    docker: {
      installed: dockerInstalled,
      running: dockerRunning,
      // Why it is not detected or not running, in plain words for the user and their AI.
      problem: dockerRunning ? sandboxProblem() : !dockerInstalled ? (lastErrors.docker ?? null) : !dockerCli ? "Docker Desktop is installed but its docker command was not found; restart Docker Desktop, then Check again." : (lastErrors["docker-engine"] ?? null),
    },
    appleContainer: { installed: os === "darwin" && (await has("container", ["--version"])) },
    ollama: { installed: ollamaInstalled, running: ollamaRunning, models: ollamaRunning ? await ollamaModels(ollamaUrl) : [] },
    // Images, speech, music: Lemonade, downloaded into ~/.bitpull by the agent itself.
    lemonade: await (async () => {
      const installed = !!(await lemonadeExe());
      // Only the app's background agent runs the engine; a check never starts a second one.
      const running = installed && lemonade.running;
      return { supported: !!lemonadeAsset(), installed, running, models: running ? await lemonade.models() : [], error: installed && !running ? lemonade.lastError : null };
    })(),
    openModels: modelsFor(currentPlatform(), ramGb),
    nvidia: os === "darwin" ? null : await has("nvidia-smi", ["-L"]),
    recommendedModel: recommendedModel(ramGb),
    installers: installersFor(),
    tasks: listTasks(),
  };
}

/** Opens a web page in the default browser. */
export function openInBrowser(url: string) {
  openFile(url);
}

function openFile(path: string) {
  const [cmd, args] = platform() === "darwin" ? ["open", [path]] : platform() === "win32" ? ["cmd", ["/c", "start", "", path]] : ["xdg-open", [path]];
  spawn(cmd, args as string[], { stdio: "ignore", detached: true }).unref();
}

/** Downloads an official installer to the Downloads folder, then opens it for the user to confirm. */
export function downloadInstaller(inst: Installer): Task {
  if (inst.kind !== "download" || !inst.url || !inst.fileName) throw new Error("not downloadable");
  const task: Task = { id: `download-${inst.id}`, label: `Downloading ${inst.fileName}`, state: "running", progress: 0 };
  tasks.set(task.id, task);
  void (async () => {
    try {
      const dir = join(homedir(), "Downloads");
      await mkdir(dir, { recursive: true });
      const dest = join(dir, inst.fileName!);
      const res = await fetch(inst.url!, { redirect: "follow" });
      if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
      const total = Number(res.headers.get("content-length") ?? 0);
      let received = 0;
      const body = Readable.fromWeb(res.body as never);
      body.on("data", (c: Buffer) => {
        received += c.length;
        if (total) task.progress = Math.round((received / total) * 100);
      });
      await pipeline(body, createWriteStream(dest));
      Object.assign(task, { state: "done", progress: 100, detail: dest });
      openFile(dest);
    } catch (err) {
      Object.assign(task, { state: "failed", detail: (err as Error).message });
    }
  })();
  return task;
}

/** Starts Docker Desktop or Ollama when they are installed but not running. */
export function startApp(id: "docker" | "ollama") {
  if (platform() === "darwin") spawn("open", ["-a", id === "docker" ? "Docker" : "Ollama"], { stdio: "ignore", detached: true }).unref();
  else if (platform() === "win32") {
    const c = windowsCandidates();
    const exe = id === "docker" ? (c.dockerApp.find((p) => existsSync(p)) ?? c.dockerApp[0]!) : join(c.ollama.find((d) => existsSync(join(d, "ollama app.exe"))) ?? c.ollama[0]!, "ollama app.exe");
    spawn("cmd", ["/c", "start", "", exe], { stdio: "ignore", detached: true }).unref();
  } else if (id === "ollama") spawn("ollama", ["serve"], { stdio: "ignore", detached: true }).unref();
  else throw new Error("On Linux start Docker with: sudo systemctl start docker");
}

export function currentPlatform(): Platform {
  return `${platform()}-${arch()}` as Platform;
}

/** Downloads the Lemonade engine (images, speech, music) into ~/.bitpull, with progress. */
export function installLemonadeTask(): Task {
  const task: Task = { id: "download-lemonade", label: "Installing the image, speech and music engine", state: "running", progress: 0 };
  tasks.set(task.id, task);
  void installLemonade((p) => Object.assign(task, p))
    .then(async () => {
      const ok = await lemonade.start();
      Object.assign(task, ok ? { state: "done", progress: 100, detail: "ready" } : { state: "failed", detail: lemonade.lastError ?? "the engine did not start" });
    })
    .catch((err: Error) => Object.assign(task, { state: "failed", detail: err.message }));
  return task;
}

/** Installs the engine a Lemonade model needs and downloads the model, with progress. */
export function pullLemonadeModel(name: string): Task {
  const task: Task = { id: `model-${name}`, label: `Downloading model ${name}`, state: "running", progress: 0 };
  tasks.set(task.id, task);
  void lemonade
    .pull(name, (p) => Object.assign(task, p))
    .then(() => Object.assign(task, { state: "done", progress: 100, detail: "ready" }))
    .catch((err: Error) => Object.assign(task, { state: "failed", detail: err.message }));
  return task;
}

/** Downloads an open model into the local Ollama, with progress. */
export function pullModel(ollamaUrl: string, name: string): Task {
  if (!/^[\w.:/-]{1,100}$/.test(name)) throw new Error("invalid model name");
  const task: Task = { id: `model-${name}`, label: `Downloading model ${name}`, state: "running", progress: 0 };
  tasks.set(task.id, task);
  void (async () => {
    try {
      const res = await fetch(new URL("/api/pull", ollamaUrl), { method: "POST", body: JSON.stringify({ model: name, stream: true }) });
      if (!res.ok || !res.body) throw new Error(`Ollama answered ${res.status}`);
      let buf = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += Buffer.from(chunk).toString("utf8");
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const ev = JSON.parse(line) as { status?: string; total?: number; completed?: number; error?: string };
          if (ev.error) throw new Error(ev.error);
          if (ev.total && ev.completed) task.progress = Math.round((ev.completed / ev.total) * 100);
          if (ev.status) task.detail = ev.status;
        }
      }
      Object.assign(task, { state: "done", progress: 100, detail: "ready" });
    } catch (err) {
      Object.assign(task, { state: "failed", detail: (err as Error).message });
    }
  })();
  return task;
}
