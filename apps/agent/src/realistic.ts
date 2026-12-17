import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { freemem, tmpdir, totalmem } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { findBlender } from "./blenderlocal.js";
import { bitpullHome } from "./config.js";
import { collectFar, RENTED_CARD, startFar, stopFar, type FarHooks } from "./farrender.js";
import { workAlive, workStamp } from "./livework.js";
import { REALISTIC_SCRIPT } from "./farscripts.js";
import { editFilm, filmStatus, makeVideo, mediaById, mediaPath, missingFrames, readFilm, shotFrames, type FilmFile } from "./films.js";
import { ToolError, type AgentContext } from "./tools.js";

const exec = promisify(execFile);

/**
 * "Make it realistic" (2026-12-11; since 2026-12-16 the whole video with one choice). The Blender video comes first:
 * it decides the camera, the places and the movements. Then an AI the person chooses makes every scene again,
 * photorealistic, following it: a paid video model (OpenRouter, credits) or the open model Wan VACE (free on the
 * person's own NVIDIA computer or Kaggle, or on a GPU BitPull rents; never on other people's computers). Each scene
 * comes back as many frames as the render had, so the sound, the cuts and the dissolves stay where they are. The
 * Blender video stays beside it.
 */
export const OPEN_VIDEO = "open";
export type OpenPlace = "mine" | "network" | "kaggle" | "rented";

/** The open model by place: the small one runs on 8–16 GB cards, the large one (better) on a rented 48 GB one. */
const WAN = {
  small: { repo: "Wan-AI/Wan2.1-VACE-1.3B-diffusers", revision: "ec4d2cb062b548996b179d493fdd05340de702a1", gb: 19, area: 832 * 480, steps: 30 },
  large: { repo: "Wan-AI/Wan2.1-VACE-14B-diffusers", revision: "db79b90c60bbb45ceec9e41b9d5a4df934538ac4", gb: 75, area: 1024 * 576, steps: 30 },
} as const;
const DEPTH = "depth-anything/Depth-Anything-V2-Small-hf";
export const PIP = ["diffusers==0.39.0", "imageio>=2.37", "av>=14", "ftfy", "accelerate", "sentencepiece", "protobuf"];

export interface RealisticRun {
  folder: string;
  state: "making" | "assembling" | "done" | "failed" | "stopped";
  /** The paid model's id, or "open". */
  model: string;
  name: string;
  place?: OpenPlace;
  note?: string;
  shots: { id: string; state: "waiting" | "making" | "done" | "failed"; job?: string; /** The job whose clip is already in the video's folder. */ got?: string; error?: string }[];
  spent: number;
  video?: string;
  error?: string;
  far?: string;
  /** With `far`: the scenes it was sent, in their order. */
  farShots?: string[];
  startedAt: string;
  finishedAt?: string;
  pid?: number;
  boot?: number;
}
const FILE = ".bitpull-realistic.json";
const runs = new Map<string, RealisticRun>();
/** Videos being made realistic by this process: an update must not cut them. */
export const realisticRunning = () => runs.size + starting.size;
const starting = new Set<string>();
const save = (run: RealisticRun) => writeFile(join(run.folder, FILE), JSON.stringify({ ...run, ...workStamp() }, null, 2)).catch(() => undefined);
const busy = (r: RealisticRun | null) => !!r && (r.state === "making" || r.state === "assembling");

export async function realisticRun(folder: string): Promise<RealisticRun | null> {
  const live = runs.get(folder);
  if (live) return live;
  const r = (await readFile(join(folder, FILE), "utf8").then((t) => JSON.parse(t) as RealisticRun, () => null)) as RealisticRun | null;
  return busy(r) && !workAlive(r!) ? { ...r!, state: "stopped", error: "realistic_closed" } : r;
}

const ASPECTS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const near = (w: number, h: number) =>
  ASPECTS.reduce((best, a) => {
    const off = (r: string) => Math.abs(Math.log(Number(r.split(":")[0]) / Number(r.split(":")[1]) / (w / h)));
    return off(a) < off(best) ? a : best;
  });

/** The rendered frames of a scene, in order. */
async function framesOf(folder: string, shot: FilmFile["shots"][number]): Promise<string[]> {
  const dir = shotFrames(folder, shot.file);
  return existsSync(dir) ? (await readdir(dir)).filter((f) => /^frame_\d+\.(png|jpe?g)$/i.test(f)).sort().map((f) => join(dir, f)) : [];
}

const sizeWanted = (f: FilmFile["format"]) => (Math.min(f.width, f.height) >= 1080 ? "1080p" : Math.min(f.width, f.height) > 540 ? "720p" : "480p") as "480p" | "720p" | "1080p";

/** What can be chosen for this video now: the paid models with the whole price, the open one with its places. */
export async function realisticChoices(ctx: AgentContext, folder: string, machine: { hasNvidia: boolean; vramMb?: number; freeDiskBytes?: number | null }) {
  const film = await readFilm(folder);
  const missing = await missingFrames(folder);
  const scenes = await Promise.all(film.shots.map(async (s) => ({ id: s.id, title: s.title, seconds: Math.round(((await framesOf(folder, s)).length / film.format.fps) * 100) / 100 })));
  const ready = scenes.length > 0 && !missing.length;
  const options: Awaited<ReturnType<typeof ctx.client.aiVideoOptions>> = ready ? await ctx.client.aiVideoOptions({ scenes: scenes.map((s) => s.seconds), resolution: sizeWanted(film.format) }).catch(() => ({ models: [] })) : { models: [] };
  return { ready, missing, scenes, paid: options.models, usable: options.usable ?? null, open: { name: "Wan 2.1 VACE", places: (await openPlaces(ctx, machine)).map((p) => (p.creditsPerHour ? { ...p, most: Math.ceil(p.creditsPerHour * (openHours(scenes.reduce((n, s) => n + s.seconds, 0)) + 0.4)) } : p)) } };
}

async function openPlaces(ctx: AgentContext, machine: { hasNvidia: boolean; vramMb?: number; freeDiskBytes?: number | null }) {
  const { kaggleAllowed, kaggleState } = await import("./kaggle.js");
  const [me, blocked, k, quote] = await Promise.all([ctx.client.me().catch(() => null), kaggleAllowed(ctx).then(() => false, () => true), kaggleState().catch(() => null), ctx.client.rentedTrainQuote("datacenter").catch(() => null)]);
  type P = { place: OpenPlace; ok: boolean; why?: string; creditsPerHour?: number; hoursLeft?: number | null };
  const out: P[] = [];
  const room = machine.freeDiskBytes == null || machine.freeDiskBytes > 32e9 || existsSync(installed());
  const why = !machine.hasNvidia ? "nvidia" : (machine.vramMb ?? 0) < 7500 || totalmem() < 15e9 ? "memory" : !room ? "disk" : undefined;
  out.push({ place: "mine", ok: !why, ...(why ? { why } : {}) });
  const others = (me?.nodes ?? []).filter((n) => n.id !== ctx.config.nodeId && n.inNetwork && n.capacity?.containerGpu);
  if (others.length) {
    const on = others.filter((n) => n.online);
    const fit = on.some((n) => n.capacity!.memoryMb >= 16_384 && (n.capacity!.diskMb ?? 0) >= 30_000);
    out.push({ place: "network", ok: fit, ...(fit ? {} : { why: on.length ? "memory" : "offline" }) });
  }
  const no = blocked ? "privacy" : !k || k.state === "none" ? "connect" : k.gpuLeft !== null && k.gpuLeft < 1 ? "hours" : undefined;
  out.push({ place: "kaggle", ok: !no, hoursLeft: k?.gpuLeft ?? null, ...(no ? { why: no } : {}) });
  out.push({ place: "rented", ok: !blocked && !!quote?.available, ...(quote?.available && !blocked ? { creditsPerHour: quote.creditsPerHour ?? 0 } : { why: blocked ? "privacy" : "unavailable" }) });
  return out;
}

// ---- pictures and clips, with this computer's Blender ------------------------------------------------------------------

/** Frames → an MP4 of exactly `total` frames (the last picture is held), no larger than `max` pixels on the long side. */
const CLIP = `
import bpy, json, sys
a = json.loads(open(sys.argv[-1]).read())
s = bpy.context.scene
s.sequence_editor_create()
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
files = a["files"]
for f in files[:1]:
    img = bpy.data.images.load(a["dir"] + "/" + f)
    w, h = img.size
strip = seq.new_image("frames", a["dir"] + "/" + files[0], 1, 1)
for n in range(1, a["total"]):
    strip.elements.append(files[min(n, len(files) - 1)])
k = min(1, a["max"] / max(w, h))
W, H = max(16, round(w * k / 2) * 2), max(16, round(h * k / 2) * 2)
strip.transform.scale_x = strip.transform.scale_y = max(W / w, H / h)
s.view_settings.view_transform = "Standard"
s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = W, H, 100
s.render.fps = a["fps"]
s.frame_start, s.frame_end = 1, a["total"]
if hasattr(s.render.image_settings, "media_type"):
    s.render.image_settings.media_type = "VIDEO"
s.render.image_settings.file_format = "FFMPEG"
s.render.ffmpeg.format = "MPEG4"
s.render.ffmpeg.codec = "H264"
s.render.ffmpeg.constant_rate_factor = a.get("quality", "MEDIUM")
s.render.filepath = a["out"]
bpy.ops.render.render(animation=True)
`;

/** A clip of any length, speed and size → exactly the frames of the scene: the same times, the picture filled. */
const FIT = `
import bpy, json, os, sys
a = json.loads(open(sys.argv[-1]).read())
s = bpy.context.scene
s.sequence_editor_create()
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
clip = bpy.data.movieclips.load(a["movie"])
w, h, rate = clip.size[0], clip.size[1], clip.fps or a["fps"]
m = seq.new_movie("clip", a["movie"], 1, 1)
m.frame_final_end = 1 + a["frames"]
m.transform.scale_x = m.transform.scale_y = max(a["width"] / w, a["height"] / h)
try:
    sp = seq.new_effect("speed", "SPEED", 2, 1, length=a["frames"], input1=m)
except TypeError:
    sp = seq.new_effect("speed", "SPEED", 2, 1, frame_end=1 + a["frames"], seq1=m)
sp.speed_control = "MULTIPLY"
sp.speed_factor = rate / a["fps"]
sp.use_frame_interpolate = rate < a["fps"] - 1
s.view_settings.view_transform = "Standard"
s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = a["width"], a["height"], 100
s.frame_start, s.frame_end = 1, a["frames"]
s.render.image_settings.file_format = "JPEG"
s.render.image_settings.quality = 96
s.render.filepath = os.path.join(a["out"], "frame_####")
bpy.ops.render.render(animation=True)
`;

async function withBlender(script: string, args: unknown) {
  const blender = await findBlender();
  if (!blender) throw new ToolError("realistic_needs_blender");
  const base = join(tmpdir(), `bitpull-real-${randomUUID()}`);
  await writeFile(`${base}.py`, script);
  await writeFile(`${base}.json`, JSON.stringify(args));
  try {
    await exec(blender, ["-b", "--factory-startup", "--python-exit-code", "1", "-P", `${base}.py`, "--", `${base}.json`], { timeout: 3600_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  } finally {
    await rm(`${base}.py`, { force: true });
    await rm(`${base}.json`, { force: true });
  }
}

export async function sceneClip(files: string[], out: string, fps: number, o: { seconds?: number; max?: number; quality?: "MEDIUM" | "HIGH" } = {}) {
  await withBlender(CLIP, { dir: join(files[0]!, ".."), files: files.map((f) => basename(f)), out, fps, total: Math.max(files.length, Math.round((o.seconds ?? 0) * fps)), max: o.max ?? 1280, quality: o.quality ?? "MEDIUM" });
  if (!existsSync(out)) throw new ToolError("realistic_clip_failed");
}

/** The AI's clip becomes the scene's realistic frames: as many as the render's, at the video's size. */
export async function fitClip(movie: string, out: string, o: { frames: number; fps: number; width: number; height: number }) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await withBlender(FIT, { movie, out, ...o });
  const made = (await readdir(out)).filter((f) => f.startsWith("frame_")).length;
  if (made !== o.frames) throw new ToolError("realistic_clip_failed");
}

// ---- making it ---------------------------------------------------------------------------------------------------------

// Tried live on 2026-12-16: words about people made the open model add one. Only what the render shows.
const LOOK = "Real live-action footage shot with a cinema camera: real materials and surfaces, natural light and shadows, natural motion, shallow depth of field, subtle film grain. Exactly the subjects, objects and background of the scene: nothing added, nothing removed, nothing replaced. No animation look, no subtitles.";
const words = (film: FilmFile, shot: FilmFile["shots"][number], note: string | undefined) => [`This scene: ${shot.title}.`, note ?? "", `The whole video, for context: ${film.brief.slice(0, 1200)}`].filter(Boolean).join("\n");

/** The pictures of the characters and of the style the person gave, as the AI's references. */
async function lookPictures(film: FilmFile) {
  const out: { path: string; type: string }[] = [];
  const { withLibraryIds } = await import("./films.js");
  for (const r of (await withLibraryIds(film)).references.filter((x) => x.role === "character" || x.role === "style").slice(0, 4)) {
    const m = r.mediaId ? await mediaById(r.mediaId) : null;
    const type = m?.kind === "image" ? ({ png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" } as Record<string, string>)[m.file.split(".").at(-1)!.toLowerCase()] : undefined;
    if (m && type) out.push({ path: mediaPath(m), type });
  }
  return out;
}

export interface RealisticAsk {
  /** A paid model's id (realisticChoices), or "open". */
  model: string;
  place?: OpenPlace;
  shots?: string[];
  /** Anything the person wants to add: "at sunset", "the dog is a real labrador". */
  note?: string;
}

/** Starts it in the background: `realisticRun` says how far it is. */
export async function startRealistic(ctx: AgentContext, folder: string, o: RealisticAsk, machine: { hasNvidia: boolean; vramMb?: number; freeDiskBytes?: number | null }): Promise<RealisticRun> {
  // Two clicks, or a click and an AI, at the same moment: one run, paid once.
  if (runs.has(folder) || starting.has(folder)) throw new ToolError("realistic_running");
  starting.add(folder);
  try {
    return await begin(ctx, folder, o, machine);
  } finally {
    starting.delete(folder);
  }
}

async function begin(ctx: AgentContext, folder: string, o: RealisticAsk, machine: { hasNvidia: boolean; vramMb?: number; freeDiskBytes?: number | null }): Promise<RealisticRun> {
  const before = await realisticRun(folder);
  if (busy(before)) throw new ToolError("realistic_running");
  const render = (await filmStatus(folder)).run;
  if (render?.state === "rendering" || render?.state === "assembling") throw new ToolError("realistic_rendering");
  await rm(join(folder, STOP), { force: true });
  if (!(await findBlender())) throw new ToolError("realistic_needs_blender");
  const c = await realisticChoices(ctx, folder, machine);
  if (!c.ready) throw new ToolError("realistic_needs_render");
  const film = await readFilm(folder);
  const chosen = film.shots.filter((s) => !o.shots?.length || o.shots.includes(s.id));
  if (!chosen.length) throw new ToolError("video_shot_not_found");
  const open = o.model === OPEN_VIDEO;
  const paid = open ? undefined : c.paid.find((m) => m.id === o.model);
  if (!open && !paid) throw new ToolError("realistic_no_model");
  if (paid && !paid.ok) throw new ToolError("realistic_too_long");
  const place = open ? (o.place ?? c.open.places.find((p) => p.ok)?.place) : undefined;
  const at = c.open.places.find((p) => p.place === place);
  // Sent before BitPull was closed, and still there: followed again, wherever it is.
  const far = before?.error === "realistic_closed" && before.model === o.model && before.place === place && before.note === o.note ? before.far : undefined;
  if (open && !at?.ok && !far) throw new ToolError(at?.why ? `realistic_place_${at.why}` : "realistic_no_place");
  const run: RealisticRun = {
    folder, state: "making", model: o.model, name: paid?.name ?? c.open.name, ...(place ? { place } : {}), spent: 0, startedAt: new Date().toISOString(),
    ...(o.note ? { note: o.note } : {}),
    shots: [],
  };
  // The same request, stopped halfway: what is ready stays and a clip already being made is taken, never paid twice.
  const again = before && before.state !== "done" && before.model === o.model && before.place === run.place && before.note === run.note ? before : null;
  for (const s of chosen) {
    const was = again?.shots.find((x) => x.id === s.id);
    const first = (await framesOf(folder, s))[0];
    const same = !!was && !!first && (await stat(first)).mtimeMs < Date.parse(again!.startedAt);
    const ready = same && was.state === "done" && !!s.realistic && existsSync(join(folder, s.realistic));
    run.shots.push({ id: s.id, state: ready ? "done" : "waiting", ...(same && !ready && was.job ? { job: was.job, got: was.got } : {}) });
  }
  const todo = chosen.filter((s) => run.shots.find((x) => x.id === s.id)!.state !== "done");
  if (paid && c.usable !== null) {
    // All the scenes or none: never half a video because the credits ended. Those already asked are counted by the server.
    const asked = run.shots.filter((x) => x.job).length;
    const need = ((paid.credits ?? 0) * (todo.length - asked)) / Math.max(1, c.scenes.length);
    if (c.usable < need * 0.98) throw new ToolError(`realistic_credits: ${Math.ceil(need)}`);
  }
  runs.set(folder, run);
  await save(run);
  void (async () => {
    let end: "done" | "failed" | undefined;
    const work = join(tmpdir(), `bitpull-realistic-${randomUUID()}`);
    await mkdir(work, { recursive: true });
    try {
      if (paid) await withPaid(ctx, film, todo, run, o.note, work, Object.fromEntries(c.scenes.map((s, i) => [s.id, paid.lengths?.[i] ?? Math.max(4, Math.ceil(s.seconds))])), paid);
      else if (todo.length) await withOpen(ctx, film, far && before?.farShots ? before.farShots.flatMap((id) => film.shots.filter((x) => x.id === id)) : todo, run, o.note, work, place!, far);
      if (stopping(run)) return;
      run.state = "assembling";
      await save(run);
      run.video = await makeVideo(folder, { look: "realistic" });
      end = "done";
    } catch (err) {
      if (!stopping(run)) end = "failed";
      run.error = (err as Error).message.slice(0, 500);
      for (const s of run.shots) if (s.state !== "done") s.state = "failed";
    } finally {
      await rm(work, { recursive: true, force: true });
      await rm(join(folder, STOP), { force: true });
      const last: RealisticRun = { ...run, state: end ?? "stopped", finishedAt: new Date().toISOString() };
      await save(last);
      // Over for everybody at the same moment: whoever sees the end can start again.
      Object.assign(run, last);
      runs.delete(folder);
    }
  })();
  return run;
}

const STOP = ".bitpull-realistic-stop";
const stopping = (run: RealisticRun) => {
  if (run.state !== "stopped" && existsSync(join(run.folder, STOP))) run.state = "stopped";
  return run.state === "stopped";
};

export async function stopRealistic(ctx: AgentContext, folder: string): Promise<boolean> {
  const run = await realisticRun(folder);
  if (!busy(run)) return false;
  await writeFile(join(folder, STOP), "");
  if (run!.far) await stopFar(ctx, run!.far);
  return true;
}

/** Pictures as small JPEG data URLs, at most 1280 pixels on the long side. */
const SMALL = `
import bpy, json, sys
a = json.loads(open(sys.argv[-1]).read())
bpy.context.scene.view_settings.view_transform = "Standard"
for src, dst in a["pictures"]:
    im = bpy.data.images.load(src)
    w, h = im.size
    k = min(1, 1280 / max(w, h, 1))
    if k < 1:
        im.scale(max(16, round(w * k)), max(16, round(h * k)))
    im.file_format = "JPEG"
    im.filepath_raw = dst
    try:
        im.save(filepath=dst, quality=90)
    except TypeError:
        im.save()
`;
async function smallPictures(files: string[], work: string, name: string): Promise<string[]> {
  if (!files.length) return [];
  const pictures = files.map((f, i) => [f, join(work, `${name}-${i}.jpg`)] as const);
  await withBlender(SMALL, { pictures });
  return Promise.all(pictures.map(async ([, out]) => `data:image/jpeg;base64,${(await readFile(out)).toString("base64")}`));
}

/** After BitPull was closed: what was under way goes on, with what is already made and paid. */
export async function resumeRealistic(ctx: AgentContext, machine: { hasNvidia: boolean; vramMb?: number; freeDiskBytes?: number | null }): Promise<void> {
  const { listFilms } = await import("./films.js");
  for (const { folder } of await listFilms()) {
    const r = await realisticRun(folder);
    if (r?.error !== "realistic_closed") continue;
    if (Date.now() - Date.parse(r.startedAt) > 36 * 3600_000) {
      if (r.far) await stopFar(ctx, r.far);
      continue;
    }
    // On this computer's own card it starts again only when the person asks: it takes the whole computer for hours.
    if (r.model === OPEN_VIDEO && !r.far && r.shots.some((x) => x.state !== "done")) continue;
    await startRealistic(ctx, folder, { model: r.model, place: r.place, note: r.note, shots: r.shots.map((x) => x.id) }, machine).catch(() => undefined);
  }
}

/** A scene is ready: its frames are written down in the film. */
async function keep(folder: string, film: FilmFile, shot: FilmFile["shots"][number], movie: string, frames: number) {
  const rel = `shots/${shot.id}-realistic`;
  await fitClip(movie, join(folder, rel), { frames, fps: film.format.fps, width: film.format.width, height: film.format.height });
  await editFilm(folder, (f) => {
    const s = f.shots.find((x) => x.id === shot.id);
    if (s) s.realistic = rel;
  });
}

async function withPaid(ctx: AgentContext, film: FilmFile, chosen: FilmFile["shots"], run: RealisticRun, note: string | undefined, work: string, lengths: Record<string, number>, model: { follows: boolean; resolution: string }) {
  // Photos of a phone are many megabytes: small copies, as large as the AI can use.
  const looks = await smallPictures((await lookPictures(film)).map((p) => p.path), work, "look");
  const queue = [...chosen];
  const one = async () => {
    for (let shot = queue.shift(); shot && !stopping(run); shot = queue.shift()) {
      const r = run.shots.find((x) => x.id === shot!.id)!;
      r.state = "making";
      const frames = await framesOf(run.folder, shot);
      // Written down but never arrived at the server: asked now.
      if (r.job && !r.got && (await ctx.client.aiVideoStatus(r.job).then(() => false, (err: Error) => /video_not_found/.test(err.message)))) delete r.job;
      if (!r.job) {
        const prompt = [
          model.follows
            ? "Video 1 is a 3D preview of the scene. Turn it into real footage: keep exactly its camera position and movement, framing, places, timing and every movement and gesture, from the first to the last frame; change only how it looks."
            : "Real footage of this scene, from the first picture given to the last one: the same framing, places and camera.",
          looks.length ? `The people and the style look like ${looks.length === 1 ? "image 1" : `images 1 to ${looks.length}`}.` : "",
          LOOK,
          words(film, shot, note),
        ].filter(Boolean).join("\n");
        const body: Parameters<typeof ctx.client.aiVideo>[0] = { model: run.model, prompt: prompt.slice(0, 4000), seconds: lengths[shot.id]!, aspect: near(film.format.width, film.format.height), resolution: model.resolution, ...(looks.length ? { references: looks } : {}) };
        if (model.follows) {
          const clip = join(work, `${shot.id}.mp4`);
          await sceneClip(frames, clip, film.format.fps, { seconds: lengths[shot.id] });
          // The server takes about 10 MB a scene.
          if ((await stat(clip)).size > 9_500_000) await sceneClip(frames, clip, film.format.fps, { seconds: lengths[shot.id], max: 854 });
          body.clip = `data:video/mp4;base64,${(await readFile(clip)).toString("base64")}`;
        } else {
          [body.firstFrame, body.lastFrame] = await smallPictures([frames[0]!, frames.at(-1)!], work, `edge-${shot.id}`);
        }
        // Written down before it is asked: if the answer is lost, the same video is asked again, not a second one.
        r.job = randomUUID();
        await save(run);
        r.job = (await ctx.client.aiVideo({ ...body, id: r.job })).id;
        await save(run);
      }
      // Paid: kept beside the scene until its frames are made, whatever happens.
      const movie = join(run.folder, "shots", `${shot.id}-realistic-clip.mp4`);
      for (const until = Date.now() + 40 * 60_000; ; ) {
        if (stopping(run)) return;
        // Here already, before BitPull was closed or Blender failed.
        if (r.got === r.job && existsSync(movie)) break;
        const s = await ctx.client.aiVideoStatus(r.job!).catch((err: Error) => {
          if (Date.now() > until) throw err;
          return { status: "pending" } as { status: string; video?: string; cost?: number; error?: string };
        });
        if (s.status === "failed" || (s.status === "done" && !s.video)) delete r.job;
        if (s.status === "failed") throw new ToolError(`realistic_failed: ${s.error ?? ""}`);
        if (s.status === "done" && !s.video) throw new ToolError("realistic_already_taken");
        if (s.status === "done") {
          await writeFile(movie, Buffer.from(s.video!, "base64"));
          r.got = r.job;
          run.spent = Math.round((run.spent + (s.cost ?? 0)) * 100) / 100;
          break;
        }
        if (Date.now() > until) throw new ToolError("realistic_too_slow");
        await new Promise((res) => setTimeout(res, every));
      }
      await keep(run.folder, film, shot, movie, frames.length);
      await rm(movie, { force: true });
      r.state = "done";
      delete r.job;
      delete r.got;
      await save(run);
    }
  };
  // Two scenes at a time; the first problem stops the rest, so nothing more is spent.
  const results = await Promise.allSettled([one(), one()].map((p) => p.catch((err) => (queue.splice(0), Promise.reject(err)))));
  const bad = results.find((x): x is PromiseRejectedResult => x.status === "rejected");
  if (bad) throw bad.reason;
}
let every = 8000;
export const realisticForTests = (ms: number) => void (every = ms);

const home = () => join(bitpullHome(), "runtimes", "realistic");
const installed = () => join(home(), "ready-1.ok");

/** On Kaggle PyTorch and transformers are there already: only diffusers and the video reader are added. */
export const KAGGLE_REALISTIC = `import os, subprocess, sys
inp = os.environ["BITPULL_INPUT"]
env = dict(os.environ, BP_IN=inp, BP_WORK="/tmp/bitpull/work", BP_OUT=os.environ["BITPULL_OUTPUT"], HF_HOME="/tmp/bitpull/hf")
sys.exit(subprocess.run([sys.executable, inp + "/realistic.py"], env=env).returncode)
`;

/** The most the open model may take for these seconds of video. */
const openHours = (seconds: number) => Math.min(11, 1.5 + (seconds / 5) * 0.5);

async function withOpen(ctx: AgentContext, film: FilmFile, chosen: FilmFile["shots"], run: RealisticRun, note: string | undefined, work: string, place: OpenPlace, back?: string) {
  const wan = place === "rented" ? WAN.large : WAN.small;
  const counts: number[] = [];
  const files: { name: string; path?: string; data?: Buffer }[] = [];
  for (const [n, shot] of chosen.entries()) {
    const frames = await framesOf(run.folder, shot);
    counts.push(frames.length);
    const clip = join(work, `clip${n}.mp4`);
    await sceneClip(frames, clip, film.format.fps, { quality: "HIGH" });
    files.push({ name: `clip${n}.mp4`, path: clip });
  }
  const looks = await lookPictures(film);
  looks.forEach((p, i) => files.push({ name: `look${i}.${p.type.split("/")[1]}`, path: p.path }));
  const job = {
    fps: film.format.fps, width: film.format.width, height: film.format.height, steps: wan.steps, area: wan.area,
    scenes: chosen.map((s, n) => ({ clip: `clip${n}.mp4`, frames: counts[n], prompt: `${LOOK}\n${words(film, s, note)}` })),
    references: looks.map((p, i) => `look${i}.${p.type.split("/")[1]}`),
  };
  files.push({ name: "job.json", data: Buffer.from(JSON.stringify(job)) });
  for (const s of run.shots) if (s.state !== "done") s.state = "making";
  await save(run);
  // About what the small model needs on Kaggle's cards, with room: 20 minutes for every five seconds.
  const seconds = counts.reduce((a, b) => a + b, 0) / film.format.fps;
  const hours = openHours(seconds);
  let dir: string;
  let taken: (() => Promise<void>) | undefined;
  if (place === "mine") dir = await onThisComputer(files, work, run);
  else {
    const { baseWeights, TRAINER_IMAGE } = await import("./modellab.js");
    const weights = place === "kaggle" || back ? undefined : await baseWeights(wan.repo, fetch, { whole: true });
    const hooks: FarHooks = { stopped: () => stopping(run) };
    const handle = back ?? (await startFar(ctx, place, {
      title: `${film.title} · realistic`, kaggle: KAGGLE_REALISTIC, command: ["sh", "/opt/bitpull/realistic.sh"], image: TRAINER_IMAGE, hours, files,
      scripts: [{ name: "realistic.py", data: REALISTIC_SCRIPT }], packages: PIP, env: { BP_MODEL: wan.repo, BP_REVISION: wan.revision, BP_DEPTH: DEPTH },
      ...(weights ? { weights } : {}), gpu: place === "rented" ? "datacenter" : RENTED_CARD, memoryMb: place === "rented" ? 65_536 : 16_384,
    }));
    Object.assign(run, { far: handle, farShots: chosen.map((x) => x.id) });
    await save(run);
    const done = await collectFar(ctx, handle, hours, hooks);
    dir = done.dir;
    taken = done.taken;
    run.spent = Math.round(done.cost * 100) / 100;
  }
  for (const [n, shot] of chosen.entries()) {
    const movie = join(dir, `${n}.mp4`);
    if (!existsSync(movie)) throw new ToolError("realistic_clip_failed");
    await keep(run.folder, film, shot, movie, counts[n]!);
    const r = run.shots.find((x) => x.id === shot.id);
    if (r) r.state = "done";
    await save(run);
  }
  // Only now: closed before this point, BitPull finds the results again.
  await taken?.();
  delete run.far;
  delete run.farShots;
}

/** On this computer's NVIDIA card: an environment of its own, made once. */
async function onThisComputer(files: { name: string; path?: string; data?: Buffer }[], work: string, run: RealisticRun): Promise<string> {
  const { ensureUv, LAB_PYTHON, newTask, runLogged, uvEnv } = await import("./modellab.js");
  const py = join(home(), "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (!existsSync(installed()) || !existsSync(py)) {
    const t = newTask("video", "realistic");
    try {
      const uv = await ensureUv(t);
      await mkdir(home(), { recursive: true });
      await runLogged(uv, ["venv", "--clear", "--python", LAB_PYTHON, join(home(), "venv")], home(), () => undefined, uvEnv());
      await runLogged(uv, ["pip", "install", "--torch-backend", "auto", "--python", py, "torch", "torchvision", "transformers>=4.50", ...PIP], home(), () => undefined, uvEnv());
      await writeFile(installed(), new Date().toISOString());
      t.state = "done";
    } catch (err) {
      Object.assign(t, { state: "failed", error: (err as Error).message.slice(0, 400) });
      throw err;
    }
  }
  const inp = join(work, "in"), out = join(work, "out");
  await mkdir(inp, { recursive: true });
  await mkdir(out, { recursive: true });
  for (const f of files) f.path ? await copyFile(f.path, join(inp, f.name)) : await writeFile(join(inp, f.name), f.data!);
  await writeFile(join(inp, "realistic.py"), REALISTIC_SCRIPT);
  if (freemem() < 4e9) await new Promise((r) => setTimeout(r, 2000));
  await runLogged(py, [join(inp, "realistic.py")], inp, () => undefined, { BP_MODEL: WAN.small.repo, BP_REVISION: WAN.small.revision, BP_DEPTH: DEPTH, BP_IN: inp, BP_WORK: join(work, "mid"), BP_OUT: out, HF_HOME: join(home(), "models") }, () => stopping(run));
  return out;
}

/** In a line, for an AI or a terminal. */
export async function realisticText(folder: string): Promise<string | null> {
  const r = await realisticRun(folder);
  if (!r) return null;
  const done = r.shots.filter((s) => s.state === "done").length;
  return `Realistic version (${r.name}${r.place ? `, ${r.place}` : ""}): ${r.state}, ${done}/${r.shots.length} scenes${r.spent ? `, ${r.spent} credits` : ""}${r.video ? ` · ${r.video}` : ""}${r.error ? ` · ${r.error}` : ""}`;
}
