/**
 * Blender renders on BitPull (owner's request, 2026-12-06): "it must be extremely simple". In Projects the person
 * says "render it on BitPull" and the AI calls one action; in a terminal, `bitpull render scene.blend`.
 *
 * 1. The scene is read with the Blender of this computer (if there is one): frames, frame rate, size, engine,
 *    simulations not baked, missing files. A copy with every texture packed inside is made, so each computer that
 *    renders a part gets one self-contained file.
 * 2. The copy is uploaded once, encrypted, and shared by every part (one upload, paid once).
 * 3. The frames are split into parts that run at the same time on lending computers whose graphics card works in
 *    a container (never on rented GPUs, owner 2026-12-06: when none is online the parts wait). The job image is BitPull's own
 *    (ghcr.io/samuealpk/bitpull-blender), with no network.
 * 4. The frames come back into "<scene>-render/frames" next to the scene, and become a video (Blender's own FFmpeg,
 *    or ffmpeg) when this computer can make one.
 * Spending is approved once, with the most it may cost; if the first parts show it would cost more, the rest stops.
 */
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { newJobKey, type GpuClass } from "@bitpull/core";
import { ApiError, type JobView } from "./client.js";
import { authorisedFolder, bitpullHome } from "./config.js";
import { downloadFile, fileSize, gbText, placeIn, uploadFile } from "./jobfiles.js";
import { BLENDER_IMAGE_REPO } from "./sandbox.js";
import { answerKeyRequests, openJob, submitEncrypted, ToolError, type AgentContext } from "./tools.js";

const exec = promisify(execFile);

/** The Blender version of BitPull's image: a scene saved by a newer Blender may not open there. */
export const RENDER_BLENDER = "5.1.2";
export const RENDER_IMAGE = `${BLENDER_IMAGE_REPO}:${RENDER_BLENDER}`;
/** What a frame may take by default (the approved budget); a higher limit (maxCredits) gives every frame more time. */
const ASSUMED_SECONDS_PER_FRAME = 60;
/** Time each part gets on top of its frames: downloading the image and the scene, starting Blender. */
const PART_START_SECONDS = 900;
/** Below this a frame cannot render: a limit that leaves less is refused before anything starts. */
const MIN_SECONDS_PER_FRAME = 10;
const MAX_PARTS = 20;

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

/** This computer's Blender, if it has one. */
export async function findBlender(): Promise<string | null> {
  const candidates = [
    process.env.BITPULL_BLENDER,
    "/Applications/Blender.app/Contents/MacOS/Blender",
    join(homedir(), "Applications/Blender.app/Contents/MacOS/Blender"),
    "/usr/bin/blender",
    "/usr/local/bin/blender",
    "/snap/bin/blender",
  ].filter((p): p is string => !!p);
  if (process.platform === "win32") {
    const base = "C:\\Program Files\\Blender Foundation";
    for (const d of await readdir(base).catch(() => [] as string[])) candidates.push(join(base, d, "blender.exe"));
  }
  for (const c of candidates) if (existsSync(c)) return c;
  try {
    const { stdout } = await exec(process.platform === "win32" ? "where" : "which", ["blender"], { timeout: 5000 });
    const p = stdout.split(/\r?\n/)[0]?.trim();
    return p || null;
  } catch {
    return null;
  }
}

const INSPECT = `
import bpy, json, os
s = bpy.context.scene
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
export async function inspectScene(file: string, blender: string | null, workDir: string): Promise<SceneInfo> {
  if (!blender) throw new ToolError("No Blender on this computer.");
  const packed = join(workDir, `${basename(file, extname(file))}.bitpull-packed.blend`);
  const { stdout } = await exec(blender, ["-b", "--factory-startup", file, "--python-expr", INSPECT], {
    timeout: 10 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, BITPULL_PACKED: packed },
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
  gpu: GpuClass;
  /** Where the parts run: lending computers only (never rented GPUs, owner 2026-12-06); "waiting" when none is online. */
  where: "community" | "waiting";
  computers: number;
  price: { creditsPerGpuHour?: number };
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

/** Plans a render: reads the scene, chooses the parts and the card, and says what it may cost. Spends nothing. */
export async function planRender(ctx: AgentContext, input: { file: string; frames?: string; gpu?: GpuClass; maxCredits?: number }, opts: { typedByPerson?: boolean } = {}): Promise<RenderPlan> {
  const file = input.file;
  if (!/\.blend$/i.test(file)) throw new ToolError("Give a Blender scene (a .blend file).");
  // A file the person typed in a terminal is theirs to send; an AI may use only authorised folders.
  const real = opts.typedByPerson ? (existsSync(file) ? file : null) : await authorisedFolder(ctx.config, file);
  if (!real) throw new ToolError(`${file} is not inside a folder you authorised in BitPull.`);
  // The plan decides the cards: none on the free plan (credits only), consumer on Base, every card on Pro and Max.
  // Checked here, before anything is read or sent, so the person never approves a render that will be refused.
  const [me, plans] = await Promise.all([ctx.client.me().catch(() => null), ctx.client.plans().catch(() => null)]);
  // Without the account or the price list the limit and the plan cannot be checked: never start blind.
  if (!me || !plans) throw new ToolError("BitPull did not answer with your plan and the GPU prices, so the render cannot be priced: nothing was sent or spent. Try again in a minute.");
  const myPlan = (plans as { plans?: { id: string; maxGpu: string }[] } | null)?.plans?.find((p) => p.id === me?.plan);
  const maxGpu = myPlan?.maxGpu as GpuClass | "none" | undefined;
  if (maxGpu === "none") throw new ToolError("Renders run on GPUs, and your plan does not include them (credits bought without a plan do not either). With Base you can render on consumer cards, with Pro or Max on every card: https://bitpull.cloud/#prices");
  if (maxGpu && input.gpu && GPU_ORDER.indexOf(input.gpu) > GPU_ORDER.indexOf(maxGpu)) throw new ToolError(`Your plan allows GPUs up to "${maxGpu}": choose that card, or Pro/Max for faster ones (https://bitpull.cloud/#prices).`);
  const work = join(bitpullHome(), "renders", "tmp");
  await mkdir(work, { recursive: true });
  const blender = await findBlender();
  let scene: SceneInfo;
  const warnings: string[] = [];
  if (blender) {
    scene = await inspectScene(real, blender, work);
  } else {
    if (!input.frames) throw new ToolError("Blender is not installed on this computer, so BitPull cannot read the scene's frames: say which frames to render (for example 1-250), or install Blender (blender.org).");
    scene = { file: real, frameStart: 1, frameEnd: 1, fps: 24, width: 0, height: 0, engine: "CYCLES", unbaked: [], missing: [], libraries: [], inspected: false };
    warnings.push("Blender is not on this computer: textures outside the .blend file cannot be packed, and the video cannot be made here (you get the frames).");
  }
  if (scene.engine !== "CYCLES") warnings.push(`The scene uses ${scene.engine}: only Cycles renders on the GPUs of other computers; EEVEE needs a display and may fail there. Switch to Cycles for the best result.`);
  if (scene.unbaked.length) warnings.push(`Simulations not baked (${scene.unbaked.slice(0, 5).join(", ")}): bake them first (Physics › Bake All), otherwise each computer computes its own and the parts will not match.`);
  if (scene.missing.length) warnings.push(`Missing files: ${scene.missing.slice(0, 5).join(", ")}.`);
  if (scene.libraries.length) warnings.push("The scene links other .blend files: make them local first (File › External Data / Library Override), they are not sent.");
  if (scene.blenderVersion && cmpVersion(scene.blenderVersion, RENDER_BLENDER) > 0) warnings.push(`Saved with Blender ${scene.blenderVersion}, newer than the ${RENDER_BLENDER} that renders it: save it with ${RENDER_BLENDER} if something looks wrong.`);
  const frames = parseFrames(input.frames, [scene.frameStart, scene.frameEnd]);
  if (!frames) throw new ToolError(`Frames "${input.frames}" are not valid: write them like 1-250, or 1-100,200-250.`);

  // "high" by default, or the best card the plan allows when that is lower (Base: consumer).
  const gpu: GpuClass = input.gpu ?? (maxGpu && GPU_ORDER.indexOf(maxGpu) < GPU_ORDER.indexOf("high") ? maxGpu : "high");
  const net = await ctx.client.network().catch(() => null);
  const counts = (net as { gpus?: Record<string, number> } | null)?.gpus ?? {};
  const computers = GPU_ORDER.filter((g) => GPU_ORDER.indexOf(g) >= GPU_ORDER.indexOf(gpu)).reduce((n, g) => n + Number(counts[g] ?? 0), 0);
  const rate = Number((plans as { rates?: { gpuHour?: Record<string, number> } } | null)?.rates?.gpuHour?.[gpu]);
  if (!Number.isFinite(rate) || rate <= 0) throw new ToolError(`BitPull's price list has no price for "${gpu}" graphics cards now, so the render cannot be priced: nothing was sent or spent. Try again in a minute, or choose another card.`);
  const where: RenderPlan["where"] = computers > 0 ? "community" : "waiting";
  const price: RenderPlan["price"] = { creditsPerGpuHour: rate };
  // Parts: one per computer that can take one (at most 20); while none is online, a few that wait for the first ones.
  const parts = splitFrames(frames, where === "community" ? Math.min(MAX_PARTS, Math.max(2, computers)) : Math.min(4, frames.length));
  const { maxCredits, secondsPerFrame } = renderBudget(frames.length, parts.length, rate, input.maxCredits);
  const outputDir = join(dirname(real), `${basename(real, extname(real))}-render`);
  return { file: real, scene, frames: frames.length, parts, gpu, where, computers, price, maxCredits, secondsPerFrame, outputDir, warnings };
}

/**
 * The budget of a render. By default every frame may take ASSUMED_SECONDS_PER_FRAME; with a limit chosen by the
 * person, the time a frame may take is what that limit pays for. Either way the parts' time limits, which BitPull
 * reserves in credits when each part starts, add up to at most the budget.
 */
export function renderBudget(frames: number, parts: number, rate: number, limit?: number): { maxCredits: number; secondsPerFrame: number } {
  const startSeconds = parts * PART_START_SECONDS;
  if (limit === undefined) return { maxCredits: round2((((frames * ASSUMED_SECONDS_PER_FRAME + startSeconds) / 3600) * rate)), secondsPerFrame: ASSUMED_SECONDS_PER_FRAME };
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
  parts: { range: [number, number]; jobId?: string; status: string; seconds?: number; cost?: number; error?: string }[];
  where: RenderPlan["where"];
  maxCredits: number;
  spent: number;
  outputDir: string;
  video?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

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
      // One upload of the self-contained scene, encrypted with the render's key, read by every part.
      const scene = plan.scene.packed ?? plan.file;
      const bytes = await fileSize(scene);
      const limits = await ctx.client.fileLimits("auto");
      if (!limits.enabled || bytes > limits.maxBytes) throw new ToolError(`The scene is ${gbText(bytes)}: more than one job can carry now (${gbText(limits.maxBytes)}).`);
      const created = await ctx.client.createFile(Math.max(1, bytes), true);
      const sha256 = await uploadFile(key, scene, created);
      const ref = { path: "scene.blend", id: created.id, bytes, partBytes: created.partBytes, sha256 };
      state.state = "rendering";
      await save();
      for (const p of state.parts) {
        if (stopped) break;
        const frames = p.range[1] - p.range[0] + 1;
        // The part's share of the budget: BitPull reserves its credits for this time, and stops it there.
        const timeoutSec = Math.min(24 * 3600, partSeconds(frames, plan.secondsPerFrame));
        const job = await submitEncrypted(
          ctx,
          "container",
          { cpus: 4, memoryMb: 8192, gpu: plan.gpu, timeoutSec, files: [created.id] },
          { image: RENDER_IMAGE, command: ["blender", "-b", "--factory-startup", "/work/scene.blend", "-P", "/opt/bitpull/render.py", "--", "--start", String(p.range[0]), "--end", String(p.range[1])], inputs: {}, files: [ref] },
          "auto",
          key,
        );
        p.jobId = job.id;
        p.status = job.status;
        jobs.push(job.id);
      }
      await save();
      await mkdir(join(plan.outputDir, "frames"), { recursive: true });
      // Follow every part: hand over the key when a computer takes one, save its frames when it is done.
      while (!stopped && state.parts.some((p) => p.jobId && !["done", "failed", "canceled"].includes(p.status))) {
        for (const p of state.parts) {
          if (!p.jobId || ["done", "failed", "canceled"].includes(p.status)) continue;
          let job: JobView;
          try {
            job = await ctx.client.getJob(p.jobId);
          } catch (err) {
            if (err instanceof ApiError && err.status < 500) throw err;
            continue;
          }
          await answerKeyRequests(ctx, job, key);
          p.status = job.status;
          if (job.status === "done") {
            const opened = await openJob(ctx, job);
            const r = opened.result as { exitCode?: number; stderr?: string; outputs?: Record<string, string>; files?: { path: string; id: string; bytes: number; partBytes: number; sha256?: string }[] } | null;
            const saved = await saveFrames(ctx, plan.outputDir, key, r);
            p.cost = Number(job.cost ?? 0);
            state.spent = round2(state.spent + p.cost);
            const report = Object.entries(r?.outputs ?? {}).find(([k]) => k.startsWith("render-report"));
            if (report) {
              try {
                const rep = JSON.parse(Buffer.from(report[1], "base64").toString()) as { frames?: { seconds: number }[] };
                p.seconds = round2((rep.frames ?? []).reduce((n, f) => n + f.seconds, 0));
              } catch {}
            }
            if (r?.exitCode !== 0 || !saved) {
              p.status = "failed";
              p.error = (r?.stderr ?? "").split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 300) || "Blender did not write the frames.";
            } else state.framesDone += saved;
            // The approved budget: if the parts done so far show the rest would cost more, the rest stops.
            const doneParts = state.parts.filter((x) => x.status === "done");
            const doneFrames = doneParts.reduce((n, x) => n + x.range[1] - x.range[0] + 1, 0);
            if (doneFrames && state.spent / doneFrames * state.frames > state.maxCredits * 1.05) {
              stopped = true;
              state.error = `The first parts show the whole render would cost about ${round2((state.spent / doneFrames) * state.frames)} credits, more than the ${state.maxCredits} approved: stopped. Ask again with a higher limit (maxCredits, or --max-credits in the terminal), fewer frames or fewer samples.`;
            }
          } else if (job.status === "failed" || job.status === "canceled") {
            p.error = job.error ?? job.status;
          }
        }
        await save();
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (stopped) {
        for (const p of state.parts) if (p.jobId && !["done", "failed", "canceled"].includes(p.status)) await ctx.client.cancelJob(p.jobId).catch(() => undefined);
        state.state = "stopped";
      } else if (state.parts.some((p) => p.status !== "done")) {
        state.state = "failed";
        state.error = state.parts.find((p) => p.error)?.error ?? "Some parts did not finish.";
      } else {
        state.state = "assembling";
        await save();
        state.video = (await makeVideo(join(plan.outputDir, "frames"), join(plan.outputDir, `${basename(plan.file, extname(plan.file))}.mp4`), plan.scene.fps).catch(() => null)) ?? undefined;
        state.state = "done";
      }
    } catch (err) {
      state.state = "failed";
      state.error = (err as Error).message.slice(0, 400);
      for (const id of jobs) await ctx.client.cancelJob(id).catch(() => undefined);
    } finally {
      state.finishedAt = new Date().toISOString();
      await save();
      running.delete(state.id);
      if (plan.scene.packed) await rm(plan.scene.packed, { force: true }).catch(() => undefined);
    }
  })();
  void done;
  return state;
}

/** A part's time limit: its frames at the budget's pace, and the time to start. */
const partSeconds = (frames: number, secondsPerFrame: number) => Math.ceil(frames * secondsPerFrame + PART_START_SECONDS);

/** Saves a part's frames (small ones come inline, big ones as encrypted files); returns how many frames arrived. */
async function saveFrames(ctx: AgentContext, outputDir: string, key: Buffer, r: { outputs?: Record<string, string>; files?: { path: string; id: string; bytes: number; partBytes: number; sha256?: string }[] } | null): Promise<number> {
  const dir = join(outputDir, "frames");
  let n = 0;
  for (const [path, b64] of Object.entries(r?.outputs ?? {})) {
    if (!/^frame_\d+\.[a-z0-9]+$/i.test(path)) continue;
    const dest = placeIn(dir, path);
    if (!dest) continue;
    await writeFile(dest, Buffer.from(b64, "base64"));
    n++;
  }
  for (const f of r?.files ?? []) {
    if (!/^frame_\d+\.[a-z0-9]+$/i.test(f.path)) continue;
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
strip = s.sequence_editor.sequences.new_image("frames", first, 1, 1)
for f in files[1:]:
    strip.elements.append(f)
img = bpy.data.images.load(first)
s.render.resolution_x, s.render.resolution_y = img.size[0], img.size[1]
s.render.resolution_percentage = 100
s.render.fps = max(1, round(fps)); s.render.fps_base = s.render.fps / fps if fps else 1
s.frame_start, s.frame_end = 1, len(files)
s.render.image_settings.file_format = "FFMPEG"
s.render.ffmpeg.format = "MPEG4"; s.render.ffmpeg.codec = "H264"; s.render.ffmpeg.constant_rate_factor = "HIGH"
s.render.filepath = out
bpy.ops.render.render(animation=True)
`;

/** The frames as a video: with this computer's Blender (it carries FFmpeg), or ffmpeg; null when neither is here. */
async function makeVideo(frames: string, out: string, fps: number): Promise<string | null> {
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

export function stopRender(id: string): boolean {
  const r = running.get(id);
  if (!r) return false;
  r.stop();
  return true;
}

/** A short text of the plan, for the person's approval and the terminal. */
export function planText(p: RenderPlan): string {
  const where =
    p.where === "community"
      ? `on up to ${p.parts.length} lending computers with a ${p.gpu} graphics card or better (${p.computers} online), ${p.price.creditsPerGpuHour} credits per GPU hour each`
      : "when a lending computer with such a card comes online (none now: the parts wait, and you pay only when they run)";
  return [
    `${basename(p.file)}: ${p.frames} frames${p.scene.width ? ` at ${p.scene.width}×${p.scene.height}` : ""}, ${p.parts.length} parts, ${where}.`,
    `At most ${p.maxCredits} credits: each frame may take up to ${p.secondsPerFrame} s (plus ${PART_START_SECONDS / 60} minutes per part to start); you pay only the time used, and it stops early if the first parts show the total would pass the limit. For heavy scenes, ask with a higher limit (maxCredits, or --max-credits).`,
    `Frames and video go to ${p.outputDir}.`,
    ...p.warnings.map((w) => `⚠ ${w}`),
  ].join("\n");
}


