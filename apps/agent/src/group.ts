import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readToolCalls, type ToolDef } from "./aitasks.js";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, statSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile, utimes } from "node:fs/promises";
import { noteSpeed } from "./modelspeed.js";
import { request } from "node:http";
import net from "node:net";
import { arch, freemem, platform } from "node:os";
import { inWarmup, scheduleWake, wake, type GroupReady } from "./warmup.js";
import { basename, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ENGINE_FILES, GROUP_CUSTOM_PREFIX, GROUP_ENGINE_BUILD, groupEngineAsset, type GroupEngine, groupModel, GROUP_MODELS, GROUP_PREFIX, openJobKey, type GroupFile, type GroupModel } from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { freeDiskBytes, MIN_FREE_DISK_BYTES } from "./sandbox.js";
import { startTunnel, type TunnelLink } from "./tunnel.js";
import type { AgentContext } from "./tools.js";

/**
 * Runs one model on several computers of the same person, with llama.cpp (MIT). One computer, the
 * host, keeps the model file and runs llama-server; the others run ggml-rpc-server and receive their
 * part at start. Those programs listen only on 127.0.0.1 and are reached through tunnel.ts.
 */

export interface GroupOrder {
  id: string;
  model: string;
  hostNodeId: string;
  workers: string[];
  sealedKey: string;
  /** Part of the model for each worker, then for the host. */
  split?: number[];
  /** A model the person chose: the server pinned it on Hugging Face. */
  custom?: GroupModel;
  /** A separate relay server, with a ticket for each tunnel. */
  tunnel?: { url: string; tickets: Record<string, string> };
  /** The llama.cpp build every computer of the group runs, chosen by the server (2026-12-25); absent: the older apps' one. */
  engine?: GroupEngine;
  /** "Ready by" for the morning warm-up (2026-12-11). */
  ready?: GroupReady;
  /** Network cards of the group's other computers on this network, to wake before "ready by". */
  wake?: string[];
}

export interface GroupState {
  state: string;
  detail?: string;
  /** How this computer reaches the host: straight, or through the server. */
  link?: TunnelLink;
}

const engineDir = (gpu = false, build = GROUP_ENGINE_BUILD) => join(bitpullHome(), "runtimes", `llama-${build}${gpu ? "-vulkan" : ""}`);

/**
 * Whether to install the build that uses the graphics card (Vulkan: NVIDIA, AMD, Intel) instead of the processor
 * only: on Windows and Linux, when a card with at least 2 GB was found. macOS always uses Metal.
 */
export async function wantsGpuEngine(os = platform()): Promise<boolean> {
  if (os !== "win32" && os !== "linux") return false;
  const { machineInfo } = await import("./hardware.js");
  return (await machineInfo().catch(() => null))?.gpus.some((g) => (g.memoryMb ?? 0) >= 2048) ?? false;
}

/** The devices the engine sees here, with their free memory in MB (as `llama-server --list-devices` prints them). */
export function parseDevices(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of text.matchAll(/^\s*([A-Za-z]+\d*): .*\((\d+) MiB, (\d+) MiB free\)/gm)) out[m[1]!] = Number(m[3]);
  return out;
}

/**
 * Where a computer keeps its part of a model: on the graphics card when the card has room for it (with 1 GB to
 * spare), otherwise in the computer's memory. A part that does not fit on the card would stop the engine.
 */
export function partDevice(devices: Record<string, number>, partGb: number): string {
  const card = Object.entries(devices).find(([name, freeMb]) => /^Vulkan\d+$/.test(name) && freeMb / 1024 >= partGb + 1);
  return card ? card[0] : "CPU";
}

async function listDevices(exe: string): Promise<Record<string, number>> {
  const dir = dirname(exe);
  return new Promise((resolve) => {
    execFile(exe, ["--list-devices"], { cwd: dir, timeout: 30_000, windowsHide: true, env: { ...process.env, LD_LIBRARY_PATH: dir } }, (_err, stdout, stderr) => resolve(parseDevices(`${stdout}\n${stderr}`)));
  });
}
export const modelDir = () => join(bitpullHome(), "group-models");

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

/** How a download behaves when the network is bad. */
export interface DownloadTiming {
  /** A connection that delivers nothing for this long is dropped and tried again. */
  idleMs?: number;
  /** With no new data at all for this long, the download gives up. */
  stallMs?: number;
  retryBaseMs?: number;
}

const RETRY_CAP_MS = 30_000;

/** A server's refusal that trying again cannot fix. */
class DownloadRefused extends Error {}

/**
 * Downloads a file and keeps it only if it is exactly the reviewed one. It continues from what it
 * already has and tries again for as long as data keeps coming, because large models take hours.
 */
export async function downloadVerified(url: string, file: string, sha256: string, onProgress: (percent: number) => void, signal?: AbortSignal, timing: DownloadTiming = {}): Promise<void> {
  const { idleMs = 60_000, stallMs = 10 * 60_000, retryBaseMs = 1000 } = timing;
  const partial = `${file}.part`;
  const sizeOf = async () => (await stat(partial).catch(() => null))?.size ?? 0;
  const keepIfExact = async () => {
    if ((await sha256File(partial)) !== sha256) {
      await rm(partial, { force: true });
      throw new DownloadRefused("the downloaded file is not the expected one");
    }
    await rename(partial, file);
  };

  /** One connection: adds to what is on disk. Returns false when what is on disk must be redone. */
  const attempt = async (have: number, onData: (reached: number) => void): Promise<boolean> => {
    const idle = new AbortController();
    let timer = setTimeout(() => idle.abort(), idleMs);
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), idleMs);
    };
    try {
      const res = await fetch(url, {
        redirect: "follow",
        signal: signal ? AbortSignal.any([signal, idle.signal]) : idle.signal,
        headers: have ? { range: `bytes=${have}-` } : {},
      });
      // Asked for more than exists: what is on disk is either all of it or wrong, and the hash says which.
      if (res.status === 416) {
        await res.body?.cancel();
        await keepIfExact();
        return true;
      }
      if (!res.ok || !res.body) {
        const retry = res.status >= 500 || res.status === 408 || res.status === 429;
        await res.body?.cancel().catch(() => undefined);
        if (retry) throw new Error(`download failed (${res.status})`);
        throw new DownloadRefused(`download failed (${res.status})`);
      }
      // A server may ignore the request to continue and send everything: then it starts over.
      const range = /^bytes (\d+)-\d*\/(\d+|\*)/.exec(res.headers.get("content-range") ?? "");
      const resumed = res.status === 206 && Number(range?.[1]) === have;
      if (res.status === 206 && !resumed) {
        await res.body.cancel();
        await rm(partial, { force: true });
        return false;
      }
      const start = resumed ? have : 0;
      const total = start + Number(res.headers.get("content-length") ?? 0);
      let received = start;
      const body = Readable.fromWeb(res.body as never);
      body.on("data", (c: Buffer) => {
        alive();
        received += c.length;
        onData(received);
        if (total > start) onProgress(Math.round((received / total) * 100));
      });
      await pipeline(body, createWriteStream(partial, { flags: resumed ? "a" : "w" }));
      await keepIfExact();
      return true;
    } finally {
      clearTimeout(timer);
    }
  };

  let delay = retryBaseMs;
  let lastData = Date.now();
  // Only new data counts: a server that keeps sending the start again is not getting anywhere.
  let furthest = await sizeOf();
  for (;;) {
    let progressed = false;
    try {
      const finished = await attempt(await sizeOf(), (reached) => {
        if (reached <= furthest) return;
        furthest = reached;
        progressed = true;
        lastData = Date.now();
      });
      if (finished) return;
      continue;
    } catch (err) {
      if (signal?.aborted || err instanceof DownloadRefused) throw err;
    }
    if (progressed) delay = retryBaseMs;
    if (Date.now() - lastData > stallMs) throw new Error("download_stalled");
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, RETRY_CAP_MS);
  }
}

export async function findExe(dir: string, name: string): Promise<string | null> {
  if (!existsSync(dir)) return null;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (e.isFile() && e.name === name) return join(e.parentPath, e.name);
  }
  return null;
}

export const exeName = (name: string) => (platform() === "win32" ? `${name}.exe` : name);

const run = (cmd: string, args: string[]) =>
  new Promise<void>((resolve, reject) => {
    const c = spawn(cmd, args, { stdio: "ignore", windowsHide: true });
    c.on("error", reject);
    c.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} failed (${code})`))));
  });

/**
 * The build of a group whose order names none, because one of its computers has an older app: the one the server gives
 * those apps, or the one inside the app when it cannot be asked.
 */
export async function currentEngine(coordinatorUrl?: string, fetchFn: typeof fetch = fetch): Promise<GroupEngine> {
  const fallback = { build: GROUP_ENGINE_BUILD, files: ENGINE_FILES };
  if (!coordinatorUrl) return fallback;
  try {
    const res = await fetchFn(new URL("/public/group-engine", coordinatorUrl), { signal: AbortSignal.timeout(15_000) });
    const e = (await res.json()) as GroupEngine;
    return res.ok && typeof e?.build === "string" && e.files && typeof e.files === "object" ? e : fallback;
  } catch {
    return fallback;
  }
}

/** Builds given to something in this app since it started: they may be running, so they are never removed. */
const inUse = new Set<string>();
const OLD_MS = 30 * 86_400_000;
/**
 * Builds nobody has asked for in a month are removed. Never the others: groups, BitPull Stretch and CLM can each be
 * running their own (until 2026-12-25 installing one removed all the rest, even one that was running).
 */
export async function dropOldEngines(now = Date.now()) {
  const root = join(bitpullHome(), "runtimes");
  for (const e of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    const m = /^llama-(b\d+)(-vulkan)?(\.new)?$/.exec(e.name);
    if (!e.isDirectory() || !m || inUse.has(m[1]!)) continue;
    const used = (await stat(join(root, e.name)).catch(() => null))?.mtimeMs ?? now;
    if (now - used > OLD_MS) await rm(join(root, e.name), { recursive: true, force: true }).catch(() => {});
  }
}

/** The options BitPull gives the engine: a build that lost one of them would only fail later, with a model loaded. */
const SERVER_OPTIONS = ["--rpc", "--tensor-split", "--api-key", "--device", "--fit-target", "--load-mode"];
const RPC_OPTIONS = ["--host", "--port", "--cache", "--device"];

/** Starts both programs of a new build only to read their help: they run on this computer and know BitPull's options. */
async function tryEngine(dir: string, build: string) {
  for (const [name, options] of [["llama-server", SERVER_OPTIONS], ["ggml-rpc-server", RPC_OPTIONS]] as const) {
    const exe = (await findExe(dir, exeName(name)))!;
    const env = { ...process.env, LD_LIBRARY_PATH: dirname(exe), DYLD_LIBRARY_PATH: dirname(exe) };
    const out = await new Promise<string | null>((resolve) =>
      execFile(exe, ["--help"], { cwd: dirname(exe), env, windowsHide: true, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => resolve(err ? null : `${stdout}\n${stderr}`)));
    const missing = out === null ? "does not start" : options.filter((o) => !new RegExp(`${o}(?![\\w-])`).test(out)).join(" ");
    if (missing) throw new Error(`engine_unusable: ${build} ${name} ${missing}`);
  }
}

const installing = new Map<string, Promise<string>>();
/**
 * The folder of an engine build, installed if it is not here. A new one is unpacked and tried beside the others, and
 * takes its name only when it works: a download cut halfway never looks like an engine.
 */
export async function ensureEngine(onProgress: (percent: number) => void, gpu = false, engine: GroupEngine = { build: GROUP_ENGINE_BUILD, files: ENGINE_FILES }): Promise<string> {
  const asset = groupEngineAsset(platform(), arch(), gpu, engine);
  // Never another build in its place: the computers of a group must all run the same one.
  if (!asset) throw new Error(engine.build === GROUP_ENGINE_BUILD ? "Group models are not available on this computer." : `engine_unusable: ${engine.build} has no file for this computer`);
  const dir = engineDir(gpu, asset.build);
  inUse.add(asset.build);
  const running = installing.get(dir);
  if (running) return running;
  const work = (async () => {
    if (await findExe(dir, exeName("llama-server"))) {
      const now = new Date();
      await utimes(dir, now, now).catch(() => undefined);
      return dir;
    }
    const fresh = `${dir}.new`;
    await rm(fresh, { recursive: true, force: true });
    await mkdir(fresh, { recursive: true });
    try {
      const archive = join(fresh, asset.file);
      await downloadVerified(asset.url, archive, asset.sha256, onProgress);
      // bsdtar (macOS, Windows 10+) and GNU tar unpack .tar.gz; bsdtar also unpacks .zip on Windows.
      await run("tar", ["-xf", archive, "-C", fresh]);
      await rm(archive, { force: true });
      for (const name of ["llama-server", "ggml-rpc-server"]) {
        const exe = await findExe(fresh, exeName(name));
        if (!exe) throw new Error(asset.build === GROUP_ENGINE_BUILD ? `${name} is missing from the engine` : `engine_unusable: ${asset.build} has no ${name}`);
        if (platform() !== "win32") await chmod(exe, 0o755);
      }
      if (asset.build !== GROUP_ENGINE_BUILD) await tryEngine(fresh, asset.build);
      await rm(dir, { recursive: true, force: true });
      await rename(fresh, dir);
    } catch (err) {
      await rm(fresh, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
    await dropOldEngines();
    return dir;
  })();
  installing.set(dir, work);
  try {
    return await work;
  } finally {
    installing.delete(dir);
  }
}

/** A chosen model comes only from Hugging Face and always with its fingerprints, whoever says otherwise. */
export function chosenModel(o: Pick<GroupOrder, "model" | "custom">): GroupModel | undefined {
  const m = o.custom;
  if (!m || m.id !== o.model || !o.model.startsWith(GROUP_CUSTOM_PREFIX) || !m.files.length) return undefined;
  return m.files.every((f) => f.url.startsWith("https://huggingface.co/") && f.url.endsWith(".gguf") && /^[0-9a-f]{64}$/.test(f.sha256)) ? m : undefined;
}

/** Folder BitPull uses inside a folder the person chose. */
export const inChosenFolder = (folder: string) => join(folder, "bitpull-group-models");

/**
 * The model file on the host, after checking there is room for it. A model already (even partly) in
 * one of the folders stays there; a new one goes to the first folder with room, the person's first.
 * A chosen folder that is not there now, such as a disk not plugged in, is skipped.
 */
/**
 * Group models whose files are complete on this computer (2026-12-11): told to the server, so a copy of a group
 * starts on a computer that already has the model instead of downloading it again from the internet.
 */
export function cachedGroupModels(folders: string[] = []): string[] {
  const roots = [...folders.filter((f) => existsSync(f)).map(inChosenFolder), modelDir()];
  return GROUP_MODELS.filter((m) =>
    roots.some((root) => {
      const dir = m.files.length > 1 ? join(root, m.files[0]!.sha256) : root;
      return m.files.every((f) => {
        const p = join(dir, m.files.length > 1 ? basename(new URL(f.url).pathname) : `${f.sha256}.gguf`);
        try {
          return statSync(p).size === f.bytes;
        } catch {
          return false;
        }
      });
    }),
  ).map((m) => m.id);
}

/** Where a model's files are, or would be: the file, or the folder of a model in several parts, and what is left of a download. */
export function groupFileOf(m: GroupModel, folders: string[] = []): string[] {
  return [...folders.filter((f) => existsSync(f)).map(inChosenFolder), modelDir()].flatMap((root) => {
    const p = m.files.length > 1 ? join(root, m.files[0]!.sha256) : join(root, `${m.files[0]!.sha256}.gguf`);
    return m.files.length > 1 ? [p] : [p, `${p}.part`];
  });
}

export async function ensureModel(model: GroupModel, onProgress: (percent: number) => void, folders: string[] = [], free = freeDiskBytes, signal?: AbortSignal): Promise<string> {
  const { files } = model;
  const roots = [...folders.filter((f) => existsSync(f)).map(inChosenFolder), modelDir()];
  // The engine finds the parts of a model by their names, so those stay as they are, in their own folder.
  const dirOf = (root: string) => (files.length > 1 ? join(root, files[0]!.sha256) : root);
  const pathOf = (root: string, f: GroupFile) => join(dirOf(root), files.length > 1 ? basename(new URL(f.url).pathname) : `${f.sha256}.gguf`);
  const missing = async (root: string) => {
    const out: GroupFile[] = [];
    for (const f of files) if (!(existsSync(pathOf(root, f)) && (await stat(pathOf(root, f))).size === f.bytes)) out.push(f);
    return out;
  };
  const room = async (root: string, needed: number) => {
    const n = await free(existsSync(root) ? root : dirname(root));
    return n === null || n - needed >= MIN_FREE_DISK_BYTES;
  };
  let chosen: string | undefined;
  for (const root of roots) {
    const left = await missing(root);
    if (!left.length) return pathOf(root, files[0]!);
    const started = left.length < files.length || files.some((f) => existsSync(`${pathOf(root, f)}.part`));
    if (started && (await room(root, left.reduce((n, f) => n + f.bytes, 0)))) {
      chosen = root;
      break;
    }
  }
  if (!chosen) {
    for (const root of roots) {
      if (await room(root, model.bytes)) {
        chosen = root;
        break;
      }
    }
  }
  if (!chosen) throw new Error("not_enough_disk");
  const left = await missing(chosen);
  await mkdir(dirOf(chosen), { recursive: true });
  let done = model.bytes - left.reduce((n, f) => n + f.bytes, 0);
  for (const f of left) {
    const before = done;
    await downloadVerified(f.url, pathOf(chosen, f), f.sha256, (p) => onProgress(Math.floor(((before + (f.bytes * p) / 100) / model.bytes) * 100)), signal);
    done += f.bytes;
  }
  return pathOf(chosen, files[0]!);
}

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** The engine's own message, not the lines of its stack trace that follow it. */
export const engineReason = (tail: string) => tail.trim().split("\n").filter((l) => !/^\s*\d+\s+\S+\s+0x/.test(l)).pop() ?? "";

/** Replaces what is outside this app, so that tests can run everything else for real. */
export interface GroupOptions {
  /** The program to run instead of the engine. */
  program?: (name: "llama-server" | "ggml-rpc-server") => { exe: string; args: string[] };
  /** The model file to use instead of downloading it. */
  modelFile?: string;
  /** Where this computer offers a direct link, and how the other one reaches it. */
  directAddresses?: () => string[];
  directRoute?: (to: { host: string; port: number }) => { host: string; port: number };
  /** Whether the engine sees a graphics chip on this computer; if not, it needs help to use it at all. */
  localGpu?: boolean;
  keepaliveMs?: number;
  retryMs?: number;
  /** Context sizes to try, largest first (tests use small ones). */
  contexts?: number[];
}

/**
 * Context of a group model, in tokens: the agent of Projects sends up to ~9,000 tokens of history and files and
 * asks for long answers, so 4096 was too small. The largest that fits in the computers' memory is used: the
 * engine stops at once when the conversation's memory does not fit, and the next size is tried.
 */
export const GROUP_CONTEXTS = [16_384, 8_192, 4_096];
/** Contexts above 16k worth trying: those whose extra memory fits in what this computer has free beyond its part. */
export function longerContexts(modelGb: number, partGb: number, freeGb: number): number[] {
  if (modelGb <= 0) return [];
  const share = Math.min(1, Math.max(0.05, partGb / modelGb));
  return [65_536, 32_768].filter((ctx) => freeGb - partGb >= ((modelGb * ctx * 8) / 1024 ** 2) * share + 1);
}

const pidDir = () => join(bitpullHome(), "group-engines");

/** What the system says is running with this number, or "" if nothing is. */
const commandOf = (pid: number) =>
  new Promise<string>((resolve) => {
    const [cmd, args] = platform() === "win32" ? ["tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]] : ["ps", ["-o", "command=", "-p", String(pid)]];
    execFile(cmd as string, args as string[], { windowsHide: true }, (err, out) => resolve(err ? "" : out));
  });

/**
 * Engines left by an app that was killed: they would hold their memory for nothing, and a new one
 * would double it. A number can be reused by another program, so only what is really ours is stopped.
 */
export async function stopLeftovers(who: "group" | "stretch" = "group") {
  const names = await readdir(pidDir()).catch(() => [] as string[]);
  for (const name of names) {
    // BitPull Stretch's engine has its own mark: a group that starts does not stop it, nor the other way round.
    if (name.endsWith("-stretch") !== (who === "stretch")) continue;
    const file = join(pidDir(), name);
    const mark = await readFile(file, "utf8").catch(() => "");
    const pid = Number(name.replace("-stretch", ""));
    if (mark && pid && (await commandOf(pid)).includes(platform() === "win32" ? basename(mark) : mark)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    await rm(file, { force: true });
  }
}

export function startEngine(exe: string, args: string[], onExit: (detail: string) => void, mark = exe, who: "group" | "stretch" = "group"): ChildProcess {
  const dir = dirname(exe);
  const env = { ...process.env, LD_LIBRARY_PATH: dir, DYLD_LIBRARY_PATH: dir, LLAMA_CACHE: join(bitpullHome(), "group-cache") };
  const child = spawn(exe, args, { cwd: dir, windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env });
  let tail = "";
  const tag = who === "stretch" ? "-stretch" : "";
  child.stderr?.on("data", (d: Buffer) => (tail = (tail + d.toString()).slice(-4000)));
  child.on("error", (err) => onExit(err.message));
  child.on("close", (code) => {
    if (child.pid) void rm(join(pidDir(), `${child.pid}${tag}`), { force: true });
    onExit(`engine stopped (${code}): ${engineReason(tail)}`);
  });
  if (child.pid) void mkdir(pidDir(), { recursive: true }).then(() => writeFile(join(pidDir(), `${child.pid}${tag}`), mark)).catch(() => undefined);
  return child;
}

/**
 * Asks the engine. Not with fetch: it gives up after 5 minutes without a first byte, and the engine
 * sends nothing until the answer is complete, which on a large model can take longer than that.
 */
export function postLocal(url: string, apiKey: string, body: string, signal: AbortSignal) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request(url, { method: "POST", signal, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: `Bearer ${apiKey}` } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString() }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** Reads a stream of the engine event by event; stopping the signal stops the engine's answer too. */
export function streamLocal(url: string, apiKey: string, body: string, signal: AbortSignal, onEvent: (data: string) => void) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const req = request(url, { method: "POST", signal, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: `Bearer ${apiKey}` } }, (res) => {
      let rest = "";
      let text = "";
      const ok = (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300;
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        if (!ok) return void (text += c);
        rest += c;
        const lines = rest.split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) if (line.startsWith("data: ") && line !== "data: [DONE]") onEvent(line.slice(6));
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * The engine puts layers only on its devices: first the other computers, in order, then a graphics
 * chip. A computer with none is not a device, so it would hold nothing and the others everything:
 * there it joins through a local server like the others, as the last device.
 */
export function hostEngineArgs(o: { file: string; port: number; apiKey: string; devices: number[]; split?: number[]; context?: number; onlyRpc?: boolean }) {
  return [
    // With the Vulkan build the engine would also use this computer's card by itself, outside the division: its
    // part goes through the local server like the others' (which chooses the card or the memory).
    ...(o.onlyRpc ? ["--device", o.devices.map((_, i) => `RPC${i}`).join(",")] : []),
    "-m", o.file, "--host", "127.0.0.1", "--port", String(o.port), "--api-key", o.apiKey, "-ngl", "999", "-c", String(o.context ?? GROUP_CONTEXTS.at(-1)),
    "--rpc", o.devices.map((p) => `127.0.0.1:${p}`).join(","),
    ...(o.split?.length ? ["--tensor-split", o.split.join(",")] : []),
  ];
}

interface Running {
  order: GroupOrder;
  stop: () => void;
  url?: string;
  apiKey?: string;
  /** Context the engine started with, in tokens. */
  context?: number;
}

/** Room left for the answer: never more than the context holds after the prompt (about 3 characters a token). */
export function answerRoom(context: number | undefined, messages: unknown, asked: number): number {
  if (!context) return asked;
  const promptTokens = Math.ceil(JSON.stringify(messages ?? []).length / 3);
  return Math.max(256, Math.min(asked, context - promptTokens - 64));
}

const RETRY_MS = 60_000;
/** Not the computer's fault, and no other computer would do better: the job ends here. */
const CONTEXT_TOO_LONG = "bad_job: context_too_long";
/** After this many failures a group stops trying, until the person starts it again. */
const MAX_FAILURES = 3;

/** llama-server running on this computer: a group's, or BitPull Stretch's. */
export interface EngineAt {
  url: string;
  apiKey: string;
  context?: number;
}

/** One answer from the engine, whole. */
export async function askEngine(e: EngineAt, spec: { messages?: unknown[]; maxTokens?: number; temperature?: number; tools?: ToolDef[] }, signal: AbortSignal) {
  const ask = (withTools: boolean) =>
    postLocal(`${e.url}/v1/chat/completions`, e.apiKey, JSON.stringify({
      messages: spec.messages ?? [],
      max_tokens: answerRoom(e.context, spec.messages, spec.maxTokens ?? 1024),
      ...(spec.temperature !== undefined ? { temperature: spec.temperature } : {}),
      ...(withTools ? { tools: spec.tools!.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
    }), signal);
  let res = await ask(!!spec.tools?.length);
  // An engine or model without tools (llama.cpp without its chat template's tools): answered in words instead.
  if (spec.tools?.length && res.status >= 400 && res.status < 500 && /tool|jinja/i.test(res.text)) res = await ask(false);
  if (res.status === 400 && /exceed_context_size|context size|context length/i.test(res.text)) throw new Error(CONTEXT_TOO_LONG);
  if (res.status < 200 || res.status >= 300) throw new Error(`engine answered ${res.status}`);
  const d = JSON.parse(res.text) as { choices?: { message?: { content?: string; tool_calls?: unknown } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; timings?: { predicted_per_second?: number } };
  const toolCalls = readToolCalls(d.choices?.[0]?.message?.tool_calls);
  return { content: d.choices?.[0]?.message?.content ?? "", promptTokens: d.usage?.prompt_tokens ?? 0, completionTokens: d.usage?.completion_tokens ?? 0, tokensPerSecond: d.timings?.predicted_per_second, ...(toolCalls.length ? { toolCalls } : {}) };
}

/** The same, word by word. */
export async function streamEngine(e: EngineAt, spec: { messages: unknown[]; maxTokens?: number; temperature?: number }, signal: AbortSignal, onText: (text: string) => void) {
  const out = { content: "", promptTokens: 0, completionTokens: 0, tokensPerSecond: null as number | null };
  const body = JSON.stringify({ messages: spec.messages, max_tokens: answerRoom(e.context, spec.messages, spec.maxTokens ?? 1024), stream: true, stream_options: { include_usage: true }, ...(spec.temperature !== undefined ? { temperature: spec.temperature } : {}) });
  const res = await streamLocal(`${e.url}/v1/chat/completions`, e.apiKey, body, signal, (data) => {
    const d = JSON.parse(data) as { choices?: { delta?: { content?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number }; timings?: { predicted_per_second?: number } };
    const text = d.choices?.[0]?.delta?.content;
    if (text) {
      out.content += text;
      onText(text);
    }
    if (d.usage) Object.assign(out, { promptTokens: d.usage.prompt_tokens ?? 0, completionTokens: d.usage.completion_tokens ?? 0 });
    if (d.timings?.predicted_per_second) out.tokensPerSecond = Math.round(d.timings.predicted_per_second * 10) / 10;
  });
  if (res.status === 400 && /exceed_context_size|context size|context length/i.test(res.text)) throw new Error(CONTEXT_TOO_LONG);
  if (res.status < 200 || res.status >= 300) throw new Error(`engine answered ${res.status}`);
  return out;
}

export class GroupManager {
  private running = new Map<string, Running>();
  private states = new Map<string, GroupState>();
  private failedAt = new Map<string, number>();
  private failures = new Map<string, number>();
  private lastSpeed: number | null = null;
  /** Tickets are renewed at each heartbeat: a tunnel always reconnects with the newest one. */
  private latest = new Map<string, GroupOrder>();
  private leftovers: Promise<void> | null = null;

  /** `changed` tells the app to report soon, so progress shows on every computer. */
  constructor(
    private ctx: AgentContext,
    private changed: () => void = () => {},
    private options: GroupOptions = {},
  ) {}

  private set(id: string, state: string, detail?: string) {
    this.states.set(id, detail ? { state, detail: detail.slice(0, 300) } : { state });
    this.changed();
  }

  reports(): Record<string, GroupState> {
    return Object.fromEntries(this.states);
  }

  /** Group models this computer can answer with now: only its owner's jobs may use them. */
  readyModels(): string[] {
    return [...this.running.values()].filter((r) => r.url && this.states.get(r.order.id)?.state === "ready").map((r) => r.order.model);
  }

  /** Models of the groups running here, ready or not: their files are in use. */
  runningModels(): string[] {
    return [...this.running.values()].map((r) => r.order.model);
  }

  /** The build each group was last asked to run. */
  private builds = new Map<string, string>();
  /** Last day each group's computers were woken, and the "ready by" already given to the system (warm-up). */
  private wokenOn = new Map<string, string>();
  private scheduled = "";
  /** The command macOS or Linux need once to wake by themselves before "ready by" (shown in the panel). */
  wakeCommand: string | null = null;

  /** Morning warm-up (2026-12-11): wakes the group's computers of this network, and schedules this one's own wake. */
  private warmup(orders: GroupOrder[]) {
    const ready = orders.find((o) => o.ready)?.ready ?? null;
    const key = JSON.stringify(ready);
    if (key !== this.scheduled) {
      this.scheduled = key;
      void scheduleWake(ready, process.env.BITPULL_APP_PATH ?? null).then((cmd) => (this.wakeCommand = cmd), () => undefined);
    }
    const today = new Date().toISOString().slice(0, 10);
    for (const o of orders) {
      if (!o.ready || !o.wake?.length || this.wokenOn.get(o.id) === today || !inWarmup(o.ready)) continue;
      this.wokenOn.set(o.id, today);
      void wake(o.wake).catch(() => undefined);
    }
  }

  /** Brings what runs here in line with what the coordinator says. */
  sync(orders: GroupOrder[]) {
    for (const o of orders) this.latest.set(o.id, o);
    this.warmup(orders);
    this.leftovers ??= stopLeftovers().catch(() => undefined);
    const allowed = this.ctx.config.lending.enabled && !this.ctx.config.lending.paused;
    const wanted = allowed ? orders : [];
    for (const [id, r] of this.running) {
      if (!wanted.some((o) => o.id === id)) {
        r.stop();
        this.running.delete(id);
        this.states.delete(id);
      }
    }
    for (const o of wanted) {
      // Another build for this group: its computers all change together, and what failed with the old one is forgotten.
      const build = o.engine?.build ?? "";
      if ((this.builds.get(o.id) ?? build) !== build) {
        this.running.get(o.id)?.stop();
        this.running.delete(o.id);
        this.failures.delete(o.id);
        this.failedAt.delete(o.id);
      }
      this.builds.set(o.id, build);
      if (this.running.has(o.id)) continue;
      if ((this.failures.get(o.id) ?? 0) >= MAX_FAILURES) continue;
      if (Date.now() - (this.failedAt.get(o.id) ?? 0) < (this.options.retryMs ?? RETRY_MS)) continue;
      void this.start(o);
    }
  }

  private fail(id: string, err: unknown) {
    this.running.get(id)?.stop();
    this.running.delete(id);
    this.failedAt.set(id, Date.now());
    this.failures.set(id, (this.failures.get(id) ?? 0) + 1);
    this.set(id, "error", (err as Error).message ?? String(err));
  }

  /** A tunnel fell: the engine lost its connection for good, so it starts again as soon as it can. */
  private reconnect(id: string) {
    this.running.get(id)?.stop();
    this.running.delete(id);
    this.set(id, "waiting");
  }

  private async start(o: GroupOrder) {
    const stops: (() => void)[] = [];
    const entry: Running = { order: o, stop: () => stops.forEach((s) => s()) };
    this.running.set(o.id, entry);
    const alive = () => this.running.get(o.id) === entry;
    const lost = (detail: string) => {
      if (alive()) this.fail(o.id, new Error(detail));
    };
    try {
      await this.leftovers;
      const { config } = this.ctx;
      const key = openJobKey(o.sealedKey, config.boxKeys);
      const endpoint = (workerId: string) => {
        const t = this.latest.get(o.id)?.tunnel;
        return t?.tickets[workerId] ? { url: t.url, ticket: t.tickets[workerId]! } : undefined;
      };
      const common = { endpoint, coordinatorUrl: config.coordinatorUrl, token: config.token!, nodeId: config.nodeId, groupId: o.id, groupKey: key, keepaliveMs: this.options.keepaliveMs, directAddresses: this.options.directAddresses, directRoute: this.options.directRoute };
      this.set(o.id, "installing");
      const { program, modelFile } = this.options;
      // With a graphics card on Windows or Linux, the build that uses it (2026-12-07; before, the processor only).
      const gpu = !program && (await wantsGpuEngine());
      const dir = program ? "" : await ensureEngine((p) => this.set(o.id, "installing", `${p}%`), gpu, o.engine ?? (await currentEngine(config.coordinatorUrl)));
      if (!alive()) return;
      const engine = async (name: "llama-server" | "ggml-rpc-server") => program?.(name) ?? { exe: (await findExe(dir, exeName(name)))!, args: [] as string[] };
      // This computer's part of the model, in GB: on the card when it fits there, otherwise in memory.
      const model = groupModel(o.model) ?? chosenModel(o);
      const partOf = (index: number) => ((model?.memoryGb ?? 0) * (o.split?.[index] ?? 100)) / 100;
      const devices = gpu ? await listDevices((await engine("llama-server")).exe) : {};
      const deviceArgs = (partGb: number) => (gpu ? ["-d", partDevice(devices, partGb)] : []);

      if (o.hostNodeId !== config.nodeId) {
        const port = await freePort();
        const { exe, args: first } = await engine("ggml-rpc-server");
        await mkdir(join(bitpullHome(), "group-cache"), { recursive: true });
        // Listens only on this computer: the engine's protocol is not safe on a network.
        const child = startEngine(exe, [...first, "-H", "127.0.0.1", "-p", String(port), "-c", ...deviceArgs(partOf(o.workers.indexOf(config.nodeId!)))], lost, first[0] ?? exe);
        stops.push(() => child.kill());
        const tunnel = await startTunnel({ ...common, workerId: config.nodeId, role: "worker", targetPort: port, onStatus: (c, link) => {
          if (!alive()) return;
          this.states.set(o.id, c ? { state: "ready", link } : { state: "waiting" });
          this.changed();
        } });
        stops.push(tunnel.stop);
        if (!tunnel.connected()) this.set(o.id, "waiting");
        return;
      }

      if (!model) throw new Error("unknown model");
      this.set(o.id, "downloading");
      const file = modelFile ?? (await ensureModel(model, (p) => this.set(o.id, "downloading", `${p}%`), config.modelFolders));
      if (!alive()) return;
      this.set(o.id, "waiting");
      let started = false;
      const tunnels = await Promise.all(
        o.workers.map((workerId) => startTunnel({ ...common, workerId, role: "host", onStatus: (c) => !c && started && alive() && this.reconnect(o.id) })),
      );
      for (const t of tunnels) stops.push(t.stop);
      // Every other computer must be connected before the engine starts sending the model.
      while (alive() && !tunnels.every((t) => t.connected())) await new Promise((r) => setTimeout(r, 1000));
      if (!alive()) return;

      this.set(o.id, "loading");
      started = true;
      const port = await freePort();
      const apiKey = randomBytes(24).toString("hex");
      const rpcPorts = tunnels.map((t) => t.port);
      if (!(this.options.localGpu ?? (platform() === "darwin" && arch() === "arm64"))) {
        const local = await freePort();
        const rpc = await engine("ggml-rpc-server");
        const server = startEngine(rpc.exe, [...rpc.args, "-H", "127.0.0.1", "-p", String(local), ...deviceArgs(partOf(o.workers.length))], lost, rpc.args[0] ?? rpc.exe);
        stops.push(() => server.kill());
        rpcPorts.push(local);
      }
      const { exe, args: first } = await engine("llama-server");
      // The largest context that fits: a size whose memory is missing stops the engine while it loads, and the next
      // one is tried (the other computers keep the parts they received in their cache, so it is quicker).
      // Longer conversations where the memory allows it (gap analysis, 2026-12-11): 32k or 64k tokens are tried first
      // only when this computer has room for the extra conversation memory beyond its part of the model (estimated at
      // 8 KB a token for each GB of model, spread over the computers like the model), so nobody swaps.
      const contexts = this.options.contexts ?? [...longerContexts(model?.memoryGb ?? 0, partOf(o.workers.length), freemem() / 1024 ** 3), ...GROUP_CONTEXTS];
      let url = "";
      for (let i = 0; i < contexts.length && alive() && !url; i++) {
        const last = i === contexts.length - 1;
        let ready = false;
        let ended: string | null = null;
        const child = startEngine(exe, [...first, ...hostEngineArgs({ file, port, apiKey, devices: rpcPorts, split: o.split, context: contexts[i], onlyRpc: gpu })], (detail) => {
          ended = detail;
          if (ready || last || !/memory|alloc|out of|oom|context|kv|buffer/i.test(detail)) lost(detail);
        }, first[0] ?? exe);
        stops.push(() => child.kill());
        const at = `http://127.0.0.1:${port}`;
        while (alive() && ended === null) {
          const ok = await fetch(`${at}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
          if (ok) {
            ready = true;
            url = at;
            entry.context = contexts[i];
            break;
          }
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      if (!alive() || !url) return;
      entry.url = url;
      entry.apiKey = apiKey;
      this.failures.delete(o.id);
      this.set(o.id, "ready");
    } catch (err) {
      if (alive()) this.fail(o.id, err);
    }
  }

  /** Answers a job for a group model; only this computer's own worker calls it. */
  async chat(spec: { model: string; messages?: unknown[]; maxTokens?: number; temperature?: number; tools?: ToolDef[] }, signal: AbortSignal) {
    const r = [...this.running.values()].find((x) => x.order.model === spec.model && x.url);
    if (!r) throw new Error(this.notReady(spec.model));
    const answer = await askEngine({ url: r.url!, apiKey: r.apiKey!, context: r.context }, spec, signal).catch((err: Error) => {
      // The engine went away during the answer: say what the group is doing now, if it has changed.
      if (this.running.get(r.order.id) !== r) throw new Error(this.notReady(spec.model));
      throw err;
    });
    this.lastSpeed = answer.tokensPerSecond ?? this.lastSpeed;
    await noteSpeed(spec.model, answer.completionTokens, answer.tokensPerSecond).catch(() => undefined);
    return answer;
  }

  /** Tokens per second of the last answer, as the engine measured it. */
  speed() {
    return this.lastSpeed === null ? null : Math.round(this.lastSpeed * 10) / 10;
  }

  /** Whether this computer runs the engine of this model, and so can answer word by word. */
  canStream(model: string) {
    return [...this.running.values()].some((x) => x.order.model === model && x.url && x.order.hostNodeId === this.ctx.config.nodeId);
  }

  /** Answers the person on the computer that runs the engine: no job, nothing leaves their group. */
  async stream(spec: { model: string; messages: unknown[]; maxTokens?: number; temperature?: number }, signal: AbortSignal, onText: (text: string) => void) {
    const r = [...this.running.values()].find((x) => x.order.model === spec.model && x.url);
    if (!r) throw new Error(this.notReady(spec.model));
    const out = await streamEngine({ url: r.url!, apiKey: r.apiKey!, context: r.context }, spec, signal, onText);
    this.lastSpeed = out.tokensPerSecond ?? this.lastSpeed;
    await noteSpeed(spec.model, out.completionTokens, out.tokensPerSecond).catch(() => undefined);
    return out;
  }

  /** Why a group cannot answer, for the person: what it is doing right now. */
  private notReady(model: string) {
    const found = [...this.running.values()].find((x) => x.order.model === model);
    const state = found && this.states.get(found.order.id);
    return `group_not_ready: ${state ? `${state.state}${state.detail ? ` ${state.detail}` : ""}` : "stopped"}`;
  }

  stop() {
    for (const r of this.running.values()) r.stop();
    this.running.clear();
  }
}

export const isGroupModel = (model: string) => model.startsWith(GROUP_PREFIX);
