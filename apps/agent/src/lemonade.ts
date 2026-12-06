import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { catalogModel } from "@bitpull/core";
import { bitpullHome } from "./config.js";

/**
 * Lemonade (Apache-2.0, github.com/lemonade-sdk/lemonade) runs open models for images, speech,
 * music, reranking and upscaling. BitPull uses its "embeddable" build: a small native server
 * kept in ~/.bitpull/runtimes/lemonade, started by the agent, bound to 127.0.0.1 and protected
 * by a random API key. Jobs from the network reach it only through the BitPull worker.
 */

export const LEMONADE_VERSION = "2026.44.1";
// Tests use their own port, so a real Lemonade running on the same computer is never touched.
const PORT = Number(process.env.BITPULL_LEMONADE_PORT) || 13355;

/** SHA-256 of each archive of LEMONADE_VERSION, from the release on GitHub: a changed file is refused. */
const LEMONADE_SHA256: Record<string, string> = {
  "macos-arm64.tar.gz": "204e436477c6391f503baf245828251eb0007e91a204e7196fd87887df385017",
  "windows-x64.zip": "7ff6c5d6ab612c33690411a7e53d6d0dd62eb515a073375c35015b0778a5a344",
  "ubuntu-x64.tar.gz": "16f156a7f44a32b20936e76019b24dbccc7b82e60a3acea12e8614da8bca8e90",
};

export function lemonadeAsset(os = platform(), cpu = arch()): { url: string; file: string; sha256: string } | null {
  const name =
    os === "darwin" && cpu === "arm64" ? "macos-arm64.tar.gz" : os === "win32" && cpu === "x64" ? "windows-x64.zip" : os === "linux" && cpu === "x64" ? "ubuntu-x64.tar.gz" : null;
  if (!name) return null;
  const file = `lemonade-embeddable-${LEMONADE_VERSION}-${name}`;
  return { url: `https://github.com/lemonade-sdk/lemonade/releases/download/v${LEMONADE_VERSION}/${file}`, file, sha256: LEMONADE_SHA256[name]! };
}

export const lemonadeDir = () => join(bitpullHome(), "runtimes", "lemonade");

/** Path of the lemond server inside the unpacked archive, if installed. */
export async function lemonadeExe(): Promise<string | null> {
  const dir = lemonadeDir();
  if (!existsSync(dir)) return null;
  const exe = platform() === "win32" ? "lemond.exe" : "lemond";
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(dir, entry.name, exe))) return join(dir, entry.name, exe);
  }
  return existsSync(join(dir, exe)) ? join(dir, exe) : null;
}

export interface Progress {
  progress?: number;
  detail?: string;
}

/** Downloads and unpacks the Lemonade server. No installer, no administrator rights. */
export async function installLemonade(onProgress: (p: Progress) => void): Promise<void> {
  const asset = lemonadeAsset();
  if (!asset) throw new Error("Images, speech and music need a Mac with Apple silicon, or Windows/Linux on x64.");
  const dir = lemonadeDir();
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const archive = join(dir, asset.file);
  const res = await fetch(asset.url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  const total = Number(res.headers.get("content-length") ?? 0);
  let received = 0;
  const body = Readable.fromWeb(res.body as never);
  const hash = createHash("sha256");
  body.on("data", (c: Buffer) => {
    hash.update(c);
    received += c.length;
    if (total) onProgress({ progress: Math.round((received / total) * 100), detail: "downloading" });
  });
  await pipeline(body, createWriteStream(archive));
  if (hash.digest("hex") !== asset.sha256) {
    await rm(dir, { recursive: true, force: true });
    throw new Error("The downloaded Lemonade file does not match the official one: it was not installed.");
  }
  onProgress({ detail: "unpacking" });
  // bsdtar (macOS, Windows 10+) and GNU tar both unpack .tar.gz; bsdtar also unpacks .zip on Windows.
  await run("tar", ["-xf", archive, "-C", dir]);
  await rm(archive, { force: true });
  const exe = await lemonadeExe();
  if (!exe) throw new Error("Lemonade archive did not contain the server");
  if (platform() !== "win32") await chmod(exe, 0o755);
  // Downloaded by the agent itself, not a browser: clear the quarantine flag macOS may still set.
  if (platform() === "darwin") await run("xattr", ["-dr", "com.apple.quarantine", dir]).catch(() => undefined);
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: "ignore" });
    p.on("error", reject);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}`))));
  });
}

class LemonadeServer {
  private proc: ChildProcess | null = null;
  readonly key = randomBytes(24).toString("hex");
  readonly url = `http://127.0.0.1:${PORT}`;
  lastError: string | null = null;

  get running() {
    return !!this.proc && this.proc.exitCode === null;
  }

  async start(): Promise<boolean> {
    if (this.running) return true;
    const exe = await lemonadeExe();
    if (!exe) return false;
    // A server left behind by a previous agent (crash, forced quit) holds the port with an old key.
    const pidFile = join(lemonadeDir(), "lemond.pid");
    const stale = Number(await readFile(pidFile, "utf8").catch(() => ""));
    if (stale > 0) {
      try {
        process.kill(stale);
      } catch {
        /* already gone */
      }
    }
    const proc = spawn(exe, [join(exe, ".."), "--host", "127.0.0.1", "--port", String(PORT)], {
      env: { ...process.env, LEMONADE_API_KEY: this.key, LEMONADE_ADMIN_API_KEY: this.key },
      stdio: "ignore",
    });
    proc.on("error", (err) => (this.lastError = err.message));
    proc.on("exit", (code) => {
      if (code) this.lastError = `Lemonade exited with code ${code}`;
    });
    this.proc = proc;
    if (proc.pid) await writeFile(pidFile, String(proc.pid)).catch(() => undefined);
    for (let i = 0; i < 40; i++) {
      if (await this.healthy()) return true;
      if (!this.running) return false;
      await new Promise((r) => setTimeout(r, 250));
    }
    return this.running;
  }

  stop() {
    this.proc?.kill();
    this.proc = null;
  }

  async healthy(): Promise<boolean> {
    return fetch(`${this.url}/v1/health`, { headers: this.auth(), signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false);
  }

  auth(): Record<string, string> {
    return { authorization: `Bearer ${this.key}` };
  }

  /** Downloaded models (Lemonade lists only those unless show_all is set). */
  async models(): Promise<string[]> {
    if (!this.running) return [];
    try {
      const res = await fetch(`${this.url}/v1/models`, { headers: this.auth(), signal: AbortSignal.timeout(3000) });
      const data = (await res.json()) as { data?: { id: string; downloaded?: boolean }[] };
      return (data.data ?? []).filter((m) => m.downloaded !== false).map((m) => m.id);
    } catch {
      return [];
    }
  }

  async post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    return fetch(`${this.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...this.auth() },
      body: JSON.stringify(body),
      signal,
    });
  }

  /**
   * The backend to use for a recipe on this computer (graphics card or processor), from Lemonade's
   * own report (/v1/system-info): its preferred one, otherwise the best one that can run here.
   */
  async chooseBackend(recipe: string): Promise<{ name: string; install: boolean }> {
    type Backend = { state?: string };
    type Recipe = { default_backend?: string; backends?: Record<string, Backend> };
    let info: { recipes?: Record<string, Recipe> } = {};
    try {
      const res = await fetch(`${this.url}/v1/system-info`, { headers: this.auth(), signal: AbortSignal.timeout(20_000) });
      if (res.ok) info = (await res.json()) as typeof info;
    } catch {
      /* fall back to Lemonade's own default */
    }
    const r = info.recipes?.[recipe];
    const backends = r?.backends ?? {};
    const usable = (name: string) => backends[name] && backends[name]!.state !== "unsupported";
    const order = ["metal", "cuda", "rocm", "vulkan", "cpu"];
    const name =
      (r?.default_backend && usable(r.default_backend) ? r.default_backend : undefined) ??
      order.find(usable) ??
      Object.keys(backends).find(usable) ??
      "default";
    if (Object.keys(backends).length && !usable(name)) throw new Error(`no ${recipe} engine can run on this computer`);
    return { name, install: backends[name]?.state !== "installed" };
  }

  /** Installs the backend a catalogue model needs, then downloads the model, with progress. */
  async pull(model: string, onProgress: (p: Progress) => void): Promise<void> {
    const entry = catalogModel(model);
    if (!entry || entry.runtime !== "lemonade") throw new Error(`${model} is not a Lemonade model`);
    if (!(await this.start())) throw new Error(this.lastError ?? "Lemonade is not installed");
    const backend = await this.chooseBackend(entry.recipe!);
    if (backend.install) {
      onProgress({ detail: `installing ${entry.recipe} engine (${backend.name})` });
      const inst = await this.post("/v1/install", { recipe: entry.recipe, backend: backend.name });
      if (!inst.ok) throw new Error(`engine install failed (${entry.recipe}, ${backend.name}): ${await errorText(inst)}`);
    }
    onProgress({ progress: 0, detail: "downloading model" });
    const res = await this.post("/v1/pull", { model, stream: true });
    if (!res.ok || !res.body) throw new Error(`model download failed: ${await errorText(res)}`);
    let buf = "";
    let event = "";
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += Buffer.from(chunk).toString("utf8");
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) {
          let data: Record<string, unknown> = {};
          try {
            data = JSON.parse(line.slice(5));
          } catch {
            /* keep-alive or text */
          }
          if (event === "error" || data.error) throw new Error(String(data.error ?? data.message ?? "download failed"));
          const pct = Number(data.percent ?? data.progress ?? (data.total ? (Number(data.downloaded ?? data.bytes_downloaded ?? 0) / Number(data.total)) * 100 : NaN));
          if (Number.isFinite(pct)) onProgress({ progress: Math.round(pct), detail: "downloading model" });
        }
      }
    }
  }
}

async function errorText(res: Response): Promise<string> {
  const t = await res.text().catch(() => "");
  try {
    const j = JSON.parse(t) as { error?: { message?: string } | string; detail?: string };
    return typeof j.error === "string" ? j.error : (j.error?.message ?? j.detail ?? t);
  } catch {
    return t || `HTTP ${res.status}`;
  }
}

export const lemonade = new LemonadeServer();
process.on("exit", () => lemonade.stop());
export { errorText as lemonadeError };
