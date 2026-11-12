import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, statfs, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { bitpullHome } from "./config.js";

const exec = promisify(execFile);

/**
 * Sandbox runtimes, strongest first:
 * - apple:  Apple Container (macOS) — every job in its own lightweight virtual machine.
 * - kata:   Kata Containers on Docker (Linux) — every job in its own micro-VM.
 * - gvisor: gVisor on Docker (Linux) — user-space kernel between the job and the host.
 * - docker: plain Docker — on macOS and Windows it already runs inside a VM shared by all jobs.
 */
export type Runtime = "apple" | "kata" | "gvisor" | "docker";
export type Isolation = "vm" | "container";

export interface Sandbox {
  runtime: Runtime;
  /** "vm" when each job gets its own virtual machine. */
  isolation: Isolation;
  /** Program to run. */
  cli: string;
}

export interface SandboxSpec {
  image: string;
  command: string[];
  cpus: number;
  memoryMb: number;
  gpu: string;
}

export const PROBE_IMAGE = "busybox:1.36";

const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/;
const PUBLIC_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;

/**
 * Image and command come from the requester, encrypted: only this computer ever sees them, so it is
 * the one that must check them. A name starting with "-" would be read as an option of the sandbox
 * (a way to mount this computer's disk or open the network), and a registry on a private address
 * would make this computer knock on devices of the owner's home network.
 */
export function isSafeImage(image: unknown): image is string {
  if (typeof image !== "string" || !IMAGE_NAME.test(image)) return false;
  const first = image.split("/")[0]!;
  const hasRegistry = image.includes("/") && (/[.:]/.test(first) || first === "localhost");
  if (!hasRegistry) return true;
  const host = first.replace(/:\d+$/, "").toLowerCase();
  return PUBLIC_HOST.test(host) && !/\.(local|internal|localhost|lan|home|intranet)$/.test(host);
}

/** Arguments that start one job in the sandbox: no network, read-only system, limited resources. */
export function sandboxArgs(sb: Sandbox, name: string, workdir: string, spec: SandboxSpec): string[] {
  if (!isSafeImage(spec.image)) throw new Error("bad_job: image name not allowed");
  if (sb.runtime === "apple") {
    return [
      "run", "--rm", "--name", name,
      "--network", "none",
      "--read-only",
      "--cpus", String(Math.max(1, Math.ceil(spec.cpus))),
      "--memory", `${spec.memoryMb}M`,
      "--user", "65534:65534",
      "--volume", `${workdir}:/work`,
      "--workdir", "/work",
      spec.image,
      ...spec.command,
    ];
  }
  return [
    "run", "--rm", "--name", name,
    ...(sb.runtime === "kata" ? ["--runtime", "kata-runtime"] : sb.runtime === "gvisor" ? ["--runtime", "runsc"] : []),
    "--network", "none",
    "--read-only",
    "--tmpfs", "/tmp:rw,size=256m",
    "--cpus", String(spec.cpus),
    "--memory", `${spec.memoryMb}m`,
    "--memory-swap", `${spec.memoryMb}m`,
    "--pids-limit", "256",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--user", "65534:65534",
    "-v", `${workdir}:/work:rw`,
    "-w", "/work",
    ...(spec.gpu !== "none" ? ["--gpus", "all"] : []),
    "--",
    spec.image,
    ...spec.command,
  ];
}

/**
 * Docker job without any folder of this computer: the job's files live in a Docker volume, copied
 * in and out with "docker cp". Docker Desktop never asks for file-sharing permission (Windows,
 * macOS) and nothing on the lender's disk is ever visible to the job.
 */
export function dockerCreateArgs(sb: Sandbox, name: string, volume: string, spec: SandboxSpec): string[] {
  const args = sandboxArgs(sb, name, "HOST", spec);
  const v = args.indexOf("-v");
  args.splice(v, 2, "-v", `${volume}:/work:rw`);
  // "run --rm" → "create": started later, after the files are copied in.
  args.splice(0, 2, "create");
  return args;
}

/** Docker's own job runner (Docker, Kata, gVisor) uses volumes; Apple Container keeps a folder. */
export const usesVolumes = (sb: Sandbox) => sb.cli === "docker";

/** A minimal tar archive (ustar) owned by the job's user (65534), for "docker cp -a -". */
export function tarArchive(entries: { path: string; data?: Buffer }[]): Buffer {
  const blocks: Buffer[] = [];
  const octal = (n: number, len: number) => n.toString(8).padStart(len - 1, "0") + "\0";
  for (const e of entries) {
    const isDir = e.data === undefined;
    const full = isDir && !e.path.endsWith("/") ? `${e.path}/` : e.path;
    // ustar: names up to 100 bytes, longer paths split at a "/" into prefix (≤155) + name (≤100).
    let name = full;
    let prefix = "";
    if (Buffer.byteLength(full) > 100) {
      const cut = [...full.matchAll(/\//g)].map((m) => m.index!).find((i) => i <= 155 && Buffer.byteLength(full.slice(i + 1)) <= 100);
      if (cut === undefined) throw new Error(`path too long: ${e.path}`);
      prefix = full.slice(0, cut);
      name = full.slice(cut + 1);
    }
    const h = Buffer.alloc(512);
    h.write(name, 0, 100);
    h.write(octal(isDir ? 0o777 : 0o666, 8), 100);
    h.write(octal(65534, 8), 108);
    h.write(octal(65534, 8), 116);
    h.write(octal(isDir ? 0 : e.data!.length, 12), 124);
    h.write(octal(Math.floor(Date.now() / 1000), 12), 136);
    h.write("        ", 148);
    h.write(isDir ? "5" : "0", 156);
    h.write("ustar\0", 257);
    h.write("00", 263);
    h.write("nobody", 265);
    h.write("nobody", 297);
    h.write(prefix, 345, 155);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(octal(sum, 7) + " ", 148);
    blocks.push(h);
    if (!isDir && e.data!.length) {
      blocks.push(e.data!);
      const pad = (512 - (e.data!.length % 512)) % 512;
      if (pad) blocks.push(Buffer.alloc(pad));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

export function killArgs(sb: Sandbox, name: string): string[] {
  return sb.runtime === "apple" ? ["kill", name] : ["kill", name];
}

async function ok(cmd: string, args: string[], timeout = 5000): Promise<string | null> {
  try {
    return (await exec(cmd, args, { timeout })).stdout;
  } catch {
    return null;
  }
}

/** Runtimes installed on this computer, strongest first. */
export async function availableRuntimes(): Promise<Sandbox[]> {
  const out: Sandbox[] = [];
  if (platform() === "darwin" && (await ok("container", ["system", "status"])) !== null) out.push({ runtime: "apple", isolation: "vm", cli: "container" });
  const info = await ok("docker", ["info", "--format", "{{json .Runtimes}}"]);
  if (info !== null) {
    if (/kata/.test(info)) out.push({ runtime: "kata", isolation: "vm", cli: "docker" });
    if (/runsc/.test(info)) out.push({ runtime: "gvisor", isolation: "container", cli: "docker" });
    out.push({ runtime: "docker", isolation: "container", cli: "docker" });
  }
  return out;
}

/**
 * Proves a runtime really isolates jobs: a probe job must fail to reach the internet
 * and fail to write outside its work folder. Flags that a runtime silently ignores
 * would make this probe fail, and the runtime is not used.
 */
export async function probeSandbox(sb: Sandbox, image = PROBE_IMAGE): Promise<{ ok: boolean; detail: string }> {
  const script = "(wget -q -T 4 -O- http://1.1.1.1 >/dev/null 2>&1 && echo NET_OPEN || echo NET_CLOSED); (touch /etc/bp 2>/dev/null && echo FS_OPEN || echo FS_CLOSED)";
  const args = sandboxArgs(sb, `bitpull-probe-${process.pid}-${Date.now()}`, process.platform === "win32" ? "C:\\\\Windows\\\\Temp" : "/tmp", {
    image,
    command: ["sh", "-c", script],
    cpus: 1,
    memoryMb: 64,
    gpu: "none",
  }).filter((a, i, all) => !(a === "-v" || a === "--volume" || all[i - 1] === "-v" || all[i - 1] === "--volume"));
  const pulled = await ensureImage(sb, image, 180_000);
  if (!pulled.ok) return { ok: false, detail: pulled.error };
  try {
    const { stdout } = await exec(sb.cli, args, { timeout: 120_000 });
    const closed = stdout.includes("NET_CLOSED") && stdout.includes("FS_CLOSED");
    return { ok: closed, detail: stdout.trim().replace(/\s+/g, " ") };
  } catch (err) {
    return { ok: false, detail: (err as Error).message.slice(0, 300) };
  }
}

export const DOCKER_LOGIN_BROKEN =
  "Docker cannot download images because its Docker Hub login is no longer valid. In Docker Desktop click your account (top right) → Sign out, then sign in again or stay signed out; on Linux run `docker logout`. Then press Check again.";

/** Docker's own words for "the saved registry login is broken", e.g. expired Docker Hub credentials. */
const AUTH_FAILURE = /failed to authorize|failed to fetch oauth token|unauthorized|denied: requested access|incorrect username or password/i;

/**
 * Makes sure an image is on this computer before a job uses it. Public images need no login; when a
 * saved registry login is broken (expired Docker Hub credentials are common), every pull fails with
 * "401 Unauthorized", so the pull is retried anonymously with an empty Docker configuration.
 */
export async function ensureImage(sb: Sandbox, image: string, timeoutMs = 600_000): Promise<{ ok: true } | { ok: false; error: string }> {
  if (sb.cli !== "docker") return { ok: true }; // other runtimes pull on run
  try {
    await exec("docker", ["image", "inspect", "--format", "{{.Id}}", image], { timeout: 20_000, windowsHide: true });
    return { ok: true };
  } catch {
    /* not present: pull it */
  }
  try {
    await pullWatchingDisk(["pull", "--quiet", image], timeoutMs);
    return await keepPulledImage(image);
  } catch (err) {
    const message = String((err as { stderr?: string }).stderr || (err as Error).message);
    if (!AUTH_FAILURE.test(message)) return { ok: false, error: `bad_job: cannot download image ${image}: ${message.trim().split("\n").pop()?.slice(0, 300)}` };
  }
  const empty = await mkdtemp(join(tmpdir(), "bitpull-docker-anon-"));
  try {
    await writeFile(join(empty, "config.json"), "{}");
    await pullWatchingDisk(["--config", empty, "pull", "--quiet", image], timeoutMs);
    return await keepPulledImage(image);
  } catch (err) {
    const message = String((err as { stderr?: string }).stderr || (err as Error).message);
    if (AUTH_FAILURE.test(message)) return { ok: false, error: DOCKER_LOGIN_BROKEN };
    return { ok: false, error: `bad_job: cannot download image ${image}: ${message.trim().split("\n").pop()?.slice(0, 300)}` };
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
}

/**
 * The one disk rule of lending, the same on every computer: no new jobs below this free space.
 * There are no fixed sizes, because a lender with a large disk can take large jobs.
 */
export const MIN_FREE_DISK_BYTES = 5 * 1024 ** 3;

/** Free space on the disk that holds temporary files; null when unknown. */
export async function freeDiskBytes(path = tmpdir()): Promise<number | null> {
  // Tests must not depend on how full the computer running them is.
  if (process.env.BITPULL_TEST_FREE_DISK) return Number(process.env.BITPULL_TEST_FREE_DISK);
  try {
    const s = await statfs(path);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/** Downloads an image, giving up if the download is about to fill the disk. */
async function pullWatchingDisk(args: string[], timeoutMs: number): Promise<void> {
  const stop = new AbortController();
  const timer = setInterval(() => {
    void freeDiskBytes().then((free) => {
      if (free !== null && free < MIN_FREE_DISK_BYTES / 2) stop.abort();
    });
  }, 5000);
  try {
    await exec("docker", args, { timeout: timeoutMs, windowsHide: true, signal: stop.signal });
  } catch (err) {
    throw stop.signal.aborted ? new Error("the disk of this computer is almost full") : err;
  } finally {
    clearInterval(timer);
  }
}

const pulledImagesFile = () => join(bitpullHome(), "pulled-images.json");

/** The images BitPull downloaded, oldest first. The owner's own images are never in this list. */
async function pulledImages(): Promise<string[]> {
  try {
    const list = JSON.parse(await readFile(pulledImagesFile(), "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((i): i is string => typeof i === "string") : [];
  } catch {
    return [];
  }
}

/** Downloaded images stay to be reused; when disk space runs low, all but this one and the probe go. */
export function imagesToForget(list: string[], image: string, lowDisk: boolean): { kept: string[]; removed: string[] } {
  const all = [...list.filter((i) => i !== image), image];
  const removed = lowDisk ? all.filter((i) => i !== image && i !== PROBE_IMAGE) : [];
  return { kept: all.filter((i) => !removed.includes(i)), removed };
}

/** A just-downloaded image: refused if it leaves too little disk; old downloads go when space runs low. */
async function keepPulledImage(image: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const remove = (name: string) => exec("docker", ["image", "rm", "--", name], { timeout: 60_000, windowsHide: true }).catch(() => undefined);
  const free = await freeDiskBytes();
  if (free !== null && free < MIN_FREE_DISK_BYTES) {
    await remove(image);
    return { ok: false, error: "bad_job: not enough free disk for this image" };
  }
  const { kept, removed } = imagesToForget(await pulledImages(), image, free !== null && free < 2 * MIN_FREE_DISK_BYTES);
  await writeFile(pulledImagesFile(), JSON.stringify(kept));
  for (const old of removed) await remove(old);
  return { ok: true };
}

/** True when Docker's saved login for Docker Hub is broken (pulls work only anonymously). */
export async function dockerLoginBroken(): Promise<boolean> {
  try {
    await exec("docker", ["pull", "--quiet", PROBE_IMAGE], { timeout: 120_000, windowsHide: true });
    return false;
  } catch (err) {
    return AUTH_FAILURE.test(String((err as { stderr?: string }).stderr || (err as Error).message));
  }
}

let cached: { at: number; preference: string; sandbox: Sandbox | null; tried: string[] } | null = null;

/**
 * The sandbox this computer uses: the user's choice, or the strongest runtime
 * that passes the isolation probe. Cached for a day when one works, a few minutes when none does.
 */
export async function selectSandbox(preference: "auto" | Runtime = "auto", probe = probeSandbox): Promise<{ sandbox: Sandbox | null; tried: string[] }> {
  // A working sandbox is re-checked once a day; a failed check is retried after a few minutes, so a
  // computer starts lending by itself once Docker is fixed or finished starting.
  const ttl = cached?.sandbox ? 86_400_000 : 5 * 60_000;
  if (cached && cached.preference === preference && Date.now() - cached.at < ttl) return cached;
  const candidates = (await availableRuntimes()).filter((r) => preference === "auto" || r.runtime === preference);
  const tried: string[] = [];
  let chosen: Sandbox | null = null;
  for (const c of candidates) {
    const r = await probe(c);
    tried.push(`${c.runtime}: ${r.ok ? "isolated" : `rejected (${r.detail})`}`);
    if (r.ok) {
      chosen = c;
      break;
    }
  }
  cached = { at: Date.now(), preference, sandbox: chosen, tried };
  return cached;
}

/** Result of the last sandbox selection, if one ran in this process. */
export const lastSandboxCheck = () => cached;

export function resetSandboxCache() {
  cached = null;
}
