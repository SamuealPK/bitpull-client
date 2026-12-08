/**
 * Videos made from a description and the person's own images and sounds (owner's request, 2026-12-08), the way the
 * short "Keep Warm" was made: everything in Blender built by code that the person's AI writes (models, fur, rig,
 * animation, lights), rendered on BitPull, put together with the sounds into one MP4. "Super simple and intuitive".
 *
 * - The media library (~/BitPull Media): images and sounds kept once and used by any number of videos.
 * - A video (~/BitPull Videos/<name>): `film.json` (what it is about, the references and sounds it uses, its shots,
 *   the changes asked), the code the AI writes (`src/`), one Blender scene per shot (`shots/`), previews and the
 *   finished `output/<name>.mp4`.
 * - The AI follows the bundled skill "make-film"; the person asks for changes on one shot, also by clicking on the
 *   point of the picture to change, and only that shot is made and rendered again.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";
import { findBlender } from "./blenderlocal.js";
import { authorisedFolder, isInside } from "./config.js";
import { planRender, renderStatus, startRender, type RenderState } from "./render.js";
import { ToolError, type AgentContext } from "./tools.js";

const exec = promisify(execFile);

export const MEDIA_DIR = () => process.env.BITPULL_MEDIA_DIR ?? join(homedir(), "BitPull Media");
export const VIDEOS_DIR = () => process.env.BITPULL_VIDEOS_DIR ?? join(homedir(), "BitPull Videos");
const MAX_MEDIA_BYTES = 500 * 1024 * 1024;

export const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
export const AUDIO_TYPES: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".flac": "audio/flac" };
export const VIDEO_TYPES: Record<string, string> = { ".mp4": "video/mp4" };

export interface MediaItem {
  id: string;
  name: string;
  kind: "image" | "audio";
  /** File name inside the library's images/ or audio/ folder. */
  file: string;
  bytes: number;
  /** What it is, in the person's words ("the chick", "rain on a window"): the AI reads it. */
  note?: string;
  added: string;
}

export type ReferenceRole = "character" | "setting" | "style" | "object" | "other";
export type SoundRole = "music" | "voice" | "sound";

export interface FilmFile {
  version: 1;
  title: string;
  /** What happens, in the person's words. */
  brief: string;
  references: { mediaId: string; role: ReferenceRole; note?: string }[];
  sounds: { mediaId: string; role: SoundRole; startSec: number; volume: number; note?: string }[];
  /** Picture and length the person asked for. */
  format: { width: number; height: number; fps: number; seconds: number };
  /** Written by the AI as it builds the film (make-film skill): one Blender scene per shot. */
  shots: { id: string; title: string; file: string; preview?: string; status?: "planned" | "built" | "rendered"; seconds?: number }[];
  /** Changes the person asked, one shot at a time; the AI marks them done. */
  changes: { id: string; shot: string | null; text: string; at?: { x: number; y: number }; when: string; done: boolean }[];
  /** The finished video, relative to the video's folder. */
  video?: string;
  updated: string;
}

// ---- media library ---------------------------------------------------------------------------------------------

const libraryFile = () => join(MEDIA_DIR(), "library.json");

export async function listMedia(): Promise<MediaItem[]> {
  try {
    const items = (JSON.parse(await readFile(libraryFile(), "utf8")) as { items?: MediaItem[] }).items ?? [];
    return items.filter((i) => existsSync(mediaPath(i)));
  } catch {
    return [];
  }
}

async function saveMedia(items: MediaItem[]) {
  await mkdir(MEDIA_DIR(), { recursive: true });
  await writeFile(libraryFile(), JSON.stringify({ items }, null, 2));
}

export const mediaPath = (i: MediaItem) => join(MEDIA_DIR(), i.kind === "image" ? "images" : "audio", i.file);

export function mediaKind(name: string): "image" | "audio" | null {
  const ext = extname(name).toLowerCase();
  return IMAGE_TYPES[ext] ? "image" : AUDIO_TYPES[ext] ? "audio" : null;
}

/** A file name that is safe and new inside a folder. */
async function freeName(dir: string, wanted: string): Promise<string> {
  const ext = extname(wanted).toLowerCase();
  const stem = basename(wanted, extname(wanted)).replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 60) || "media";
  for (let n = 1; n < 1000; n++) {
    const name = `${stem}${n > 1 ? `-${n}` : ""}${ext}`;
    if (!existsSync(join(dir, name))) return name;
  }
  return `${randomUUID().slice(0, 8)}${ext}`;
}

/**
 * Adds an image or a sound to the library, once, for every video: from a file on this computer (inside an authorised
 * folder, or chosen by the person in the app) or from the data the page read (a file dropped on it).
 */
export async function addMedia(ctx: AgentContext, o: { name?: string; note?: string; path?: string; data?: string; fileName?: string }, opts: { chosenByPerson?: boolean } = {}): Promise<MediaItem> {
  let source: string | null = null;
  let bytes: Buffer | null = null;
  let original = o.fileName ?? "";
  if (o.path) {
    source = opts.chosenByPerson ? (existsSync(o.path) ? o.path : null) : await authorisedFolder(ctx.config, o.path);
    if (!source) throw new ToolError(`${o.path} is not inside a folder you authorised in BitPull.`);
    original = basename(source);
  } else if (o.data) {
    const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(o.data);
    if (!m) throw new ToolError("media_data_invalid");
    bytes = Buffer.from(m[2]!, "base64");
  } else throw new ToolError("media_missing");
  const kind = mediaKind(original);
  if (!kind) throw new ToolError("Only images (PNG, JPG, WebP, GIF) and sounds (MP3, WAV, M4A, AAC, OGG, FLAC) can go in the library.");
  const size = bytes ? bytes.length : (await stat(source!)).size;
  if (size > MAX_MEDIA_BYTES) throw new ToolError("media_too_large");
  const dir = join(MEDIA_DIR(), kind === "image" ? "images" : "audio");
  await mkdir(dir, { recursive: true });
  const file = await freeName(dir, original);
  if (bytes) await writeFile(join(dir, file), bytes);
  else await copyFile(source!, join(dir, file));
  const item: MediaItem = { id: randomUUID().slice(0, 8), name: (o.name ?? "").trim().slice(0, 80) || basename(file, extname(file)), kind, file, bytes: size, ...(o.note?.trim() ? { note: o.note.trim().slice(0, 500) } : {}), added: new Date().toISOString() };
  await saveMedia([...(await listMedia()), item]);
  return item;
}

export async function updateMedia(id: string, o: { name?: string; note?: string }): Promise<MediaItem> {
  const items = await listMedia();
  const item = items.find((i) => i.id === id);
  if (!item) throw new ToolError("media_not_found");
  if (typeof o.name === "string" && o.name.trim()) item.name = o.name.trim().slice(0, 80);
  if (typeof o.note === "string") item.note = o.note.trim().slice(0, 500) || undefined;
  await saveMedia(items);
  return item;
}

/** Removes an item from the library; says which videos used it (they keep working until they are made again). */
export async function removeMedia(id: string): Promise<{ removed: boolean; usedBy: string[] }> {
  const items = await listMedia();
  const item = items.find((i) => i.id === id);
  if (!item) return { removed: false, usedBy: [] };
  const usedBy = (await listFilms()).filter((f) => f.uses.includes(id)).map((f) => f.title);
  await rm(mediaPath(item), { force: true });
  await saveMedia(items.filter((i) => i.id !== id));
  return { removed: true, usedBy };
}

export async function mediaById(id: string): Promise<MediaItem | null> {
  return (await listMedia()).find((i) => i.id === id) ?? null;
}

// ---- videos ------------------------------------------------------------------------------------------------------

const slug = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "video";

export async function readFilm(folder: string): Promise<FilmFile> {
  try {
    return JSON.parse(await readFile(join(folder, "film.json"), "utf8")) as FilmFile;
  } catch {
    throw new ToolError("This folder is not a BitPull video (no film.json).");
  }
}

async function saveFilm(folder: string, film: FilmFile) {
  film.updated = new Date().toISOString();
  await writeFile(join(folder, "film.json"), JSON.stringify(film, null, 2));
}

/** A video folder the AI or the page may use: an authorised folder with a film.json. */
export async function filmFolder(ctx: AgentContext, folder: string): Promise<string> {
  const real = await authorisedFolder(ctx.config, folder);
  if (!real || !existsSync(join(real, "film.json"))) throw new ToolError("video_not_found");
  return real;
}

export async function listFilms(): Promise<{ folder: string; title: string; updated: string; shots: number; video: string | null; pending: number; uses: string[] }[]> {
  const out = [];
  for (const name of await readdir(VIDEOS_DIR()).catch(() => [] as string[])) {
    const folder = join(VIDEOS_DIR(), name);
    try {
      const f = await readFilm(folder);
      out.push({ folder, title: f.title, updated: f.updated, shots: f.shots.length, video: f.video && existsSync(join(folder, f.video)) ? join(folder, f.video) : null, pending: f.changes.filter((c) => !c.done).length, uses: [...f.references.map((r) => r.mediaId), ...f.sounds.map((s) => s.mediaId)] });
    } catch {
      /* not a video */
    }
  }
  return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

const README = (title: string) => `# ${title}

A video made with BitPull. Open this folder in Projects and ask the AI; it follows the make-film skill.

- film.json: what happens, the images and sounds it uses (from ~/BitPull Media), the shots and the changes asked.
- src/: the code that builds everything in Blender (models, fur, animation, lights, cameras).
- shots/: one Blender scene per shot, built by that code.
- previews/: one still per shot, to check before rendering.
- output/: the finished video.
`;

/**
 * The method for any AI the person opens in this folder (Claude Code, Codex, Gemini CLI, Cursor, Copilot, Aider…),
 * owner 2026-12-08: AGENTS.md holds the make-film skill itself, CLAUDE.md and GEMINI.md point to it, so it works
 * whether or not that AI reads BitPull's shared skills or is connected to BitPull.
 */
export async function writeAgentFiles(folder: string) {
  const { uiAsset } = await import("./uiassets.js");
  const skill = (await uiAsset("bundled-skills/make-film/SKILL.md"))?.toString("utf8").replace(/^---[\s\S]*?---\n/, "") ?? "";
  const agents = `# This folder is a BitPull video

Follow the method below (BitPull's make-film skill). The source of truth is film.json.

## Rendering from a terminal
Any AI or person can use BitPull's command line here (no connection to BitPull needed):
- \`bitpull video render\` — renders every shot on the person's own computers (free, Macs too) and puts the video together with its sounds into output/; \`bitpull video render --shots s2,s3\` renders only those.
- \`bitpull video status\` — how far it is, where each part runs, why it waits.
- \`bitpull video make\` — puts the rendered shots and the sounds together again, without rendering.
AI apps connected to BitPull (MCP) can use the tool bitpull_video instead (actions video_render, video_info, make_video).

${skill}`;
  await writeFile(join(folder, "AGENTS.md"), agents);
  await writeFile(join(folder, "CLAUDE.md"), "@AGENTS.md\n");
  await writeFile(join(folder, "GEMINI.md"), "Read AGENTS.md in this folder and follow it: it is how this video is made.\n");
}

/** Makes a new video folder and the first request for the AI (the person sends it with the model they choose). */
export async function createFilm(o: {
  title: string;
  brief: string;
  references?: FilmFile["references"];
  sounds?: FilmFile["sounds"];
  seconds?: number;
  quality?: "draft" | "hd" | "full-hd";
}): Promise<{ folder: string; prompt: string }> {
  const title = o.title.trim().slice(0, 80);
  if (!title) throw new ToolError("video_title_missing");
  const brief = o.brief.trim().slice(0, 8000);
  if (!brief) throw new ToolError("video_brief_missing");
  const library = await listMedia();
  const known = (id: string, kind: "image" | "audio") => library.some((i) => i.id === id && i.kind === kind);
  for (const r of o.references ?? []) if (!known(r.mediaId, "image")) throw new ToolError("media_not_found");
  for (const s of o.sounds ?? []) if (!known(s.mediaId, "audio")) throw new ToolError("media_not_found");
  await mkdir(VIDEOS_DIR(), { recursive: true });
  let folder = "";
  for (let i = 1; i < 100 && !folder; i++) {
    const candidate = join(VIDEOS_DIR(), `${slug(title)}${i > 1 ? `-${i}` : ""}`);
    if (!existsSync(candidate)) folder = candidate;
  }
  if (!folder) throw new ToolError("video_folder_taken");
  const [width, height] = o.quality === "draft" ? [854, 480] : o.quality === "hd" ? [1280, 720] : [1920, 1080];
  const film: FilmFile = {
    version: 1,
    title,
    brief,
    references: (o.references ?? []).slice(0, 20),
    sounds: (o.sounds ?? []).slice(0, 20).map((s) => ({ ...s, startSec: Math.max(0, Number(s.startSec) || 0), volume: Math.min(2, Math.max(0, Number(s.volume ?? 1))) })),
    format: { width, height, fps: 24, seconds: Math.min(600, Math.max(2, Math.round(Number(o.seconds) || 20))) },
    shots: [],
    changes: [],
    updated: new Date().toISOString(),
  };
  for (const d of ["src", "shots", "previews", "output"]) await mkdir(join(folder, d), { recursive: true });
  await saveFilm(folder, film);
  await writeFile(join(folder, "README.md"), README(title));
  await writeAgentFiles(folder);
  await writeFile(join(folder, ".gitignore"), "shots/*-render/\noutput/\nrenders/\n*.blend1\n");
  return { folder, prompt: await filmPrompt(folder) };
}

/** Where the media of a video are, in plain words for the AI. */
async function mediaLines(film: FilmFile): Promise<string[]> {
  const lines: string[] = [];
  for (const r of film.references) {
    const m = await mediaById(r.mediaId);
    if (m) lines.push(`- ${r.role}: ${mediaPath(m)} ("${m.name}"${m.note ? `: ${m.note}` : ""}${r.note ? `; for this video: ${r.note}` : ""})`);
  }
  for (const s of film.sounds) {
    const m = await mediaById(s.mediaId);
    if (m) lines.push(`- ${s.role} from ${s.startSec} s at volume ${s.volume}: ${mediaPath(m)} ("${m.name}"${m.note ? `: ${m.note}` : ""}${s.note ? `; ${s.note}` : ""})`);
  }
  return lines;
}

export async function filmPrompt(folder: string): Promise<string> {
  const film = await readFilm(folder);
  const media = await mediaLines(film);
  return [
    `Make the video "${film.title}" in this folder, following the make-film skill (read it first, and film.json).`,
    `What happens: ${film.brief}`,
    `Format: ${film.format.width}×${film.format.height}, ${film.format.fps} fps, about ${film.format.seconds} seconds.`,
    media.length ? `Images and sounds to use (look at every image before you start, and compare each preview with them):\n${media.join("\n")}` : "No reference images: build everything from the description.",
    "Plan the shots in film.json first and tell me the plan, then build them, show me one preview still per shot, and when I agree render them on my own computers (in BitPull Projects the action video_render; from another AI app the bitpull_video tool, action video_render).",
  ].join("\n\n");
}

/**
 * A change the person asks on one shot (or the whole video), optionally at a point of its picture: saved in film.json
 * and turned into a request for the AI that changes only that.
 */
export async function askChange(folder: string, o: { shot?: string | null; text: string; at?: { x: number; y: number } }): Promise<{ id: string; prompt: string }> {
  const film = await readFilm(folder);
  const text = o.text.trim().slice(0, 4000);
  if (!text) throw new ToolError("video_change_missing");
  const shot = o.shot ? film.shots.find((s) => s.id === o.shot) : null;
  if (o.shot && !shot) throw new ToolError("video_shot_not_found");
  const at = o.at && Number.isFinite(o.at.x) && Number.isFinite(o.at.y) ? { x: Math.min(1, Math.max(0, o.at.x)), y: Math.min(1, Math.max(0, o.at.y)) } : undefined;
  const id = randomUUID().slice(0, 8);
  film.changes.push({ id, shot: shot?.id ?? null, text, ...(at ? { at } : {}), when: new Date().toISOString(), done: false });
  await saveFilm(folder, film);
  const where = at ? ` The person pointed at ${Math.round(at.x * 100)}% from the left and ${Math.round(at.y * 100)}% from the top of ${shot?.preview ? `the preview ${join(folder, shot.preview)}` : "the picture"}: look there first.` : "";
  const prompt = shot
    ? `Change shot ${shot.id} ("${shot.title}") of the video "${film.title}": ${text}.${where} Change only what this needs, in the code that builds it, then make its preview again and show it to me. When I agree, render only this shot again (video_render with shots ["${shot?.id}"]): the video is put together again by itself. Mark change ${id} done in film.json.`
    : `Change the video "${film.title}": ${text}.${where} Say which shots this touches, change only those, show me their previews, then render only them again (video_render with those shots). Mark change ${id} done in film.json.`;
  return { id, prompt };
}

// ---- rendering and putting together ----------------------------------------------------------------------------

interface FilmRun {
  folder: string;
  state: "rendering" | "assembling" | "done" | "failed";
  shots: { id: string; renderId?: string; state: string; framesDone: number; frames: number; error?: string }[];
  video?: string;
  error?: string;
}
const runs = new Map<string, FilmRun>();

/** Renders the shots (all, or the ones named) one after the other on BitPull, then puts the video together. */
export async function renderFilm(ctx: AgentContext, folder: string, o: { shots?: string[]; placement?: "mine" | "auto"; maxCredits?: number } = {}): Promise<FilmRun> {
  const film = await readFilm(folder);
  const chosen = film.shots.filter((s) => !o.shots?.length || o.shots.includes(s.id));
  if (!chosen.length) throw new ToolError("This video has no shots yet: ask the AI in Projects to build it first.");
  for (const s of chosen) if (!existsSync(join(folder, s.file))) throw new ToolError(`Shot ${s.id} has no Blender scene yet (${s.file}): ask the AI to build it.`);
  if (runs.get(folder)?.state === "rendering") throw new ToolError("This video is already rendering.");
  const run: FilmRun = { folder, state: "rendering", shots: chosen.map((s) => ({ id: s.id, state: "waiting", framesDone: 0, frames: 0 })) };
  runs.set(folder, run);
  void (async () => {
    try {
      for (const s of chosen) {
        const r = run.shots.find((x) => x.id === s.id)!;
        const plan = await planRender(ctx, { file: join(folder, s.file), placement: o.placement ?? "mine", ...(o.maxCredits ? { maxCredits: o.maxCredits } : {}) });
        await rm(join(plan.outputDir, "frames"), { recursive: true, force: true });
        const done = await new Promise<RenderState>((resolve) => {
          void startRender(ctx, plan, (st) => {
            r.renderId = st.id;
            r.state = st.state;
            r.framesDone = st.framesDone;
            r.frames = st.frames;
            if (["done", "failed", "stopped"].includes(st.state)) resolve(st);
          });
        });
        if (done.state !== "done") throw new Error(`Shot ${s.id}: ${done.error ?? done.state}`);
        const f = await readFilm(folder);
        const shot = f.shots.find((x) => x.id === s.id);
        if (shot) shot.status = "rendered";
        await saveFilm(folder, f);
      }
      run.state = "assembling";
      run.video = await makeVideo(folder);
      run.state = "done";
    } catch (err) {
      run.state = "failed";
      run.error = (err as Error).message.slice(0, 500);
    }
  })();
  return run;
}

export async function filmStatus(folder: string) {
  const film = await readFilm(folder);
  const run = runs.get(folder);
  const renders = run ? await Promise.all(run.shots.map(async (s) => (s.renderId ? ((await renderStatus(s.renderId).catch(() => null)) as RenderState | null) : null))) : [];
  return {
    film,
    folder,
    // Not built yet: the first request, for "Open in Projects".
    ...(film.shots.length ? {} : { prompt: await filmPrompt(folder) }),
    video: film.video && existsSync(join(folder, film.video)) ? join(folder, film.video) : null,
    run: run ? { ...run, parts: renders.map((r) => r?.parts.map((p) => ({ range: p.range, status: p.status, computer: p.computer, waiting: p.waiting, error: p.error })) ?? []) } : null,
  };
}

/** The frames a shot rendered to (render.ts writes next to the scene). */
const shotFrames = (folder: string, file: string) => join(folder, `${file.replace(/\.blend$/i, "")}-render`, "frames");

const ASSEMBLE = `
import bpy, json, os, sys
args = json.loads(sys.argv[sys.argv.index("--") + 1])
s = bpy.context.scene
s.sequence_editor_create()
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
frame = 1
channel = 1
for shot in args["shots"]:
    files = sorted(f for f in os.listdir(shot) if f.startswith("frame_"))
    if not files:
        continue
    strip = seq.new_image("shot%d" % frame, os.path.join(shot, files[0]), 1, frame)
    for f in files[1:]:
        strip.elements.append(f)
    frame += len(files)
end = frame - 1
for i, snd in enumerate(args["sounds"]):
    start = 1 + int(round(snd["startSec"] * args["fps"]))
    if start > end:
        continue
    a = seq.new_sound("sound%d" % i, snd["path"], 2 + i, start)
    a.volume = snd["volume"]
s.render.resolution_x, s.render.resolution_y = args["width"], args["height"]
s.render.resolution_percentage = 100
s.render.fps = args["fps"]
s.frame_start, s.frame_end = 1, end
# Blender 5 chooses a video with media_type first; older versions have FFMPEG among the image formats.
if hasattr(s.render.image_settings, "media_type"):
    s.render.image_settings.media_type = "VIDEO"
s.render.image_settings.file_format = "FFMPEG"
s.render.ffmpeg.format = "MPEG4"
s.render.ffmpeg.codec = "H264"
s.render.ffmpeg.constant_rate_factor = "HIGH"
s.render.ffmpeg.audio_codec = "AAC"
s.render.ffmpeg.audio_bitrate = 256
s.render.filepath = args["out"]
bpy.ops.render.render(animation=True)
`;

/** Puts the rendered shots together, in order, with the video's sounds, into output/<name>.mp4 (with this computer's Blender). */
export async function makeVideo(folder: string): Promise<string> {
  const film = await readFilm(folder);
  const shots = film.shots.map((s) => shotFrames(folder, s.file)).filter((d) => existsSync(d));
  if (!shots.length) throw new ToolError("No shot is rendered yet: render the video first.");
  const blender = await findBlender();
  if (!blender) throw new ToolError("Putting the video together needs Blender on this computer (blender.org).");
  const sounds = [];
  for (const s of film.sounds) {
    const m = await mediaById(s.mediaId);
    if (m) sounds.push({ path: mediaPath(m), startSec: s.startSec, volume: s.volume });
  }
  // The AI's own soundtrack, if it made one (make-film skill): audio/mix.wav from the start.
  if (existsSync(join(folder, "audio", "mix.wav"))) sounds.push({ path: join(folder, "audio", "mix.wav"), startSec: 0, volume: 1 });
  const name = `${slug(film.title)}.mp4`;
  const out = join(folder, "output", name);
  await mkdir(join(folder, "output"), { recursive: true });
  const script = join(tmpdir(), `bitpull-film-${randomUUID()}.py`);
  await writeFile(script, ASSEMBLE);
  try {
    await exec(blender, ["-b", "--factory-startup", "-P", script, "--", JSON.stringify({ shots, sounds, out, fps: film.format.fps, width: film.format.width, height: film.format.height })], { timeout: 2 * 3600_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  } finally {
    await rm(script, { force: true });
  }
  // Blender may add the frame range to the name: take what it wrote.
  const made = existsSync(out) ? name : (await readdir(join(folder, "output"))).find((f) => f.startsWith(name.replace(/\.mp4$/, "")) && f.endsWith(".mp4"));
  if (!made) throw new ToolError("Blender did not write the video.");
  const f = await readFilm(folder);
  f.video = join("output", made);
  await saveFilm(folder, f);
  return join(folder, "output", made);
}

/** A file of a video or of the library, for the page to show (only inside those two places, only pictures, sounds, videos). */
export async function viewableFile(path: string): Promise<{ path: string; type: string } | null> {
  const types = { ...IMAGE_TYPES, ...AUDIO_TYPES, ...VIDEO_TYPES };
  const type = types[extname(path).toLowerCase()];
  if (!type || !existsSync(path)) return null;
  const { realpath } = await import("node:fs/promises");
  const real = await realpath(path).catch(() => null);
  const roots = await Promise.all([MEDIA_DIR(), VIDEOS_DIR()].map((r) => realpath(r).catch(() => r)));
  return real && roots.some((r) => isInside(r, real)) ? { path: real, type } : null;
}
