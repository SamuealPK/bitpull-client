import { markFile } from "./aimark.js";
/**
 * Blender renders on BitPull (owner's request, 2026-12-06): "it must be extremely simple". In Projects the person
 * says "render it on BitPull" and the AI calls one action; in a terminal, `bitpull render scene.blend`.
 *
 * 1. The scene is read with the Blender of this computer (if there is one): frames, frame rate, size, engine,
 *    simulations not baked, missing files. A copy with every texture packed inside is made, so each computer that
 *    renders a part gets one self-contained file.
 * 2. The copy is uploaded once, encrypted, and shared by every part (one upload, paid once).
 * 3. The frames are split into parts that run at the same time on lending computers whose graphics card works in
 *    a container (since 2026-12-16 the person may also choose a group or a rented GPU: farrender.ts). The job image is BitPull's own
 *    (ghcr.io/samuealpk/bitpull-blender), with no network.
 * 4. The frames come back into "<scene>-render/frames" next to the scene, and become a video (Blender's own FFmpeg,
 *    or ffmpeg) when this computer can make one.
 * Spending is approved once, with the most it may cost; if the first parts show it would cost more, the rest stops.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { newJobKey, type GpuClass } from "@bitpull/core";
import { ApiError, type JobView } from "./client.js";
import { authorisedFolder, bitpullHome } from "./config.js";
import { downloadFile, fileSize, gbText, placeIn, uploadFile } from "./jobfiles.js";
import { BLENDER_IMAGE_REPO } from "./sandbox.js";
import { answerKeyRequests, explainJob, openJob, submitEncrypted, ToolError, type AgentContext } from "./tools.js";

const exec = promisify(execFile);

/** The Blender version of BitPull's image: a scene saved by a newer Blender may not open there. */
export const RENDER_BLENDER = BLENDER_FOR_RENDERS;
export const RENDER_IMAGE = `${BLENDER_IMAGE_REPO}:${RENDER_BLENDER}`;
/** What a frame may take by default on a graphics card (the approved budget); a higher limit gives every frame more time. */
const ASSUMED_SECONDS_PER_FRAME = 60;
/** The same on processors: a 1080p Cycles frame took about 2.5 minutes on a 4-core PC (2026-12-08). */
const ASSUMED_CPU_SECONDS_PER_FRAME = 300;
/** On the person's own computers nothing is paid: each frame gets this long before a part gives up. */
const OWN_SECONDS_PER_FRAME = 1800;
/** Time each part gets on top of its frames: downloading the image and the scene, starting Blender. */
const PART_START_SECONDS = 900;
/** Below this a frame cannot render: a limit that leaves less is refused before anything starts. */
const MIN_SECONDS_PER_FRAME = 10;
/** Small parts: a computer that fails or sleeps loses little, and more computers share the work (2026-12-08). */
const MAX_PARTS = 40;
const FRAMES_PER_PART_TARGET = 4;
/** With Eevee a frame takes seconds: larger parts, or starting Blender would cost more than the frames. */
const FRAMES_PER_PART_EEVEE = 24;

/** The two engines a person chooses between (2026-12-24): Eevee is quick, Cycles is the best picture. */
export const ENGINES = ["eevee", "cycles"] as const;
export type Engine = (typeof ENGINES)[number];

export interface SceneInfo {
  file: string;
  frameStart: number;
  frameEnd: number;
  fps: number;
  width: number;
  height: number;
  engine: string;
  blenderVersion?: string;
  /** Simulations whose results are not saved in the file: each computer would compute its own, differently. */
  unbaked: string[];
  /** External files the scene uses and this computer cannot find. */
  missing: string[];
  /** Linked .blend libraries (not packed into the copy). */
  libraries: string[];
  /** The self-contained copy to upload (textures packed), when Blender made one. */
  packed?: string;
  /** Read with this computer's Blender (true), or only from what the person said. */
  inspected: boolean;
}

export { findBlender } from "./blenderlocal.js";
import { hoursFor, isFar, leastRented, renderFar, RENTED_CARD, stopFar, type FarPlace, type RenderPlace } from "./farrender.js";
import { BLENDER_FOR_RENDERS } from "./blenderlocal.js";
import { eeveeWorks, findBlender, SET_ENGINE, tryEevee } from "./blenderlocal.js";

const INSPECT = `
import bpy, json, os
${SET_ENGINE}
s = bpy.context.scene
# Only the copy that is sent has the engine chosen: the person's scene stays as it is.
bitpull_engine(s, os.environ.get("BITPULL_ENGINE"))
info = {"frameStart": s.frame_start, "frameEnd": s.frame_end, "fps": round(s.render.fps / (s.render.fps_base or 1), 3),
        "width": int(s.render.resolution_x * s.render.resolution_percentage / 100), "height": int(s.render.resolution_y * s.render.resolution_percentage / 100),
        "engine": s.render.engine, "blenderVersion": bpy.app.version_string, "unbaked": [], "missing": [], "libraries": [l.filepath for l in bpy.data.libraries]}
for ob in bpy.data.objects:
    for m in ob.modifiers:
        pc = getattr(m, "point_cache", None) or getattr(getattr(m, "domain_settings", None), "point_cache", None)
        if pc is not None and not pc.is_baked:
            info["unbaked"].append(ob.name + " · " + m.type)
    for ps in getattr(ob, "particle_systems", []):
        if ps.point_cache and not ps.point_cache.is_baked and ps.settings.type == "EMITTER" and ps.settings.physics_type != "NO":
            info["unbaked"].append(ob.name + " · particles")
for img in bpy.data.images:
    if img.source in ("FILE", "SEQUENCE", "MOVIE") and not img.packed_file and img.filepath and not os.path.exists(bpy.path.abspath(img.filepath)):
        info["missing"].append(img.filepath)
out = os.environ.get("BITPULL_PACKED")
if out:
    try:
        bpy.ops.file.pack_all()
    except Exception:
        pass
    bpy.ops.wm.save_as_mainfile(filepath=out, copy=True, compress=True)
    info["packed"] = out
print("BITPULL_INFO " + json.dumps(info))
`;

/** Reads a scene with this computer's Blender and makes the self-contained copy to upload. */
export async function inspectScene(file: string, blender: string | null, workDir: string, engine?: Engine): Promise<SceneInfo> {
  if (!blender) throw new ToolError("No Blender on this computer.");
  const packed = join(workDir, `${basename(file, extname(file))}.bitpull-packed.blend`);
  const { stdout } = await exec(blender, ["-b", "--factory-startup", file, "--python-expr", INSPECT], {
    timeout: 10 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, BITPULL_PACKED: packed, ...(engine ? { BITPULL_ENGINE: engine } : {}) },
  });
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith("BITPULL_INFO "));
  if (!line) throw new ToolError("Blender could not open this scene.");
  const i = JSON.parse(line.slice("BITPULL_INFO ".length)) as Omit<SceneInfo, "file" | "inspected">;
  return { ...i, file, inspected: true, ...(existsSync(packed) ? { packed } : {}) };
}

/** "1-250", "12", "1-100,200-250" → the list of frames, or null. */
export function parseFrames(text: string | undefined, fallback: [number, number]): number[] | null {
  if (!text) return Array.from({ length: fallback[1] - fallback[0] + 1 }, (_, i) => fallback[0] + i);
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^\s*(-?\d+)\s*(?:-\s*(-?\d+)\s*)?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (b < a || b - a > 100_000) return null;
    for (let f = a; f <= b; f++) out.add(f);
  }
  return out.size ? [...out].sort((x, y) => x - y) : null;
}

/** Consecutive runs of frames split into about `parts` parts of similar size. */
export function splitFrames(frames: number[], parts: number): [number, number][] {
  const n = Math.max(1, Math.min(parts, frames.length));
  const size = Math.ceil(frames.length / n);
  const out: [number, number][] = [];
  for (let i = 0; i < frames.length; i += size) {
    const chunk = frames.slice(i, i + size);
    // A gap inside a chunk (frames like "1-10,20-30") becomes separate parts, so no frame is rendered twice.
    let start = chunk[0]!;
    for (let k = 1; k <= chunk.length; k++) {
      if (k === chunk.length || chunk[k] !== chunk[k - 1]! + 1) {
        out.push([start, chunk[k - 1]!]);
        if (k < chunk.length) start = chunk[k]!;
      }
    }
  }
  return out;
}

export interface RenderPlan {
  file: string;
  scene: SceneInfo;
  frames: number;
  parts: [number, number][];
  engine?: Engine;
  /** "none": processors (and the graphics card of a Mac rendering with its own Blender). */
  gpu: GpuClass | "none";
  /**
   * Where it runs: "mine" only the person's own computers, free; "auto" their own first, then other people's for
   * credits (owner, 2026-12-08: processors too); "group" a shared group's, free; "rented" one machine.
   */
  placement: RenderPlace;
  teamId?: string;
  where: "mine" | "mine_first" | "community" | "waiting" | "group" | FarPlace;
  /** The person's own computers that can render it now, and other people's. */
  ownComputers: string[];
  computers: number;
  /** Processors and memory each part asks for. */
  cpus: number;
  memoryMb: number;
  price: { creditsPerGpuHour?: number; creditsPerPartHour?: number };
  /**
   * The most it may cost (approved budget). Each part's time limit is cut to its share, and BitPull reserves a
   * part's credits for its whole time limit when it starts: the sum can never be passed.
   */
  maxCredits: number;
  /** Time a frame may take inside that budget. */
  secondsPerFrame: number;
  outputDir: string;
  warnings: string[];
}

const GPU_ORDER: GpuClass[] = ["consumer", "high", "power", "ultra", "datacenter", "a100", "h100", "h200", "b200"];

/**
 * This computer as it is now. The network's picture of it is up to half a minute old, and with another Blender open it
 * lends nothing for a moment: a video was refused on the Mac that had just rendered it (2026-12-25). Its own work is
 * planned anyway and waits there in line.
 */
export async function withThisComputer<N extends { id: string; online: boolean; inNetwork: boolean; capacity?: unknown }>(ctx: AgentContext, nodes: N[]): Promise<N[]> {
  const mine = nodes.find((n) => n.id === ctx.config.nodeId);
  if (!mine?.online || !mine.inNetwork || mine.capacity) return nodes;
  const { detectCapacity, lendingAllowed } = await import("./worker.js");
  const now = await lendingAllowed(ctx.config.lending);
  if (!now.own && !["blender_running", "memory_pressure"].includes(now.reason ?? "")) return nodes;
  const { selectSandbox } = await import("./sandbox.js");
  const { sandbox } = ctx.config.lending.containers ? await selectSandbox(ctx.config.lending.sandbox) : { sandbox: null };
  const capacity = await detectCapacity(ctx.config.lending, ctx.config.ollamaUrl, sandbox).catch(() => null);
  return capacity ? nodes.map((n) => (n === mine ? { ...n, capacity } : n)) : nodes;
}

/** How long a render waits for the person's own computers when they are on but busy. */
const BUSY_WAIT_MS = 10 * 60_000;
let busyPollMs = 10_000;
/** Shorter waits in the tests. */
export const busyPollInTests = (ms: number) => void (busyPollMs = ms);

/** One of the person's computers is on and in the network, but offers nothing at this moment. */
async function ownComputerBusy(ctx: AgentContext): Promise<boolean> {
  const me = await ctx.client.me().catch(() => null);
  return !!me?.nodes?.some((n) => n.online && n.inNetwork && !n.capacity);
}

/** Plans a render: reads the scene, chooses the parts and the card, and says what it may cost. Spends nothing. */
export async function planRender(ctx: AgentContext, input: { file: string; frames?: string; gpu?: GpuClass; maxCredits?: number; placement?: RenderPlace; teamId?: string; engine?: Engine }, opts: { typedByPerson?: boolean } = {}): Promise<RenderPlan> {
  const file = input.file;
  if (!/\.blend$/i.test(file)) throw new ToolError("Give a Blender scene (a .blend file).");
  // A file the person typed in a terminal is theirs to send; an AI may use only authorised folders.
  const real = opts.typedByPerson ? (existsSync(file) ? file : null) : await authorisedFolder(ctx.config, file);
  if (!real) throw new ToolError(`${file} is not inside a folder you authorised in BitPull.`);
  const placement = input.placement ?? "auto";
  const paid = placement === "auto";
  if (input.engine === "eevee" && placement !== "mine") throw new ToolError("eevee_own_only: Eevee renders only on the person's own computers. Choose their computers, or Cycles.");
  // Other people's graphics cards need a plan that includes them (Base: consumer cards; Pro, Max: all). The person's
  // own computers and other people's processors need no plan (owner, 2026-12-08). Checked before anything is read.
  const [me, plans] = await Promise.all([ctx.client.me().catch(() => null), ctx.client.plans().catch(() => null)]);
  if (!me) throw new ToolError("BitPull did not answer with your account, so the render cannot be planned: nothing was sent or spent. Try again in a minute.");
  if (!plans && paid) throw new ToolError("BitPull did not answer with your plan and the prices, so the render cannot be priced: nothing was sent or spent. Try again in a minute, or render only on your own computers (placement mine, free).");
  const myPlan = (plans as { plans?: { id: string; maxGpu: string }[] } | null)?.plans?.find((p) => p.id === me?.plan);
  const maxGpu = myPlan?.maxGpu as GpuClass | "none" | undefined;
  if (input.gpu && paid) {
    if (maxGpu === "none") throw new ToolError("Other people's graphics cards need a plan that includes them (Base: consumer cards; Pro, Max: all): https://bitpull.cloud/#prices. Without one, render on your own computers for free (placement mine), or on other people's processors for credits (leave out gpu).");
    if (maxGpu && GPU_ORDER.indexOf(input.gpu) > GPU_ORDER.indexOf(maxGpu)) throw new ToolError(`Your plan allows GPUs up to "${maxGpu}": choose that card, or Pro/Max for faster ones (https://bitpull.cloud/#prices).`);
  }
  const work = join(bitpullHome(), "renders", "tmp");
  await mkdir(work, { recursive: true });
  const blender = await findBlender();
  let scene: SceneInfo;
  const warnings: string[] = [];
  if (blender) {
    scene = await inspectScene(real, blender, work, input.engine);
  } else {
    if (!input.frames) throw new ToolError("Blender is not installed on this computer, so BitPull cannot read the scene's frames: say which frames to render (for example 1-250), or install Blender (blender.org).");
    scene = { file: real, frameStart: 1, frameEnd: 1, fps: 24, width: 0, height: 0, engine: "CYCLES", unbaked: [], missing: [], libraries: [], inspected: false };
    warnings.push("Blender is not on this computer: textures outside the .blend file cannot be packed, and the video cannot be made here (you get the frames).");
  }
  const eevee = input.engine === "eevee";
  if (eevee && !blender) throw new ToolError("eevee_needs_blender: Eevee needs Blender on this computer. Install it, or choose Cycles.");
  if (scene.engine !== "CYCLES" && !eevee) warnings.push(`The scene uses ${scene.engine}: only Cycles renders on the GPUs of other computers; EEVEE needs a display and may fail there. Switch to Cycles for the best result.`);
  if (scene.unbaked.length) warnings.push(`Simulations not baked (${scene.unbaked.slice(0, 5).join(", ")}): bake them first (Physics › Bake All), otherwise each computer computes its own and the parts will not match.`);
  if (scene.missing.length) warnings.push(`Missing files: ${scene.missing.slice(0, 5).join(", ")}.`);
  if (scene.libraries.length) warnings.push("The scene links other .blend files: make them local first (File › External Data / Library Override), they are not sent.");
  if (scene.blenderVersion && cmpVersion(scene.blenderVersion, RENDER_BLENDER) > 0) warnings.push(`Saved with Blender ${scene.blenderVersion}, newer than the ${RENDER_BLENDER} that renders it: save it with ${RENDER_BLENDER} if something looks wrong.`);
  const frames = parseFrames(input.frames, [scene.frameStart, scene.frameEnd]);
  if (!frames) throw new ToolError(`Frames "${input.frames}" are not valid: write them like 1-250, or 1-100,200-250.`);

  const outputDir = join(dirname(real), `${basename(real, extname(real))}-render`);
  if (isFar(placement)) {
    // One machine with a graphics card renders everything: no parts to share out.
    const quote = placement === "rented" ? await ctx.client.rentedTrainQuote(RENTED_CARD) : null;
    if (quote && !quote.available) throw new ToolError("No graphics card is free to rent right now: try later, or choose another place.");
    const rate = quote?.creditsPerHour ?? 0;
    const maxCredits = rate ? round2(input.maxCredits ?? rate * 6) : 0;
    if (rate && maxCredits < leastRented(rate)) throw new ToolError(`A rented graphics card needs at least ${leastRented(rate)} credits for a render: its start and half an hour of work.`);
    return { file: real, scene, frames: frames.length, parts: splitFrames(frames, 1), gpu: RENTED_CARD, placement, where: placement, ownComputers: [], computers: 1, cpus: 4, memoryMb: 16_384, price: rate ? { creditsPerGpuHour: rate } : {}, maxCredits, secondsPerFrame: OWN_SECONDS_PER_FRAME, outputDir, warnings };
  }
  let teamId = input.teamId;
  let helpers: string[] = [];
  if (placement === "group") {
    const teams = (await ctx.client.teams()).teams.filter((t) => !t.company || t.office);
    const team = teamId ? teams.find((t) => t.id === teamId) : (teams.find((t) => t.computers.some((c) => c.online && !c.mine)) ?? teams[0]);
    if (!team) throw new ToolError("You are not in a shared group yet (Panel › Groups).");
    teamId = team.id;
    helpers = team.computers.filter((c) => c.online).map((c) => c.name ?? c.member);
    if (!helpers.length) throw new ToolError(`No computer of the group ${team.name} is on now: ask its members to open BitPull, or choose another place.`);
  }

  // Processors by default: every computer can take them. A graphics card class only when asked.
  const gpu: GpuClass | "none" = input.gpu ?? "none";
  const memoryMb = renderMemoryMb(scene.width, scene.height);
  // The person's own computers that can render it: with Blender installed (processors, or a Mac's own card), or a
  // sandbox that runs BitPull's amd64 image (natively, or with Rosetta on a Mac), with the memory a part needs.
  // Not tried here yet, or it failed some time ago: tried now, waiting for it five minutes at most.
  if (eevee && !(await eeveeWorks())) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([tryEevee({ now: true }).catch(() => undefined), new Promise((r) => (timer = setTimeout(r, 5 * 60_000)))]);
    clearTimeout(timer);
  }
  const here = eevee && !!(await eeveeWorks());
  const canRender = (c: NonNullable<(typeof me.nodes)[number]["capacity"]>, id?: string) => eevee ? !!c.nativeBlender && c.memoryMb >= memoryMb && (!!c.eevee || (here && id === ctx.config.nodeId)) :
    (gpu === "none" && !!c.nativeBlender) ||
    (c.containers && (!c.platforms || c.platforms.includes("linux/amd64")) && c.memoryMb >= memoryMb && (gpu === "none" || !!c.containerGpu));
  const nodes = placement === "group" ? [] : await withThisComputer(ctx, me.nodes ?? []);
  const own = nodes.filter((n) => n.online && n.inNetwork && n.capacity && canRender(n.capacity, n.id));
  // On, but doing something else for a moment: never told as "cannot use Eevee" (2026-12-25).
  if (eevee && !own.length && nodes.some((n) => n.online && n.inNetwork && !n.capacity)) throw new ToolError("eevee_computer_busy: the person's computers that are on are busy or do not work for BitPull right now (another Blender open, memory full, or lending off). Nothing is wrong with Eevee: try again in a minute.");
  if (eevee && !own.length) throw new ToolError("eevee_no_computer: none of the person's computers that are on can use Eevee (Blender installed, a graphics card, BitPull 1.78.0 or later). A computer where the test failed tries again by itself. Turn one on, or choose Cycles.");
  if (placement === "mine" && !own.length) {
    const mine = (me.nodes ?? []).filter((n) => n.inNetwork);
    const why = mine.length
      ? mine.map((n) => `${n.name ?? "a computer"}: ${!n.online ? "offline" : !n.capacity ? "not lending (app closed, or lending off or paused)" : !n.capacity.containers && !n.capacity.nativeBlender ? "no Docker or Apple Container, and no Blender installed" : n.capacity.memoryMb < memoryMb ? `lends ${n.capacity.memoryMb} MB of memory, a part needs ${memoryMb} MB` : "cannot run BitPull's Blender image"}`).join("; ")
      : "no computer is in your network yet (Panel › My network)";
    throw new ToolError(`None of your computers can render this now: ${why}.`);
  }
  const cpus = own.length ? Math.max(1, Math.min(8, ...own.map((n) => Math.floor(n.capacity!.cpus) || 1))) : 2;
  const net = placement === "auto" ? await ctx.client.network().catch(() => null) : null;
  const counts = (net as { gpus?: Record<string, number> } | null)?.gpus ?? {};
  const community = !paid ? 0 : gpu === "none" ? Math.max(0, Number(net?.computersLending ?? 0) - own.length) : GPU_ORDER.filter((g) => GPU_ORDER.indexOf(g) >= GPU_ORDER.indexOf(gpu)).reduce((n, g) => n + Number(counts[g] ?? 0), 0);
  const computers = own.length + community + helpers.length;
  const rates = (plans as { rates?: { gpuHour?: Record<string, number>; cpuCoreHour?: number; ramGbHour?: number } } | null)?.rates;
  const rate = gpu === "none" ? cpus * Number(rates?.cpuCoreHour) + (memoryMb / 1024) * Number(rates?.ramGbHour) : Number(rates?.gpuHour?.[gpu]);
  if (placement === "auto" && (!Number.isFinite(rate) || rate <= 0)) throw new ToolError(`BitPull's price list has no price for "${gpu}" ${gpu === "none" ? "processors" : "graphics cards"} now, so the render cannot be priced: nothing was sent or spent. Try again in a minute, or choose another card.`);
  const where: RenderPlan["where"] = placement === "mine" || placement === "group" ? placement : own.length ? "mine_first" : community > 0 ? "community" : "waiting";
  const price: RenderPlan["price"] = gpu === "none" ? { creditsPerPartHour: round2(rate) } : { creditsPerGpuHour: rate };
  // Small parts, a few per computer: whoever is free takes the next one.
  const parts = splitFrames(frames, Math.min(MAX_PARTS, frames.length, Math.max(Math.ceil(frames.length / (eevee ? FRAMES_PER_PART_EEVEE : FRAMES_PER_PART_TARGET)), computers * 2, 2)));
  const { maxCredits, secondsPerFrame } =
    !paid ? { maxCredits: 0, secondsPerFrame: OWN_SECONDS_PER_FRAME } : renderBudget(frames.length, parts.length, rate, input.maxCredits, gpu === "none" ? ASSUMED_CPU_SECONDS_PER_FRAME : ASSUMED_SECONDS_PER_FRAME);
  return { file: real, scene, frames: frames.length, parts, gpu, placement, ...(eevee ? { engine: "eevee" as const } : {}), ...(teamId ? { teamId } : {}), where, ownComputers: placement === "group" ? helpers : own.map((n) => n.name ?? "a computer"), computers, cpus, memoryMb, price, maxCredits, secondsPerFrame, outputDir, warnings };
}

/**
 * Memory a part asks for, from the picture's size: a 1080p Cycles frame peaked at 1.6–1.9 GB while saving (2026-12-08).
 * In whole 512 MB steps; 4 GB when the size is unknown.
 */
export function renderMemoryMb(width: number, height: number): number {
  if (!width || !height) return 4096;
  const mb = 1536 + width * height * 0.0006;
  return Math.min(32_768, Math.ceil(mb / 512) * 512);
}

/**
 * The budget of a render. By default every frame may take ASSUMED_SECONDS_PER_FRAME; with a limit chosen by the
 * person, the time a frame may take is what that limit pays for. Either way the parts' time limits, which BitPull
 * reserves in credits when each part starts, add up to at most the budget.
 */
export function renderBudget(frames: number, parts: number, rate: number, limit?: number, assumed = ASSUMED_SECONDS_PER_FRAME): { maxCredits: number; secondsPerFrame: number } {
  const startSeconds = parts * PART_START_SECONDS;
  if (limit === undefined) return { maxCredits: round2((((frames * assumed + startSeconds) / 3600) * rate)), secondsPerFrame: assumed };
  const secondsPerFrame = Math.floor(((limit * 3600) / rate - startSeconds) / frames);
  if (secondsPerFrame < MIN_SECONDS_PER_FRAME) {
    const least = round2(((frames * MIN_SECONDS_PER_FRAME + startSeconds) / 3600) * rate + 0.005);
    throw new ToolError(`A limit of ${limit} credits leaves less than ${MIN_SECONDS_PER_FRAME} seconds a frame for ${frames} frames in ${parts} parts: give at least ${least} credits, or fewer frames.`);
  }
  return { maxCredits: round2(limit), secondsPerFrame };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
function cmpVersion(a: string, b: string): number {
  const pa = a.split(/[.\s]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.\s]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

// ---- running ----------------------------------------------------------------------------------------------

export interface RenderState {
  id: string;
  file: string;
  state: "uploading" | "rendering" | "assembling" | "done" | "failed" | "stopped";
  frames: number;
  framesDone: number;
  parts: { range: [number, number]; jobId?: string; status: string; seconds?: number; cost?: number; error?: string; computer?: string; phase?: string; waiting?: string; memoryMb?: number; tries?: number; /** On a rented GPU: what to stop. */ far?: string }[];
  where: RenderPlan["where"];
  maxCredits: number;
  spent: number;
  outputDir: string;
  video?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
  /** The process that follows it (from 0.1.63): a render whose process is gone is not running. */
  pid?: number;
}

/**
 * Whether this computer is rendering for its owner right now (any process): it then lends nothing to others, so a
 * job of someone else never lands in the middle of the owner's own render (second video test, 2026-12-09).
 */
export async function ownRenderRunning(): Promise<boolean> {
  if (running.size) return true;
  const day = Date.now() - 24 * 3600_000;
  return (await renderStates()).some((r) => !r.finishedAt && ["uploading", "rendering", "assembling"].includes(r.state) && Date.parse(r.startedAt) > day && !!r.pid && pidAlive(r.pid));
}
const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const stateFile = () => join(bitpullHome(), "renders", "renders.json");
async function saveStates(all: RenderState[]) {
  await mkdir(dirname(stateFile()), { recursive: true });
  await writeFile(stateFile(), JSON.stringify(all.slice(-20), null, 2));
}
export async function renderStates(): Promise<RenderState[]> {
  try {
    return JSON.parse(await readFile(stateFile(), "utf8")) as RenderState[];
  } catch {
    return [];
  }
}

/** Renders running in this app, so their state can be read and stopped. */
const running = new Map<string, { state: RenderState; stop: () => void }>();
export const rendersRunning = () => running.size;
/**
 * A stop asked from another process (the app stopping a render the terminal started, 2026-12-09: `render_stop`
 * answered `stopped: false`): a file the render's own loop checks every few seconds.
 */
const stopFile = (id: string) => join(bitpullHome(), "renders", `stop-${id.replace(/[^a-z0-9-]/gi, "")}`);

/** Starts a planned render in the background; the state says how far it is (`renderStatus`). */
export async function startRender(ctx: AgentContext, plan: RenderPlan, onUpdate?: (s: RenderState) => void): Promise<RenderState> {
  const state: RenderState = {
    id: randomUUID(),
    file: plan.file,
    state: "uploading",
    frames: plan.frames,
    framesDone: 0,
    parts: plan.parts.map((range) => ({ range, status: "waiting" })),
    where: plan.where,
    maxCredits: plan.maxCredits,
    spent: 0,
    outputDir: plan.outputDir,
    startedAt: new Date().toISOString(),
    pid: process.pid,
  };
  let stopped = false;
  const all = await renderStates();
  const save = async () => {
    const list = (await renderStates()).filter((r) => r.id !== state.id);
    await saveStates([...list, state]).catch(() => undefined);
    onUpdate?.(state);
  };
  running.set(state.id, { state, stop: () => (stopped = true) });
  await saveStates([...all, state]);
  const done = (async () => {
    const key = newJobKey();
    const jobs: string[] = [];
    try {
      if (isFar(plan.placement)) {
        await farRender(ctx, plan, state, () => stopped || existsSync(stopFile(state.id)), save);
        return;
      }
      // One upload of the self-contained scene, encrypted with the render's key, read by every part.
      const scene = plan.scene.packed ?? plan.file;
      const bytes = await fileSize(scene);
      const over = () => stopped || existsSync(stopFile(state.id));
      let limits = await ctx.client.fileLimits(plan.placement === "mine" ? "mine" : "auto");
      // No room at all because the person's computers are busy for a moment, not because the scene is large: "more than
      // one job can carry now (1 MB)" was said of every scene right after a preview (2026-12-26).
      for (const until = Date.now() + BUSY_WAIT_MS; limits.enabled && !limits.maxBytes && limits.limitedBy === "computers" && plan.placement === "mine" && Date.now() < until && !over() && (await ownComputerBusy(ctx)); ) {
        await new Promise((r) => setTimeout(r, busyPollMs));
        limits = await ctx.client.fileLimits("mine");
      }
      if (over()) {
        state.state = "stopped";
        return;
      }
      if (limits.enabled && !limits.maxBytes && limits.limitedBy === "computers") throw new ToolError("None of the computers that can render this is free now (another Blender open, memory full, or the BitPull app closed): try again in a few minutes.");
      if (!limits.enabled || bytes > limits.maxBytes) throw new ToolError(`The scene is ${gbText(bytes)}: more than one job can carry now (${gbText(limits.maxBytes)}).`);
      const created = await ctx.client.createFile(Math.max(1, bytes), true);
      const sha256 = await uploadFile(key, scene, created);
      const ref = { path: "scene.blend", id: created.id, bytes, partBytes: created.partBytes, sha256 };
      state.state = "rendering";
      await save();
      // One job per part: the person's own computers take them first (free), then, with placement auto, other
      // people's. BitPull's amd64 image (Macs run it with Rosetta), or the Blender installed on one of the person's
      // own computers (native, processors only: a Mac uses its own graphics card there).
      const submitPart = async (p: RenderState["parts"][number]) => {
        const frames = p.range[1] - p.range[0] + 1;
        // The part's share of the budget: BitPull reserves its credits for this time, and stops it there.
        const timeoutSec = Math.min(24 * 3600, partSeconds(frames, plan.secondsPerFrame));
        p.memoryMb ??= plan.memoryMb;
        const send = () => submitEncrypted(
          ctx,
          "container",
          { cpus: plan.cpus, memoryMb: p.memoryMb!, gpu: plan.gpu, timeoutSec, files: [created.id], platforms: ["linux/amd64"], ...(plan.gpu === "none" && plan.placement !== "group" ? { native: "blender" as const, ...(plan.engine === "eevee" ? { nativeOnly: true } : {}) } : {}) },
          { image: RENDER_IMAGE, command: ["blender", "-b", "--factory-startup", "/work/scene.blend", "-P", "/opt/bitpull/render.py", "--", "--start", String(p.range[0]), "--end", String(p.range[1])], inputs: {}, files: [ref] },
          plan.placement === "group" ? "team" : plan.placement === "mine" ? "mine" : "auto",
          key,
          plan.teamId,
        );
        let job: Awaited<ReturnType<typeof send>>;
        for (const until = Date.now() + BUSY_WAIT_MS; ; ) {
          try {
            job = await send();
            break;
          } catch (err) {
            // The person's computer is on but takes nothing for a moment (memory, another Blender): the part waits for it.
            if (!(err instanceof ApiError && err.code === "no_network_computer") || plan.placement !== "mine" || Date.now() > until || !(await ownComputerBusy(ctx))) throw err;
            p.waiting = "Waiting for your computer: it is busy for a moment (another Blender open, or memory full).";
            await save();
            await new Promise((r) => setTimeout(r, busyPollMs));
            if (over()) {
              stopped = true;
              return;
            }
          }
        }
        p.waiting = undefined;
        p.jobId = job.id;
        p.status = job.status;
        p.error = undefined;
        jobs.push(job.id);
      };
      for (const p of state.parts) {
        if (stopped) break;
        await submitPart(p);
      }
      await save();
      await mkdir(join(plan.outputDir, "frames"), { recursive: true });
      // Follow every part: hand over the key when a computer takes one, save its frames when it is done.
      while (!stopped && state.parts.some((p) => p.jobId && !["done", "failed", "canceled"].includes(p.status))) {
        if (existsSync(stopFile(state.id))) {
          stopped = true;
          break;
        }
        // All open parts in one request (their results only for the ones that ended).
        const open = state.parts.filter((p) => p.jobId && !["done", "failed", "canceled"].includes(p.status));
        let views: Map<string, JobView>;
        try {
          views = new Map((await ctx.client.jobsByIds(open.map((p) => p.jobId!))).jobs.map((j) => [j.id, j]));
        } catch (err) {
          if (err instanceof ApiError && err.status < 500) throw err;
          views = new Map();
        }
        for (const p of open) {
          let job = views.get(p.jobId!);
          if (!job) continue;
          try {
            if (job.status === "done" || job.status === "failed") job = await ctx.client.getJob(p.jobId!);
          } catch (err) {
            if (err instanceof ApiError && err.status < 500) throw err;
            continue;
          }
          await answerKeyRequests(ctx, job, key);
          p.status = job.status;
          // Where it runs and why it waits, for render_status (2026-12-08).
          p.computer = job.runs?.[0]?.computer;
          p.phase = job.runs?.[0]?.phase ?? undefined;
          p.waiting = job.waiting;
          if (job.status === "done") {
            const opened = await openJob(ctx, job);
            const r = opened.result as { exitCode?: number; stderr?: string; oomKilled?: boolean; killed?: boolean; outputs?: Record<string, string>; files?: { path: string; id: string; bytes: number; partBytes: number; sha256?: string }[] } | null;
            // Out of memory: the part again, asking twice the memory (it goes to a computer that has it), twice at most.
            if ((r?.oomKilled || (r?.killed && r.exitCode === 137)) && (p.tries ?? 0) < 2 && (p.memoryMb ?? plan.memoryMb) * 2 <= 32_768) {
              p.tries = (p.tries ?? 0) + 1;
              p.memoryMb = (p.memoryMb ?? plan.memoryMb) * 2;
              p.cost = round2((p.cost ?? 0) + Number(job.cost ?? 0));
              state.spent = round2(state.spent + Number(job.cost ?? 0));
              await submitPart(p);
              continue;
            }
            const saved = await saveFrames(ctx, plan.outputDir, key, r, p.range);
            // Saved on this computer: BitPull's server need not keep the result any longer (lighter database).
            void ctx.client.jobReceived(p.jobId!).catch(() => undefined);
            p.cost = Number(job.cost ?? 0);
            state.spent = round2(state.spent + p.cost);
            const report = Object.entries(r?.outputs ?? {}).find(([k]) => k.startsWith("render-report"));
            if (report) {
              try {
                const rep = JSON.parse(Buffer.from(report[1], "base64").toString()) as { frames?: { seconds: number }[] };
                p.seconds = round2((rep.frames ?? []).reduce((n, f) => n + f.seconds, 0));
              } catch {}
            }
            const want = p.range[1] - p.range[0] + 1;
            // Also a part broken off halfway on the person's own computer (its lending rules changed, Docker restarted): one
            // such part made the whole scene fail at the end (2026-12-24). On paid computers a part that ran out of time is
            // not bought twice by itself.
            if ((r?.exitCode === 0 || state.maxCredits === 0) && saved > 0 && saved < want && (p.tries ?? 0) < 2) {
              // Some frames never arrived (too big to send, or skipped): the part again, never a video with holes (2026-12-09).
              p.tries = (p.tries ?? 0) + 1;
              p.cost = round2((p.cost ?? 0) + Number(job.cost ?? 0));
              state.spent = round2(state.spent + Number(job.cost ?? 0));
              await submitPart(p);
              continue;
            }
            if (r?.exitCode !== 0 || saved < want) {
              p.status = "failed";
              p.error = saved && saved < want
                ? `Only ${saved} of the ${want} frames ${p.range[0]}–${p.range[1]} arrived.`
                : (explainJob(opened).problem ?? ((r?.stderr ?? "").split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 300) || "Blender did not write the frames."));
            } else state.framesDone += saved;
            // The approved budget: if the parts done so far show the rest would cost more, the rest stops.
            const doneParts = state.parts.filter((x) => x.status === "done");
            const doneFrames = doneParts.reduce((n, x) => n + x.range[1] - x.range[0] + 1, 0);
            if (doneFrames && state.spent / doneFrames * state.frames > state.maxCredits * 1.05) {
              stopped = true;
              state.error = `The first parts show the whole render would cost about ${round2((state.spent / doneFrames) * state.frames)} credits, more than the ${state.maxCredits} approved: stopped. Ask again with a higher limit (maxCredits, or --max-credits in the terminal), fewer frames or fewer samples.`;
            }
          } else if (job.status === "failed" && (p.tries ?? 0) < 2 && job.error !== "no_network_computer") {
            // Lost three times (computers asleep or switched off): once more, from the start of the queue.
            p.tries = (p.tries ?? 0) + 1;
            await submitPart(p);
          } else if (job.status === "failed" || job.status === "canceled") {
            p.error = job.error === "no_network_computer" ? "None of your computers took this part in time: check that one is on, lending and in your network." : (job.error ?? job.status);
          }
        }
        await save();
        await new Promise((r) => setTimeout(r, 5000));
      }
      if (stopped) {
        for (const p of state.parts) if (p.jobId && !["done", "failed", "canceled"].includes(p.status)) await ctx.client.cancelJob(p.jobId).catch(() => undefined);
        state.state = "stopped";
      } else if (state.parts.some((p) => p.status !== "done")) {
        state.state = "failed";
        state.error = state.parts.find((p) => p.error)?.error ?? "Some parts did not finish.";
      } else {
        await finishVideo(plan, state, save);
      }
    } catch (err) {
      state.state = "failed";
      state.error = (err as Error).message.slice(0, 400);
      for (const id of jobs) await ctx.client.cancelJob(id).catch(() => undefined);
    } finally {
      state.finishedAt = new Date().toISOString();
      await save();
      // In the person's Slack, if they asked for render notifications on their account page (2026-12-12).
      if (state.state === "done" || state.state === "failed") void (ctx.client as { notify?: (e: "render", t: string) => Promise<unknown> }).notify?.("render", state.state === "done" ? `BitPull render of "${basename(plan.file)}" is done${state.video ? `: ${basename(state.video)}` : ""}.` : `BitPull render of "${basename(plan.file)}" failed: ${String(state.error ?? "").slice(0, 200)}`)?.catch(() => undefined);
      running.delete(state.id);
      await rm(stopFile(state.id), { force: true }).catch(() => undefined);
      if (plan.scene.packed) await rm(plan.scene.packed, { force: true }).catch(() => undefined);
    }
  })();
  void done;
  return state;
}

/** A whole render on one machine, rented for it. */
async function farRender(ctx: AgentContext, plan: RenderPlan, state: RenderState, stopped: () => boolean, save: () => Promise<void>) {
  const part = state.parts[0]!;
  state.state = "rendering";
  await save();
  try {
    const done = await renderFar(ctx, plan.placement === "kaggle" ? "kaggle" : "rented", [{ blend: plan.scene.packed ?? plan.file, ranges: plan.parts, frames: join(plan.outputDir, "frames") }], { title: basename(plan.file), ...(plan.price.creditsPerGpuHour ? { hours: hoursFor(plan.maxCredits, plan.price.creditsPerGpuHour) } : {}) }, {
      stopped,
      started: async (handle) => {
        part.far = handle;
        await save();
      },
      phase: (p) => {
        part.phase = p;
        part.status = p === "rendering" ? "running" : "queued";
      },
    });
    for (const p of state.parts) p.status = "done";
    state.spent = round2(done.cost);
    state.framesDone = done.frames[0]!;
    await finishVideo(plan, state, save);
  } catch (err) {
    if (!stopped() && (err as Error).message !== "stopped") throw err;
    state.state = "stopped";
  }
}

/** The frames put together into a video, marked as AI-generated (EU AI Act art. 50, 2026-12-11). */
async function finishVideo(plan: RenderPlan, state: RenderState, save: () => Promise<void>) {
  state.state = "assembling";
  await save();
  state.video = (await makeVideo(join(plan.outputDir, "frames"), join(plan.outputDir, `${basename(plan.file, extname(plan.file))}.mp4`), plan.scene.fps).catch(() => null)) ?? undefined;
  if (state.video) await markFile(state.video);
  state.state = "done";
}

/** A part's time limit: its frames at the budget's pace, and the time to start. */
const partSeconds = (frames: number, secondsPerFrame: number) => Math.ceil(frames * secondsPerFrame + PART_START_SECONDS);

/** Saves a part's frames (small ones come inline, big ones as encrypted files); returns how many frames arrived. */
async function saveFrames(ctx: AgentContext, outputDir: string, key: Buffer, r: { outputs?: Record<string, string>; files?: { path: string; id: string; bytes: number; partBytes: number; sha256?: string }[] } | null, range?: [number, number]): Promise<number> {
  const dir = join(outputDir, "frames");
  let n = 0;
  // Only frames of this part count: a part "done" with fewer frames than asked is done again.
  const inRange = (path: string) => {
    const m = /^frame_(\d+)\.[a-z0-9]+$/i.exec(path);
    return !!m && (!range || (Number(m[1]) >= range[0] && Number(m[1]) <= range[1]));
  };
  for (const [path, b64] of Object.entries(r?.outputs ?? {})) {
    if (!inRange(path)) continue;
    const dest = placeIn(dir, path);
    if (!dest) continue;
    await writeFile(dest, Buffer.from(b64, "base64"));
    n++;
  }
  for (const f of r?.files ?? []) {
    if (!inRange(f.path)) continue;
    const dest = placeIn(dir, f.path);
    if (!dest) continue;
    const links = await ctx.client.getFile(f.id);
    await downloadFile(key, links.urls, f, dest);
    await ctx.client.deleteFile(f.id).catch(() => undefined);
    n++;
  }
  return n;
}

const VIDEO = `
import bpy, os, sys
args = sys.argv[sys.argv.index("--") + 1:]
src, out, fps = args[0], args[1], float(args[2])
files = sorted(f for f in os.listdir(src) if f.startswith("frame_"))
s = bpy.context.scene
s.sequence_editor_create()
first = os.path.join(src, files[0])
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
strip = seq.new_image("frames", first, 1, 1)
for f in files[1:]:
    strip.elements.append(f)
img = bpy.data.images.load(first)
s.render.resolution_x, s.render.resolution_y = img.size[0], img.size[1]
# The pictures already have their look (AgX): once more on top of it made the finished video grey (2026-12-25).
s.view_settings.view_transform = "Standard"
s.render.resolution_percentage = 100
s.render.fps = max(1, round(fps)); s.render.fps_base = s.render.fps / fps if fps else 1
s.frame_start, s.frame_end = 1, len(files)
# Blender 5 chooses a video with media_type first; older versions have FFMPEG among the image formats.
if hasattr(s.render.image_settings, "media_type"):
    s.render.image_settings.media_type = "VIDEO"
s.render.image_settings.file_format = "FFMPEG"
s.render.ffmpeg.format = "MPEG4"; s.render.ffmpeg.codec = "H264"; s.render.ffmpeg.constant_rate_factor = "HIGH"
s.render.filepath = out
bpy.ops.render.render(animation=True)
`;

/** The frames as a video: with this computer's Blender (it carries FFmpeg), or ffmpeg; null when neither is here. */
export async function makeVideo(frames: string, out: string, fps: number): Promise<string | null> {
  const files = (await readdir(frames)).filter((f) => /^frame_\d+\.(png|jpg|jpeg|exr|tif|tiff)$/i.test(f));
  if (!files.length) return null;
  const blender = await findBlender();
  if (blender) {
    const script = join(tmpdir(), `bitpull-video-${randomUUID()}.py`);
    await writeFile(script, VIDEO);
    try {
      await exec(blender, ["-b", "--factory-startup", "-P", script, "--", frames, out, String(fps || 24)], { timeout: 60 * 60_000, maxBuffer: 16 * 1024 * 1024 });
      // Blender adds the frame range to a movie's name when the path has no extension it knows: find what it wrote.
      if (existsSync(out)) return out;
      const made = (await readdir(dirname(out))).find((f) => f.startsWith(basename(out, ".mp4")) && f.endsWith(".mp4"));
      return made ? join(dirname(out), made) : null;
    } finally {
      await rm(script, { force: true });
    }
  }
  const ext = extname(files[0]!);
  const first = Math.min(...files.map((f) => Number(/(\d+)/.exec(f)![1])));
  return new Promise((resolve) => {
    const p = spawn("ffmpeg", ["-y", "-framerate", String(fps || 24), "-start_number", String(first), "-i", join(frames, `frame_%04d${ext}`), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16", out], { stdio: "ignore" });
    p.on("error", () => resolve(null));
    p.on("close", (code) => resolve(code === 0 ? out : null));
  });
}

export async function renderStatus(id?: string): Promise<RenderState | RenderState[]> {
  if (id) {
    const live = running.get(id)?.state;
    if (live) return live;
    const r = (await renderStates()).find((x) => x.id === id);
    if (!r) throw new ToolError("No render with this id.");
    return r;
  }
  const list = await renderStates();
  return list.map((r) => running.get(r.id)?.state ?? r).slice(-5);
}

/**
 * Stops a render wherever it was started (this app, the terminal, another AI): in this process at once; otherwise its
 * own loop sees the stop file within seconds, and its open parts are canceled here too, so nothing keeps running even
 * if that process is gone. Returns false only when no render has this id or it already ended.
 */
export async function stopRender(id: string, ctx?: AgentContext): Promise<boolean> {
  const r = running.get(id);
  if (r) {
    r.stop();
    return true;
  }
  const saved = (await renderStates()).find((x) => x.id === id);
  if (!saved || ["done", "failed", "stopped"].includes(saved.state)) return false;
  await mkdir(dirname(stopFile(id)), { recursive: true });
  await writeFile(stopFile(id), new Date().toISOString());
  if (ctx) for (const p of saved.parts) {
    if (p.far) await stopFar(ctx, p.far);
    if (p.jobId && !["done", "failed", "canceled"].includes(p.status)) await ctx.client.cancelJob(p.jobId).catch(() => undefined);
  }
  return true;
}

/** A short text of the plan, for the person's approval and the terminal. */
export function planText(p: RenderPlan): string {
  const device = p.gpu === "none" ? "processors (a Mac with Blender installed uses its own graphics card)" : `a ${p.gpu} graphics card or better`;
  const own = p.ownComputers.length ? `your computers ${p.ownComputers.join(", ")}` : "";
  const where =
    p.where === "mine"
      ? `only on ${own}, free`
      : p.where === "group"
      ? `on your group's computers (${p.computers} on), free between members`
      : p.where === "kaggle"
      ? "on the free graphics cards of your own Kaggle account"
      : p.where === "rented"
      ? `on a graphics card BitPull rents for you: about ${p.price.creditsPerGpuHour} bought credits an hour, plus the minutes to start`
      : p.where === "mine_first"
        ? `on ${own} first (free), and on other people's computers with ${device} when they are free (${p.computers - p.ownComputers.length} online, ${p.gpu === "none" ? `${p.price.creditsPerPartHour} credits per hour each part` : `${p.price.creditsPerGpuHour} credits per GPU hour`})`
        : p.where === "community"
          ? `on up to ${p.parts.length} of other people's computers with ${device} (${p.computers} online, ${p.gpu === "none" ? `${p.price.creditsPerPartHour} credits per hour each part` : `${p.price.creditsPerGpuHour} credits per GPU hour`})`
          : `when a computer with ${device} comes online (none now: the parts wait, and you pay only when they run)`;
  return [
    `${basename(p.file)}: ${p.frames} frames${p.scene.width ? ` at ${p.scene.width}×${p.scene.height}` : ""}, ${p.parts.length} parts of ${p.memoryMb} MB, ${where}.`,
    p.placement === "rented"
      ? `At most ${p.maxCredits} credits: it stops there.`
      : p.placement !== "auto"
      ? `Nothing is paid. Each part may take up to ${Math.round((p.secondsPerFrame / 60) * 10) / 10} minutes a frame; a part that runs out of memory is tried again with more.`
      : `At most ${p.maxCredits} credits: each frame may take up to ${p.secondsPerFrame} s (plus ${PART_START_SECONDS / 60} minutes per part to start); you pay only the time used on other people's computers, nothing on yours, and it stops early if the first parts show the total would pass the limit. For heavy scenes, ask with a higher limit (maxCredits, or --max-credits).`,
    `Frames and video go to ${p.outputDir}.`,
    ...p.warnings.map((w) => `⚠ ${w}`),
  ].join("\n");
}
