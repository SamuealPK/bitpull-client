import { downloadFile, placeIn, uploadFile, type JobFileRef } from "./jobfiles.js";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { arch, cpus, platform, tmpdir, totalmem } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { decryptJson, encryptJson, GPU_CLASSES_VERSION, gpuCovers, gpuRank, isShareable, normalizeRepoPath, openJobKey, resultCommitment } from "@bitpull/core";
import { fastEnough } from "./modelspeed.js";
import { aiLimitReached, recordAiUsage, runAiTask, type AiJob } from "./aitasks.js";
import type { Capacity, ClaimedJob } from "./client.js";
import { bitpullHome, type LendingRules } from "./config.js";
import { officeNow, officeRules, officeSandbox } from "./office.js";
import { preventSleep } from "./awake.js";
import { lemonade } from "./lemonade.js";
import { LENDABLE_MEMORY_SHARE } from "./hardware.js";
import { downloadWeights, ensureWeightsVolume, weightsFrom } from "./jobweights.js";
import { dockerCpus, amdGpu, BLENDER_IMAGE_REPO, communitySafe, rocmImage, dockerExe, containerGpuWorks, dockerCreateArgs, dockerMemoryMb, dockerOomKilled, ensureImage, freeDiskBytes, isSafeImage, MIN_FREE_DISK_BYTES, killArgs, nativePlatform, PROBE_IMAGE, safeEntrypoint, sandboxArgs, sandboxPlatforms, selectSandbox, tarArchive, usesVolumes, type Sandbox } from "./sandbox.js";
import { eeveeWorks, installedBlender } from "./blenderlocal.js";
import { RENDER_SCRIPT } from "./renderscript.js";
import { memoryPressure, otherBlenders, ownBlenderPids, smallComputer, swapUsedMb } from "./memguard.js";
import { ownRenderRunning } from "./render.js";
import type { AgentContext } from "./tools.js";

const exec = promisify(execFile);
const MAX_STREAM_BYTES = 1_000_000;
const MAX_OUTPUT_BYTES = 5_000_000;
const DISK_CHECK_MS = 10_000;
/** How long a node waits for the requester to hand over the job key. */
export const KEY_WAIT_MS = 120_000;

/** Kilobytes used in a folder of a job's Docker volume, measured by a helper with no network. */
async function volumeKb(volume: string, folder: string): Promise<number | null> {
  try {
    const { stdout } = await exec(dockerExe(), ["run", "--rm", "--network", "none", "--cap-drop", "ALL", "-v", `${volume}:/work:ro`, PROBE_IMAGE, "du", "-sk", folder], { timeout: 30_000, windowsHide: true });
    return Number.parseInt(stdout, 10) || 0;
  } catch {
    return null;
  }
}

/** Stops a running job when the disk is about to fill up. A job may use as much as the disk can spare. */
export function diskWatchdog(stop: () => void, everyMs = DISK_CHECK_MS, free = freeDiskBytes) {
  const state = { exceeded: false };
  let busy = false;
  const timer = setInterval(async () => {
    if (busy || state.exceeded) return;
    busy = true;
    const left = await free();
    busy = false;
    if (left !== null && left < MIN_FREE_DISK_BYTES / 2) {
      state.exceeded = true;
      stop();
    }
  }, everyMs);
  return { state, end: () => clearInterval(timer) };
}

// ---- lending rules -------------------------------------------------------------

/** Seconds since the last keyboard or mouse input (macOS); null when unknown. */
/** Windows: milliseconds since the last key or mouse input (GetLastInputInfo), through PowerShell. */
const WIN_IDLE = `Add-Type 'using System;using System.Runtime.InteropServices;public class BpIdle{[StructLayout(LayoutKind.Sequential)]public struct L{public uint s;public uint t;}[DllImport("user32.dll")]static extern bool GetLastInputInfo(ref L l);public static uint Ms(){L l=new L();l.s=(uint)Marshal.SizeOf(l);if(!GetLastInputInfo(ref l))return 0xFFFFFFFF;return (uint)Environment.TickCount-l.t;}}';[BpIdle]::Ms()`;

/** Asking Windows and Linux takes up to a second: one reading serves the checks of the next 20 seconds. */
let idleCache: { at: number; seconds: number | null } | null = null;

/** Seconds since the person last used keyboard or mouse; null when this computer cannot say. */
export async function idleSeconds(os = platform(), run: typeof exec = exec): Promise<number | null> {
  if (os === "darwin") {
    try {
      const { stdout } = await run("ioreg", ["-c", "IOHIDSystem"]);
      const m = /"HIDIdleTime" = (\d+)/.exec(stdout);
      return m ? Number(m[1]) / 1e9 : null;
    } catch {
      return null;
    }
  }
  const cache = run === exec;
  if (cache && idleCache && Date.now() - idleCache.at < 20_000) return idleCache.seconds === null ? null : idleCache.seconds + (Date.now() - idleCache.at) / 1000;
  const seconds = os === "win32" ? await windowsIdle(run) : os === "linux" ? await linuxIdle(run) : null;
  if (cache) idleCache = { at: Date.now(), seconds };
  return seconds;
}

async function windowsIdle(run: typeof exec): Promise<number | null> {
  try {
    const { stdout } = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", WIN_IDLE], { timeout: 15_000, windowsHide: true });
    const ms = Number(String(stdout).trim());
    return Number.isFinite(ms) && ms < 0xffffffff ? ms / 1000 : null;
  } catch {
    return null;
  }
}

/** Linux: GNOME (also on Wayland), KDE and other desktops through their idle services, or xprintidle on X11. */
async function linuxIdle(run: typeof exec): Promise<number | null> {
  const tries: [string, string[], (out: string) => number | null][] = [
    ["gdbus", ["call", "--session", "--dest", "org.gnome.Mutter.IdleMonitor", "--object-path", "/org/gnome/Mutter/IdleMonitor/Core", "--method", "org.gnome.Mutter.IdleMonitor.GetIdletime"], (o) => ((m) => (m ? Number(m[1]) / 1000 : null))(/ (\d+),?\)/.exec(o))],
    ["gdbus", ["call", "--session", "--dest", "org.freedesktop.ScreenSaver", "--object-path", "/org/freedesktop/ScreenSaver", "--method", "org.freedesktop.ScreenSaver.GetSessionIdleTime"], (o) => ((m) => (m ? Number(m[1]) / 1000 : null))(/ (\d+),?\)/.exec(o))],
    ["xprintidle", [], (o) => ((n) => (Number.isFinite(n) && String(o).trim() !== "" ? n / 1000 : null))(Number(String(o).trim()))],
  ];
  for (const [cmd, args, read] of tries) {
    try {
      const { stdout } = await run(cmd, args, { timeout: 5_000 });
      const v = read(String(stdout));
      if (v !== null) return v;
    } catch {
      /* not this desktop */
    }
  }
  return null;
}

let acCache: { at: number; value: boolean | null } | null = null;

/** True on mains power; null when unknown (desktops without a battery, Linux without a power supply entry). */
export async function onAcPower(os = platform(), run: typeof exec = exec): Promise<boolean | null> {
  try {
    if (os === "darwin") return String((await run("pmset", ["-g", "batt"])).stdout).includes("AC Power");
    if (os === "linux") {
      const dir = "/sys/class/power_supply";
      for (const e of await readdir(dir)) {
        if (/^(AC|ADP)/.test(e)) return (await readFile(join(dir, e, "online"), "utf8")).trim() === "1";
      }
    }
    if (os === "win32") {
      if (run === exec && acCache && Date.now() - acCache.at < 20_000) return acCache.value;
      const ac = { at: Date.now(), value: null as boolean | null };
      if (run === exec) acCache = ac;
      const { stdout } = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus"], { timeout: 15_000, windowsHide: true });
      const v = String(stdout).trim();
      ac.value = v === "Online" ? true : v === "Offline" ? false : null;
      return ac.value;
    }
  } catch {
    /* unknown */
  }
  return null;
}

/** Which lending rules this computer can check: shown next to them, so no one relies on a rule that cannot work here. */
export async function ruleSupport(): Promise<{ idle: boolean; ac: boolean }> {
  const [idle, ac] = await Promise.all([idleSeconds(), onAcPower()]);
  return { idle: idle !== null, ac: ac !== null };
}

export function withinHours(hours: [number, number] | null, now: Date): boolean {
  if (!hours) return true;
  const [from, to] = hours;
  const h = now.getHours();
  return from <= to ? h >= from && h < to : h >= from || h < to;
}

/** After a job had to be stopped for memory, other people's jobs wait this long (the owner's own still come). */
const MEMORY_REST_MS = 10 * 60_000;
let communityRestUntil = 0;
/** Other people's jobs wait a while: the computer just ran short of memory. */
export const restFromCommunity = (ms = MEMORY_REST_MS) => void (communityRestUntil = Date.now() + ms);

/**
 * Whether the computer works right now: `ok` for other people's jobs (the person's lending rules), `own` for the
 * person's own jobs (second video test, 2026-12-09: pause, hours, battery and "in use" are for others only; the
 * owner's own renders always come, unless the computer itself cannot take them: disk or memory nearly full, another
 * Blender already running on a computer with 16 GB or less).
 */
let tempCache: { at: number; temps: import("./quiet.js").Temps } | null = null;
export async function lendingAllowed(rules: LendingRules, now = new Date()): Promise<{ ok: boolean; reason?: string; own: boolean }> {
  // A machine BitPull rents for someone (BitPull in the browser, cloud agents) never lends to others.
  if (process.env.BITPULL_CLOUD_AGENT) return { ok: false, reason: "lending_off", own: false };
  const free = await freeDiskBytes();
  if (free !== null && free < MIN_FREE_DISK_BYTES) return { ok: false, reason: "low_disk", own: false };
  // The tests never depend on the memory or the programs of the computer running them.
  const real = !process.env.VITEST;
  const pressure = real ? await memoryPressure() : "ok";
  if (pressure === "critical") return { ok: false, reason: "memory_pressure", own: false };
  if (real && totalmem() <= 16.5 * 1024 ** 3 && (await otherBlenders(ownBlenderPids)).length) return { ok: false, reason: "blender_running", own: false };
  // Lending switched off altogether: the computer works for nobody, not even its owner (the person turned it off).
  if (!rules.enabled) return { ok: false, reason: "lending_off", own: false };
  if (rules.paused) return { ok: false, reason: "paused", own: true };
  if (pressure === "warn" || Date.now() < communityRestUntil) return { ok: false, reason: "memory_pressure", own: true };
  if (real && (await ownRenderRunning())) return { ok: false, reason: "own_render", own: true };
  if (!withinHours(rules.hours, now)) return { ok: false, reason: "outside_hours", own: true };
  if (rules.onlyOnAc && (await onAcPower()) === false) return { ok: false, reason: "on_battery", own: true };
  if (real && rules.quiet?.on) {
    const { readTemps, tooWarm } = await import("./quiet.js");
    if (!tempCache || Date.now() - tempCache.at > 30_000) tempCache = { at: Date.now(), temps: await readTemps() };
    const warm = tooWarm(tempCache.temps, rules.quiet);
    if (warm) return { ok: false, reason: warm, own: true };
  }
  if (rules.idleMinutes > 0) {
    const idle = await idleSeconds();
    if (idle !== null && idle < rules.idleMinutes * 60) return { ok: false, reason: "computer_in_use", own: true };
  }
  return { ok: true, own: true };
}

// ---- capacity ------------------------------------------------------------------

export async function ollamaModels(ollamaUrl: string): Promise<string[]> {
  try {
    const res = await fetch(new URL("/api/tags", ollamaUrl), { signal: AbortSignal.timeout(3000) });
    const data = (await res.json()) as { models?: { name: string }[] };
    return (data.models ?? []).map((m) => m.name);
  } catch {
    return [];
  }
}

/** Memory left to Docker's own virtual machine, beside the job. */
const DOCKER_MEMORY_MARGIN_MB = 384;

export async function detectCapacity(rules: LendingRules, ollamaUrl: string, sandbox: Sandbox | null, anySpeed = false): Promise<Capacity> {
  // What jobs can really get: never more than Docker's virtual machine has (2026-12-08: 2 GB on a Windows PC while
  // BitPull offered 6, and every render was killed while saving its image).
  const dockerMb = rules.containers && sandbox?.cli === "docker" ? await dockerMemoryMb() : null;
  const blender = await installedBlender().catch(() => null);
  // Models are offered only while the lender's daily/weekly/monthly AI limits are not reached,
  // and only if their licence allows serving them to others.
  const serving = rules.serveModels && !(await aiLimitReached(rules.aiLimits));
  // CLM (decisions, 2026-12-12) is lent like any open model once it is on this computer.
  const clm = await import("./clm.js").then((c) => (c.clmInstalled() ? [c.CLM_MODEL] : [])).catch(() => [] as string[]);
  const here = [...(await ollamaModels(ollamaUrl)), ...(await lemonade.models()), ...clm].filter(isShareable);
  // Models of the Models tab are lent only when their owner chose it (and their licence allows it), 2026-12-12; the
  // others only when they write fast enough for who waits (2026-12-22). What is not lent stays usable by its owner.
  const hidden = serving ? await import("./modellab.js").then(({ notLent }) => notLent()).catch(() => new Set<string>()) : new Set<string>();
  const allowed = serving ? here.filter((m) => !hidden.has(m) && (!rules.models.length || rules.models.includes(m))) : [];
  // A company's computer answers its own people only: how fast is their choice.
  const lent = anySpeed ? allowed : await fastEnough(allowed, ollamaUrl);
  const free = await freeDiskBytes();
  const room = free === null ? 0 : Math.max(0, Math.floor((free - MIN_FREE_DISK_BYTES) / 1024 / 1024));
  const limits = { rules: rules.maxMemoryMb, share: Math.floor((totalmem() / 1024 / 1024) * LENDABLE_MEMORY_SHARE), docker: dockerMb ? Math.max(0, dockerMb - DOCKER_MEMORY_MARGIN_MB) : Number.POSITIVE_INFINITY };
  const memoryMb = Math.min(limits.rules, limits.share, limits.docker);
  // Which of the three limits holds the memory back, so the panel and the waiting reasons can say it (2026-12-09).
  const memoryLimitedBy = memoryMb === limits.docker && limits.docker < Math.min(limits.rules, limits.share) ? "docker" : memoryMb === limits.rules && limits.rules < limits.share ? "rules" : "share";
  return {
    cpus: Math.min(rules.maxCpus, cpus().length),
    memoryMb,
    system: `${platform()}-${arch()}`,
    memoryLimitedBy,
    ...(dockerMb ? { dockerMb } : {}),
    // No limit unless the person set one: what the disk can spare above the 5 GB that always stay free.
    diskMb: rules.maxDiskGb ? Math.min(rules.maxDiskGb * 1024, room) : room,
    gpu: rules.gpu,
    gpuClasses: GPU_CLASSES_VERSION,
    models: lent,
    ownModels: here.filter((m) => !lent.includes(m)),
    // Docker that does not answer now (stopped, asleep) offers no containers, whatever the sandbox check said hours
    // ago: a computer must never take a part it cannot run (second video test, 2026-12-09).
    // A GPU BitPull rents for training runs its jobs itself (runTrainerHere), without Docker.
    containers: process.env.BITPULL_TRAINER === "1" || (rules.containers && !!sandbox && (sandbox.cli !== "docker" || process.env.VITEST === "true" || dockerMb !== null)),
    isolation: sandbox?.isolation ?? "container",
    // Plain Docker on Linux: other people's container jobs never come here, only the owner's own (2026-12-07).
    communityContainers: rules.containers && communitySafe(sandbox),
    // Image systems it runs (its own, and amd64 with Rosetta on a Mac), and Blender for its owner's renders (2026-12-08).
    ...(rules.containers && sandbox ? { platforms: (await sandboxPlatforms(sandbox).catch(() => [nativePlatform()])) as Capacity["platforms"] } : {}),
    ...(blender ? { nativeBlender: blender.version, ...((await eeveeWorks().catch(() => null)) ? { eevee: true } : {}) } : {}),
    // Group models already on this disk: a group's copy starts here without downloading (2026-12-11).
    ...(await import("./group.js").then((g) => g.cachedGroupModels()).then((list) => (list.length ? { groupModelsCached: list } : {})).catch(() => ({}))),
    // GPU jobs go only where the card works inside the container (checked, at most once an hour).
    ...(rules.containers && sandbox && rules.gpu !== "none" ? { containerGpu: await containerGpuWorks(sandbox, rules.gpu) } : {}),
    ...(process.env.BITPULL_TRAINER === "1" ? { containerGpu: true, communityContainers: true } : {}),
  };
}

// ---- running jobs ----------------------------------------------------------------

export interface JobOutcome {
  ok: boolean;
  result?: unknown;
  usage: { seconds?: number; promptTokens?: number; completionTokens?: number; units?: number };
  error?: string;
}

function capped() {
  let buf = Buffer.alloc(0);
  let truncated = false;
  return {
    push(chunk: Buffer) {
      if (buf.length >= MAX_STREAM_BYTES) return void (truncated = true);
      buf = Buffer.concat([buf, chunk.subarray(0, MAX_STREAM_BYTES - buf.length)]);
    },
    text: () => buf.toString("utf8") + (truncated ? "\n[output truncated]" : ""),
  };
}

/** Results up to this size travel inside the encrypted result; larger ones as large files. */
const INLINE_FILE_BYTES = 1_000_000;
/** The same, when the job can send large files to BitPull's file storage. */
const INLINE_WITH_FILES_BYTES = 256_000;
const MAX_OUTPUT_WITH_FILES_BYTES = 1_000_000;

/**
 * The job's results: small files inside the result, large ones uploaded encrypted with `large` when
 * the job can store them. What can go neither way is listed, so the requester knows it is missing.
 */
export async function collectOutputs(dir: string, large?: ContainerJob["largeOutput"]) {
  const out: Record<string, string> = {};
  const files: JobFileRef[] = [];
  const skipped: string[] = [];
  let total = 0;
  // The job could replace its output folder (shared with the sandbox) with a link to the lender's own
  // files: only a real folder is read, and nothing that is a link, inside it or on the way to it.
  const root = await lstat(dir).catch(() => null);
  if (!root?.isDirectory()) return { outputs: out };
  const parent = await realpath(dirname(dir)).catch(() => null);
  const real = await realpath(dir).catch(() => null);
  if (!parent || real !== join(parent, basename(dir))) return { outputs: out };
  async function walk(d: string, rel: string) {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(join(d, e.name), p);
      else if (e.isFile()) {
        const s = await lstat(join(d, e.name));
        if (!s.isFile()) continue;
        // With BitPull's file storage on, only small files ride inside the result (it is kept in BitPull's database
        // until the requester has it): frames go to the file storage (2026-12-09, a full database disk).
        const inlineMax = large ? INLINE_WITH_FILES_BYTES : INLINE_FILE_BYTES;
        const totalMax = large ? MAX_OUTPUT_WITH_FILES_BYTES : MAX_OUTPUT_BYTES;
        if (s.size <= inlineMax && total + s.size <= totalMax) {
          total += s.size;
          out[p] = (await readFile(join(d, e.name))).toString("base64");
          continue;
        }
        const sent = large ? await large(p, join(d, e.name), s.size).catch(() => null) : null;
        if (sent) files.push(sent);
        // File storage off or failing: still inside the result when it fits the usual limits.
        else if (s.size <= INLINE_FILE_BYTES && total + s.size <= MAX_OUTPUT_BYTES) {
          total += s.size;
          out[p] = (await readFile(join(d, e.name))).toString("base64");
        } else skipped.push(p);
      }
    }
  }
  await walk(dir, "");
  return { outputs: out, ...(files.length ? { files } : {}), ...(skipped.length ? { skipped } : {}) };
}


/** The large files the requester listed, each with a download link from the coordinator. */
function largeFilesFrom(raw: unknown, links: Record<string, string[]>): JobFileRef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 1000) throw new Error("bad_job: invalid large files");
  return raw.map((f: Record<string, unknown>) => {
    const path = normalizeRepoPath(String(f?.path ?? ""));
    const ok = path && !path.startsWith("out/") && typeof f.id === "string" && links[f.id] && Number.isInteger(f.bytes) && (f.bytes as number) >= 0 && Number.isInteger(f.partBytes) && (f.partBytes as number) > 0;
    if (!ok) throw new Error("bad_job: invalid large file");
    return { path: path!, id: f.id as string, bytes: f.bytes as number, partBytes: f.partBytes as number, ...(typeof f.sha256 === "string" ? { sha256: f.sha256 } : {}) };
  });
}

/**
 * Builds the job this computer will really run. The requester's encrypted part supplies only image,
 * command and input files, all checked here; resources and time come from the coordinator, which
 * bills them, and never exceed what the owner of this computer decided to lend.
 */
export function containerJobFrom(job: Pick<ClaimedJob, "spec" | "timeoutSec"> & Partial<Pick<ClaimedJob, "files">>, secret: Record<string, unknown>, rules: LendingRules): ContainerJob {
  const { image, command, inputs } = secret;
  if (!isSafeImage(image)) throw new Error("bad_job: image name not allowed");
  const okCommand = Array.isArray(command) && command.length > 0 && command.length <= 1000 && command.every((c) => typeof c === "string" && !c.includes("\0"));
  if (!okCommand) throw new Error("bad_job: invalid command");
  const files = inputs ?? {};
  if (typeof files !== "object" || Array.isArray(files) || Object.values(files).some((v) => typeof v !== "string")) throw new Error("bad_job: invalid input files");
  const gpu = String(job.spec?.gpu ?? "none");
  const large = largeFilesFrom(secret.files, job.files ?? {});
  if (secret.entrypoint !== undefined && !safeEntrypoint(secret.entrypoint)) throw new Error("bad_job: entrypoint not allowed");
  // An image made only for another system runs emulated (Rosetta on a Mac); the coordinator sent it here because
  // this computer said it can.
  const platforms = Array.isArray(job.spec?.platforms) ? (job.spec.platforms as unknown[]).filter((p): p is string => p === "linux/amd64" || p === "linux/arm64") : [];
  const platform = platforms.length && !platforms.includes(nativePlatform()) ? platforms[0] : undefined;
  return {
    image,
    command: command as string[],
    ...(platform ? { platform } : {}),
    ...(typeof secret.entrypoint === "string" ? { entrypoint: secret.entrypoint } : {}),
    inputs: files as Record<string, string>,
    ...(large.length ? { largeFiles: large } : {}),
    ...(secret.weights !== undefined ? { weights: weightsFrom(secret.weights) } : {}),
    cpus: Math.min(Number(job.spec?.cpus) || 1, rules.maxCpus),
    memoryMb: Math.min(Number(job.spec?.memoryMb) || 512, rules.maxMemoryMb),
    gpu: gpuRank(gpu) > 0 && gpuCovers(rules.gpu, gpu) ? gpu : "none",
    timeoutSec: Math.min(Number(job.spec?.timeoutSec) || job.timeoutSec, job.timeoutSec),
  };
}

export type JobPhase = "pulling_image" | "starting" | "running" | "sending_results";

export interface ContainerJob {
  image: string;
  command: string[];
  /** The image's system to run, when it is not this computer's own (emulated). */
  platform?: string;
  /** Replaces the image's entrypoint ("" removes it). */
  entrypoint?: string;
  /** Told when the job moves on (downloading the image, running, sending results). */
  onPhase?: (phase: JobPhase) => void;
  /** Each piece of the job's output as it comes. */
  onOutput?: (chunk: Buffer) => void;
  inputs?: Record<string, string>;
  cpus: number;
  memoryMb: number;
  gpu: string;
  timeoutSec: number;
  /** The job of this computer's owner: it may use images that are only on this computer. */
  own?: boolean;
  /** The base model a training job needs, downloaded by this app and mounted read-only at /weights (2026-12-12). */
  weights?: import("./jobweights.js").JobWeights;
  /** Large input files of the job, fetched into the sandbox's folder by `fetchLarge`. */
  largeFiles?: JobFileRef[];
  fetchLarge?: (dir: string) => Promise<void>;
  /** Stores a large result encrypted and says where; null when it cannot be stored. */
  largeOutput?: (path: string, file: string, bytes: number) => Promise<JobFileRef | null>;
}

/**
 * Tests only: runs container jobs with a stand-in instead of Docker (the render test's fake Blender). Nothing outside
 * the tests can set it (no setting, no environment variable). Since 2026-12-07 there is no job runner without a
 * container in the app: renders never run on rented machines (owner, 2026-12-06).
 */
type TestRunner = (spec: ContainerJob, signal: AbortSignal) => Promise<JobOutcome>;
let testRunner: TestRunner | null = null;
export const runContainersInTests = (run: TestRunner | null) => {
  testRunner = run;
};

/** Runs a container job in a throwaway sandbox; everything is deleted afterwards. */
export async function runContainer(spec: ContainerJob, sandbox: Sandbox, signal: AbortSignal): Promise<JobOutcome> {
  if (testRunner) return testRunner(spec, signal);
  if (process.env.BITPULL_TRAINER === "1") return runTrainerHere(spec, signal);
  return usesVolumes(sandbox) ? runDockerJob(spec, sandbox, signal) : runFolderJob(spec, sandbox, signal);
}

/** Checks the job's input paths; null when one is not allowed. */
function inputFiles(spec: ContainerJob): { path: string; data: Buffer }[] | null {
  const files: { path: string; data: Buffer }[] = [];
  for (const [path, b64] of Object.entries(spec.inputs ?? {})) {
    const rel = normalizeRepoPath(path);
    if (!rel || rel.startsWith("out/")) return null;
    files.push({ path: rel, data: Buffer.from(b64, "base64") });
  }
  return files;
}

/** Runs a command, feeding stdin; resolves with its exit code. */
function runWithInput(cmd: string, args: string[], input: Buffer): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, stderr }));
    child.stdin.end(input);
  });
}

/**
 * Docker (also Kata, gVisor): the job's files live in a Docker volume, copied in and out with
 * "docker cp". No folder of this computer is shared with Docker, so Docker Desktop never asks for
 * file-sharing permission, and the job cannot see anything on the lender's disk.
 */
/** Where the files of jobs for others live while they run, apart from everything else on this computer. */
async function jobRoot(): Promise<string> {
  const root = join(bitpullHome(), "jobs");
  await mkdir(root, { recursive: true, mode: 0o700 });
  return root;
}

const JOB_NAME = /^bitpull-[0-9a-f]{12}(-work)?$/;

/**
 * Removes what jobs for others may have left if the app or the computer stopped in the middle of one:
 * their files, containers and Docker volumes. Runs before this computer takes any job, so nothing of
 * an earlier job ever stays.
 */
export async function clearJobLeftovers(docker = true): Promise<void> {
  await rm(join(bitpullHome(), "jobs"), { recursive: true, force: true }).catch(() => undefined);
  if (!docker) return;
  const list = async (args: string[]) => {
    try {
      return (await exec(dockerExe(), args, { timeout: 30_000, windowsHide: true })).stdout.split("\n").map((l) => l.trim()).filter((n) => JOB_NAME.test(n));
    } catch {
      return [];
    }
  };
  const containers = await list(["ps", "-a", "--format", "{{.Names}}"]);
  if (containers.length) await exec(dockerExe(), ["rm", "-f", ...containers], { timeout: 120_000, windowsHide: true }).catch(() => undefined);
  const volumes = await list(["volume", "ls", "--format", "{{.Name}}"]);
  if (volumes.length) await exec(dockerExe(), ["volume", "rm", "-f", ...volumes], { timeout: 120_000, windowsHide: true }).catch(() => undefined);
}

/** A bad image is the requester's fault: it must not lower this computer's reputation. */
const pullError = (error: string) => (error.startsWith("bad_job") ? error : `sandbox_error: ${error}`);

async function runDockerJob(spec: ContainerJob, sandbox: Sandbox, signal: AbortSignal): Promise<JobOutcome> {
  const files = inputFiles(spec);
  if (!files) return { ok: false, usage: {}, error: "bad input path" };
  const name = `bitpull-${randomBytes(6).toString("hex")}`;
  const volume = `${name}-work`;
  const docker = (args: string[], timeout = 120_000) => exec(dockerExe(), args, { timeout, windowsHide: true });
  let outDir: string | null = null;
  const guard: { dog?: ReturnType<typeof diskWatchdog> } = {};
  try {
    // Downloading the image is not part of the job: it is not billed to the requester.
    // Another person's job runs only a public image downloaded anonymously, by its exact id.
    spec.onPhase?.("pulling_image");
    const pulled = await ensureImage(sandbox, spec.gpu !== "none" && amdGpu() ? rocmImage(spec.image) : spec.image, undefined, { own: !!spec.own, platform: spec.platform });
    if (!pulled.ok) return { ok: false, usage: {}, error: pullError(pulled.error) };
    spec.onPhase?.("starting");
    const probe = await ensureImage(sandbox, PROBE_IMAGE, undefined, { own: true });
    if (!probe.ok) return { ok: false, usage: {}, error: pullError(probe.error) };
    // A training job's base model (not billed, like the image): downloaded, checked and kept in a volume of its own.
    let weightsVolume: string | undefined;
    if (spec.weights) {
      const total = spec.weights.files.reduce((s, f) => s + f.bytes, 0);
      const freeNow = await freeDiskBytes();
      if (freeNow !== null && freeNow < total * 2 + MIN_FREE_DISK_BYTES) return { ok: false, usage: {}, error: "sandbox_error: not enough free disk for the base model" };
      const staging = await mkdtemp(join(await jobRoot(), "w-"));
      try {
        weightsVolume = await ensureWeightsVolume(spec.weights, pulled.ref, staging);
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    await docker(["volume", "create", volume]);
    await docker(dockerCreateArgs(sandbox, name, volume, { ...spec, image: pulled.ref, ...(weightsVolume ? { weightsVolume } : {}) }));
    const tar = tarArchive([{ path: "." }, { path: "out" }, ...[...new Set(files.flatMap((f) => f.path.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))))].map((d) => ({ path: d })), ...files]);
    const copied = await runWithInput(dockerExe(), ["cp", "-a", "-", `${name}:/work`], tar);
    if (copied.code !== 0) return { ok: false, usage: {}, error: `sandbox_error: ${copied.stderr.trim().slice(0, 300)}` };
    if (spec.fetchLarge && spec.largeFiles?.length) {
      // Large files are fetched next to the job, copied into its volume, and removed from here at once.
      const staging = await mkdtemp(join(await jobRoot(), "in-"));
      try {
        await spec.fetchLarge(staging);
        await docker(["cp", `${staging}/.`, `${name}:/work`], 6 * 3600_000);
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    }
    // "docker cp" leaves /work owned by root: a throwaway helper (no network, only CHOWN) hands it
    // to the job's unprivileged user, so the job can write anywhere in /work as before.
    await docker(["run", "--rm", "--network", "none", "--cap-drop", "ALL", "--cap-add", "CHOWN", "--security-opt", "no-new-privileges", "-v", `${volume}:/work`, PROBE_IMAGE, "chown", "65534:65534", "/work"]);

    const started = Date.now();
    const stdout = capped();
    const stderr = capped();
    spec.onPhase?.("running");
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(dockerExe(), ["start", "-a", name], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      child.stdout.on("data", (c: Buffer) => (stdout.push(c), spec.onOutput?.(c)));
      child.stderr.on("data", (c: Buffer) => (stderr.push(c), spec.onOutput?.(c)));
      const kill = () => spawn(dockerExe(), ["kill", name], { stdio: "ignore", windowsHide: true });
      const timer = setTimeout(kill, spec.timeoutSec * 1000);
      guard.dog = diskWatchdog(kill);
      signal.addEventListener("abort", kill, { once: true });
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        guard.dog?.end();
        resolve(code ?? -1);
      });
    });
    const seconds = (Date.now() - started) / 1000;
    if (signal.aborted) return { ok: false, usage: { seconds }, error: "stopped_by_owner" };
    if (guard.dog?.state.exceeded) return { ok: false, usage: { seconds }, error: "bad_job: the disk of this computer is almost full" };
    spec.onPhase?.("sending_results");
    // Killed because it used all its memory: said in the result, with the limit it had (2026-12-08).
    const oom = exitCode !== 0 && (await dockerOomKilled(name)) ? { oomKilled: true, memoryLimitMb: spec.memoryMb } : {};
    // The output folder lands on this computer's real disk: it is copied only if the disk can spare it.
    const [outKb, free] = await Promise.all([volumeKb(volume, "/work/out"), freeDiskBytes()]);
    if (outKb === null || (free !== null && outKb * 1024 > free - MIN_FREE_DISK_BYTES)) {
      return { ok: true, result: { exitCode, stdout: stdout.text(), stderr: stderr.text(), outputs: {}, ...oom }, usage: { seconds } };
    }
    outDir = await mkdtemp(join(await jobRoot(), "out-"));
    // The Docker command line writes the copy here itself: no folder is shared with the container.
    await docker(["cp", `${name}:/work/out/.`, outDir]).catch(() => undefined);
    return {
      ok: true,
      result: { exitCode, stdout: stdout.text(), stderr: stderr.text(), ...oom, ...(await collectOutputs(outDir, spec.largeOutput)) },
      usage: { seconds },
    };
  } catch (err) {
    return { ok: false, usage: {}, error: `sandbox_error: ${String((err as { stderr?: string }).stderr || (err as Error).message).trim().slice(0, 300)}` };
  } finally {
    guard.dog?.end();
    await docker(["rm", "-f", name], 60_000).catch(() => undefined);
    await docker(["volume", "rm", "-f", volume], 60_000).catch(() => undefined);
    if (outDir) await rm(outDir, { recursive: true, force: true });
  }
}

/**
 * A GPU BitPull rents for one training (2026-12-12, Models tab): the machine is BitPull's and does only this job, so the
 * job runs on it directly (RunPod machines have no Docker), only with BitPull's training image's own script: the data
 * and config in /work, the base model downloaded and checked into /weights, the GGUF back from /work/out.
 */
export const TRAINER_IMAGE_REPO = "ghcr.io/samuealpk/bitpull-trainer";
/** What a machine rented for one run may do: BitPull's own scripts, in its image. */
const TRAINER_COMMANDS = new Set(["sh /opt/bitpull/train.sh", "sh /opt/bitpull/unfilter.sh", "sh /opt/bitpull/render.sh", "sh /opt/bitpull/realistic.sh"]);
async function runTrainerHere(spec: ContainerJob, signal: AbortSignal): Promise<JobOutcome> {
  if (!spec.image.startsWith(`${TRAINER_IMAGE_REPO}:`) || !TRAINER_COMMANDS.has(spec.command.join(" "))) return { ok: false, usage: {}, error: "bad_job: this machine only does BitPull's own work" };
  const work = "/work";
  await rm(work, { recursive: true, force: true });
  await mkdir(join(work, "out"), { recursive: true });
  for (const [path, b64] of Object.entries(spec.inputs ?? {})) {
    const rel = normalizeRepoPath(path);
    if (!rel || rel.startsWith("out/")) return { ok: false, usage: {}, error: `bad input path ${path}` };
    await mkdir(dirname(join(work, rel)), { recursive: true });
    await writeFile(join(work, rel), Buffer.from(b64, "base64"));
  }
  if (spec.fetchLarge && spec.largeFiles?.length) await spec.fetchLarge(work);
  spec.onPhase?.("pulling_image");
  if (spec.weights) {
    await rm("/weights", { recursive: true, force: true });
    await downloadWeights(spec.weights, "/weights");
  }
  spec.onPhase?.("running");
  const started = Date.now();
  const stdout = capped();
  const stderr = capped();
  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn("sh", spec.command.slice(1), { cwd: work, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1" } });
    child.stdout.on("data", (c: Buffer) => (stdout.push(c), spec.onOutput?.(c)));
    child.stderr.on("data", (c: Buffer) => (stderr.push(c), spec.onOutput?.(c)));
    const timer = setTimeout(() => child.kill("SIGKILL"), spec.timeoutSec * 1000);
    signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code ?? -1);
    });
  });
  const seconds = (Date.now() - started) / 1000;
  return { ok: true, result: { exitCode, stdout: stdout.text(), stderr: stderr.text(), ...(await collectOutputs(join(work, "out"), spec.largeOutput)) }, usage: { seconds } };
}

/** Apple Container: one lightweight VM per job, with the job's own temporary folder. */
async function runFolderJob(spec: ContainerJob, sandbox: Sandbox, signal: AbortSignal): Promise<JobOutcome> {
  const workdir = await mkdtemp(join(await jobRoot(), "job-"));
  const name = `bitpull-${randomBytes(6).toString("hex")}`;
  let started = Date.now();
  const guard: { dog?: ReturnType<typeof diskWatchdog> } = {};
  try {
    for (const [path, b64] of Object.entries(spec.inputs ?? {})) {
      const rel = normalizeRepoPath(path);
      if (!rel || rel.startsWith("out/")) return { ok: false, usage: {}, error: `bad input path ${path}` };
      await mkdir(dirname(join(workdir, rel)), { recursive: true });
      await writeFile(join(workdir, rel), Buffer.from(b64, "base64"));
    }
    if (spec.fetchLarge && spec.largeFiles?.length) await spec.fetchLarge(workdir);
    await mkdir(join(workdir, "out"), { recursive: true });
    // Sticky: the job can add files but cannot rename or remove the output folder (the links check stays).
    await chmod(workdir, 0o1777);
    await chmod(join(workdir, "out"), 0o777);

    spec.onPhase?.("pulling_image");
    // The base model of a training job lives in a Docker volume: only Docker's own runner can give it to the job.
    if (spec.weights) return { ok: false, usage: {}, error: "sandbox_error: training jobs need Docker" };
    const pulled = await ensureImage(sandbox, spec.gpu !== "none" && amdGpu() ? rocmImage(spec.image) : spec.image, undefined, { own: !!spec.own, platform: spec.platform });
    if (!pulled.ok) return { ok: false, usage: {}, error: pullError(pulled.error) };
    // Downloading the image is not part of the job: it is not billed to the requester.
    started = Date.now();
    const stdout = capped();
    const stderr = capped();
    spec.onPhase?.("running");
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(sandbox.cli, sandboxArgs(sandbox, name, workdir, { ...spec, image: pulled.ref }), { stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.on("data", (c: Buffer) => (stdout.push(c), spec.onOutput?.(c)));
      child.stderr.on("data", (c: Buffer) => (stderr.push(c), spec.onOutput?.(c)));
      const kill = () => spawn(sandbox.cli, killArgs(sandbox, name), { stdio: "ignore" });
      const timer = setTimeout(kill, spec.timeoutSec * 1000);
      guard.dog = diskWatchdog(kill);
      signal.addEventListener("abort", kill, { once: true });
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        guard.dog?.end();
        resolve(code ?? -1);
      });
    });
    const seconds = (Date.now() - started) / 1000;
    if (signal.aborted) return { ok: false, usage: { seconds }, error: "stopped_by_owner" };
    if (guard.dog?.state.exceeded) return { ok: false, usage: { seconds }, error: "bad_job: the disk of this computer is almost full" };
    // Exit code 125: the sandbox itself failed (image not found, bad options). Not a result.
    if (exitCode === 125) return { ok: false, usage: { seconds }, error: `sandbox_error: ${stderr.text().slice(0, 500)}` };
    spec.onPhase?.("sending_results");
    // Apple Container cannot say why a job's machine stopped it: 137 is a kill, most often for memory.
    const killed = exitCode === 137 ? { killed: true, memoryLimitMb: spec.memoryMb } : {};
    return {
      ok: true,
      result: { exitCode, stdout: stdout.text(), stderr: stderr.text(), ...killed, ...(await collectOutputs(join(workdir, "out"), spec.largeOutput)) },
      usage: { seconds },
    };
  } finally {
    guard.dog?.end();
    await rm(workdir, { recursive: true, force: true });
  }
}

/**
 * The frames of one of the owner's own render parts, from BitPull's render command: the only job ever run without a
 * container, and only with the Blender installed here, BitPull's own script and the scene's scripts switched off.
 */
export function nativeRenderRange(secret: Record<string, unknown>): { start: number; end: number; device?: string } | null {
  const { image, command } = secret;
  if (typeof image !== "string" || !image.startsWith(`${BLENDER_IMAGE_REPO}:`) || !Array.isArray(command)) return null;
  const head = ["blender", "-b", "--factory-startup", "/work/scene.blend", "-P", "/opt/bitpull/render.py", "--"];
  if (!head.every((h, i) => command[i] === h)) return null;
  const rest = command.slice(head.length);
  const n = (name: string) => {
    const i = rest.indexOf(name);
    const v = i >= 0 ? Number(rest[i + 1]) : Number.NaN;
    return Number.isInteger(v) && v >= -1_000_000 && v <= 1_000_000 ? v : null;
  };
  const start = n("--start");
  const end = n("--end");
  if (start === null || end === null || end < start) return null;
  const device = rest.includes("--device") ? String(rest[rest.indexOf("--device") + 1]) : undefined;
  if (device !== undefined && device !== "cpu" && device !== "auto") return null;
  if (rest.some((a) => typeof a !== "string" || !/^(--start|--end|--device|-?\d+|cpu|auto)$/.test(a))) return null;
  return { start, end, ...(device ? { device } : {}) };
}

/**
 * Processors for a part of the owner's own render: all this computer lends, with 1–2 left free, not the number written
 * in the job. That one is the weakest computer's, so that every computer can take the part: a laptop with 16 rendered
 * with 4, because the Mac beside it lent 4 (2026-12-24). `docker`: what its engine has, when the part runs there.
 */
export function ownRenderCpus(asked: number, lent: number, cores: number, docker: number | null = cores): number {
  if (docker === null) return asked;
  return Math.max(1, Math.min(asked, docker), Math.floor(Math.min(lent, docker, cores - (cores > 4 ? 2 : 1))));
}

/** Renders one of the owner's own render parts with the Blender installed on this computer (Metal on a Mac). */
async function runNativeRender(spec: ContainerJob, blender: string, range: { start: number; end: number; device?: string }, signal: AbortSignal): Promise<JobOutcome> {
  const workdir = await mkdtemp(join(await jobRoot(), "render-"));
  try {
    spec.onPhase?.("pulling_image");
    if (spec.fetchLarge && spec.largeFiles?.length) await spec.fetchLarge(workdir);
    const scene = join(workdir, "scene.blend");
    const script = join(workdir, "bitpull-render.py");
    await writeFile(script, RENDER_SCRIPT);
    const out = join(workdir, "out");
    await mkdir(out, { recursive: true });
    spec.onPhase?.("running");
    const started = Date.now();
    const stdout = capped();
    const stderr = capped();
    // Never every processor (the screen must stay responsive: 1–2 left free), never beyond what the part asked; on a
    // computer with 8 GB or less the processors, not the graphics card (a kernel panic on 2026-12-09).
    const cores = cpus().length;
    const threads = Math.max(1, Math.min(spec.cpus || cores, cores - (cores > 4 ? 2 : 1)));
    const device = smallComputer() && (!range.device || range.device === "auto") ? "cpu" : range.device;
    const args = ["-b", "--factory-startup", "--disable-autoexec", "-t", String(threads), scene, "-P", script, "--", "--start", String(range.start), "--end", String(range.end), "--out", out, ...(device ? ["--device", device] : [])];
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(blender, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, cwd: workdir });
      if (child.pid) ownBlenderPids.add(child.pid);
      child.on("close", () => child.pid && ownBlenderPids.delete(child.pid));
      child.stdout.on("data", (c: Buffer) => (stdout.push(c), spec.onOutput?.(c)));
      child.stderr.on("data", (c: Buffer) => (stderr.push(c), spec.onOutput?.(c)));
      const kill = () => child.kill("SIGKILL");
      const timer = setTimeout(kill, spec.timeoutSec * 1000);
      signal.addEventListener("abort", kill, { once: true });
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code ?? -1);
      });
    });
    const seconds = (Date.now() - started) / 1000;
    if (signal.aborted) return { ok: false, usage: { seconds }, error: "stopped_by_owner" };
    spec.onPhase?.("sending_results");
    return { ok: true, result: { exitCode, stdout: stdout.text(), stderr: stderr.text(), ranWith: "installed Blender", ...(await collectOutputs(out, spec.largeOutput)) }, usage: { seconds } };
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
}

/** How often the computer running a job tells BitPull it is still at it. */
const BEAT_MS = 30_000;
/** Output kept to show the requester while the job runs. */
const TAIL_CHARS = 2500;

/** Waits for the requester to hand over the job key, sealed to this node's key. */
async function waitForKey(ctx: AgentContext, jobId: string, signal: AbortSignal, waitMs = KEY_WAIT_MS): Promise<Buffer | null> {
  const end = Date.now() + waitMs;
  while (Date.now() < end && !signal.aborted) {
    const { wrappedKey } = await ctx.client.fetchJobKey(jobId, ctx.config.nodeId);
    if (wrappedKey) return openJobKey(wrappedKey, ctx.config.boxKeys);
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

/** Runs one claimed job end to end: key, decryption, sandbox or model, encrypted result. */
export async function executeJob(ctx: AgentContext, job: ClaimedJob, sandbox: Sandbox | null, outerSignal: AbortSignal, keyWaitMs = KEY_WAIT_MS) {
  // "I have it" at once (from 0.1.63): the server takes back, within 3 minutes, a part a computer took and never
  // started (second video test, 2026-12-09: a part waited 2 hours on a Mac that could not run it).
  if (job.kind === "container") await ctx.client.jobProgress(job.jobId, ctx.config.nodeId, "starting").catch(() => null);
  const key = await waitForKey(ctx, job.jobId, outerSignal, keyWaitMs);
  if (!key) return ctx.client.reportJob(job.jobId, { nodeId: ctx.config.nodeId, ok: false, error: outerSignal.aborted ? (job.office ? "office_in_use" : "stopped_by_owner") : "key_timeout" });
  let outcome: JobOutcome;
  // The job must not be cut by the computer going to sleep (it would be lost and counted against
  // this computer's reliability): stay awake until it ends, if the owner allows it.
  const release = ctx.config.lending.keepAwake !== false ? preventSleep() : () => {};
  // Every 30 s: "still at it", the phase and the last output (encrypted with the job's key, 2026-12-08). The
  // requester can stop the job; a gap much longer than 30 s means this computer slept, and the result says so.
  const local = new AbortController();
  const passAbort = () => local.abort();
  outerSignal.addEventListener("abort", passAbort, { once: true });
  const signal = local.signal;
  let phase: JobPhase = "starting";
  let tail = "";
  /** Where this computer can be reached for a direct question (company.ts), while it waits for it. */
  let said: string | undefined;
  let canceled = false;
  let slept = 0;
  let lastTick = Date.now();
  const beat = async () => {
    const now = Date.now();
    if (now - lastTick > BEAT_MS * 3) slept += (now - lastTick - BEAT_MS) / 1000;
    lastTick = now;
    const progress = said ?? (tail ? encryptJson(key, { tail, at: new Date().toISOString() }) : undefined);
    const r = await ctx.client.jobProgress(job.jobId, ctx.config.nodeId, phase, progress).catch(() => null);
    if (r && r.continue === false) {
      canceled = true;
      local.abort();
    }
  };
  const beats = job.kind === "container" || ctx.config.companyComputer ? setInterval(() => void beat(), BEAT_MS) : null;
  const track = (s: ContainerJob) => {
    s.onPhase = (p) => {
      phase = p;
      void beat();
    };
    s.onOutput = (c) => {
      tail = (tail + c.toString("utf8")).slice(-TAIL_CHARS);
    };
  };
  if (beats) void beat();
  // Memory watch (2026-12-09: a Mac with 8 GB froze during a render): every 5 s; critical twice in a row stops the
  // job before the computer stalls, it goes back to the queue, and other people's jobs rest for 10 minutes.
  let memoryStopped = false;
  const swapBase = job.kind === "container" ? await swapUsedMb() : null;
  let critical = 0;
  const memWatch = job.kind === "container" && !process.env.VITEST
    ? setInterval(() => {
        void memoryPressure(swapBase).then((p) => {
          critical = p === "critical" ? critical + 1 : 0;
          if (critical >= 2 && !memoryStopped) {
            memoryStopped = true;
            restFromCommunity();
            local.abort();
          }
        });
      }, 5000)
    : null;
  try {
    const secret = decryptJson<Record<string, unknown>>(key, job.payload);
    // What the coordinator checked and bills always wins over the requester's encrypted part.
    const spec = { ...secret, ...job.spec };
    const announce = async (progress: string | null) => {
      said = progress ?? undefined;
      phase = "running";
      await beat();
    };
    if (job.kind === "container") {
      // Never someone else's code on a kernel shared with this computer, whatever the server says (2026-12-07).
      if (sandbox?.sharedKernel && job.mine !== true) throw new Error("bad_job: plain Docker on Linux runs only this computer owner's own jobs");
      const safe = containerJobFrom(job, secret, job.office && ctx.config.office ? officeRules(ctx.config.lending, ctx.config.office) : ctx.config.lending);
      if (job.own) safe.own = true;
      if (safe.largeFiles?.length) {
        const need = safe.largeFiles.reduce((s, f) => s + f.bytes, 0);
        const free = await freeDiskBytes();
        if (free !== null && need > free - MIN_FREE_DISK_BYTES) throw new Error("bad_job: the disk of this computer is almost full");
        safe.fetchLarge = async (dir) => {
          for (const f of safe.largeFiles!) {
            const dest = placeIn(dir, f.path);
            if (!dest) throw new Error("bad_job: invalid large file");
            await downloadFile(key, job.files![f.id]!, f, dest);
          }
        };
      }
      safe.largeOutput = async (path, file, bytes) => {
        const created = await ctx.client.createOutputFile(job.jobId, ctx.config.nodeId, Math.max(1, bytes));
        const sha256 = await uploadFile(key, file, created);
        return { path, id: created.id, bytes, partBytes: created.partBytes, sha256 };
      };
      track(safe);
      // The owner's own render part, on a computer with Blender installed: with that Blender (its graphics card on a
      // Mac, where Blender has no Linux build for the container), never someone else's job (2026-12-08).
      const range = job.mine === true && job.spec?.native === "blender" ? nativeRenderRange(secret) : null;
      const blender = range ? await installedBlender().catch(() => null) : null;
      const nativeFirst = !!blender && (platform() === "darwin" || !sandbox || job.spec?.nativeOnly === true);
      if (range) safe.cpus = ownRenderCpus(safe.cpus, ctx.config.lending.maxCpus, cpus().length, nativeFirst ? undefined : sandbox && sandbox.runtime !== "apple" ? await dockerCpus() : undefined);
      outcome = range && blender && nativeFirst
        ? await runNativeRender(safe, blender.path, range, signal)
        : job.spec?.nativeOnly === true
          ? { ok: false, usage: {}, error: "no_blender" }
        : sandbox || process.env.BITPULL_TRAINER === "1"
          ? await runContainer(safe, sandbox as Sandbox, signal)
          : { ok: false, usage: {}, error: "no_sandbox" };
    } else if (ctx.config.companyComputer && secret.direct === true) {
      outcome = await (await import("./company.js")).answerDirect(ctx, key, job.spec as unknown as AiJob, job.timeoutSec, signal, announce);
    } else {
      const limit = job.own ? null : await aiLimitReached(ctx.config.lending.aiLimits);
      // Pictures for other people: the safety filter runs here, on this computer, before the model starts (2026-12-11).
      const aiSpec = spec as unknown as AiJob;
      const unsafe = !job.own && aiSpec.task === "image" ? (await import("./imagesafety.js")).refuseImagePrompt(String(aiSpec.prompt ?? "")) : null;
      outcome = unsafe
        ? { ok: false, usage: {}, error: `refused_by_safety_filter: ${unsafe}` }
        : limit
        ? { ok: false, usage: {}, error: `lender_limit_reached: ${limit}` }
        : await runAiTask(spec as unknown as AiJob, job.timeoutSec, ctx.config.ollamaUrl, signal);
      if (outcome.ok && !job.own) await recordAiUsage((outcome.usage.promptTokens ?? 0) + (outcome.usage.completionTokens ?? 0)).catch(() => undefined);
    }
  } catch (err) {
    const message = (err as Error).message;
    outcome = { ok: false, usage: {}, error: message.startsWith("bad_job") ? message : `bad_payload: ${message}` };
  } finally {
    release();
    if (beats) clearInterval(beats);
    if (memWatch) clearInterval(memWatch);
    outerSignal.removeEventListener("abort", passAbort);
  }
  if (memoryStopped) return reportWithRetry(ctx, job.jobId, { nodeId: ctx.config.nodeId, ok: false, usage: outcome.usage, error: "memory_pressure: this computer was running out of memory, the part was stopped before it froze" }).catch(() => undefined);
  if (job.office && outerSignal.aborted) return reportWithRetry(ctx, job.jobId, { nodeId: ctx.config.nodeId, ok: false, usage: outcome.usage, error: "office_in_use" });
  if (canceled) return ctx.client.reportJob(job.jobId, { nodeId: ctx.config.nodeId, ok: false, usage: outcome.usage, error: "canceled_by_requester" }).catch(() => undefined);
  // The computer slept during the job: said in the result, so nobody wonders why it took so long.
  if (outcome.ok && slept > 60 && outcome.result && typeof outcome.result === "object") outcome.result = { ...(outcome.result as object), computerSleptSeconds: Math.round(slept) };
  if (!outcome.ok) return reportWithRetry(ctx, job.jobId, { nodeId: ctx.config.nodeId, ok: false, usage: outcome.usage, error: outcome.error });
  // Finished work is never thrown away because BitPull's server is briefly down: the report is tried again.
  return reportWithRetry(ctx, job.jobId, {
    nodeId: ctx.config.nodeId,
    ok: true,
    result: encryptJson(key, outcome.result),
    // Large results get a new id on each computer: replicas are compared on their contents.
    commitment: resultCommitment(key, comparable(outcome.result)),
    usage: outcome.usage,
  });
}

/** A server or network error that may pass: worth trying the same report again. */
export const transient = (err: unknown) => /^http_5\d\d|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket|network|timeout|aborted/i.test((err as Error)?.message ?? "");

/**
 * Sends a job's result, trying again for up to `maxMs` (15 minutes) while BitPull's server or the network is down
 * (second video test, 2026-12-09: finished frames were lost when the server answered 502). A refusal (4xx) is final.
 */
export async function reportWithRetry(ctx: AgentContext, jobId: string, body: Parameters<AgentContext["client"]["reportJob"]>[1], maxMs = 15 * 60_000, waitMs = 5_000) {
  const end = Date.now() + maxMs;
  for (let wait = waitMs; ; wait = Math.min(wait * 2, 60_000)) {
    try {
      return await ctx.client.reportJob(jobId, body);
    } catch (err) {
      if (!transient(err) || Date.now() + wait > end) throw err;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

function comparable(result: unknown): unknown {
  const r = result as { files?: JobFileRef[] } | null;
  if (!r || !Array.isArray(r.files)) return result;
  return { ...r, files: r.files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })) };
}

export interface WorkerStatus {
  state: "off" | "waiting" | "working";
  reason?: string;
  sandbox?: string;
  currentJob?: { id: string; kind: string; since: string };
  completed: number;
}

/**
 * Lends this computer: while the rules allow it, asks the coordinator for jobs,
 * runs them one at a time and reports the result.
 */
export function startWorker(
  ctx: AgentContext,
  opts: { pollMs?: number; rules?: () => Promise<{ ok: boolean; reason?: string; own?: boolean }>; sandbox?: () => Promise<Sandbox | null>; inferenceSlots?: number; /** How often a colleague's work checks that the computer is still free. */ officeWatchMs?: number } = {},
) {
  const status: WorkerStatus = { state: "off", completed: 0 };
  let stopped = false;
  // Each running job, and whether it is the owner's own (the pause button stops only other people's, 2026-12-09).
  const running = new Map<AbortController, { mine: boolean; kind: string; office?: boolean }>();
  /** Slot number of the big computers' second render slot (own parts only). */
  const OWN_EXTRA = 100;
  // Several questions at once (2026-12-06): as many as the computer can (hardware.ts inferenceSlots, Ollama's
  // OLLAMA_NUM_PARALLEL); a machine BitPull rents says it with BITPULL_WORKER_SLOTS. The first slot takes any job;
  // the others only questions to models, never a second container next to the first.
  const slots = Math.max(1, Math.min(16, Number.parseInt(process.env.BITPULL_WORKER_SLOTS ?? "", 10) || opts.inferenceSlots || 1));
  const pollMs = opts.pollMs ?? 5000;
  const checkRules = opts.rules ?? (() => lendingAllowed(ctx.config.lending));
  const getSandbox = opts.sandbox ?? (async () => (ctx.config.lending.containers ? (await selectSandbox(ctx.config.lending.sandbox)).sandbox : null));

  // Leftovers of jobs from before a restart are cleared once, before any slot takes a job.
  let cleared: Promise<void> | null = null;
  const loop = async (slot: number) => {
    while (!stopped) {
      try {
        const allowed = await checkRules();
        // Other people's jobs follow the lending rules; the owner's own come anyway, on the first slot (and the second
        // render slot of a big computer), unless the computer itself cannot take them.
        const ownOnly = !allowed.ok && allowed.own === true && (slot === 0 || slot === OWN_EXTRA);
        const extraBusy = slot === OWN_EXTRA && ![...running.values()].some((r) => r.mine && r.kind === "container");
        // The office's power (2026-12-17): a colleague's heavy work, one at a time, when the IT people's rule says so.
        const office = slot === 0 && !ctx.config.companyComputer && !!ctx.config.office && (await officeNow(ctx.config)).ok;
        if ((!allowed.ok && !ownOnly && !office) || extraBusy) {
          if (slot !== OWN_EXTRA && !running.size) Object.assign(status, { state: allowed.reason === "lending_off" ? "off" : "waiting", reason: allowed.reason, currentJob: undefined });
        } else {
          const sandbox = await getSandbox();
          cleared ??= clearJobLeftovers(sandbox?.cli === "docker").then(() => undefined);
          await cleared;
          // Another slot may be working: the computer is "waiting" only when none is.
          if (!running.size) Object.assign(status, { state: "waiting", reason: ownOnly ? allowed.reason : "no_jobs", currentJob: undefined });
          status.sandbox = sandbox ? `${sandbox.runtime} (${sandbox.isolation})` : "none";
          const only = slot === OWN_EXTRA ? "own_extra" : !allowed.ok ? "own" : slot > 0 ? "inference" : undefined;
          const { job } = await ctx.client.claimJob(ctx.config.nodeId, ctx.config.boxKeys.publicKey, only, office);
          if (job) {
            const current = new AbortController();
            running.set(current, { mine: job.mine === true, kind: job.kind, ...(job.office ? { office: true } : {}) });
            // Whoever uses this computer always comes first: the work stops and goes to another one.
            const watch = job.office ? setInterval(() => void officeNow(ctx.config).then((o) => !o.ok && current.abort("office_in_use")), opts.officeWatchMs ?? 10_000) : null;
            Object.assign(status, { state: "working", reason: undefined, currentJob: { id: job.jobId, kind: job.kind, since: new Date().toISOString() } });
            try {
              await executeJob(ctx, job, job.office ? await officeSandbox(ctx.config) : sandbox, current.signal);
            } finally {
              if (watch) clearInterval(watch);
              running.delete(current);
            }
            status.completed++;
            continue; // look for the next job right away
          }
        }
      } catch (err) {
        Object.assign(status, { state: "waiting", reason: `error: ${(err as Error).message}` });
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
  };
  let started = 0;
  const grow = (n: number) => {
    for (; started < Math.max(1, Math.min(16, n)); started++) void loop(started);
  };
  grow(slots);
  // A big computer (12+ processors, 24+ GB) takes a second part of its owner's render beside the first (2026-12-09:
  // 96 parts in a row on one computer); the server gives it only when two fit in what the computer lends.
  if (cpus().length >= 12 && totalmem() >= 24 * 1024 ** 3 && !opts.rules) void loop(OWN_EXTRA);

  return {
    status,
    /** More questions at once, once the computer's hardware is known (never fewer: a slot ends with the worker). */
    setInferenceSlots: (n: number) => {
      if (!process.env.BITPULL_WORKER_SLOTS) grow(n);
    },
    /** Stops other people's running jobs at once (the pause button); the owner's own go on. */
    abortCurrent: () => running.forEach((r, c) => !r.mine && c.abort()),
    stop: () => {
      stopped = true;
      running.forEach((_, c) => c.abort());
    },
  };
}
