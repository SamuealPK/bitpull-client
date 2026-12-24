import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { chmod, mkdtemp, readFile, rename, rm, statfs, writeFile } from "node:fs/promises";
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
export type Runtime = "apple" | "kata" | "gvisor" | "docker" | "podman";

/**
 * The container command: Docker, or Podman where Docker is not installed (gap analysis, 2026-12-11). Docker Desktop is
 * free only below 250 employees and $10M revenue; Podman (Apache 2.0) is free for everyone and takes the same commands,
 * so offices can lend without a Docker licence. Chosen once by availableRuntimes().
 */
let containerExe = "docker";
export const dockerExe = () => containerExe;
export type Isolation = "vm" | "container";

export interface Sandbox {
  runtime: Runtime;
  /** "vm" when each job gets its own virtual machine. */
  isolation: Isolation;
  /** Program to run. */
  cli: string;
  /**
   * Docker on Linux, neither rootless nor inside a virtual machine (Docker Desktop): jobs share this computer's
   * kernel, and the docker group is worth root. Then only the owner's own jobs run (2026-12-07).
   */
  sharedKernel?: boolean;
}

/**
 * Whether other people's container jobs may run in this sandbox: always on macOS and Windows (Docker runs inside a
 * virtual machine there), and on Linux with gVisor, Kata, rootless Docker or Docker Desktop's virtual machine.
 */
export const communitySafe = (sb: Sandbox | null): boolean => !!sb && !sb.sharedKernel;

export interface SandboxSpec {
  image: string;
  command: string[];
  cpus: number;
  memoryMb: number;
  gpu: string;
  /** Run the image made for this system (emulated when it is not this computer's own, 2026-12-08). */
  platform?: string;
  /** Replaces the image's own entrypoint ("" removes it), e.g. images whose /init needs root (2026-12-08). */
  entrypoint?: string;
  /** A Docker volume with the job's base model, seen read-only at /weights (training, 2026-12-12; jobweights.ts). */
  weightsVolume?: string;
}

/** The image system this computer runs natively. */
export const nativePlatform = (arch = process.arch) => (arch === "arm64" ? "linux/arm64" : "linux/amd64");
const PLATFORM = /^linux\/(amd64|arm64)$/;
/** An entrypoint the job may set: a path or a program name, never an option of the sandbox. */
export const safeEntrypoint = (e: unknown): e is string => typeof e === "string" && (e === "" || (/^[A-Za-z0-9_./+-]{1,200}$/.test(e) && !e.startsWith("-")));

/** The options that choose the image's system and entrypoint, before the image's name. */
function imageOptions(spec: SandboxSpec): string[] {
  const out: string[] = [];
  if (spec.platform && PLATFORM.test(spec.platform)) out.push("--platform", spec.platform);
  if (spec.entrypoint !== undefined) {
    if (!safeEntrypoint(spec.entrypoint)) throw new Error("bad_job: entrypoint not allowed");
    out.push(`--entrypoint=${spec.entrypoint}`);
  }
  return out;
}

export const PROBE_IMAGE = "busybox:1.36";

/** BitPull's Blender image (Dockerfile.blender): the only one a render job uses, on lending computers. */
export const BLENDER_IMAGE_REPO = "ghcr.io/samuealpk/bitpull-blender";
let gpuCheck: { at: number; key: string; ok: boolean } | null = null;
/**
 * Whether the graphics card really reaches a job's container (2026-12-06): Docker needs NVIDIA's container toolkit
 * (Linux) or Docker Desktop with WSL2 (Windows); Apple's containers and Kata never see the card. A computer that only
 * declares a card would otherwise take GPU jobs and fail them. Checked with a tiny container that looks for the
 * card's device (/dev/nvidiactl on Linux, /dev/dxg under WSL2 on Windows), at most once an hour.
 */
/** The first NVIDIA Container Toolkit that fixes CVE-2025-23266 (a three-line image escapes the container). */
export const MIN_NVIDIA_TOOLKIT = "1.17.8";
const newer = (a: string, b: string) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return true;
};
/** Whether a version is at least the given one (x.y.z). */
export const atLeast = (version: string, min: string) => newer(version, min);
/**
 * The NVIDIA Container Toolkit installed on Linux (nvidia-ctk or nvidia-container-cli), or null when not found.
 * Windows and macOS: Docker Desktop brings its own, so null too.
 */
export async function nvidiaToolkitVersion(run: (cmd: string, args: string[]) => Promise<{ stdout: string }> = (cmd, args) => promisify(execFile)(cmd, args, { timeout: 10_000 })): Promise<string | null> {
  if (process.platform !== "linux") return null;
  for (const [cmd, args] of [["nvidia-ctk", ["--version"]], ["nvidia-container-cli", ["--version"]]] as const) {
    const out = await run(cmd, [...args]).then((r) => r.stdout, () => "");
    const m = /(\d+\.\d+\.\d+)/.exec(out);
    if (m) return m[1]!;
  }
  return null;
}
/** Set when the last GPU check refused the card because the toolkit is too old (shown by the doctor and the panel). */
export let gpuToolkitTooOld: string | null = null;

/**
 * AMD graphics cards on Linux (gap analysis, 2026-12-11): ROCm gives containers the card through /dev/kfd and
 * /dev/dri, with the groups that own them, instead of --gpus. Renders then use BitPull's Blender image with the HIP
 * runtime (tag "-rocm"). Windows and macOS cannot pass an AMD card to a Linux container.
 */
export const amdGpu = (os = platform(), has = existsSync) => os === "linux" && has("/dev/kfd") && !has("/dev/nvidiactl");
export function gpuDeviceArgs(amd = amdGpu()): string[] {
  if (!amd) return ["--gpus", "all"];
  const gids = new Set<number>();
  for (const d of ["/dev/kfd", "/dev/dri/renderD128"]) {
    try {
      gids.add(statSync(d).gid);
    } catch {
      /* not there */
    }
  }
  return ["--device", "/dev/kfd", "--device", "/dev/dri", ...[...gids].flatMap((g) => ["--group-add", String(g)])];
}
/** BitPull's Blender image with AMD's HIP runtime, for AMD cards. */
export const rocmImage = (image: string) => (image.startsWith(`${BLENDER_IMAGE_REPO}:`) && !image.endsWith("-rocm") && !image.includes("@") ? `${image}-rocm` : image);

export async function containerGpuWorks(sb: Sandbox | null, gpu: string, run: (args: string[]) => Promise<unknown> = (args) => promisify(execFile)(dockerExe(), args, { timeout: 120_000, windowsHide: true })): Promise<boolean> {
  if (!sb || gpu === "none") return false;
  if (sb.cli !== "docker" || sb.runtime === "kata") return false;
  const key = `${sb.runtime}:${gpu}`;
  if (gpuCheck && gpuCheck.key === key && Date.now() - gpuCheck.at < (gpuCheck.ok ? 3600_000 : 600_000)) return gpuCheck.ok;
  // Gap analysis, 2026-12-11: with a toolkit older than 1.17.8 a job's image could take over this computer, so the
  // card is not offered to jobs until it is updated. No other cost: one version check an hour.
  const toolkit = await nvidiaToolkitVersion();
  gpuToolkitTooOld = toolkit && !atLeast(toolkit, MIN_NVIDIA_TOOLKIT) ? toolkit : null;
  if (gpuToolkitTooOld) {
    gpuCheck = { at: Date.now(), key, ok: false };
    return false;
  }
  const amd = amdGpu();
  const ok = await run(["run", "--rm", ...(sb.runtime === "gvisor" ? ["--runtime", "runsc"] : []), "--network", "none", ...gpuDeviceArgs(amd), PROBE_IMAGE, "sh", "-c", amd ? "test -e /dev/kfd" : "test -e /dev/nvidiactl || test -e /dev/dxg"]).then(
    () => true,
    () => false,
  );
  gpuCheck = { at: Date.now(), key, ok };
  return ok;
}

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
      ...imageOptions(spec),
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
    ...(spec.weightsVolume && /^bitpull-weights-[0-9a-f]{20}$/.test(spec.weightsVolume) ? ["-v", `${spec.weightsVolume}:/weights:ro`] : []),
    "-w", "/work",
    ...(spec.gpu !== "none" ? gpuDeviceArgs() : []),
    ...imageOptions(spec),
    "--",
    spec.gpu !== "none" && amdGpu() ? rocmImage(spec.image) : spec.image,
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

/** On Linux: whether plain Docker runs jobs on this computer's own kernel with root's power (not rootless, no VM). */
export async function linuxSharedKernel(os = platform(), read = (args: string[]) => ok(dockerExe(), args)): Promise<{ sharedKernel?: true }> {
  if (os !== "linux") return {};
  const info = (await read(["info", "--format", "{{json .SecurityOptions}} {{.OperatingSystem}}"])) ?? "";
  if (/rootless/i.test(info) || /Docker Desktop/i.test(info)) return {};
  return { sharedKernel: true };
}

/** Runtimes installed on this computer, strongest first. */
export async function availableRuntimes(): Promise<Sandbox[]> {
  const out: Sandbox[] = [];
  if (platform() === "darwin" && (await ok("container", ["system", "status"])) !== null) out.push({ runtime: "apple", isolation: "vm", cli: "container" });
  const info = await ok("docker", ["info", "--format", "{{json .Runtimes}}"]);
  if (info !== null) {
    containerExe = "docker";
    if (/kata/.test(info)) out.push({ runtime: "kata", isolation: "vm", cli: "docker" });
    if (/runsc/.test(info)) out.push({ runtime: "gvisor", isolation: "container", cli: "docker" });
    out.push({ runtime: "docker", isolation: "container", cli: "docker", ...(await linuxSharedKernel()) });
    return out;
  }
  // No Docker: Podman, with the same commands. Rootless Podman (its default) keeps jobs off the computer's kernel
  // privileges like rootless Docker; on Windows and macOS it runs in its own virtual machine.
  const rootless = await ok("podman", ["info", "--format", "{{.Host.Security.Rootless}}"]);
  if (rootless !== null) {
    containerExe = "podman";
    out.push({ runtime: "podman", isolation: "container", cli: "docker", ...(platform() === "linux" && !/true/.test(rootless) ? { sharedKernel: true as const } : {}) });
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
  const pulled = await ensureImage(sb, image, 180_000, { own: true });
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

/** Where an image comes from: "docker.io" when the name has no registry. */
export function imageRegistry(image: string): string {
  const first = image.split("/")[0]!;
  const hasRegistry = image.includes("/") && (/[.:]/.test(first) || first === "localhost");
  return hasRegistry ? first.toLowerCase() : "docker.io";
}

const DOCKER_HUB = new Set(["docker.io", "index.docker.io", "registry-1.docker.io", "https://index.docker.io/v1/"]);

/** What a job may run: the image's name (Apple Container) or the exact image BitPull downloaded (Docker). */
export type EnsuredImage = { ok: true; ref: string } | { ok: false; error: string };

/**
 * Makes sure an image is on this computer before a job uses it, and says which image to run.
 *
 * Another person's job may only use a public image that BitPull itself downloaded without any login:
 * never an image that is only on this computer (the owner's own builds) nor one that needs the
 * owner's registry login (a private image), or the job could copy its content out. Docker downloads
 * with an empty configuration, and the job runs by image id, so a same-named local image cannot take
 * its place. The owner's own jobs (`own`) and BitPull's probe image may use what is already here,
 * and fall back to an anonymous download when the saved login is broken.
 */
export async function ensureImage(sb: Sandbox, image: string, timeoutMs = 600_000, opts: { own?: boolean; platform?: string } = {}): Promise<EnsuredImage> {
  const plat = opts.platform && PLATFORM.test(opts.platform) ? ["--platform", opts.platform] : [];
  if (sb.cli !== "docker") return ensureAppleImage(sb, image, timeoutMs, !!opts.own, plat);
  if (!opts.own) return ensurePublicDockerImage(image, timeoutMs, plat);
  if (await dockerImageId(image)) return { ok: true, ref: image };
  try {
    await pullWatchingDisk(["pull", "--quiet", ...plat, image], timeoutMs);
    const kept = await keepPulledImage(image, false);
    return kept.ok ? { ok: true, ref: image } : kept;
  } catch (err) {
    const message = String((err as { stderr?: string }).stderr || (err as Error).message);
    if (!AUTH_FAILURE.test(message)) return { ok: false, error: `bad_job: cannot download image ${image}: ${message.trim().split("\n").pop()?.slice(0, 300)}` };
  }
  const pulled = await anonymousPull(image, timeoutMs, plat);
  if (!pulled.ok) return AUTH_FAILURE.test(pulled.error) ? { ok: false, error: DOCKER_LOGIN_BROKEN } : pulled;
  return { ok: true, ref: image };
}

/** The system a local image is made for, like linux/amd64; null when unknown. */
async function dockerImagePlatform(ref: string): Promise<string | null> {
  try {
    const { stdout } = await exec(dockerExe(), ["image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", "--", ref], { timeout: 20_000, windowsHide: true });
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/**
 * The image systems this computer's sandbox runs: its own, and the other one when it runs it emulated (Rosetta in
 * Docker Desktop or Apple Container on a Mac, QEMU elsewhere). Checked once a day with a tiny image (2026-12-08).
 */
let platformCheck: { at: number; key: string; platforms: string[] } | null = null;
export async function sandboxPlatforms(sb: Sandbox | null, run: (args: string[]) => Promise<string> = async (args) => (await exec(sb!.cli, args, { timeout: 180_000, windowsHide: true })).stdout): Promise<string[]> {
  if (!sb) return [];
  const own = nativePlatform();
  const other = own === "linux/amd64" ? "linux/arm64" : "linux/amd64";
  const key = `${sb.runtime}:${own}`;
  if (platformCheck && platformCheck.key === key && Date.now() - platformCheck.at < 86_400_000) return platformCheck.platforms;
  const want = other === "linux/amd64" ? "x86_64" : "aarch64";
  const out = await run(["run", "--rm", "--network", "none", "--platform", other, PROBE_IMAGE, "uname", "-m"]).catch(() => "");
  const platforms = out.includes(want) ? [own, other] : [own];
  platformCheck = { at: Date.now(), key, platforms };
  return platforms;
}

/**
 * Memory the Docker engine really has, in MB (Docker Desktop runs in a virtual machine of its own size: on a Windows
 * PC it was 2 GB while BitPull offered 6, and every render was killed, 2026-12-08). Null when it cannot say.
 */
let dockerMemoryCache: { at: number; mb: number | null } | null = null;
export async function dockerMemoryMb(read?: () => Promise<string | null>): Promise<number | null> {
  // Asked on every heartbeat: Docker's answer is kept two minutes (it changes only when Docker restarts).
  if (!read && dockerMemoryCache && Date.now() - dockerMemoryCache.at < 120_000) return dockerMemoryCache.mb;
  const bytes = Number(String((await (read ?? (() => ok(dockerExe(), ["info", "--format", "{{.MemTotal}}"], 15_000)))()) ?? "").trim());
  const mb = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes / 1024 / 1024) : null;
  if (!read) dockerMemoryCache = { at: Date.now(), mb };
  return mb;
}

/** Processors the Docker engine really has (its virtual machine can have fewer than the computer). Null when it cannot say. */
export async function dockerCpus(): Promise<number | null> {
  const n = Number(String((await ok(dockerExe(), ["info", "--format", "{{.NCPU}}"], 15_000)) ?? "").trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Whether the kernel stopped a job's container because it used all its memory. */
export async function dockerOomKilled(name: string): Promise<boolean> {
  const out = await ok(dockerExe(), ["inspect", "--format", "{{.State.OOMKilled}}", name], 20_000);
  return String(out ?? "").trim() === "true";
}

async function dockerImageId(image: string): Promise<string | null> {
  try {
    const { stdout } = await exec(dockerExe(), ["image", "inspect", "--format", "{{.Id}}", "--", image], { timeout: 20_000, windowsHide: true });
    const id = stdout.trim();
    return /^sha256:[0-9a-f]{64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Downloads with an empty Docker configuration: no saved login, no credential helper. */
async function anonymousPull(image: string, timeoutMs: number, plat: string[] = []): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const empty = await mkdtemp(join(tmpdir(), "bitpull-docker-anon-"));
  try {
    await writeFile(join(empty, "config.json"), "{}");
    await pullWatchingDisk(["--config", empty, "pull", "--quiet", ...plat, image], timeoutMs);
  } catch (err) {
    const message = String((err as { stderr?: string }).stderr || (err as Error).message);
    return { ok: false, error: `bad_job: cannot download public image ${image}: ${message.trim().split("\n").pop()?.slice(0, 300)}` };
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
  const kept = await keepPulledImage(image);
  if (!kept.ok) return kept;
  const id = (await pulledImages()).find((p) => p.image === image)?.id;
  return id ? { ok: true, id } : { ok: false, error: `sandbox_error: image ${image} not found after download` };
}

/** Another person's job on Docker: only a public image BitPull downloaded anonymously, run by its id. */
async function ensurePublicDockerImage(image: string, timeoutMs: number, plat: string[] = []): Promise<EnsuredImage> {
  const known = (await pulledImages()).find((p) => p.image === image && p.id);
  // An image kept for another system (amd64 on a Mac) is downloaded again for the one asked.
  if (known && (await dockerImageId(image)) === known.id && (!plat.length || (await dockerImagePlatform(known.id)) === plat[1])) return { ok: true, ref: known.id };
  const pulled = await anonymousPull(image, timeoutMs, plat);
  return pulled.ok ? { ok: true, ref: pulled.id } : pulled;
}

/**
 * Apple Container has no anonymous download: it always uses the logins saved with
 * `container registry login`. Another person's image is accepted only from a registry this computer
 * has no login for, and is downloaded again first, so a same-named image of the owner is replaced by
 * the public one instead of being used.
 */
async function ensureAppleImage(sb: Sandbox, image: string, timeoutMs: number, own: boolean, plat: string[] = []): Promise<EnsuredImage> {
  if (own || image === PROBE_IMAGE) return { ok: true, ref: image }; // pulled on run
  let logins: string[];
  try {
    logins = (await exec(sb.cli, ["registry", "list", "-q"], { timeout: 20_000 })).stdout.split("\n").map((l) => l.trim().toLowerCase()).filter(Boolean);
  } catch {
    return { ok: false, error: "sandbox_error: cannot read the registry logins of Apple Container" };
  }
  const registry = imageRegistry(image);
  const loggedIn = logins.some((l) => l === registry || (DOCKER_HUB.has(registry) && DOCKER_HUB.has(l)));
  if (loggedIn) return { ok: false, error: `sandbox_error: this computer is logged in to ${registry}, so images from it are not used for other people's jobs` };
  try {
    await exec(sb.cli, ["image", "pull", "--progress", "none", ...plat, image], { timeout: timeoutMs });
  } catch (err) {
    const message = String((err as { stderr?: string }).stderr || (err as Error).message);
    return { ok: false, error: `bad_job: cannot download public image ${image}: ${message.trim().split("\n").pop()?.slice(0, 300)}` };
  }
  return { ok: true, ref: image };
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
    await exec(dockerExe(), args, { timeout: timeoutMs, windowsHide: true, signal: stop.signal });
  } catch (err) {
    throw stop.signal.aborted ? new Error("the disk of this computer is almost full") : err;
  } finally {
    clearInterval(timer);
  }
}

const pulledImagesFile = () => join(bitpullHome(), "pulled-images.json");

/**
 * The images BitPull downloaded, oldest first, with the id each had right after the download. Only
 * an entry with an id was downloaded anonymously (older entries and the owner's images have none).
 */
async function pulledImages(): Promise<{ image: string; id: string }[]> {
  try {
    const list = JSON.parse(await readFile(pulledImagesFile(), "utf8")) as unknown;
    if (!Array.isArray(list)) return [];
    return list.flatMap((i: unknown) => {
      if (typeof i === "string") return [{ image: i, id: "" }];
      const e = i as { image?: unknown; id?: unknown };
      return e && typeof e.image === "string" ? [{ image: e.image, id: typeof e.id === "string" ? e.id : "" }] : [];
    });
  } catch {
    return [];
  }
}

/** Written to a temporary file and renamed, readable only by this user. */
async function savePulledImages(list: { image: string; id: string }[]): Promise<void> {
  const file = pulledImagesFile();
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, JSON.stringify(list), { mode: 0o600 });
  await chmod(tmp, 0o600).catch(() => undefined);
  await rename(tmp, file);
}

/** Downloaded images stay to be reused; when disk space runs low, all but this one and the probe go. */
export function imagesToForget(list: string[], image: string, lowDisk: boolean): { kept: string[]; removed: string[] } {
  const all = [...list.filter((i) => i !== image), image];
  const removed = lowDisk ? all.filter((i) => i !== image && i !== PROBE_IMAGE) : [];
  return { kept: all.filter((i) => !removed.includes(i)), removed };
}

/**
 * A just-downloaded image: refused if it leaves too little disk; old downloads go when space runs low.
 * Its id is recorded only after an anonymous download (`anonymous`), the only kind other people's jobs may use.
 */
async function keepPulledImage(image: string, anonymous = true): Promise<{ ok: true } | { ok: false; error: string }> {
  const remove = (name: string) => exec(dockerExe(), ["image", "rm", "--", name], { timeout: 60_000, windowsHide: true }).catch(() => undefined);
  const free = await freeDiskBytes();
  if (free !== null && free < MIN_FREE_DISK_BYTES) {
    await remove(image);
    return { ok: false, error: "bad_job: not enough free disk for this image" };
  }
  const before = await pulledImages();
  const { kept, removed } = imagesToForget(before.map((p) => p.image), image, free !== null && free < 2 * MIN_FREE_DISK_BYTES);
  const id = anonymous ? ((await dockerImageId(image)) ?? "") : "";
  await savePulledImages(kept.map((name) => (name === image ? { image, id } : before.find((p) => p.image === name) ?? { image: name, id: "" })));
  for (const old of removed) await remove(old);
  return { ok: true };
}

/** True when Docker's saved login for Docker Hub is broken (pulls work only anonymously). */
export async function dockerLoginBroken(): Promise<boolean> {
  try {
    await exec(dockerExe(), ["pull", "--quiet", PROBE_IMAGE], { timeout: 120_000, windowsHide: true });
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
