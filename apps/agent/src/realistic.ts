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
import { addMedia, editFilm, filmStatus, makeVideo, mediaById, mediaPath, missingFrames, readFilm, shotFrames, syncSounds, type FilmFile } from "./films.js";
import { ToolError, type AgentContext } from "./tools.js";

const exec = promisify(execFile);

/**
 * "Make it realistic" (2026-12-11; since 2026-12-16 the whole video with one choice). The Blender video comes first:
 * it decides the camera, the places and the movements. Then an AI the person chooses makes every scene again,
 * photorealistic, following it: a paid video model (BitPull Studio, credits) or the open model Wan VACE (free on the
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
  /** The model makes the scenes' sounds too. */
  sound?: boolean;
  /** The quality it is made in (a paid model's). */
  resolution?: string;
  /** The film's own soundtrack (audio/mix.wav) stays under the new sounds. */
  keepMix?: boolean;
  folder: string;
  state: "making" | "assembling" | "done" | "failed" | "stopped";
  /** The paid model's id, or "open". */
  model: string;
  name: string;
  place?: OpenPlace;
  note?: string;
  shots: { id: string; state: "waiting" | "making" | "done" | "failed"; /** What Studio is doing with it now. */ phase?: string; job?: string; /** The job whose clip is already in the video's folder. */ got?: string; error?: string; /** The model was asked for its sound: whether one came. */ sound?: boolean }[];
  spent: number;
  video?: string;
  error?: string;
  far?: string;
  /** With `far`: the scenes it was sent, in their order. */
  farShots?: string[];
  /** The run on BitPull Studio (1.73.0): followed again after BitPull was closed, never asked twice. */
  remake?: string;
  startedAt: string;
  /** The most the person agreed to for these scenes, and what the parts already over took. */
  agreed?: number;
  spentBefore?: number;
  /** Seconds the last runs with this model took, when there were any. */
  usual?: number;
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

/** Letters of the person's request: the most that reaches the model whole, beside the scene's title and pictures (4000 in all). */
export const NOTE_MAX = 2400;
export const QUALITIES = ["480p", "720p", "1080p", "4k"] as const;
export type Quality = (typeof QUALITIES)[number];
const hasMix = (folder: string) => existsSync(join(folder, "audio", "mix.wav"));
const sizeWanted = (f: FilmFile["format"]) => (Math.min(f.width, f.height) >= 1080 ? "1080p" : Math.min(f.width, f.height) > 540 ? "720p" : "480p") as "480p" | "720p" | "1080p";

/** What can be chosen for this video now: the paid models with the whole price, the open one with its places. */
export async function realisticChoices(ctx: AgentContext, folder: string, machine: { hasNvidia: boolean; vramMb?: number; freeDiskBytes?: number | null }, o: { resolution?: Quality; /** Every quality of each model, with its price. */ qualities?: boolean } = {}) {
  const film = await readFilm(folder);
  const missing = await missingFrames(folder);
  const scenes = await Promise.all(film.shots.map(async (s) => ({ id: s.id, title: s.title, seconds: Math.round(((await framesOf(folder, s)).length / film.format.fps) * 100) / 100 })));
  const ready = scenes.length > 0 && !missing.length;
  // The paid models are BitPull Studio's (1.73.0): each scene made again and checked against the render, a price range.
  const pictures = ready ? await lookPictures(film) : [];
  const looks = pictures.length;
  // Scenes where a voice of the film is heard: their lips are synced too, priced here.
  const wins = ready ? await sceneWindows(folder, film) : {};
  const spoken = await Promise.all(scenes.map(async (s) => !!wins[s.id] && (await voicesIn(film, wins[s.id]!))));
  type Options = Awaited<ReturnType<typeof ctx.client.remakeOptions>>;
  const wanted = o.resolution ?? sizeWanted(film.format);
  const ask = (resolution: Quality): Promise<Options> => ctx.client.remakeOptions({ scenes: scenes.map((s) => s.seconds), resolution, aspect: near(film.format.width, film.format.height), references: looks, voices: spoken }).catch(() => ({ models: [] }));
  // A quality the model does not have comes back as its own nearest one: each is listed once (2026-12-26).
  const [options, ...others] = ready ? await Promise.all([ask(wanted), ...(o.qualities ? QUALITIES.filter((q) => q !== wanted).map(ask) : [])]) : [{ models: [] } as Options];
  const qualities = (id: string) => {
    const all = new Map<string, { resolution: string; low?: number; credits?: number }>();
    for (const x of [options!, ...others]) for (const m of x.models) if (m.id === id && m.ok && m.resolution && !all.has(m.resolution)) all.set(m.resolution, { resolution: m.resolution, low: m.low, credits: m.credits });
    return [...all.values()].sort((a, b) => QUALITIES.indexOf(a.resolution as Quality) - QUALITIES.indexOf(b.resolution as Quality));
  };
  return { ready, missing, scenes, noteMax: NOTE_MAX, pictures: await lookNames(film, pictures), /** A soundtrack in one file (audio/mix.wav): kept, or left out of the realistic version when its sounds are made new. */ mix: hasMix(folder), /** The sound stays the video's own: without any, it stays silent whatever the note asks. */ silent: !film.sounds.length, effects: film.sounds.some((s) => s.role === "sound" && s.made !== "realistic"), /** Only models that follow every movement (2026-12-26); how many seconds are paid and never seen, since a model makes at least a few. */ paid: options!.models.filter((m) => m.follows).map((m) => ({ ...m, ...(o.qualities && m.ok ? { qualities: qualities(m.id) } : {}), ...(m.lengths ? { unused: Math.round(m.lengths.reduce((n, l, i) => n + Math.max(0, l - (scenes[i]?.seconds ?? l)), 0) * 10) / 10 } : {}) })), usable: options!.usable ?? null, open: { name: "Wan 2.1 VACE", places: (await openPlaces(ctx, machine)).map((p) => (p.creditsPerHour ? { ...p, most: Math.ceil(p.creditsPerHour * (openHours(scenes.reduce((n, s) => n + s.seconds, 0)) + 0.4)) } : p)) } };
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
# Larger than the video when a better quality was chosen, never larger than the clip really is.
grow = max(1, min(a.get("grow", 1), w / a["width"], h / a["height"]))
a["width"], a["height"] = round(a["width"] * grow / 2) * 2, round(a["height"] * grow / 2) * 2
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

/** How long a clip lasts, read by Blender (no other program is needed). */
export async function movieSeconds(movie: string): Promise<number> {
  const out = `${movie}.json`;
  await withBlender(`
import bpy, json, sys
a = json.loads(open(sys.argv[-1]).read())
c = bpy.data.movieclips.load(a["movie"])
json.dump({"seconds": c.frame_duration / max(c.fps, 1)}, open(a["out"], "w"))
`, { movie, out });
  const r = JSON.parse(await readFile(out, "utf8")) as { seconds: number };
  await rm(out, { force: true });
  return r.seconds;
}

/** The AI's clip becomes the scene's realistic frames: as many as the render's, at the video's size or larger (grow). */
export async function fitClip(movie: string, out: string, o: { frames: number; fps: number; width: number; height: number; /** How many times larger than that it may be. */ grow?: number }) {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await withBlender(FIT, { movie, out, ...o });
  const made = (await readdir(out)).filter((f) => f.startsWith("frame_")).length;
  if (made !== o.frames) throw new ToolError("realistic_clip_failed");
}

// ---- making it ---------------------------------------------------------------------------------------------------------

// Tried live on 2026-12-16: words about people made the open model add one. Only what the render shows.
const LOOK = "Real live-action footage shot with a cinema camera: real materials and surfaces, natural light and shadows, natural motion, shallow depth of field, subtle film grain. Exactly the subjects, objects and background of the scene: nothing added, nothing removed, nothing replaced. No animation look, no subtitles.";
/** What the person wrote before starting, before anything else that may be cut for length (owner, 2026-12-26). */
const wish = (note: string | undefined) => (note?.trim() ? `The person's own request, to follow first: ${note.trim()}` : "");
const context = (film: FilmFile) => `The whole video, for context: ${film.brief.slice(0, 1200)}`;

/** The pictures of the characters and of the style the person gave, as the AI's references. */
/**
 * The film's voices during one scene, as a WAV exactly as long as the scene (1.73.0): the remade clip's lips follow it.
 * Only the sounds marked "voice"; nothing is written when no voice is heard in the scene.
 */
const VOICES = `
import bpy, json, sys
a = json.loads(open(sys.argv[-1]).read())
s = bpy.context.scene
s.sequence_editor_create()
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
s.render.fps = a["fps"]
s.frame_start, s.frame_end = 1, a["frames"]
heard = False
for n, v in enumerate(a["voices"]):
    st = seq.new_sound("v%d" % n, v["path"], 1 + n % 30, int(round(v["frame"])))
    st.volume = v["volume"]
    if st.frame_final_start <= a["frames"] and st.frame_final_end > 1:
        heard = True
if heard:
    bpy.ops.sound.mixdown(filepath=a["out"], check_existing=False, container="WAV", codec="PCM", format="S16", mixrate=48000)
`;

/** Where each scene starts in the finished video (seconds) and how long it is: the same rules as the assembly (cuts, dissolves). */
export async function sceneWindows(folder: string, film: FilmFile): Promise<Record<string, { start: number; seconds: number }>> {
  const fps = film.format.fps;
  const count = Object.fromEntries(await Promise.all(film.shots.map(async (s) => [s.id, (await framesOf(folder, s)).length] as const)));
  const out: Record<string, { start: number; seconds: number }> = {};
  let cursor = 0;
  if (film.timeline?.length) {
    let prevFade = 0;
    for (const t of film.timeline) {
      const n = count[t.shot] ?? 0;
      if (!n) continue;
      const skipStart = Math.round((t.cutStart ?? 0) * fps);
      const frames = Math.max(1, n - skipStart - Math.round((t.cutEnd ?? 0) * fps));
      const start = cursor - Math.min(prevFade, frames - 1);
      // The whole scene's clip begins before its cut, by the frames cut at its start.
      if (!out[t.shot]) out[t.shot] = { start: (start - skipStart) / fps, seconds: n / fps };
      cursor = start + frames;
      prevFade = Math.round((t.fade ?? 0) * fps);
    }
  } else {
    for (const s of film.shots) {
      const n = count[s.id] ?? 0;
      out[s.id] = { start: cursor / fps, seconds: n / fps };
      cursor += n;
    }
  }
  return out;
}

/** Whether a voice of the film may be heard in a scene (it starts before the scene ends and less than 60 s before it). */
async function voicesIn(film: FilmFile, win: { start: number; seconds: number }) {
  return film.sounds.some((v) => v.role === "voice" && v.startSec < win.start + win.seconds && v.startSec > win.start - 60);
}

/** The voices heard during a scene, as a WAV of its length, or null when nobody speaks in it. */
async function sceneVoice(film: FilmFile, shot: FilmFile["shots"][number], win: { start: number; seconds: number } | undefined, work: string): Promise<string | null> {
  if (!win) return null;
  const voices = [];
  for (const v of film.sounds.filter((x) => x.role === "voice")) {
    const m = await mediaById(v.mediaId);
    if (m) voices.push({ path: mediaPath(m), frame: 1 + (v.startSec - win.start) * film.format.fps, volume: v.volume });
  }
  if (!voices.length) return null;
  const out = join(work, `voice-${shot.id}.wav`);
  await withBlender(VOICES, { voices, fps: film.format.fps, frames: Math.max(1, Math.round(win.seconds * film.format.fps)), out });
  return existsSync(out) ? out : null;
}

async function lookPictures(film: FilmFile) {
  const out: { path: string; type: string; role: string; note?: string; name: string }[] = [];
  const { withLibraryIds } = await import("./films.js");
  // The people first, then the objects, the style and the place (these two were left out until 2026-12-25). Never the logo.
  const order = ["character", "object", "style", "setting"];
  const wanted = (await withLibraryIds(film)).references.filter((x) => order.includes(x.role) && !x.shot).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
  for (const r of wanted) {
    if (out.length >= 4) break;
    const m = r.mediaId ? await mediaById(r.mediaId) : null;
    const type = m?.kind === "image" ? ({ png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" } as Record<string, string>)[m.file.split(".").at(-1)!.toLowerCase()] : undefined;
    if (m && type) out.push({ path: mediaPath(m), type, role: r.role, name: m.name || m.file, ...(r.note ? { note: r.note } : {}) });
  }
  return out;
}

/** The names of the pictures that go to the model, and of the video's others: said before starting (owner, 2026-12-26). */
async function lookNames(film: FilmFile, used: { path: string; name: string }[]) {
  const { withLibraryIds } = await import("./films.js");
  const left: string[] = [];
  for (const r of (await withLibraryIds(film)).references) {
    const m = r.mediaId ? await mediaById(r.mediaId) : null;
    if (m?.kind === "image" && r.role !== "logo" && !used.some((u) => u.path === mediaPath(m))) left.push(m.name || m.file);
  }
  return { used: used.map((u) => u.name), left: [...new Set(left)] };
}

/** What each reference picture is for, in the order they are sent: a street is never taken for a person. */
export const whatFor = (looks: { role: string; note?: string }[]) =>
  looks.length ? `Reference pictures, in order: ${looks.map((l, i) => `${i + 1}, the ${{ character: "main subject and its clothes", object: "object", setting: "place", style: "light and style" }[l.role] ?? l.role}${l.note ? ` (${l.note.slice(0, 200)})` : ""}`).join("; ")}.` : "";

export interface RealisticAsk { sound?: boolean;
  /** A paid model's id (realisticChoices), or "open". */
  model: string;
  place?: OpenPlace;
  shots?: string[];
  /** Anything the person wants to add: "at sunset", "the dog is a real labrador". */
  note?: string;
  /** Left out: the nearest to the video's size. */
  resolution?: Quality;
  /** With sound: the video's own soundtrack (audio/mix.wav) stays under the new sounds. */
  keepMix?: boolean;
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
  const c = await realisticChoices(ctx, folder, machine, { resolution: o.resolution });
  if (!c.ready) throw new ToolError("realistic_needs_render");
  const film = await readFilm(folder);
  const chosen = film.shots.filter((s) => !o.shots?.length || o.shots.includes(s.id));
  if (!chosen.length) throw new ToolError("video_shot_not_found");
  const open = o.model === OPEN_VIDEO;
  const paid = open ? undefined : c.paid.find((m) => m.id === o.model);
  if (!open && !paid) throw new ToolError("realistic_no_model");
  if (paid && !paid.ok) throw new ToolError("realistic_too_long");
  // Never another quality, at another price, than the one chosen.
  if (paid && o.resolution && paid.resolution !== o.resolution) throw new ToolError("realistic_no_model");
  const place = open ? (o.place ?? c.open.places.find((p) => p.ok)?.place) : undefined;
  const at = c.open.places.find((p) => p.place === place);
  // Sent before BitPull was closed, and still there: followed again, wherever it is.
  const far = before?.error === "realistic_closed" && before.model === o.model && before.place === place && before.note === o.note ? before.far : undefined;
  if (open && !at?.ok && !far) throw new ToolError(at?.why ? `realistic_place_${at.why}` : "realistic_no_place");
  const run: RealisticRun = {
    folder, state: "making", model: o.model, name: paid?.name ?? c.open.name, ...(place ? { place } : {}), spent: 0, startedAt: new Date().toISOString(),
    ...(o.note ? { note: o.note } : {}),
    // The sounds of the action too, unless the film has its own effects or the person said no.
    // A soundtrack in one file has its effects too: new ones would be heard twice, so only when asked (2026-12-26).
    ...(paid && (o.sound ?? (!c.mix && !film.sounds.some((s) => s.role === "sound" && s.made !== "realistic"))) ? { sound: true } : {}),
    ...(paid?.resolution ? { resolution: paid.resolution } : {}), ...(o.keepMix ? { keepMix: true } : {}),
    shots: [],
  };
  // The same request, stopped halfway: what is ready stays and a clip already being made is taken, never paid twice.
  const again = before && before.state !== "done" && before.model === o.model && before.place === run.place && before.note === run.note && (before.resolution ?? run.resolution) === run.resolution ? before : null;
  if (again?.remake && paid) run.remake = again.remake;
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
    const need = ((paid.low ?? paid.credits ?? 0) * (todo.length - asked)) / Math.max(1, c.scenes.length);
    if (c.usable < need * 0.98) throw new ToolError(`realistic_credits: ${Math.ceil(need)}`);
  }
  const usual = (await times())[`${run.model}:${run.place ?? ""}`];
  if (usual) run.usual = Math.round(usual * rounds(run));
  runs.set(folder, run);
  await save(run);
  // New sounds take the place of the old soundtrack in the realistic version only; without new ones it comes back.
  if (c.mix && (run.sound || chosen.length === film.shots.length)) await editFilm(folder, (f) => {
    if (run.sound && !o.keepMix) f.realisticNoMix = true;
    else delete f.realisticNoMix;
  });
  // The agent of this video gets the request too, as any change the person asks: it checks the result against it.
  const said = o.note?.trim();
  if (said && !film.changes.some((x) => !x.done && x.text === said)) await editFilm(folder, (f) => void f.changes.push({ id: randomUUID().slice(0, 8), shot: chosen.length === 1 ? chosen[0]!.id : null, text: said, when: run.startedAt, done: false }));
  void (async () => {
    let end: "done" | "failed" | undefined;
    const work = join(tmpdir(), `bitpull-realistic-${randomUUID()}`);
    await mkdir(work, { recursive: true });
    try {
      if (paid && todo.length) await withStudio(ctx, film, todo, run, o.note, work, Object.fromEntries(c.scenes.map((s, i) => [s.id, paid.lengths?.[i] ?? Math.max(4, Math.ceil(s.seconds))])), paid);
      else if (todo.length) await withOpen(ctx, film, far && before?.farShots ? before.farShots.flatMap((id) => film.shots.filter((x) => x.id === id)) : todo, run, o.note, work, place!, far);
      if (stopping(run)) return;
      run.state = "assembling";
      await save(run);
      run.video = await makeVideo(folder, { look: "realistic" });
      end = "done";
      if (todo.length === run.shots.length) await learnTime(run);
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

/** The price of making some scenes (or all) realistic with one model, before anything starts. */
export async function realisticPrice(ctx: AgentContext, folder: string, o: { model: string; shots?: string[]; resolution?: Quality }): Promise<{ low?: number; credits?: number }> {
  const film = await readFilm(folder);
  return priceOf(ctx, folder, film, film.shots.filter((s) => !o.shots?.length || o.shots.includes(s.id)), o.model, o.resolution);
}
async function priceOf(ctx: AgentContext, folder: string, film: FilmFile, shots: FilmFile["shots"], model: string, resolution?: Quality) {
  const wins = await sceneWindows(folder, film);
  const seconds = await Promise.all(shots.map(async (s) => Math.round(((await framesOf(folder, s)).length / film.format.fps) * 100) / 100));
  const voices = await Promise.all(shots.map(async (s) => !!wins[s.id] && (await voicesIn(film, wins[s.id]!))));
  const o = await ctx.client.remakeOptions({ scenes: seconds, resolution: resolution ?? sizeWanted(film.format), aspect: near(film.format.width, film.format.height), references: (await lookPictures(film)).length, voices }).catch(() => null);
  const m = o?.models.find((x) => x.id === model && x.ok);
  return { low: m?.low, credits: m?.credits };
}

/** How long each model took, a group of three scenes (made together) at a time: said the next time, never guessed. */
const timesFile = () => join(bitpullHome(), "realistic-times.json");
const times = async () => (await readFile(timesFile(), "utf8").then((t) => JSON.parse(t) as Record<string, number>, () => ({}) as Record<string, number>)) ?? {};
const rounds = (run: RealisticRun) => (run.model === "open" ? run.shots.length : run.shots.length > 1 ? 1 + Math.ceil((run.shots.length - 1) / 3) : 1);
async function learnTime(run: RealisticRun) {
  const all = await times();
  const now = (Date.now() - Date.parse(run.startedAt)) / 1000 / Math.max(1, rounds(run));
  const k = `${run.model}:${run.place ?? ""}`;
  all[k] = Math.round(all[k] ? (all[k] + now) / 2 : now);
  await writeFile(timesFile(), JSON.stringify(all)).catch(() => undefined);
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
  if (run!.remake) await ctx.client.remakeStop(run!.remake).catch(() => undefined);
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
    await startRealistic(ctx, folder, { model: r.model, place: r.place, note: r.note, sound: !!r.sound, keepMix: r.keepMix, resolution: r.resolution as Quality | undefined, shots: r.shots.map((x) => x.id) }, machine).catch(() => undefined);
  }
}

/** A video of 480 lines made at 1080p was made small again, and the better quality paid for nothing (2026-12-26). */
const growth = (f: FilmFile["format"], resolution?: string) => Math.max(1, ({ "480p": 480, "720p": 720, "1080p": 1080, "4k": 2160 }[resolution ?? ""] ?? 0) / Math.min(f.width, f.height));

/** A scene is ready: its frames are written down in the film. */
async function keep(folder: string, film: FilmFile, shot: FilmFile["shots"][number], movie: string, frames: number, resolution?: string) {
  const rel = `shots/${shot.id}-realistic`;
  await fitClip(movie, join(folder, rel), { frames, fps: film.format.fps, width: film.format.width, height: film.format.height, grow: growth(film.format, resolution) });
  await editFilm(folder, (f) => {
    const s = f.shots.find((x) => x.id === shot.id);
    if (s) s.realistic = rel;
  });
}

const SOUND = `
import aud, json, sys, wave
import numpy as np
a = json.load(open(sys.argv[sys.argv.index("--") + 1]))
s = aud.Sound(a["movie"])
try:
    d = s.data()
    r = int(s.specs[0])
except Exception:
    d = np.zeros((0, 1)); r = 48000
d = d[: int(a["seconds"] * r)]
# A silent track is no sound: nothing is written.
if len(d) and float(np.abs(d).max()) > 0.003:
    n = min(len(d) // 2, int(r * 0.03))
    ramp = np.linspace(0, 1, n)[:, None]
    d = d.copy()
    d[:n] *= ramp
    d[len(d) - n:] *= ramp[::-1]
    with wave.open(a["out"], "wb") as w:
        w.setnchannels(d.shape[1]); w.setsampwidth(2); w.setframerate(r)
        w.writeframes((np.clip(d, -1, 1) * 32767).astype("<i2").tobytes())
`;
/** The sound a model made with a scene, as a track of its own tied to it: heard, moved, lowered and taken away like any other. */
export async function keepSound(ctx: AgentContext, folder: string, shot: { id: string; title: string }, movie: string, seconds: number): Promise<boolean> {
  const out = join(tmpdir(), `bitpull-sound-${randomUUID()}.wav`);
  try {
    await withBlender(SOUND, { movie, seconds, out });
    const old = (x: FilmFile["sounds"][number]) => x.made === "realistic" && x.at?.shot === shot.id;
    if (!existsSync(out)) {
      // Made again, this time without sound: the old version's sound does not belong to these pictures.
      if ((await readFilm(folder)).sounds.some(old)) {
        await editFilm(folder, (f) => void (f.sounds = f.sounds.filter((x) => !old(x))));
        await syncSounds(folder);
      }
      return false;
    }
    const media = await addMedia(ctx, { data: `data:audio/wav;base64,${(await readFile(out)).toString("base64")}`, fileName: `${shot.id} sound.wav`, name: `${shot.title || shot.id} · sound`.slice(0, 80) }, { chosenByPerson: true });
    await editFilm(folder, (f) => {
      f.sounds = f.sounds.filter((x) => !old(x));
      f.sounds.push({ mediaId: media.id, role: "sound", startSec: 0, volume: 0.8, made: "realistic", at: { shot: shot.id, sec: 0 } });
    });
    await syncSounds(folder);
    return true;
  } finally {
    await rm(out, { force: true });
  }
}

/**
 * The paid way, through BitPull Studio (1.73.0, owner: "more models and more control… perfect videos"): the scenes'
 * clips, three moments of each and the reference pictures go to Studio; Studio makes each scene again, looks at it
 * beside the render and makes a wrong one again once, never over the most approved; each scene that is ready comes
 * back here and becomes as many frames as the render had.
 */
async function withStudio(ctx: AgentContext, film: FilmFile, chosen: FilmFile["shots"], run: RealisticRun, note: string | undefined, work: string, lengths: Record<string, number>, model: { follows: boolean; resolution?: string; credits?: number }) {
  const up = async (file: string, type: string) => ctx.client.studioPutFile(await readFile(file), type);
  const jpeg = (dataUrl: string) => Buffer.from(dataUrl.split(",")[1] ?? "", "base64");
  if (!run.remake) {
    run.agreed ??= (await priceOf(ctx, run.folder, film, chosen, run.model, run.resolution as Quality | undefined)).credits ?? model.credits ?? 0;
    // Photos of a phone are many megabytes: small copies, as large as the AI can use.
    const given = await lookPictures(film);
    const looks = await smallPictures(given.map((p) => p.path), work, "look");
    const what = whatFor(given);
    // The same people in every scene (owner: "consistency of the characters… always the same"): the reference
    // pictures first, then a frame of up to two scenes already made realistic, also when one scene is made at a time.
    const made = film.shots.filter((x) => x.realistic && !chosen.some((c) => c.id === x.id) && existsSync(join(run.folder, x.realistic!)));
    const before: string[] = [];
    for (const x of made.slice(0, Math.max(0, Math.min(2, 4 - looks.length)))) {
      const dir = join(run.folder, x.realistic!);
      const pics = (await readdir(dir)).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort();
      if (pics.length) before.push(join(dir, pics[Math.floor(pics.length / 2)]!));
    }
    // All at once, each scene had its own sky and light (2026-12-25): the first one is made alone, then the others like it.
    const now = chosen.length > 1 && !made.length ? chosen.slice(0, 1) : chosen;
    const like = before.length ? "The last reference pictures are frames of scenes already made: the same person, clothes, vehicle, light, sky, colours and time of day, also where the 3D preview has another sky." : "";
    const references: string[] = [];
    for (const l of [...looks.slice(0, 4), ...(await smallPictures(before, work, "made"))]) references.push(await ctx.client.studioPutFile(jpeg(l), "image/jpeg"));
    const scenes = [];
    const wins = await sceneWindows(run.folder, film);
    for (const shot of now) {
      if (stopping(run)) return;
      const frames = await framesOf(run.folder, shot);
      const moments = [frames[0]!, frames[Math.floor(frames.length / 2)]!, frames.at(-1)!];
      const stills: string[] = [];
      for (const p of await smallPictures(moments, work, `still-${shot.id}`)) stills.push(await ctx.client.studioPutFile(jpeg(p), "image/jpeg"));
      let video: string | undefined;
      if (model.follows) {
        const clip = join(work, `${shot.id}.mp4`);
        await sceneClip(frames, clip, film.format.fps, { seconds: lengths[shot.id], quality: "HIGH" });
        video = await up(clip, "video/mp4");
      }
      // The film's own voices in this scene: the lips follow them (the sound of the video does not change).
      const wav = await sceneVoice(film, shot, wins[shot.id], work).catch(() => null);
      const voice = wav ? await up(wav, "audio/wav") : undefined;
      scenes.push({ id: shot.id, seconds: Math.round((frames.length / film.format.fps) * 100) / 100, ...(video ? { video } : {}), stills, prompt: [wish(note), `This scene: ${shot.title}.`, what, like, LOOK, context(film)].filter(Boolean).join("\n").slice(0, 3800), ...(voice ? { voice } : run.sound ? { sound: true } : {}) });
    }
    // Written down before it is asked: if the answer is lost, the same run is asked again, not a second one.
    run.remake = randomUUID();
    await save(run);
    await ctx.client.remakeStart({ id: run.remake, model: run.model, resolution: model.resolution ?? sizeWanted(film.format), aspect: near(film.format.width, film.format.height), references, scenes, max_credits: Math.max(0.01, Math.round((run.agreed - (run.spentBefore ?? 0)) * 100) / 100) });
  }
  // Large videos take hours: followed for up to two days (BitPull may also be closed and opened again meanwhile).
  for (const until = Date.now() + 48 * 3600_000; ; ) {
    if (stopping(run)) {
      await ctx.client.remakeStop(run.remake!).catch(() => undefined);
      return;
    }
    const st = await ctx.client.remakeState(run.remake!).catch((err: Error) => {
      if (Date.now() > until) throw err;
      return null;
    });
    if (st) {
      run.spent = Math.round(((run.spentBefore ?? 0) + (st.spent ?? run.spent - (run.spentBefore ?? 0))) * 100) / 100;
      for (const s of st.scenes) {
        const r = run.shots.find((x) => x.id === s.id);
        const shot = chosen.find((x) => x.id === s.id);
        if (!r || !shot || r.state === "done") continue;
        r.phase = s.status;
        if (s.status !== "done" || !s.url) {
          r.state = s.status === "failed" ? "failed" : "making";
          if (s.error) r.error = s.error.slice(0, 300);
          continue;
        }
        // Paid: kept beside the scene until its frames are made, whatever happens.
        const movie = join(run.folder, "shots", `${shot.id}-realistic-clip.mp4`);
        // Large clips on a slow line: tried again a few times before giving up (the scene stays paid and ready on Studio).
        let bytes: Buffer | null = null;
        for (let k = 0; !bytes; k++) {
          bytes = await ctx.client.studioDownload(s.url).catch((err: Error) => {
            if (k >= 3) throw err;
            return null;
          });
          if (!bytes) await new Promise((res) => setTimeout(res, every));
        }
        await writeFile(movie, bytes);
        const n = (await framesOf(run.folder, shot)).length;
        await keep(run.folder, film, shot, movie, n, run.resolution);
        if (run.sound) r.sound = await keepSound(ctx, run.folder, shot, movie, n / film.format.fps).catch(() => false);
        await rm(movie, { force: true });
        Object.assign(r, { state: "done" as const, ...(s.note ? { error: s.note.slice(0, 300) } : {}) });
      }
      await save(run);
      if (st.status === "done") {
        const rest = chosen.filter((x) => run.shots.find((r) => r.id === x.id)?.state !== "done");
        if (!rest.length || rest.length === chosen.length) return;
        delete run.remake;
        run.spentBefore = run.spent;
        await save(run);
        return withStudio(ctx, await readFilm(run.folder), rest, run, note, work, lengths, model);
      }
      if (st.status === "stopped") {
        // Stopped before (the person stopped it, then started again): what was ready is here now; the rest is asked anew.
        delete run.remake;
        await save(run);
        const rest = chosen.filter((x) => run.shots.find((r) => r.id === x.id)?.state !== "done");
        if (rest.length) return withStudio(ctx, film, rest, run, note, work, lengths, model);
        return;
      }
      if (st.status === "failed") {
        // What is ready stays; starting again asks only the rest (a new run on Studio).
        delete run.remake;
        await save(run);
        throw new ToolError(`realistic_failed: ${st.error ?? st.status}`);
      }
    }
    if (Date.now() > until) throw new ToolError("realistic_too_slow");
    await new Promise((res) => setTimeout(res, every));
  }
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
    scenes: chosen.map((s, n) => ({ clip: `clip${n}.mp4`, frames: counts[n], prompt: [wish(note), LOOK, `This scene: ${s.title}.`, whatFor(looks), context(film)].filter(Boolean).join("\n") })),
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
  // Only what is really missing now: a sound added since then counts.
  const film = await readFilm(folder);
  const mute = r.shots.filter((s) => s.state === "done" && !s.sound && !film.sounds.some((x) => !x.at || x.at.shot === s.id)).map((s) => s.id);
  return `Realistic version (${r.name}${r.place ? `, ${r.place}` : ""}): ${r.state}, ${done}/${r.shots.length} scenes${r.spent ? `, ${r.spent} credits` : ""}${r.video ? ` · ${r.video}` : ""}${r.error ? ` · ${r.error}` : ""}${r.note ? `\nThe person asked for this version: "${r.note}". It went to the model; check the pictures and the sound against it, fix what is missing, then mark it done in film.json → changes.` : ""}${mute.length ? `\nNo sound came with ${mute.join(", ")}: add it (video_audio or video_sounds_search, then video_mix).` : ""}`;
}
