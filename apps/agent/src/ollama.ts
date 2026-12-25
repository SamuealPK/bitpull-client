/**
 * Ollama put on the computer by BitPull itself, so that Tab completion works without the person
 * installing anything (owner's decision, 2026-11-30).
 *
 * - macOS and Linux: Ollama's own archive, unpacked in ~/.bitpull/runtimes/ollama and started by the
 *   agent ("ollama serve") while BitPull runs. Nothing is installed in the system.
 * - Windows: Ollama's official installer, run silently for this user (no administrator).
 *
 * The file is checked against the SHA-256 that Ollama publishes with the same release.
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { bitpullHome } from "./config.js";

const exec = promisify(execFile);

export const OLLAMA_VERSION = "0.40.19";
export const ollamaDir = () => join(bitpullHome(), "runtimes", "ollama");

export interface OllamaAsset {
  file: string;
  kind: "tgz" | "tzst" | "setup";
  /** Size of the download, to check the disk first. */
  bytes: number;
}

export function ollamaAsset(os = platform(), cpu = arch()): OllamaAsset | null {
  if (os === "darwin") return { file: "ollama-darwin.tgz", kind: "tgz", bytes: 189_225_505 };
  if (os === "win32") return { file: "OllamaSetup.exe", kind: "setup", bytes: 1_953_925_384 };
  if (os === "linux" && cpu === "x64") return { file: "ollama-linux-amd64.tar.zst", kind: "tzst", bytes: 1_650_000_000 };
  if (os === "linux" && cpu === "arm64") return { file: "ollama-linux-arm64.tar.zst", kind: "tzst", bytes: 1_705_000_000 };
  return null;
}

export const ollamaAssetUrl = (file: string, version = OLLAMA_VERSION) => `https://github.com/ollama/ollama/releases/download/v${version}/${file}`;

/** The hash of one file in Ollama's sha256sum.txt ("<hash>  ./file" or "<hash>  file"). */
export function sha256For(sums: string, file: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(?:\.\/)?(.+)$/i.exec(line.trim());
    if (m && m[2] === file) return m[1]!.toLowerCase();
  }
  return null;
}

/** The ollama program BitPull unpacked in ~/.bitpull (macOS, Linux), or null. */
export function managedOllamaExe(): string | null {
  const dir = ollamaDir();
  for (const p of [join(dir, "ollama"), join(dir, "bin", "ollama")]) if (existsSync(p)) return p;
  return null;
}

/** Downloads, checks and installs Ollama for this computer. */
export async function installOllama(onProgress: (percent: number) => void = () => {}, fetchFn: typeof fetch = fetch): Promise<void> {
  const asset = ollamaAsset();
  if (!asset) throw new Error("Ollama has no package for this system");
  if (asset.kind === "tzst" && !(await exec("zstd", ["--version"]).then(() => true, () => false))) {
    throw new Error('this computer cannot open Ollama\'s package: install "zstd" (for example: sudo apt install zstd), then restart BitPull');
  }
  const sums = await fetchFn(ollamaAssetUrl("sha256sum.txt"), { redirect: "follow" }).then((r) => (r.ok ? r.text() : ""));
  const expected = sha256For(sums, asset.file);
  if (!expected) throw new Error("Ollama's checksum list could not be read");
  const dir = ollamaDir();
  await mkdir(dir, { recursive: true });
  const dest = join(dir, `download-${asset.file}`);
  try {
    const res = await fetchFn(ollamaAssetUrl(asset.file), { redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`Ollama's download failed (${res.status})`);
    const total = Number(res.headers.get("content-length") ?? 0) || asset.bytes;
    const hash = createHash("sha256");
    let got = 0;
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        got += chunk.length;
        onProgress(Math.min(99, Math.round((got / total) * 100)));
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as never), meter, createWriteStream(dest));
    if (hash.digest("hex") !== expected) throw new Error("Ollama's download is damaged (checksum mismatch)");
    if (asset.kind === "tgz") await exec("tar", ["-xzf", dest, "-C", dir], { timeout: 600_000 });
    else if (asset.kind === "tzst") await exec("tar", ["--zstd", "-xf", dest, "-C", dir], { timeout: 1_200_000 });
    // Inno Setup: no windows, no questions. Ollama's installer is for this user already (no administrator).
    else await exec(dest, ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-"], { timeout: 1_200_000, windowsHide: true });
    onProgress(100);
  } finally {
    await rm(dest, { force: true }).catch(() => undefined);
  }
}

/** "ollama serve" from ~/.bitpull, while BitPull runs. */
class ManagedOllama {
  private proc: ChildProcess | null = null;
  lastError: string | null = null;

  get running() {
    return !!this.proc && this.proc.exitCode === null;
  }

  /** `parallel`: questions answered at once (hardware.ts inferenceSlots); Ollama's own default when not given. */
  async start(ollamaUrl: string, parallel?: number): Promise<boolean> {
    if (this.running) return true;
    const exe = managedOllamaExe();
    if (!exe) return false;
    const up = () => fetch(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(1500) }).then((r) => r.ok, () => false);
    if (await up()) return true;
    // One left behind by an agent that was forced to quit.
    const pidFile = join(ollamaDir(), "ollama.pid");
    const stale = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (stale > 0) {
      try {
        process.kill(stale);
      } catch {
        /* already gone */
      }
    }
    const host = new URL(ollamaUrl).host;
    const env: NodeJS.ProcessEnv = { ...process.env, OLLAMA_HOST: host };
    if (parallel && parallel > 1 && !process.env.OLLAMA_NUM_PARALLEL) env.OLLAMA_NUM_PARALLEL = String(parallel);
    const proc = spawn(exe, ["serve"], { env, stdio: "ignore" });
    proc.on("error", (err) => (this.lastError = err.message));
    proc.on("exit", (code) => {
      if (code) this.lastError = `Ollama exited with code ${code}`;
    });
    this.proc = proc;
    if (proc.pid) await writeFile(pidFile, String(proc.pid)).catch(() => undefined);
    for (let i = 0; i < 60; i++) {
      if (await up()) return true;
      if (!this.running) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
    return this.running;
  }

  stop() {
    this.proc?.kill();
    this.proc = null;
  }

  /** Stops it and waits until it is gone, so that its folder can be moved. */
  async stopped(): Promise<void> {
    const p = this.proc;
    this.stop();
    if (!p || p.exitCode !== null || p.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => p.kill("SIGKILL"), 15_000);
      p.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
    });
  }
}

export const managedOllama = new ManagedOllama();

// ---- updating it (owner, 2026-12-25) ----------------------------------------------------------------------------------
// Only the Ollama that BitPull unpacked in ~/.bitpull (macOS, Linux): the person's own is theirs to update. The new one
// is unpacked and tried beside the old one, takes its place while no model is loaded, and must answer with a model that
// is already here; otherwise the old one comes back and that version is not tried again.

const freshDir = () => `${ollamaDir()}.new`;
const oldDir = () => `${ollamaDir()}.old`;
const stateFile = () => join(bitpullHome(), "runtimes", "ollama-update.json");
export interface OllamaUpdateState {
  /** Versions that did not work on this computer. */
  refused?: string[];
  last?: { version: string; at: string; ok: boolean; why?: string };
}
export const ollamaUpdateState = (): Promise<OllamaUpdateState> => readFile(stateFile(), "utf8").then((s) => JSON.parse(s) as OllamaUpdateState, () => ({}));

const exeIn = (dir: string) => [join(dir, "ollama"), join(dir, "bin", "ollama")].find((p) => existsSync(p)) ?? null;

/** BitPull was closed between the two moves of an update: the old Ollama goes back to its place. */
export async function recoverOllama(): Promise<void> {
  if (!exeIn(ollamaDir()) && exeIn(oldDir())) {
    await rm(ollamaDir(), { recursive: true, force: true }).catch(() => undefined);
    await rename(oldDir(), ollamaDir()).catch(() => undefined);
  }
}

export interface OllamaUpdateDeps {
  /** Unpacks the version in a folder, checked against its SHA-256. */
  unpack(version: string, dir: string, sha256: string | undefined, onProgress: (p: number) => void): Promise<void>;
  /** What "ollama --version" says of the program in that folder. */
  versionOf(exe: string): Promise<string>;
  /** No model loaded and nothing being downloaded or answered. */
  idle(): Promise<boolean>;
  stop(): Promise<void>;
  start(): Promise<boolean>;
  /** The new one answers, with a small model that is already here if there is one. Throws when it does not. */
  tryIt(version: string): Promise<void>;
  freeBytes(): Promise<number | null>;
}

let updating: Promise<"updated" | "busy" | "failed"> | null = null;
/** "busy": the new version is ready beside the old one, and takes its place when no model is in use. */
export function updateOllama(want: { version: string; sha256?: string }, deps: OllamaUpdateDeps, onProgress: (p: number) => void = () => undefined): Promise<"updated" | "busy" | "failed"> {
  return (updating ??= runUpdate(want, deps, onProgress).finally(() => (updating = null)));
}

async function runUpdate(want: { version: string; sha256?: string }, d: OllamaUpdateDeps, onProgress: (p: number) => void): Promise<"updated" | "busy" | "failed"> {
  const note = async (ok: boolean, why?: string, refuse = false) => {
    const s = await ollamaUpdateState();
    const refused = refuse ? [...new Set([...(s.refused ?? []), want.version])].slice(-10) : s.refused;
    await writeFile(stateFile(), JSON.stringify({ ...(refused?.length ? { refused } : {}), last: { version: want.version, at: new Date().toISOString(), ok, ...(why ? { why: why.slice(0, 300) } : {}) } })).catch(() => undefined);
  };
  const right = async (dir: string) => {
    const exe = exeIn(dir);
    return !!exe && (await d.versionOf(exe).catch(() => "")).includes(want.version);
  };
  if (!(await right(freshDir()))) {
    try {
      await rm(freshDir(), { recursive: true, force: true });
      const free = await d.freeBytes();
      // The package, what is unpacked from it, and the old one kept until the new one works.
      if (free !== null && free < (ollamaAsset()?.bytes ?? 0) * 4 + 5e9) throw new Error("disk_full");
      await mkdir(freshDir(), { recursive: true });
      await d.unpack(want.version, freshDir(), want.sha256, onProgress);
    } catch (err) {
      await rm(freshDir(), { recursive: true, force: true }).catch(() => undefined);
      await note(false, (err as Error).message);
      return "failed";
    }
    if (!(await right(freshDir()))) {
      await rm(freshDir(), { recursive: true, force: true }).catch(() => undefined);
      await note(false, "does not start", true);
      return "failed";
    }
  }
  if (!(await d.idle())) return "busy";
  await d.stop();
  try {
    await rm(oldDir(), { recursive: true, force: true });
    await rename(ollamaDir(), oldDir());
    await rename(freshDir(), ollamaDir());
    if (!(await d.start())) throw new Error("does not start");
    await d.tryIt(want.version);
  } catch (err) {
    await d.stop();
    if (exeIn(oldDir())) {
      await rm(ollamaDir(), { recursive: true, force: true }).catch(() => undefined);
      await rename(oldDir(), ollamaDir()).catch(() => undefined);
    }
    await rm(freshDir(), { recursive: true, force: true }).catch(() => undefined);
    await d.start();
    await note(false, (err as Error).message, true);
    return "failed";
  }
  await rm(oldDir(), { recursive: true, force: true }).catch(() => undefined);
  await note(true);
  return "updated";
}

/** Whether nothing uses Ollama now: it keeps a model loaded for minutes after its last answer. */
export async function ollamaIdle(ollamaUrl: string): Promise<boolean> {
  const res = await fetch(new URL("/api/ps", ollamaUrl), { signal: AbortSignal.timeout(3000) }).catch(() => null);
  if (!res?.ok) return false;
  const loaded = ((await res.json().catch(() => null)) as { models?: unknown[] } | null)?.models;
  return Array.isArray(loaded) && loaded.length === 0;
}

export function ollamaUpdateDeps(ollamaUrl: string, parallel: number, busy: () => Promise<boolean>): OllamaUpdateDeps {
  return {
    async unpack(version, dir, sha256, onProgress) {
      const asset = ollamaAsset();
      if (!asset || asset.kind === "setup") throw new Error("Ollama has no package for this system");
      const { downloadVerified } = await import("./group.js");
      const sums = sha256 ?? sha256For(await fetch(ollamaAssetUrl("sha256sum.txt", version), { redirect: "follow", signal: AbortSignal.timeout(30_000) }).then((r) => (r.ok ? r.text() : "")), asset.file);
      if (!sums) throw new Error("Ollama's checksum list could not be read");
      const file = join(dir, `download-${asset.file}`);
      await downloadVerified(ollamaAssetUrl(asset.file, version), file, sums, onProgress);
      await exec("tar", [...(asset.kind === "tzst" ? ["--zstd", "-xf"] : ["-xzf"]), file, "-C", dir], { timeout: 1_200_000 });
      await rm(file, { force: true });
    },
    // Asked at an address where nobody answers, so it says its own version and not the running one's.
    versionOf: async (exe) => {
      const { stdout, stderr } = await exec(exe, ["--version"], { timeout: 60_000, env: { ...process.env, OLLAMA_HOST: "127.0.0.1:9" } });
      return `${stdout}\n${stderr}`;
    },
    idle: async () => !(await busy()) && (await ollamaIdle(ollamaUrl)),
    stop: () => managedOllama.stopped(),
    start: () => managedOllama.start(ollamaUrl, parallel),
    async tryIt(version) {
      const v = (await (await fetch(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(5000) })).json()) as { version?: string };
      if (v.version !== version) throw new Error(`answers as ${v.version}`);
      const tags = (await (await fetch(new URL("/api/tags", ollamaUrl), { signal: AbortSignal.timeout(10_000) })).json()) as { models?: { name: string; size?: number }[] };
      // A model that writes, small enough for any computer that has it; none is not a fault.
      const small = (tags.models ?? []).filter((m) => (m.size ?? 0) > 2e8 && (m.size ?? 0) < 2.5e9 && !/embed|bge|minilm/i.test(m.name)).sort((a, b) => (a.size ?? 0) - (b.size ?? 0))[0];
      if (!small) return;
      const res = await fetch(new URL("/api/generate", ollamaUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: small.name, prompt: "Say hi.", stream: false, keep_alive: 0, options: { num_predict: 4, num_ctx: 512 } }), signal: AbortSignal.timeout(180_000) });
      const out = (await res.json().catch(() => ({}))) as { done?: boolean; error?: string };
      if (!res.ok || !out.done) throw new Error(`no answer from ${small.name}: ${out.error ?? res.status}`);
    },
    freeBytes: async () => (await import("./sandbox.js")).freeDiskBytes(bitpullHome()),
  };
}
