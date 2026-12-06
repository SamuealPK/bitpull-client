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
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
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

export const ollamaAssetUrl = (file: string) => `https://github.com/ollama/ollama/releases/download/v${OLLAMA_VERSION}/${file}`;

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
}

export const managedOllama = new ManagedOllama();
