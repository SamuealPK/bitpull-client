import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { newJobKey } from "@bitpull/core";
import { BLENDER_FOR_RENDERS } from "./blenderlocal.js";
import { bitpullHome } from "./config.js";
import { RENDERALL_SCRIPT } from "./farscripts.js";
import { fileSize, uploadFile } from "./jobfiles.js";
import { RENDER_SCRIPT } from "./renderscript.js";
import { jobTaken, receiveJobFiles, submitEncrypted, ToolError, waitForJob, type AgentContext } from "./tools.js";

const exec = promisify(execFile);

/**
 * Where a render can run (owner's decision, 2026-12-16): the person's own computers, a shared group's, the community's,
 * or a GPU BitPull rents for it. The first three take small parts (render.ts); the last is one machine that renders every
 * scene in one go (this file). Kaggle (owner, 2026-12-23): only when the person says, in the app and for that video, that
 * it is for data science or AI, after reading that Kaggle's rules leave out the rest, that it stopped a render by itself
 * (tried 2026-12-16) and that the account could be closed. An AI cannot choose it: it is not in RENDER_PLACES. The work
 * there never pretends to be something else, and one that Kaggle stops is not sent again by itself.
 */
export const RENDER_PLACES = ["mine", "group", "auto", "rented"] as const;
/** The places a person can choose in the app. */
export const PERSON_PLACES = [...RENDER_PLACES, "kaggle"] as const;
export type RenderPlace = (typeof PERSON_PLACES)[number];
export type FarPlace = "rented" | "kaggle";
export const isFar = (p: RenderPlace): p is FarPlace => p === "rented" || p === "kaggle";
/** Kaggle only with the person's word that it is for data science or AI. */
export function kagglePurpose(place: RenderPlace | undefined, aiPurpose: unknown): void {
  if (place === "kaggle" && aiPurpose !== true) throw new ToolError("kaggle_render_purpose");
}
export const usesBlender = (code: string, packages: string[] = []) => /\bimport\s+bpy\b|\bfrom\s+bpy\b|\bblender\b/i.test(code) || packages.some((p) => /^bpy\b/i.test(p));

export interface PlaceChoice {
  place: RenderPlace;
  ok: boolean;
  why?: "offline" | "none" | "privacy" | "unavailable" | "hours";
  /** Kaggle: the free hours left this week. */
  hoursLeft?: number | null;
  teamId?: string;
  name?: string;
  computers?: number;
  creditsPerHour?: number;
}

/** The places to choose from now: only what this person has, each with what it costs or why it cannot. */
export async function renderPlaces(ctx: AgentContext): Promise<PlaceChoice[]> {
  const { kaggleAllowed, kaggleState } = await import("./kaggle.js");
  const [me, teams, net, blocked, quote, k] = await Promise.all([
    ctx.client.me().catch(() => null),
    ctx.client.teams().then((r) => (r.teams ?? []).filter((t) => !t.company || t.office), () => []),
    ctx.client.network().catch(() => null),
    kaggleAllowed(ctx).then(() => false, () => true),
    ctx.client.rentedTrainQuote(RENTED_CARD).catch(() => null),
    kaggleState().catch(() => null),
  ]);
  const own = (me?.nodes ?? []).filter((n) => n.online && n.inNetwork && n.capacity && (n.capacity.nativeBlender || n.capacity.containers) && n.capacity.memoryMb >= 2048).length;
  const out: PlaceChoice[] = [{ place: "mine", ok: own > 0, computers: own, ...(own ? {} : { why: "offline" as const }) }];
  for (const t of teams.slice(0, 5)) {
    const on = (t.computers ?? []).filter((c) => c.online && !c.mine).length;
    if (!(t.computers ?? []).some((c) => !c.mine)) continue;
    out.push({ place: "group", teamId: t.id, name: t.name, ok: on > 0, computers: on, ...(on ? {} : { why: "offline" as const }) });
  }
  const others = Math.max(0, Number((net as { computersLending?: number } | null)?.computersLending ?? 0) - own);
  out.push({ place: "auto", ok: !blocked && others > 0, computers: others, ...(blocked ? { why: "privacy" as const } : others ? {} : { why: "none" as const }) });
  out.push({ place: "rented", ok: !blocked && !!quote?.available, creditsPerHour: quote?.creditsPerHour, ...(blocked ? { why: "privacy" as const } : quote?.available ? {} : { why: "unavailable" as const }) });
  // Only for who connected it: the page asks what the video is for before using it.
  if (k && k.state !== "none") {
    const why = blocked ? "privacy" : k.state === "blocked" ? "unavailable" : k.gpuLeft !== null && k.gpuLeft <= 0 ? "hours" : null;
    out.push({ place: "kaggle", ok: !why, hoursLeft: k.gpuLeft, ...(why ? { why } : {}) });
  }
  return out;
}

/** The card asked for a render on a rented machine: 16 GB of memory, the cheapest there is. */
export const RENTED_CARD = "consumer";
const BLENDER_SHA256 = "32949925325bb85ee4273ea4c05841aa7abad81c5549c1543409f6824bc182fe";
/** On Kaggle: Blender's official build, checked, then the same script as on a rented machine. */
export const KAGGLE_RENDER = `import hashlib, os, subprocess, sys
os.makedirs("/tmp/bitpull", exist_ok=True)
def step(*c):
    print("BITPULL", " ".join(c)[:160], flush=True)
    subprocess.run(list(c), check=True)
step("apt-get", "update", "-qq")
step("apt-get", "install", "-y", "-qq", "--no-install-recommends", "xz-utils", "libx11-6", "libxi6", "libxxf86vm1", "libxfixes3", "libxrender1", "libxkbcommon0", "libgl1", "libegl1", "libsm6", "libice6", "libgomp1")
pack = "/tmp/bitpull/blender.tar.xz"
step("curl", "-fsSL", "--retry", "5", "-o", pack, "https://download.blender.org/release/Blender${BLENDER_FOR_RENDERS.replace(/\.\d+$/, "")}/blender-${BLENDER_FOR_RENDERS}-linux-x64.tar.xz")
h = hashlib.sha256()
with open(pack, "rb") as f:
    for b in iter(lambda: f.read(1 << 22), b""):
        h.update(b)
if h.hexdigest() != "${BLENDER_SHA256}":
    sys.exit("Blender's download is not the expected one")
os.makedirs("/tmp/bitpull/blender", exist_ok=True)
step("tar", "-xJf", pack, "-C", "/tmp/bitpull/blender", "--strip-components=1")
inp = os.environ["BITPULL_INPUT"]
env = dict(os.environ, BP_BLENDER="/tmp/bitpull/blender/blender", BP_RENDER=inp + "/render.py", BP_IN=inp, BP_WORK="/tmp/bitpull/frames", BP_OUT=os.environ["BITPULL_OUTPUT"])
sys.exit(subprocess.run([sys.executable, inp + "/renderall.py"], env=env).returncode)
`;

export interface FarScene {
  /** The self-contained .blend to send, the frames to make, and the folder where they go. */
  blend: string;
  ranges: [number, number][];
  frames: string;
}
export interface FarHooks {
  /** Asked every few seconds: stop now? */
  stopped: () => boolean;
  /** What can be stopped from another process: "kaggle:<run>" or "job:<id>". */
  started?: (handle: string) => Promise<void> | void;
  phase?: (p: "preparing" | "waiting" | "rendering") => void;
}

export async function stopFar(ctx: AgentContext, handle: string) {
  const [kind, id] = [handle.slice(0, handle.indexOf(":")), handle.slice(handle.indexOf(":") + 1)];
  if (kind === "kaggle") await (await import("./kaggle.js")).stopKaggle(id).catch(() => undefined);
  else await ctx.client.cancelJob(id).catch(() => undefined);
}

/** A rented machine is paid from its creation: the minutes to start and to stop, out of the work's own time. */
const RENTED_START_HOURS = 0.4;
/** How long the work may take for these credits, the start of the machine included in them. */
export const hoursFor = (credits: number, rate: number) => Math.max(0.2, credits / rate - RENTED_START_HOURS);
/** The least that makes sense to spend on a rented machine: its start and half an hour of work. */
export const leastRented = (rate: number) => Math.ceil(rate * (RENTED_START_HOURS + 0.5) * 100) / 100;

export interface FarWork {
  title: string;
  /** Python for Kaggle, and the command of BitPull's image on a machine. */
  kaggle?: string;
  command: string[];
  image: string;
  files: { name: string; path?: string; data?: Buffer }[];
  scripts?: { name: string; data: string }[];
  hours: number;
  gpu?: string;
  memoryMb?: number;
  packages?: string[];
  env?: Record<string, string>;
  weights?: { repo: string; revision: string; files: unknown[]; bytes: number };
}

/** Sends work to one far machine; the handle finds it again, also after BitPull was closed. */
export async function startFar(ctx: AgentContext, place: "kaggle" | "rented" | "network", o: FarWork): Promise<string> {
  if (place === "kaggle") {
    const { kaggleAllowed, startKaggle } = await import("./kaggle.js");
    await kaggleAllowed(ctx);
    const run = await startKaggle({ kind: "script", title: o.title, code: o.kaggle!, internet: true, packages: o.packages, env: o.env, maxHours: Math.min(12, o.hours + 1), inputs: [...o.files, ...(o.scripts ?? []).map((s) => ({ name: s.name, data: Buffer.from(s.data) }))], folder: join(bitpullHome(), "far", randomUUID()) });
    return `kaggle:${run.id}`;
  }
  const key = newJobKey();
  const refs: { path: string; id: string; bytes: number; partBytes: number; sha256?: string }[] = [];
  const inputs: Record<string, string> = {};
  for (const f of o.files) {
    if (f.data) {
      inputs[f.name] = f.data.toString("base64");
      continue;
    }
    const bytes = await fileSize(f.path!);
    const created = await ctx.client.createFile(Math.max(1, bytes));
    const sha256 = await uploadFile(key, f.path!, created);
    refs.push({ path: f.name, id: created.id, bytes, partBytes: created.partBytes, sha256 });
  }
  const job = await submitEncrypted(
    ctx,
    "container",
    { cpus: 4, memoryMb: o.memoryMb ?? 16_384, gpu: o.gpu ?? RENTED_CARD, timeoutSec: Math.round(Math.min(24, o.hours) * 3600), files: refs.map((r) => r.id), ...(place === "rented" ? { rented: true, trainer: true, diskMb: Math.ceil((o.weights?.bytes ?? 0) / 1e6) + 20_000 } : {}) },
    { image: o.image, command: o.command, inputs, files: refs, ...(o.weights ? { weights: { repo: o.weights.repo, revision: o.weights.revision, files: o.weights.files } } : {}) },
    place === "network" ? "mine" : "auto",
    key,
  );
  return `job:${job.id}`;
}

/** Waits for work sent with startFar and gives back the folder with its results (the caller removes it). */
export async function collectFar(ctx: AgentContext, handle: string, hours: number, h: FarHooks): Promise<{ dir: string; cost: number; /** To call once the results are in place: only then the copies elsewhere go. */ taken: () => Promise<void> }> {
  const id = handle.slice(handle.indexOf(":") + 1);
  if (handle.startsWith("kaggle:")) {
    const { followKaggle, stopKaggle, kaggleRuns } = await import("./kaggle.js");
    const watch = setInterval(() => {
      if (h.stopped()) void stopKaggle(id).catch(() => undefined);
      void kaggleRuns().then((all) => h.phase?.(all.find((x) => x.id === id)?.state === "running" ? "rendering" : "waiting"), () => undefined);
    }, 5000);
    const done = await followKaggle(id).finally(() => clearInterval(watch));
    if (done.state !== "done") throw new ToolError(done.state === "stopped" ? "stopped" : (done.error ?? "kaggle_run_failed"));
    return { dir: done.folder, cost: 0, taken: () => rm(done.folder, { recursive: true, force: true }) };
  }
  const watch = setInterval(() => void (h.stopped() && ctx.client.cancelJob(id).catch(() => undefined)), 5000);
  // The machine starts (minutes), downloads what it needs and sends the results outside the work's own time.
  const done = await waitForJob(ctx, id, (hours + 2.5) * 3600_000, 8000, (j) => h.phase?.(j.status === "running" ? "rendering" : "waiting")).finally(() => clearInterval(watch));
  if (done.status !== "done") {
    // Nobody waits for it any more: the machine must not go on being paid.
    if (!["failed", "canceled"].includes(done.status)) await ctx.client.cancelJob(id).catch(() => undefined);
    throw new ToolError(h.stopped() || done.status === "canceled" ? "stopped" : ["queued", "running"].includes(done.status) ? "far_too_long" : String((done as { error?: string }).error ?? done.status));
  }
  const r = done.result as { exitCode?: number; stderr?: string; skipped?: string[] } | null;
  const dir = join(bitpullHome(), "far", randomUUID());
  await mkdir(dir, { recursive: true });
  // What arrived is kept even when the work ended badly: frames already made are not paid twice.
  const saved = await receiveJobFiles(ctx, done, dir, { keep: true });
  // The results came in a folder of their own: up one level, as from Kaggle.
  for (const p of saved) await rename(p, join(dir, p.split(/[\\/]/).at(-1)!)).catch(() => undefined);
  if (r?.skipped?.some((f) => /\.(tar|mp4)$/.test(f))) throw new ToolError("far_results_not_sent");
  if (r?.exitCode !== 0 && !existsSync(join(dir, "frames.tar"))) {
    await rm(dir, { recursive: true, force: true });
    throw new ToolError((r?.stderr ?? "").split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 400) || "the machine did not finish the work");
  }
  return {
    dir,
    cost: Number(done.cost ?? 0),
    taken: async () => {
      await rm(dir, { recursive: true, force: true });
      await jobTaken(ctx, done);
    },
  };
}

/** Every scene rendered on one machine, the frames put in each scene's folder. Says what is missing instead of hiding it. */
export async function renderFar(ctx: AgentContext, place: FarPlace, scenes: FarScene[], o: { title: string; hours?: number; /** Already sent, before BitPull was closed. */ handle?: string }, h: FarHooks): Promise<{ cost: number; frames: number[]; secondsPerFrame: number | null }> {
  const hours = o.hours ?? (place === "kaggle" ? 8 : 6);
  let handle = o.handle;
  if (!handle) {
    const { TRAINER_IMAGE } = await import("./modellab.js");
    h.phase?.("preparing");
    // It stops by itself before its time is over, so the frames made are sent back instead of being lost.
    const job = JSON.stringify({ scenes: scenes.map((s, n) => ({ file: `${n}.blend`, ranges: s.ranges })), hours: hours * 0.9 });
    handle = await startFar(ctx, place, {
      title: o.title, ...(place === "kaggle" ? { kaggle: KAGGLE_RENDER, scripts: [{ name: "render.py", data: RENDER_SCRIPT }, { name: "renderall.py", data: RENDERALL_SCRIPT }] } : {}), command: ["sh", "/opt/bitpull/render.sh"], image: TRAINER_IMAGE, hours,
      files: [...scenes.map((s, n) => ({ name: `${n}.blend`, path: s.blend })), { name: "job.json", data: Buffer.from(job) }],
    });
    await h.started?.(handle);
  }
  const { dir, cost, taken } = await collectFar(ctx, handle, hours, h).catch((err: Error) => {
    if (place !== "kaggle" || h.stopped() || !/^(stopped|kaggle_run_failed)/.test(err.message)) throw err;
    throw new ToolError(`kaggle_render_stopped: Kaggle ended this work before the end. Do not send it there again: the person chooses another place, or decides again on their own. ${err.message}`);
  });
  const result = JSON.parse(await readFile(join(dir, "result.json"), "utf8").catch(() => "{}")) as { secondsPerFrame?: number; timeOver?: boolean; problem?: string | null };
  const frames = await unpackFrames(join(dir, "frames.tar"), scenes.map((s) => s.frames));
  await taken();
  const want = scenes.map((s) => s.ranges.reduce((n, [a, b]) => n + b - a + 1, 0));
  if (frames.some((n, i) => n < want[i]!)) throw new ToolError(`${result.timeOver ? "far_time_over" : (result.problem ?? "Some frames did not render")}: ${frames.reduce((a, b) => a + b, 0)} of ${want.reduce((a, b) => a + b, 0)} frames arrived and are kept; render again to make the others.`);
  return { cost, frames, secondsPerFrame: result.secondsPerFrame ?? null };
}

/** frames.tar → each scene's folder; only names like "0/frame_0001.png" are taken. Returns how many arrived. */
export async function unpackFrames(tar: string, into: string[]): Promise<number[]> {
  if (!existsSync(tar)) throw new ToolError("No frames came back.");
  const list = (await exec("tar", ["-tf", tar], { maxBuffer: 64 * 1024 * 1024 })).stdout.split(/\r?\n/).filter((f) => f && !/^\d{1,3}\/$/.test(f));
  if (list.some((f) => !/^\d{1,3}\/frame_\d+\.[a-z0-9]{2,4}$/i.test(f))) throw new ToolError("The frames came back with unexpected names.");
  const tmp = join(tar, "..", "unpacked");
  await mkdir(tmp, { recursive: true });
  // -m: each frame dated when it arrived, not when the archive says (2026-12-21: the far machine's clock, rounded to
  // the second, made frames look older than the scene, and "render only the missing ones" made them all again; it
  // also made CI fail).
  await exec("tar", ["-xmf", tar, "-C", tmp], { maxBuffer: 64 * 1024 * 1024 });
  const counts: number[] = [];
  for (const [n, dest] of into.entries()) {
    const from = join(tmp, String(n));
    const files = existsSync(from) ? await readdir(from) : [];
    await mkdir(dest, { recursive: true });
    const { copyFile } = await import("node:fs/promises");
    for (const f of files) await rename(join(from, f), join(dest, f)).catch(() => copyFile(join(from, f), join(dest, f)));
    counts.push(files.length);
  }
  return counts;
}
