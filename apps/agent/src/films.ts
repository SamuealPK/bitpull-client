import { markFile } from "./aimark.js";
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
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { findBlender } from "./blenderlocal.js";
import { authorisedFolder, bitpullHome, isInside } from "./config.js";
import { planRender, renderStatus, startRender, stopRender, type RenderState } from "./render.js";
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
  /** A voice made by BitPull: the text it reads, for subtitles (2026-12-11). */
  transcript?: string;
  added: string;
}

export type ReferenceRole = "character" | "setting" | "style" | "object" | "logo" | "other";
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
  shots: { id: string; title: string; file: string; preview?: string; status?: "planned" | "built" | "rendered"; seconds?: number; /** "Make it realistic": the AI clip used instead of the render (2026-12-11). */ realistic?: string }[];
  /** Changes the person asked, one shot at a time; the AI marks them done. */
  changes: { id: string; shot: string | null; text: string; at?: { x: number; y: number }; when: string; done: boolean }[];
  /** The finished video, relative to the video's folder. */
  video?: string;
  /**
   * Basic timeline (gap analysis, 2026-12-11): the shots in the order they are put together, each cut at the start
   * and end (seconds) and with a dissolve into the next one (seconds). Shots not in it are left out. Absent = every
   * shot in film order, whole, with straight cuts.
   */
  timeline?: TimelineItem[];
  updated: string;
}
export interface TimelineItem {
  shot: string;
  cutStart?: number;
  cutEnd?: number;
  fade?: number;
}

// ---- media library ---------------------------------------------------------------------------------------------

const libraryFile = () => join(MEDIA_DIR(), "library.json");

export async function listMedia(): Promise<MediaItem[]> {
  let items: MediaItem[] = [];
  try {
    items = ((JSON.parse(await readFile(libraryFile(), "utf8")) as { items?: MediaItem[] }).items ?? []).filter((i) => existsSync(mediaPath(i)));
  } catch {
    /* none yet */
  }
  // Files put in the folders by hand (or by an AI) join the library by themselves (2026-12-09: three images sat in
  // images/ unseen by the video).
  const added: MediaItem[] = [];
  for (const kind of ["image", "audio"] as const) {
    const dir = join(MEDIA_DIR(), kind === "image" ? "images" : "audio");
    for (const file of await readdir(dir).catch(() => [] as string[])) {
      if (file.startsWith(".") || mediaKind(file) !== kind || items.some((i) => i.kind === kind && i.file === file)) continue;
      const st = await stat(join(dir, file)).catch(() => null);
      if (!st?.isFile() || st.size > MAX_MEDIA_BYTES) continue;
      added.push({ id: randomUUID().slice(0, 8), name: basename(file, extname(file)).slice(0, 80), kind, file, bytes: st.size, added: st.mtime.toISOString() });
    }
  }
  if (added.length) {
    items = [...items, ...added];
    await saveMedia(items).catch(() => undefined);
  }
  return items;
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
export async function addMedia(ctx: AgentContext, o: { name?: string; note?: string; path?: string; data?: string; fileName?: string; transcript?: string }, opts: { chosenByPerson?: boolean } = {}): Promise<MediaItem> {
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
  const item: MediaItem = { id: randomUUID().slice(0, 8), name: (o.name ?? "").trim().slice(0, 80) || basename(file, extname(file)), kind, file, bytes: size, ...(o.note?.trim() ? { note: o.note.trim().slice(0, 500) } : {}), ...(o.transcript?.trim() ? { transcript: o.transcript.trim().slice(0, 20_000) } : {}), added: new Date().toISOString() };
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

export async function saveFilm(folder: string, film: FilmFile) {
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
const FILM_LIB_FILES = ["__init__.py", "compat.py", "geo.py", "anim.py", "audit.py", "render.py", "assets.py", "README.md", "tests/test_bitpull_film.py"];

/**
 * Keeps a video folder up to date with this app (2026-12-09): AGENTS.md with the current method, and BitPull's tested
 * Blender helpers in src/bitpull_film (the AI writes only the film itself). Done once per app version; the AI's own
 * files are never touched, only src/bitpull_film.
 */
export async function refreshFilmFolder(folder: string): Promise<void> {
  const { uiAsset } = await import("./uiassets.js");
  const version = typeof __BITPULL_VERSION__ === "string" ? __BITPULL_VERSION__ : "dev";
  const marker = join(folder, ".bitpull-film-version");
  if (version !== "dev" && (await readFile(marker, "utf8").catch(() => "")) === version) return;
  await writeAgentFiles(folder);
  for (const f of FILM_LIB_FILES) {
    const data = await uiAsset(`film-lib/bitpull_film/${f}`);
    if (!data) continue;
    const dest = join(folder, "src", "bitpull_film", f);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, data);
  }
  await writeFile(marker, version);
}

export async function writeAgentFiles(folder: string) {
  const { uiAsset } = await import("./uiassets.js");
  const skill = (await uiAsset("bundled-skills/make-film/SKILL.md"))?.toString("utf8").replace(/^---[\s\S]*?---\n/, "") ?? "";
  const agents = `# This folder is a BitPull video

Follow the method below (BitPull's make-film skill). The source of truth is film.json.

## From a terminal
Any AI or person can use BitPull's command line here:
- \`bitpull video resources\` — the computers that can render, this computer's Blender, a rough time, the options.
- \`bitpull video render\` — renders the shots on the person's own computers (free, Macs too), two at a time, and puts the video together with its sounds into output/ once every frame is there; \`--shots s2,s3\` renders only those.
- \`bitpull video wait\` — waits until the render ends or needs attention (use it instead of asking the status again and again); \`bitpull video status\` — the same few lines at once; \`bitpull video stop\` — stops it.
- \`bitpull video check\` — length, size and tracks of the MP4, missing frames, and a contact sheet of 9 frames.
- \`bitpull video make\` — puts the rendered shots and the sounds together again, without rendering.
- \`bitpull video assets search <words>\` / \`free <words>\` / \`mine\` — characters, places, objects and materials ready to reuse (BitPull's list, free libraries, the person's own); \`get <id>\`, \`take <provider> <id>\`, then \`use <name>\` puts one in this video's assets/; \`save <name>\` keeps one you wrote for other videos.
AI apps connected to BitPull (MCP) use the tool bitpull_video instead (actions video_resources, video_render, video_wait, video_status, video_stop, video_check, make_video, video_assets_search, video_asset_get, video_library_search, video_library_take, video_asset_use, video_asset_save, video_sounds_search, video_sound_take, video_voice, video_music).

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
  quality?: "draft" | "hd" | "full-hd" | "4k"; fps?: 24 | 30 | 60;
  /** 16:9 (default), 9:16 for phones, 1:1, 4:5, 21:9; or `width`×`height` of one's own (2026-12-09). */
  aspect?: VideoAspect;
  width?: number;
  height?: number;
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
  const { width, height } = videoSize(o);
  const film: FilmFile = {
    version: 1,
    title,
    brief,
    references: (o.references ?? []).slice(0, 20),
    sounds: (o.sounds ?? []).slice(0, 20).map((s) => ({ ...s, startSec: Math.max(0, Number(s.startSec) || 0), volume: Math.min(2, Math.max(0, Number(s.volume ?? 1))) })),
    // Any length the person writes, from 1 second to an hour (2026-12-09, owner: no fixed choices).
    format: { width, height, fps: [24, 30, 60].includes(Number((o as { fps?: number }).fps)) ? Number((o as { fps?: number }).fps) : 24, seconds: Math.min(3600, Math.max(1, Math.round((Number(o.seconds) || 20) * 10) / 10)) },
    shots: [],
    changes: [],
    updated: new Date().toISOString(),
  };
  for (const d of ["src", "shots", "previews", "output"]) await mkdir(join(folder, d), { recursive: true });
  await saveFilm(folder, film);
  await writeFile(join(folder, "README.md"), README(title));
  await refreshFilmFolder(folder);
  await writeFile(join(folder, ".gitignore"), "shots/*-render/\noutput/\nrenders/\n*.blend1\n__pycache__/\n.bitpull-render.json\n");
  return { folder, prompt: await filmPrompt(folder) };
}

export const VIDEO_ASPECTS = ["16:9", "9:16", "1:1", "4:5", "21:9"] as const;
export type VideoAspect = (typeof VIDEO_ASPECTS)[number];
const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);

/**
 * The frame size: the quality sets the short side (480, 720, 1080), the shape the other; or a size of one's own
 * (2026-12-09, owner: vertical, square and the others too, not only horizontal). Sides are even, as video needs.
 */
export function videoSize(o: { quality?: string; aspect?: string; width?: number; height?: number }): { width: number; height: number } {
  const w = Math.round(Number(o.width)), h = Math.round(Number(o.height));
  if (w > 0 && h > 0) {
    if (w < 16 || h < 16 || w > 7680 || h > 7680) throw new ToolError("video_size_invalid");
    return { width: even(w), height: even(h) };
  }
  const short = o.quality === "draft" ? 480 : o.quality === "hd" ? 720 : o.quality === "4k" ? 2160 : 1080;
  const aspect = (VIDEO_ASPECTS as readonly string[]).includes(o.aspect ?? "") ? (o.aspect as VideoAspect) : "16:9";
  const [a, b] = aspect.split(":").map(Number) as [number, number];
  // 854×480 rather than 853: the size every player knows.
  const long = aspect === "16:9" && short === 480 ? 854 : even((short * Math.max(a, b)) / Math.min(a, b));
  return a >= b ? { width: long, height: short } : { width: short, height: long };
}

/** The shape in words, with what it means for framing (vertical videos are framed for a phone). */
export function formatWords(f: { width: number; height: number }): string {
  if (f.height > f.width) return `vertical (${f.width}×${f.height}, for phones: Reels, TikTok, Shorts). Frame every shot for a tall screen: subjects in the middle, close and centred, nothing important in the top and bottom eighth (the apps cover them); set the camera's sensor fit to vertical`;
  if (f.height === f.width) return `square (${f.width}×${f.height}). Frame subjects in the centre`;
  if (f.width / f.height > 2) return `cinema widescreen (${f.width}×${f.height}). Use the width: wide establishing shots, subjects off-centre`;
  return `horizontal (${f.width}×${f.height})`;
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

/**
 * A video with no reference while the library has images: the AI asks which to use instead of building without them
 * (2026-12-09: the person thought the images were in the video; none was linked).
 */
async function unlinkedImagesLine(): Promise<string> {
  const images = (await listMedia()).filter((i) => i.kind === "image").sort((a, b) => b.added.localeCompare(a.added)).slice(0, 12);
  if (!images.length) return "No reference images: build everything from the description.";
  return `No reference image is linked to this video, but the person's media library has these (newest first):\n${images.map((i) => `- ${mediaPath(i)} ("${i.name}"${i.note ? `: ${i.note}` : ""})`).join("\n")}\nBefore planning, ask the person in one question which of them to use and what each is for (character, setting, style, object, logo), then add them to film.json → references.`;
}

export async function filmPrompt(folder: string): Promise<string> {
  const film = await readFilm(folder);
  await refreshFilmFolder(folder).catch(() => undefined);
  const media = await mediaLines(film);
  return [
    `Make the video "${film.title}" in this folder, following the make-film skill (read it first, and film.json).`,
    `What happens: ${film.brief}`,
    `Format: ${formatWords(film.format)}; ${film.format.fps} fps, about ${film.format.seconds} seconds.`,
    media.length
      ? `Images and sounds to use (look at every image before you start, and compare each preview with them):\n${media.join("\n")}`
      : await unlinkedImagesLine(),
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

export interface FilmRun {
  folder: string;
  state: "rendering" | "assembling" | "done" | "failed" | "stopped";
  shots: { id: string; renderId?: string; state: string; framesDone: number; frames: number; error?: string }[];
  video?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  /** The process that runs it: another process reads this file (`bitpull video status` from a terminal, 2026-12-09). */
  pid?: number;
}
declare const __BITPULL_VERSION__: string | undefined;
const runs = new Map<string, FilmRun>();
/** Saved next to film.json, so every process (app, terminal, another AI) sees the same render. */
const runFile = (folder: string) => join(folder, ".bitpull-render.json");
async function saveRun(run: FilmRun) {
  await writeFile(runFile(run.folder), JSON.stringify({ ...run, pid: process.pid }, null, 2)).catch(() => undefined);
}
async function loadRun(folder: string): Promise<FilmRun | null> {
  const live = runs.get(folder);
  if (live) return live;
  try {
    const r = JSON.parse(await readFile(runFile(folder), "utf8")) as FilmRun;
    // A render whose process is gone (the terminal was closed) is not running any more.
    if ((r.state === "rendering" || r.state === "assembling") && r.pid && !alive(r.pid)) return { ...r, state: "stopped", error: r.error ?? "The program that ran this render was closed: render again to finish the missing shots." };
    return r;
  } catch {
    return null;
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** How many shots render at once: the next one starts while the current one waits for its last parts (2026-12-09). */
const SHOTS_AT_ONCE = 2;

/**
 * Renders the shots (all, or the ones named) on BitPull, two at a time, then puts the video together. One shot that
 * fails or is stuck never blocks the others; the video is put together only when every shot has all its frames.
 */
export async function renderFilm(ctx: AgentContext, folder: string, o: { shots?: string[]; placement?: "mine" | "auto"; maxCredits?: number } = {}): Promise<FilmRun> {
  const film = await readFilm(folder);
  const chosen = film.shots.filter((s) => !o.shots?.length || o.shots.includes(s.id));
  if (!chosen.length) throw new ToolError("This video has no shots yet: ask the AI in Projects to build it first.");
  for (const s of chosen) if (!existsSync(join(folder, s.file))) throw new ToolError(`Shot ${s.id} has no Blender scene yet (${s.file}): ask the AI to build it.`);
  const before = await loadRun(folder);
  if (before?.state === "rendering" || before?.state === "assembling") throw new ToolError("This video is already rendering: wait for it (video_wait) or stop it (video_stop).");
  const run: FilmRun = { folder, state: "rendering", shots: chosen.map((s) => ({ id: s.id, state: "waiting", framesDone: 0, frames: 0 })), startedAt: new Date().toISOString() };
  runs.set(folder, run);
  await saveRun(run);
  void (async () => {
    try {
      const queue = [...chosen];
      const one = async () => {
        for (let s = queue.shift(); s; s = queue.shift()) {
          const r = run.shots.find((x) => x.id === s!.id)!;
          if (run.state === "stopped") return;
          try {
            const plan = await planRender(ctx, { file: join(folder, s.file), placement: o.placement ?? "mine", ...(o.maxCredits ? { maxCredits: o.maxCredits } : {}) });
            await rm(join(plan.outputDir, "frames"), { recursive: true, force: true });
            const done = await new Promise<RenderState>((resolve) => {
              void startRender(ctx, plan, (st) => {
                r.renderId = st.id;
                r.state = st.state;
                r.framesDone = st.framesDone;
                r.frames = st.frames;
                r.error = st.error;
                void saveRun(run);
                if (["done", "failed", "stopped"].includes(st.state)) resolve(st);
              });
            });
            if (done.state === "done") {
              const f = await readFilm(folder);
              const shot = f.shots.find((x) => x.id === s.id);
              if (shot) shot.status = "rendered";
              await saveFilm(folder, f);
            }
          } catch (err) {
            r.state = "failed";
            r.error = (err as Error).message.slice(0, 300);
          }
          await saveRun(run);
        }
      };
      await Promise.all(Array.from({ length: Math.min(SHOTS_AT_ONCE, chosen.length) }, one));
      if (run.state === "stopped") return;
      const bad = run.shots.filter((x) => x.state !== "done");
      if (bad.length) throw new Error(`Not put together: ${bad.map((b) => `${b.id} ${b.state}${b.error ? ` (${b.error})` : ""}`).join("; ")}. Render those shots again (shots ${JSON.stringify(bad.map((b) => b.id))}).`);
      run.state = "assembling";
      await saveRun(run);
      run.video = await makeVideo(folder);
      run.state = "done";
    } catch (err) {
      if (run.state !== "stopped") run.state = "failed";
      run.error = (err as Error).message.slice(0, 800);
    } finally {
      run.finishedAt = new Date().toISOString();
      await saveRun(run);
      runs.delete(folder);
    }
  })();
  return run;
}

/** Stops the video's render, whoever started it: every shot's parts are canceled (the frames already made stay). */
export async function stopFilm(ctx: AgentContext, folder: string): Promise<boolean> {
  const run = await loadRun(folder);
  if (!run || !["rendering", "assembling"].includes(run.state)) return false;
  for (const s of run.shots) if (s.renderId) await stopRender(s.renderId, ctx).catch(() => false);
  const live = runs.get(folder);
  if (live) live.state = "stopped";
  await saveRun({ ...(live ?? run), state: "stopped", finishedAt: new Date().toISOString() });
  return true;
}

export async function filmStatus(folder: string) {
  const film = await readFilm(folder);
  const run = await loadRun(folder);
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

/**
 * The render in a few lines, for an AI or a terminal (every line an AI reads is read again at each of its answers:
 * short on purpose, 2026-12-09). Says what runs where and, for a part that waits, why.
 */
export async function filmStatusText(folder: string): Promise<string> {
  const st = await filmStatus(folder);
  const run = st.run;
  if (!run) return st.video ? `No render running. Video: ${st.video}` : "No render started yet.";
  const lines = [`Render ${run.state}${run.error ? `: ${run.error}` : ""}`];
  run.shots.forEach((s, i) => {
    const parts = run.parts[i] ?? [];
    const busy = parts.filter((p) => p.status === "running").map((p) => p.computer).filter(Boolean);
    const waiting = parts.find((p) => p.status === "queued" && p.waiting)?.waiting;
    const failed = parts.find((p) => p.error)?.error;
    lines.push(
      `${s.id}: ${s.state} ${s.framesDone}/${s.frames || "?"}` +
        (busy.length ? ` · on ${[...new Set(busy)].join(", ")}` : "") +
        (waiting ? ` · waiting: ${waiting.slice(0, 160)}` : "") +
        (failed ? ` · problem: ${failed.slice(0, 160)}` : s.error ? ` · ${s.error.slice(0, 160)}` : ""),
    );
  });
  if (run.video ?? st.video) lines.push(`Video: ${run.video ?? st.video}`);
  lines.push(...(await localNotes()));
  return lines.join("\n");
}

/**
 * What else on this computer matters for a render: Blender processes BitPull did not start (one ran 11 hours unseen,
 * 2026-12-09) and the one-time preparation of the graphics card on a Mac.
 */
export async function localNotes(): Promise<string[]> {
  const { otherBlenders, ownBlenderPids } = await import("./memguard.js");
  const { gpuWarmState } = await import("./blenderlocal.js");
  const out: string[] = [];
  const others = await otherBlenders(ownBlenderPids);
  if (others.length) out.push(`Also running on this computer, outside BitPull: ${others.map((b) => `Blender pid ${b.pid}${b.elapsed !== "?" ? ` for ${b.elapsed}` : ""}${b.file ? ` (${b.file})` : ""}`).join("; ")}. It slows this render and can fill the memory: stop it if it is not needed.`);
  const warm = await gpuWarmState().catch(() => "not_needed" as const);
  if (warm === "warming" || warm === "no") out.push("Blender is preparing this Mac's graphics card for the first time (once per Blender version, 10–30 minutes): the first frames here take longer.");
  return out;
}

/**
 * Waits (up to `minutes`) for the render to end or to need attention, then answers with the short status: an AI
 * waits with one call instead of asking every few minutes (2026-12-09: 227 answers to follow one render).
 */
export async function waitFilm(folder: string, minutes = 20, pollMs = 10_000): Promise<string> {
  const end = Date.now() + Math.min(55, Math.max(1, minutes)) * 60_000;
  let stuckSince: number | null = null;
  for (;;) {
    const run = await loadRun(folder);
    if (!run || !["rendering", "assembling"].includes(run.state)) return filmStatusText(folder);
    // A part that waits with a reason for 10 minutes: the person may need to act (a computer off, too little memory).
    const st = await filmStatus(folder);
    const waiting = (st.run?.parts ?? []).flat().some((p) => p.status === "queued" && p.waiting && !/within a few seconds|in a few seconds/.test(p.waiting));
    stuckSince = waiting ? (stuckSince ?? Date.now()) : null;
    if (stuckSince && Date.now() - stuckSince > 10 * 60_000) return `Needs attention:\n${await filmStatusText(folder)}`;
    if (Date.now() > end) return `Still rendering:\n${await filmStatusText(folder)}`;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** The frames a shot rendered to (render.ts writes next to the scene). */
export const shotFrames = (folder: string, file: string) => join(folder, `${file.replace(/\.blend$/i, "")}-render`, "frames");

const ASSEMBLE = `
import bpy, json, os, sys
args = json.loads(sys.argv[sys.argv.index("--") + 1])
s = bpy.context.scene
s.sequence_editor_create()
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
frame = 1
channel = 1
prev = None
for n, item in enumerate(args["shots"]):
    shot = item if isinstance(item, str) else item["dir"]
    if not isinstance(item, str) and item.get("movie"):
        # A clip made by "Make it realistic": used whole, in place of the rendered frames.
        fade = 0 if prev is None else min(prev[1], prev[0].frame_final_duration - 1)
        start = frame - fade
        strip = seq.new_movie("shot%d" % n, item["movie"], 1 + (n % 2), start)
        strip.transform.scale_x = strip.transform.scale_y = 1.0
        if fade > 0:
            try:
                seq.new_effect("fade%d" % n, "CROSS", 3, start, length=fade, input1=prev[0], input2=strip)
            except TypeError:
                seq.new_effect("fade%d" % n, "CROSS", 3, start, frame_end=start + fade, seq1=prev[0], seq2=strip)
        frame = start + strip.frame_final_duration
        prev = (strip, item.get("fade", 0))
        continue
    files = sorted(f for f in os.listdir(shot) if f.startswith("frame_"))
    if not isinstance(item, str):
        files = files[item.get("skipStart", 0): max(0, len(files) - item.get("skipEnd", 0))]
    if not files:
        continue
    fade = 0 if isinstance(item, str) or prev is None else min(prev[1], len(files) - 1, prev[0].frame_final_duration - 1)
    start = frame - fade
    strip = seq.new_image("shot%d" % n, os.path.join(shot, files[0]), 1 + (n % 2), start)
    for f in files[1:]:
        strip.elements.append(f)
    if fade > 0:
        # A dissolve from the previous shot into this one, over the frames where they overlap.
        try:
            seq.new_effect("fade%d" % n, "CROSS", 3, start, length=fade, input1=prev[0], input2=strip)
        except TypeError:
            seq.new_effect("fade%d" % n, "CROSS", 3, start, frame_end=start + fade, seq1=prev[0], seq2=strip)
    frame = start + len(files)
    prev = (strip, 0 if isinstance(item, str) else item.get("fade", 0))
end = frame - 1
for i, snd in enumerate(args["sounds"]):
    start = 1 + int(round(snd["startSec"] * args["fps"]))
    if start > end:
        continue
    a = seq.new_sound("sound%d" % i, snd["path"], 4 + i, start)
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
/** What is missing before the video can be put together: shots never rendered, frames missing in between. */
export async function missingFrames(folder: string): Promise<string[]> {
  const film = await readFilm(folder);
  const out: string[] = [];
  for (const s of film.shots) {
    const dir = shotFrames(folder, s.file);
    const nums = existsSync(dir) ? (await readdir(dir)).map((f) => /^frame_(\d+)\./.exec(f)).filter(Boolean).map((m) => Number(m![1])).sort((a, b) => a - b) : [];
    if (!nums.length) {
      out.push(`${s.id}: not rendered`);
      continue;
    }
    const holes: number[] = [];
    for (let n = nums[0]!, i = 0; n <= nums[nums.length - 1]!; n++) {
      if (nums[i] === n) i++;
      else holes.push(n);
    }
    const want = s.seconds ? Math.round(s.seconds * film.format.fps) : null;
    if (holes.length) out.push(`${s.id}: frames ${ranges(holes)} missing`);
    else if (want && nums.length < want) out.push(`${s.id}: ${nums.length} of ${want} frames`);
  }
  return out;
}
const ranges = (n: number[]) => {
  const parts: string[] = [];
  for (let i = 0; i < n.length; ) {
    let j = i;
    while (j + 1 < n.length && n[j + 1] === n[j]! + 1) j++;
    parts.push(i === j ? `${n[i]}` : `${n[i]}–${n[j]}`);
    i = j + 1;
  }
  return parts.join(", ");
};

export async function makeVideo(folder: string, o: { allowIncomplete?: boolean } = {}): Promise<string> {
  const film = await readFilm(folder);
  // Never a video with holes without saying so (2026-12-09: a video was made while one shot had 67 of 72 frames).
  const missing = await missingFrames(folder);
  if (missing.length && !o.allowIncomplete) throw new ToolError(`Not every shot is complete: ${missing.join("; ")}. Render those shots again, or put it together anyway with allowIncomplete (--allow-incomplete).`);
  const fps = film.format.fps;
  const shots = film.timeline?.length
    ? film.timeline.flatMap((t) => {
        const s = film.shots.find((x) => x.id === t.shot);
        const dir = s ? shotFrames(folder, s.file) : "";
        if (!s || !existsSync(dir)) return [];
        return [{ dir, ...(s.realistic && existsSync(join(folder, s.realistic)) ? { movie: join(folder, s.realistic) } : {}), skipStart: Math.round((t.cutStart ?? 0) * fps), skipEnd: Math.round((t.cutEnd ?? 0) * fps), fade: Math.round((t.fade ?? 0) * fps) }];
      })
    : film.shots.flatMap((s): (string | { dir: string; movie: string })[] => {
        const dir = shotFrames(folder, s.file);
        if (!existsSync(dir)) return [];
        return s.realistic && existsSync(join(folder, s.realistic)) ? [{ dir, movie: join(folder, s.realistic) }] : [dir];
      });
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
  // AI-generated content is marked as such in the file's metadata (EU AI Act art. 50, 2026-12-11).
  await markFile(join(folder, "output", made));
  const f = await readFilm(folder);
  f.video = join("output", made);
  await saveFilm(folder, f);
  return join(folder, "output", made);
}

/**
 * Everything an AI needs to plan a video's render, in a few lines (2026-12-09, owner: the AI finds BitPull's resources
 * by itself, tells the person the options once, and then works until the video is delivered): the person's computers
 * that can render and why others cannot, this computer's Blender, and a rough time estimate.
 */
export async function videoResources(ctx: AgentContext, folder: string): Promise<string> {
  const film = await readFilm(folder);
  await refreshFilmFolder(folder).catch(() => undefined);
  const { myNetwork, computersText } = await import("./tools.js");
  const { installedBlender } = await import("./blenderlocal.js");
  const { smallComputer } = await import("./memguard.js");
  const nodes = await myNetwork(ctx).catch(() => []);
  const ready = nodes.filter((n) => n.online && n.inNetwork && n.capacity && (n.capacity.nativeBlender || n.capacity.containers) && n.capacity.memoryMb >= 2048);
  const frames = Math.round(film.format.seconds * film.format.fps);
  const pixels = (film.format.width * film.format.height) / (854 * 480);
  // From the second video test: ~9 s a frame on an M2's graphics card, ~25 s on a Ryzen 7 laptop's processors, at
  // 854×480 and 96 samples. Scaled by the picture's size; the first preview gives the real figure.
  const fast = 9 * pixels;
  const slow = 25 * pixels;
  const n = Math.max(1, ready.length);
  const mins = (sec: number) => Math.max(1, Math.round((frames * sec) / n / 60));
  const blender = await installedBlender().catch(() => null);
  const lines = [
    `Video: ${film.format.width}×${film.format.height}, ${film.format.fps} fps, ${film.format.seconds} s = ${frames} frames.`,
    `Your computers (${ready.length} can render now):`,
    ...computersText(nodes).map((l) => `  ${l}`),
    `This computer: ${blender ? `Blender ${blender.version}` : "no Blender (previews need it: install it from the app, Set up this computer)"}${smallComputer() ? ", 8 GB or less: previews and renders on the processors, one at a time" : ""}.`,
    ready.length
      ? `Rough render time on your computers (free): ${mins(fast)}–${mins(slow)} minutes at 96 samples; the first preview gives the real time per frame.`
      : "No computer of yours can render now: turn one on with the BitPull app open, in your network, with Blender or Docker and 2 GB lent.",
    "Options to offer the person once: quality (draft 854×480 / HD / Full HD), length, your computers only (free) or also other people's (credits, faster).",
    ...(await localNotes()),
  ];
  return lines.join("\n");
}

/**
 * The finished video checked (2026-12-09): length, picture size and tracks read from the MP4, compared with film.json,
 * and one contact sheet (output/contact-sheet.png) with frames from every shot: one picture for an AI to look at.
 */
export async function checkVideo(folder: string): Promise<string> {
  const film = await readFilm(folder);
  const video = film.video && existsSync(join(folder, film.video)) ? join(folder, film.video) : null;
  const lines: string[] = [];
  if (!video) lines.push("No finished video yet (output/ is empty): make it with make_video.");
  else {
    const { mp4Facts } = await import("./videocheck.js");
    const f = await mp4Facts(video);
    const want = film.format;
    lines.push(`Video: ${video} — ${f.seconds ?? "?"} s, ${f.width ?? "?"}×${f.height ?? "?"}, tracks: ${f.tracks.join(", ") || "none"}, ${Math.round(f.bytes / 1024 / 102.4) / 10} MB`);
    if (f.width && (f.width !== want.width || f.height !== want.height)) lines.push(`Size differs from film.json (${want.width}×${want.height}).`);
    if (f.seconds && Math.abs(f.seconds - want.seconds) > 1) lines.push(`Length differs from film.json (about ${want.seconds} s).`);
    if (!f.tracks.includes("audio") && (film.sounds.length || existsSync(join(folder, "audio", "mix.wav")))) lines.push("No sound track, although the video has sounds: make it again with make_video.");
  }
  const missing = await missingFrames(folder);
  if (missing.length) lines.push(`Missing frames: ${missing.join("; ")}.`);
  const { contactSheet } = await import("./videocheck.js");
  await mkdir(join(folder, "output"), { recursive: true });
  const sheet = await contactSheet(film.shots.map((s) => shotFrames(folder, s.file)), join(folder, "output", "contact-sheet.png"));
  lines.push(sheet ? `Contact sheet (9 frames across the shots, in order): ${sheet} — look at this one picture instead of single frames.` : "No contact sheet: no rendered frames, or no Blender on this computer.");
  return lines.join("\n");
}

/** A file of a video or of the library, for the page to show (only inside those two places, only pictures, sounds, videos). */
export async function viewableFile(path: string): Promise<{ path: string; type: string } | null> {
  const types = { ...IMAGE_TYPES, ...AUDIO_TYPES, ...VIDEO_TYPES };
  const type = types[extname(path).toLowerCase()];
  if (!type || !existsSync(path)) return null;
  const { realpath } = await import("node:fs/promises");
  const real = await realpath(path).catch(() => null);
  // The pictures of "My resources" too (2026-12-09).
  const roots = await Promise.all([MEDIA_DIR(), VIDEOS_DIR(), join(bitpullHome(), "assets")].map((r) => realpath(r).catch(() => r)));
  return real && roots.some((r) => isInside(r, real)) ? { path: real, type } : null;
}

/** Saves the timeline (order, cuts, dissolves); shots it names must exist. */
export async function setTimeline(folder: string, items: TimelineItem[] | null): Promise<FilmFile> {
  const film = await readFilm(folder);
  if (items === null) delete film.timeline;
  else {
    const ids = new Set(film.shots.map((s) => s.id));
    if (items.some((i) => !ids.has(i.shot))) throw new ToolError("timeline_unknown_shot");
    film.timeline = items.map((i) => ({ shot: i.shot, ...(i.cutStart ? { cutStart: Math.max(0, i.cutStart) } : {}), ...(i.cutEnd ? { cutEnd: Math.max(0, i.cutEnd) } : {}), ...(i.fade ? { fade: Math.min(5, Math.max(0, i.fade)) } : {}) }));
  }
  await saveFilm(folder, film);
  return film;
}
