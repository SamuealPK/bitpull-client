import { BLENDER_FOR_RENDERS, installedBlender } from "./blenderlocal.js";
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
import { managedOllama, managedOllamaExe } from "./ollama.js";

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
  id: "docker" | "ollama" | "apple-container" | "nvidia" | "blender";
  /** What the button does: download and open the official installer, open a web page, or show a command. */
  kind: "download" | "page" | "command";
  url?: string;
  fileName?: string;
  command?: string;
}

/** The official installer of each tool for this computer's system and processor. */
/** Blender's official build for this computer (the version BitPull renders with), or null when there is none. */
export function blenderInstaller(os = platform(), cpu = arch(), version = BLENDER_FOR_RENDERS): Installer | null {
  const base = `https://download.blender.org/release/Blender${version.split(".").slice(0, 2).join(".")}/blender-${version}`;
  // Blender 5 has no build for Intel Macs nor for Linux on ARM: renders there run in BitPull's Docker image.
  if (os === "darwin") return cpu === "arm64" ? { id: "blender", kind: "download", url: `${base}-macos-arm64.dmg`, fileName: `blender-${version}-macos-arm64.dmg` } : null;
  if (os === "win32") return { id: "blender", kind: "download", url: `${base}-windows-${cpu === "arm64" ? "arm64" : "x64"}.msi`, fileName: `blender-${version}-windows-${cpu === "arm64" ? "arm64" : "x64"}.msi` };
  return cpu === "x64" ? { id: "blender", kind: "page", url: "https://www.blender.org/download/" } : null;
}

export function installersFor(os = platform(), cpu = arch()): Record<string, Installer> {
  const mac = cpu === "arm64" ? "arm64" : "amd64";
  const blender = blenderInstaller(os, cpu);
  const withBlender = (r: Record<string, Installer>) => (blender ? { ...r, blender } : r);
  if (os === "darwin") {
    return withBlender({
      docker: { id: "docker", kind: "download", url: `https://desktop.docker.com/mac/main/${mac}/Docker.dmg`, fileName: "Docker.dmg" },
      ollama: { id: "ollama", kind: "download", url: "https://ollama.com/download/Ollama.dmg", fileName: "Ollama.dmg" },
      ...(cpu === "arm64" ? { "apple-container": { id: "apple-container", kind: "page", url: "https://github.com/apple/container/releases" } as Installer } : {}),
    });
  }
  if (os === "win32") {
    return withBlender({
      docker: { id: "docker", kind: "download", url: "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe", fileName: "Docker Desktop Installer.exe" },
      ollama: { id: "ollama", kind: "download", url: "https://ollama.com/download/OllamaSetup.exe", fileName: "OllamaSetup.exe" },
      nvidia: { id: "nvidia", kind: "page", url: "https://www.nvidia.com/Download/index.aspx" },
    });
  }
  return withBlender({
    docker: { id: "docker", kind: "command", command: "curl -fsSL https://get.docker.com | sudo sh && (sudo apt-get install -y uidmap || sudo dnf install -y shadow-utils) && dockerd-rootless-setuptool.sh install && docker context use rootless && sudo loginctl enable-linger $USER", url: "https://docs.docker.com/engine/install/" },
    ollama: { id: "ollama", kind: "command", command: "curl -fsSL https://ollama.com/install.sh | sh", url: "https://ollama.com/download/linux" },
    nvidia: { id: "nvidia", kind: "page", url: "https://www.nvidia.com/Download/index.aspx" },
  });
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
/** A task started elsewhere (Ollama put in place for Tab completion), shown with the others. */
export function addTask(task: Task): Task {
  tasks.set(task.id, task);
  return task;
}

/** Ollama is on this computer, running or not. */
export async function hasOllama(): Promise<boolean> {
  return (
    !!managedOllamaExe() ||
    (await has("ollama")) ||
    (platform() === "darwin" && existsSync("/Applications/Ollama.app")) ||
    (platform() === "win32" && windowsCandidates().ollama.some((d) => existsSync(join(d, "ollama.exe"))))
  );
}

export async function setupStatus(ollamaUrl: string) {
  const os = platform();
  const ramGb = Math.round(totalmem() / 1024 ** 3);
  await refreshPath();
  const dockerCli = await has("docker", ["--version"], "docker");
  const dockerApp =
    (os === "darwin" && existsSync("/Applications/Docker.app")) || (os === "win32" && windowsCandidates().dockerApp.some((p) => existsSync(p)));
  // Podman counts as the container engine where Docker is not installed (gap analysis, 2026-12-11).
  const podmanRunning = !dockerCli && (await has("podman", ["info", "--format", "{{.Version.Version}}"], "podman"));
  const dockerInstalled = dockerCli || dockerApp || podmanRunning;
  const dockerRunning = (dockerCli && (await has("docker", ["info", "--format", "{{.ServerVersion}}"], "docker-engine"))) || podmanRunning;
  const ollamaRunning = (await fetch(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false));
  const ollamaInstalled = ollamaRunning || (await hasOllama());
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
    clm: { installed: await import("./clm.js").then((c) => c.clmInstalled()).catch(() => false) },
    nvidia: os === "darwin" ? null : await has("nvidia-smi", ["-L"]),
    // Blender for the person's own renders (2026-12-09): which one is installed, and whether this computer has a build.
    blender: await installedBlender().then((b) => ({ installed: !!b, version: b?.version ?? null, wanted: BLENDER_FOR_RENDERS, supported: !!blenderInstaller() }), () => ({ installed: false, version: null, wanted: BLENDER_FOR_RENDERS, supported: !!blenderInstaller() })),
    recommendedModel: recommendedModel(ramGb),
    installers: installersFor(),
    tasks: listTasks(),
  };
}

/** Opens a web page in the default browser. */
export function openInBrowser(url: string) {
  openFile(url);
}

/** The desktop app's id, as the system knows it (tauri.conf.json "identifier"). */
export const APP_BUNDLE_ID = "app.bitpull.desktop";

/**
 * A microphone refused by mistake (owner's report, 2026-11-29): on macOS the system forgets that answer for
 * BitPull only, so the next request asks again. Elsewhere there is nothing to forget: the settings open.
 */
export async function resetMicrophone(): Promise<{ reset: boolean }> {
  if (platform() !== "darwin") return { reset: false };
  try {
    await exec("tccutil", ["reset", "Microphone", APP_BUNDLE_ID], { timeout: 10_000 });
    return { reset: true };
  } catch {
    return { reset: false };
  }
}

/** The system's microphone settings, where BitPull can be allowed by hand. */
export function openMicrophoneSettings() {
  if (platform() === "darwin") openFile("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone");
  else if (platform() === "win32") openFile("ms-settings:privacy-microphone");
  else return { opened: false };
  return { opened: true };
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

/** Ollama installed by the person (the app on macOS or Windows, or the command on the PATH). */
export function officialOllama(): boolean {
  const os = platform();
  return (os === "darwin" && existsSync("/Applications/Ollama.app")) || (os === "win32" && windowsCandidates().ollama.some((d) => existsSync(join(d, "ollama.exe"))));
}

/** Docker's engine answers (not only its window): the server's version, or null. */
export async function dockerEngine(run: typeof exec = exec): Promise<string | null> {
  try {
    const { stdout } = await run("docker", ["version", "--format", "{{.Server.Version}}"], { timeout: 10_000, windowsHide: true });
    return String(stdout).trim() || null;
  } catch {
    return null;
  }
}

async function waitFor(check: () => Promise<unknown>, ms: number, every = 3000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, every))) if (await check()) return true;
  return !!(await check());
}

/**
 * Starts Docker and says whether its engine really answers. Docker Desktop can stay open with its engine dead
 * (seen on the owner's Mac, 2026-11-28: open for 11 days, "open -a Docker" only showed the window, and even
 * "docker desktop restart" could not stop it): then it is closed, by force if needed, and opened again.
 * Nothing runs in a dead engine, so nothing is lost.
 */
export async function startDocker(o: { run?: typeof exec; launch?: () => void; restart?: () => Promise<void>; firstWait?: number; restartWait?: number } = {}): Promise<{ running: boolean; restarted: boolean; detail: string }> {
  const engine = () => dockerEngine(o.run);
  if (await engine()) return { running: true, restarted: false, detail: "Docker's engine was already running." };
  (o.launch ?? (() => startApp("docker")))();
  if (await waitFor(engine, o.firstWait ?? 45_000)) return { running: true, restarted: false, detail: "Docker started; its engine answers." };
  if (platform() === "linux" && !o.restart) return { running: false, restarted: false, detail: "On Linux start Docker with: sudo systemctl start docker" };
  await (o.restart ?? restartDockerDesktop)().catch(() => undefined);
  if (await waitFor(engine, o.restartWait ?? 120_000)) return { running: true, restarted: true, detail: "Docker Desktop was stuck (its engine did not answer): it was closed and opened again, and its engine now answers." };
  return { running: false, restarted: true, detail: "Docker Desktop did not start its engine even after a restart. Open Docker Desktop and read its message (an update to install, terms to accept, not enough disk space), or restart the computer." };
}

/** Closes Docker Desktop (by force when it does not answer) and opens it again. */
async function restartDockerDesktop() {
  const quiet = (cmd: string, args: string[]) => exec(cmd, args, { timeout: 30_000, windowsHide: true }).catch(() => undefined);
  if (platform() === "darwin") {
    await quiet("osascript", ["-e", 'quit app "Docker Desktop"']);
    await quiet("osascript", ["-e", 'quit app "Docker"']);
    await new Promise((r) => setTimeout(r, 8000));
    await quiet("pkill", ["-TERM", "-f", "/Applications/Docker.app/"]);
    await new Promise((r) => setTimeout(r, 4000));
    await quiet("pkill", ["-KILL", "-f", "/Applications/Docker.app/"]);
    await new Promise((r) => setTimeout(r, 2000));
  } else if (platform() === "win32") {
    await quiet("docker", ["desktop", "stop", "--force"]);
    await quiet("taskkill", ["/F", "/IM", "Docker Desktop.exe"]);
    await quiet("taskkill", ["/F", "/IM", "com.docker.backend.exe"]);
    await new Promise((r) => setTimeout(r, 3000));
  }
  startApp("docker");
}

/** Starts Docker Desktop or Ollama when they are installed but not running. */
export function startApp(id: "docker" | "ollama", ollamaUrl = "http://127.0.0.1:11434") {
  // The Ollama BitPull put in ~/.bitpull runs under the agent, without a window.
  if (id === "ollama" && managedOllamaExe() && !officialOllama()) return void managedOllama.start(ollamaUrl);
  // Only its command, without the app (Homebrew, a Linux package).
  if (id === "ollama" && platform() !== "win32" && !officialOllama()) return void spawn("ollama", ["serve"], { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
  if (platform() === "darwin") spawn("open", ["-a", id === "docker" ? "Docker" : "Ollama"], { stdio: "ignore", detached: true }).unref();
  else if (platform() === "win32") {
    const c = windowsCandidates();
    const exe = id === "docker" ? (c.dockerApp.find((p) => existsSync(p)) ?? c.dockerApp[0]!) : join(c.ollama.find((d) => existsSync(join(d, "ollama app.exe"))) ?? c.ollama[0]!, "ollama app.exe");
    spawn("cmd", ["/c", "start", "", exe], { stdio: "ignore", detached: true }).unref();
  } else throw new Error("On Linux start Docker with: sudo systemctl start docker");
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

/** CLM (decisions, 2026-12-12): its encoder, its head and the llama.cpp engine, with progress. */
export function pullClm(): Task {
  const task: Task = { id: "model-clm-8b", label: "Downloading CLM 8B (decisions)", state: "running", progress: 0 };
  tasks.set(task.id, task);
  void import("./clm.js")
    .then((c) => c.installClm((p) => (task.progress = p)))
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
