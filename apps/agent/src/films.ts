import { workAlive, workStamp } from "./livework.js";
import { hoursFor, isFar, renderFar, stopFar, type FarPlace, type FarScene, type RenderPlace } from "./farrender.js";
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
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { findBlender } from "./blenderlocal.js";
import { authorisedFolder, bitpullHome, isInside } from "./config.js";
import { type Engine, planRender, renderStatus, startRender, stopRender, type RenderPlan, type RenderState } from "./render.js";
import { ToolError, type AgentContext } from "./tools.js";

const exec = promisify(execFile);

export const MEDIA_DIR = () => process.env.BITPULL_MEDIA_DIR ?? join(homedir(), "BitPull Media");
export const VIDEOS_DIR = () => process.env.BITPULL_VIDEOS_DIR ?? join(homedir(), "BitPull Videos");
const MAX_MEDIA_BYTES = 500 * 1024 * 1024;

export const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
export const AUDIO_TYPES: Record<string, string> = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".flac": "audio/flac" };
export const VIDEO_TYPES: Record<string, string> = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska" };
export type MediaKind = "image" | "audio" | "video";
const FOLDER_OF: Record<MediaKind, string> = { image: "images", audio: "audio", video: "videos" };

export interface MediaItem {
  id: string;
  name: string;
  /** A video (2026-12-16) is something to look at: its movements, its camera, its style. */
  kind: MediaKind;
  /** File name inside the library's images/, audio/ or videos/ folder. */
  file: string;
  bytes: number;
  /** What it is, in the person's words ("the chick", "rain on a window"): the AI reads it. */
  note?: string;
  /** A voice made by BitPull: the text it reads, for subtitles (2026-12-11). */
  transcript?: string;
  /** A result of BitPull Studio brought here: "<generation>/<file>" (studiosync.ts). */
  studio?: string;
  added: string;
  /** Other ids of the same file: until 2026-12-16 each file added was written down twice, and videos may name either. */
  also?: string[];
}
export const sameMedia = (i: MediaItem, id: string) => i.id === id || !!i.also?.includes(id);

export const REFERENCE_ROLES = ["character", "setting", "style", "object", "logo", "motion", "other"] as const;
export type ReferenceRole = (typeof REFERENCE_ROLES)[number];
export const SOUND_ROLES = ["music", "voice", "sound", "ambience"] as const;
export type SoundRole = (typeof SOUND_ROLES)[number];

/** AIs often write a file's `path` (and their own words for the role) instead of the library's id: both count. */
export interface FilmReference {
  mediaId?: string;
  path?: string;
  name?: string;
  role: string;
  note?: string;
  shot?: string;
}

/** A sound of the film. What it leaves out stays as before 1.80.0: at its volume, whole, no fades. */
export interface FilmSound {
  mediaId: string;
  role: SoundRole;
  startSec: number;
  volume: number;
  note?: string;
  original?: string;
  /** Tied to a moment of a scene: it moves with the scene when the cut changes (startSec is worked out from it). */
  at?: { shot: string; sec: number };
  /** Seconds to grow from and fall to silence. */
  fadeIn?: number;
  fadeOut?: number;
  /** Lowered while a voice speaks; left out: yes for music and ambience, when the film has tracks of its own. */
  duck?: boolean;
  /** Repeated to the end of the video (rain, traffic). */
  loop?: boolean;
  /** Only its first seconds. */
  seconds?: number;
  /** Made with the scene by "Make it realistic": it takes the place of the one before when the scene is made again. */
  made?: "realistic";
  /** Its name in Studio's copy of this video (studiosync.ts): the same sound there and here, whatever its place. */
  sid?: string;
}

export interface FilmFile {
  version: 1;
  title: string;
  /** What happens, in the person's words. */
  brief: string;
  /** Pictures and videos to follow; with `shot`, only for that scene (2026-12-16). */
  references: FilmReference[];
  /** With `original`: the voice made again with BitPull Studio (1.73.0), the first one kept to be put back. */
  sounds: FilmSound[];
  /** Picture and length the person asked for. */
  format: { width: number; height: number; fps: number; seconds: number };
  /** Written by the AI as it builds the film (make-film skill): one Blender scene per shot. */
  shots: { id: string; title: string; file: string; preview?: string; status?: "planned" | "built" | "rendered"; /** What made its frames; left out: Cycles. */ engine?: Engine; seconds?: number; /** "Make it realistic": the AI's version of the scene, a folder of frames as many as the render's (a clip, before 1.68.0). */ realistic?: string }[];
  /** Changes the person asked, one shot at a time; the AI marks them done. */
  changes: { id: string; shot: string | null; text: string; at?: { x: number; y: number }; when: string; done: boolean }[];
  /** What the next render uses, chosen by the person (2026-12-24); left out: Cycles. */
  engine?: Engine;
  /** The finished video, relative to the video's folder. */
  video?: string;
  /** The same video made realistic (2026-12-16): the first one stays, the person switches between the two. */
  videoRealistic?: string;
  /** The realistic version has new sounds of its own: audio/mix.wav is only in the first one (2026-12-26). */
  realisticNoMix?: boolean;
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
  for (const kind of ["image", "audio", "video"] as const) {
    const dir = join(MEDIA_DIR(), FOLDER_OF[kind]);
    for (const file of await readdir(dir).catch(() => [] as string[])) {
      if (file.startsWith(".") || mediaKind(file) !== kind || items.some((i) => i.kind === kind && i.file === file)) continue;
      const st = await stat(join(dir, file)).catch(() => null);
      if (!st?.isFile() || st.size > MAX_MEDIA_BYTES) continue;
      added.push({ id: randomUUID().slice(0, 8), name: basename(file, extname(file)).slice(0, 80), kind, file, bytes: st.size, added: st.mtime.toISOString() });
    }
  }
  // One entry for each file: the one with the person's words, or the last, keeps the other ids.
  const byFile = new Map<string, MediaItem>();
  for (const i of [...items, ...added]) {
    const k = `${i.kind}/${i.file}`;
    const was = byFile.get(k);
    if (!was) {
      byFile.set(k, i);
      continue;
    }
    const best = (was.note || was.transcript) && !(i.note || i.transcript) ? was : i;
    const other = best === was ? i : was;
    byFile.set(k, { ...best, also: [...new Set([...(best.also ?? []), other.id, ...(other.also ?? [])])] });
  }
  if (added.length || byFile.size !== items.length) {
    items = [...byFile.values()];
    await saveMedia(items).catch(() => undefined);
  }
  return items;
}

/** One change of the library at a time. */
let libraryTurn: Promise<unknown> = Promise.resolve();
function onLibrary<T>(work: () => Promise<T>): Promise<T> {
  const next = libraryTurn.catch(() => undefined).then(work);
  libraryTurn = next;
  return next;
}

async function saveMedia(items: MediaItem[]) {
  await mkdir(MEDIA_DIR(), { recursive: true });
  await writeFile(libraryFile(), JSON.stringify({ items }, null, 2));
}

export const mediaPath = (i: MediaItem) => join(MEDIA_DIR(), FOLDER_OF[i.kind], i.file);

export function mediaKind(name: string): MediaKind | null {
  const ext = extname(name).toLowerCase();
  return IMAGE_TYPES[ext] ? "image" : AUDIO_TYPES[ext] ? "audio" : VIDEO_TYPES[ext] ? "video" : null;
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
export async function addMedia(ctx: AgentContext, o: { name?: string; note?: string; path?: string; data?: string; fileName?: string; transcript?: string; studio?: string }, opts: { chosenByPerson?: boolean } = {}): Promise<MediaItem> {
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
  if (!kind) throw new ToolError("media_type_unsupported");
  const size = bytes ? bytes.length : (await stat(source!)).size;
  if (size > MAX_MEDIA_BYTES) throw new ToolError("media_too_large");
  const dir = join(MEDIA_DIR(), FOLDER_OF[kind]);
  await mkdir(dir, { recursive: true });
  return onLibrary(async () => {
    // Read before the file is there: otherwise the library finds it by itself and it appears twice.
    const before = await listMedia();
    const file = await freeName(dir, original);
    if (bytes) await writeFile(join(dir, file), bytes);
    else await copyFile(source!, join(dir, file));
    const item: MediaItem = { id: randomUUID().slice(0, 8), name: (o.name ?? "").trim().slice(0, 80) || basename(file, extname(file)), kind, file, bytes: size, ...(o.note?.trim() ? { note: o.note.trim().slice(0, 500) } : {}), ...(o.transcript?.trim() ? { transcript: o.transcript.trim().slice(0, 20_000) } : {}), ...(o.studio ? { studio: o.studio } : {}), added: new Date().toISOString() };
    await saveMedia([...before, item]);
    return item;
  });
}

export async function updateMedia(id: string, o: { name?: string; note?: string }): Promise<MediaItem> {
  const items = await listMedia();
  const item = items.find((i) => sameMedia(i, id));
  if (!item) throw new ToolError("media_not_found");
  if (typeof o.name === "string" && o.name.trim()) item.name = o.name.trim().slice(0, 80);
  if (typeof o.note === "string") item.note = o.note.trim().slice(0, 500) || undefined;
  await saveMedia(items);
  return item;
}

/** Removes an item from the library; says which videos used it (they keep working until they are made again). */
export async function removeMedia(id: string): Promise<{ removed: boolean; usedBy: string[] }> {
  const items = await listMedia();
  const item = items.find((i) => sameMedia(i, id));
  if (!item) return { removed: false, usedBy: [] };
  const usedBy = (await listFilms()).filter((f) => f.uses.some((u) => sameMedia(item, u) || u === item.file)).map((f) => f.title);
  await rm(mediaPath(item), { force: true });
  await rm(stillsDir(item.id), { recursive: true, force: true });
  await saveMedia(items.filter((i) => i !== item));
  return { removed: true, usedBy };
}

export async function mediaById(id: string): Promise<MediaItem | null> {
  return (await listMedia()).find((i) => sameMedia(i, id)) ?? null;
}

// ---- videos ------------------------------------------------------------------------------------------------------

const slug = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "video";

export async function readFilm(folder: string): Promise<FilmFile> {
  let film: FilmFile & { output?: unknown };
  try {
    film = JSON.parse(await readFile(join(folder, "film.json"), "utf8"));
  } catch {
    throw new ToolError("This folder is not a BitPull video (no film.json).");
  }
  // An AI writes this file too: a list left out, or the finished video under "output", must not break the page.
  for (const k of ["references", "sounds", "shots", "changes"] as const) if (!Array.isArray(film[k])) (film as unknown as Record<string, unknown>)[k] = [];
  // Scenes without their file (2026-12-25): the live preview failed every second, and the agent's chat became a list of commands.
  film.shots.forEach((s, i) => {
    if (typeof s.id !== "string" || !s.id) s.id = `s${i + 1}`;
    if (typeof s.file !== "string" || !s.file) s.file = `shots/${s.id}.blend`;
  });
  if (!film.video && typeof film.output === "string" && /^output\/[^/]+\.mp4$/i.test(film.output) && existsSync(join(folder, film.output))) film.video = film.output;
  return film;
}

/** References written as a file of the library get its id, so the page can show and change them. */
export async function withLibraryIds(film: FilmFile): Promise<FilmFile> {
  const library = film.references.some((r) => !r.mediaId && r.path) ? await listMedia() : [];
  const sounds = film.sounds.some((x) => !x.mediaId) ? await listMedia() : [];
  const references = film.references.map((r) => {
    const m = !r.mediaId && r.path ? library.find((i) => i.kind !== "audio" && mediaPath(i) === r.path) : undefined;
    return m ? { ...r, mediaId: m.id } : r;
  });
  // Sounds an AI wrote by path too; what is not in the library stays in the film, out of the page's list.
  return { ...film, references, sounds: film.sounds.map((x) => { const p = (x as { path?: string }).path; const m = !x.mediaId && p ? sounds.find((i) => i.kind === "audio" && mediaPath(i) === p) : undefined; return m ? { ...x, mediaId: m.id } : x; }) };
}

export async function saveFilm(folder: string, film: FilmFile) {
  film.updated = new Date().toISOString();
  // Written whole, then put in place (2026-12-21): a reader at the same moment (the status, the panel) found it empty
  // and said "not a BitPull video".
  const tmp = join(folder, `.film.json.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`);
  await writeFile(tmp, JSON.stringify(film, null, 2));
  try {
    await rename(tmp, join(folder, "film.json"));
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** One change at a time: two scenes that end together must not write over each other (2026-12-16). */
const editing = new Map<string, Promise<unknown>>();
export function editFilm(folder: string, change: (film: FilmFile) => void | Promise<void>): Promise<void> {
  const next = (editing.get(folder) ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const film = await readFilm(folder);
    await change(film);
    await saveFilm(folder, film);
  });
  editing.set(folder, next);
  return next;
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
      out.push({ folder, title: f.title, updated: f.updated, shots: f.shots.length, video: f.video && existsSync(join(folder, f.video)) ? join(folder, f.video) : null, pending: f.changes.filter((c) => !c.done).length, uses: [...f.references.map((r) => r.mediaId ?? (r.path ? basename(r.path) : "")), ...(f.sounds ?? []).map((s) => s.mediaId)] });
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
- \`bitpull video render\` — renders the shots on the person's own computers (free, Macs too; \`--engine eevee\` is quick, \`--engine cycles\` the best picture), two at a time, and puts the video together with its sounds into output/ once every frame is there; \`--shots s2,s3\` renders only those.
- \`bitpull video wait\` — waits until the render ends or needs attention (use it instead of asking the status again and again); \`bitpull video status\` — the same few lines at once; \`bitpull video stop\` — stops it.
- \`bitpull video check\` — length, size and tracks of the MP4, missing frames, and a contact sheet of 9 frames.
- \`bitpull video make\` — puts the rendered shots and the sounds together again, without rendering.
- \`bitpull video assets search <words>\` / \`free <words>\` / \`mine\` — characters, places, objects and materials ready to reuse (BitPull's list, free libraries, the person's own); \`get <id>\`, \`take <provider> <id>\`, then \`use <name>\` puts one in this video's assets/; \`save <name>\` keeps one you wrote for other videos.
AI apps connected to BitPull (MCP) use the tool bitpull_video instead (actions video_resources, video_render, video_wait, video_status, video_stop, video_check, make_video, video_assets_search, video_asset_get, video_library_search, video_library_take, video_asset_use, video_asset_save, video_sounds_search, video_sound_take, video_voice, video_music). In BitPull Projects the same names are tools too, through video_tool.

${skill}`;
  await writeFile(join(folder, "AGENTS.md"), agents);
  await writeFile(join(folder, "CLAUDE.md"), "@AGENTS.md\n");
  await writeFile(join(folder, "GEMINI.md"), "Read AGENTS.md in this folder and follow it: it is how this video is made.\n");
}

function checkMedia(library: MediaItem[], references: FilmFile["references"] = [], sounds: FilmFile["sounds"] = []) {
  const kind = (id: string) => library.find((i) => sameMedia(i, id))?.kind;
  for (const r of references) if (r.mediaId ? !["image", "video"].includes(kind(r.mediaId) ?? "") : !r.path) throw new ToolError("media_not_found");
  for (const s of sounds) if (kind(s.mediaId) !== "audio") throw new ToolError("media_not_found");
}
const cleanReferences = (r: FilmFile["references"]) => r.slice(0, 60).map((x): FilmReference => ({ ...(x.mediaId ? { mediaId: x.mediaId } : { path: x.path, ...(x.name ? { name: x.name } : {}) }), role: x.role, ...(x.note ? { note: x.note } : {}), ...(x.shot ? { shot: x.shot } : {}) }));
const cleanSounds = (l: FilmFile["sounds"]) => l.slice(0, 400).map((s) => ({ ...s, startSec: Math.max(0, Number(s.startSec) || 0), volume: Math.min(2, Math.max(0, Number(s.volume ?? 1))) }));
/** The page and the assistants send a sound's basic fields: what else it had (fades, its scene) stays. */
const keepMix = (next: FilmFile["sounds"], old: FilmFile["sounds"]) => {
  const left = [...old];
  return next.map((s) => {
    const i = left.findIndex((o) => o.mediaId === s.mediaId);
    if (i < 0) return s;
    const [o] = left.splice(i, 1);
    const { at, ...rest } = o!;
    return { ...rest, ...s, ...(at && s.at === undefined && s.startSec === o!.startSec ? { at } : {}) };
  });
};
/** Sounds tied to a scene, put where the scene is now. */
export async function syncSounds(folder: string): Promise<void> {
  const film = await readFilm(folder);
  if (!film.sounds.some((s) => s.at)) return;
  const wins = await (await import("./realistic.js")).sceneWindows(folder, film);
  await editFilm(folder, (f) => {
    for (const s of f.sounds) if (s.at && wins[s.at.shot]) s.startSec = Math.max(0, Math.round((wins[s.at.shot]!.start + s.at.sec) * 1000) / 1000);
  });
}

/**
 * The references and the sounds of one video, set by the person at any time (2026-12-16): the library keeps the files,
 * each video keeps its own list. Says if the finished video needs its sounds put together again.
 */
export async function setReferences(folder: string, o: { references?: FilmFile["references"]; sounds?: FilmFile["sounds"] }): Promise<{ film: FilmFile; soundsChanged: boolean }> {
  const library = await listMedia();
  // Something deleted from the library leaves the list by itself.
  const here = <T extends { mediaId?: string }>(l: T[]) => l.filter((x) => !x.mediaId || library.some((i) => sameMedia(i, x.mediaId!)));
  const references = o.references && here(o.references);
  const sounds = o.sounds && here(o.sounds);
  checkMedia(library, references, sounds);
  let soundsChanged = false;
  await editFilm(folder, (film) => {
    const shots = new Set(film.shots.map((s) => s.id));
    if (references) film.references = cleanReferences(references.map((r) => (r.shot && !shots.has(r.shot) ? { ...r, shot: undefined } : r)));
    if (sounds) {
      const next = [...film.sounds.filter((x) => !x.mediaId && !sounds.some((y) => library.some((i) => sameMedia(i, y.mediaId) && mediaPath(i) === (x as { path?: string }).path))), ...keepMix(cleanSounds(sounds), film.sounds)];
      soundsChanged = JSON.stringify(next) !== JSON.stringify(film.sounds) && !!(film.video || film.videoRealistic);
      film.sounds = next;
    }
  });
  return { film: await readFilm(folder), soundsChanged };
}

const stillsDir = (id: string) => join(MEDIA_DIR(), "videos", "stills", id);
const STILLS = `
import bpy, json, sys
a = json.loads(open(sys.argv[-1]).read())
s = bpy.context.scene
s.sequence_editor_create()
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
c = bpy.data.movieclips.load(a["movie"])
w, h = c.size
m = seq.new_movie("m", a["movie"], 1, 1)
total = max(1, m.frame_final_duration)
k = min(1, 960 / max(w, h, 1))
s.view_settings.view_transform = "Standard"
s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = max(16, round(w * k)), max(16, round(h * k)), 100
m.transform.scale_x = m.transform.scale_y = k
s.render.image_settings.file_format = "JPEG"
n = min(a["count"], total)
for i in range(n):
    s.frame_set(1 + round(i * (total - 1) / max(1, n - 1)))
    s.render.filepath = a["out"] + "/still_%02d.jpg" % (i + 1)
    bpy.ops.render.render(write_still=True)
print("BITPULL_VIDEO " + json.dumps({"seconds": round(total / (c.fps or 24), 1), "width": w, "height": h}))
`;
/** A reference video as pictures an AI can look at, in order, made once with this computer's Blender. */
const stillsTurn = new Map<string, Promise<{ files: string[]; seconds?: number }>>();
export function videoStills(item: MediaItem): Promise<{ files: string[]; seconds?: number }> {
  // Asked every few seconds by the page: Blender starts once, also for a video it cannot read.
  let p = stillsTurn.get(item.id);
  if (!p) stillsTurn.set(item.id, (p = takeStills(item).finally(() => stillsTurn.delete(item.id))));
  return p;
}
async function takeStills(item: MediaItem): Promise<{ files: string[]; seconds?: number }> {
  const dir = stillsDir(item.id);
  const read = async () => (existsSync(dir) ? (await readdir(dir)).filter((f) => /^still_\d+\.jpg$/.test(f)).sort().map((f) => join(dir, f)) : []);
  const info = async () => JSON.parse(await readFile(join(dir, "info.json"), "utf8").catch(() => "{}")) as { seconds?: number };
  if ((await read()).length || existsSync(join(dir, "info.json"))) return { files: await read(), ...(await info()) };
  const blender = await findBlender();
  if (!blender) return { files: [] };
  await mkdir(dir, { recursive: true });
  const base = join(tmpdir(), `bitpull-stills-${randomUUID()}`);
  await writeFile(`${base}.py`, STILLS);
  await writeFile(`${base}.json`, JSON.stringify({ movie: mediaPath(item), out: dir, count: 8 }));
  try {
    const { stdout } = await exec(blender, ["-b", "--factory-startup", "-P", `${base}.py`, "--", `${base}.json`], { timeout: 10 * 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith("BITPULL_VIDEO "));
    await writeFile(join(dir, "info.json"), line ? line.slice(14) : "{}");
  } catch {
    await writeFile(join(dir, "info.json"), "{}").catch(() => undefined);
    /* a video this Blender cannot read: the AI is told there are no pictures of it */
  } finally {
    await rm(`${base}.py`, { force: true });
    await rm(`${base}.json`, { force: true });
  }
  return { files: await read(), ...(await info()) };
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
  checkMedia(library, o.references, o.sounds);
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
    references: cleanReferences(o.references ?? []),
    sounds: cleanSounds(o.sounds ?? []),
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
async function mediaLines(film: Pick<FilmFile, "references" | "sounds">): Promise<string[]> {
  const lines: string[] = [];
  for (const r of film.references) {
    const m = r.mediaId ? await mediaById(r.mediaId) : null;
    if (!m) {
      if (r.path) lines.push(`- ${r.role}: ${r.path}${r.note || r.shot ? ` (${[r.note, r.shot ? `only for shot ${r.shot}` : ""].filter(Boolean).join("; ")})` : ""}`);
      continue;
    }
    const what = `("${m.name}"${m.note ? `: ${m.note}` : ""}${r.note ? `; for this video: ${r.note}` : ""}${r.shot ? `; only for shot ${r.shot}` : ""})`;
    if (m.kind !== "video") {
      lines.push(`- ${r.role}: ${mediaPath(m)} ${what}`);
      continue;
    }
    const v = await videoStills(m);
    lines.push(`- ${r.role}, a reference video${v.seconds ? ` of ${v.seconds} s` : ""}: ${mediaPath(m)} ${what}. ${v.files.length ? `Look at its pictures, in order and evenly spaced in time: ${v.files.join(", ")}` : "No pictures could be taken from it: ask the person what to follow in it"}`);
  }
  for (const s of film.sounds) {
    const m = await mediaById(s.mediaId);
    if (m) lines.push(`- ${s.role} from ${s.startSec} s at volume ${s.volume}: ${mediaPath(m)} ("${m.name}"${m.note ? `: ${m.note}` : ""}${s.note ? `; ${s.note}` : ""})`);
  }
  return lines;
}

/** For an AI already at work on the video: what it uses now, after the person changed it. */
export async function referencesNow(folder: string): Promise<{ key: string; text: string }> {
  const film = await readFilm(folder);
  const key = JSON.stringify([film.references, film.sounds]);
  return { key, text: `The person changed the references and sounds of this video. Now it uses these (look at the new ones first):\n${(await mediaLines(film)).join("\n") || "- none"}` };
}

/**
 * A video with no reference while the library has images: the AI asks which to use instead of building without them
 * (2026-12-09: the person thought the images were in the video; none was linked).
 */
async function unlinkedImagesLine(): Promise<string> {
  const images = (await listMedia()).filter((i) => i.kind !== "audio").sort((a, b) => b.added.localeCompare(a.added)).slice(0, 12);
  if (!images.length) return "No references: build everything from the description.";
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
      ? `Images, videos and sounds to use (look at every image before you start, and compare each preview with them; role motion = follow how things and the camera move, never copy the footage):\n${media.join("\n")}`
      : await unlinkedImagesLine(),
    `Plan the shots in film.json first and tell me the plan in a few lines: that is the only approval I give. After my yes build everything, look at your own preview stills, fix what is wrong, render and deliver the finished video without asking me again (in BitPull Projects the action video_render; from another AI app the bitpull_video tool, action video_render).${film.format.seconds > 90 ? ` It is a long film: follow "Long films" in the skill, a few scenes at a time from the first to the rendered one.` : ""}`,
  ].join("\n\n");
}

/**
 * A change the person asks on one shot (or the whole video), optionally at a point of its picture: saved in film.json
 * and turned into a request for the AI that changes only that.
 */
export async function askChange(folder: string, o: { shot?: string | null; text: string; at?: { x: number; y: number }; /** New references and sounds for this change: they join the video's own list. */ references?: FilmFile["references"]; sounds?: (Omit<FilmFile["sounds"][number], "startSec" | "volume"> & { startSec?: number; volume?: number })[] }): Promise<{ id: string; prompt: string }> {
  const film = await readFilm(folder);
  const text = o.text.trim().slice(0, 4000);
  if (!text) throw new ToolError("video_change_missing");
  const shot = o.shot ? film.shots.find((s) => s.id === o.shot) : null;
  if (o.shot && !shot) throw new ToolError("video_shot_not_found");
  const at = o.at && Number.isFinite(o.at.x) && Number.isFinite(o.at.y) ? { x: Math.min(1, Math.max(0, o.at.x)), y: Math.min(1, Math.max(0, o.at.y)) } : undefined;
  const id = randomUUID().slice(0, 8);
  // A sound given for one scene starts with it, unless the person said when.
  const from = shot ? film.shots.slice(0, film.shots.indexOf(shot)).reduce((n, s) => n + (s.seconds ?? 0), 0) : 0;
  const references = cleanReferences((o.references ?? []).map((r) => ({ ...r, ...(shot ? { shot: shot.id } : {}) })));
  const sounds = cleanSounds((o.sounds ?? []).map((s) => ({ ...s, startSec: s.startSec ?? from, volume: s.volume ?? 1 })));
  checkMedia(await listMedia(), references, sounds);
  await editFilm(folder, (f) => {
    f.changes.push({ id, shot: shot?.id ?? null, text, ...(at ? { at } : {}), when: new Date().toISOString(), done: false });
    f.references = [...f.references.filter((r) => !references.some((n) => n.mediaId === r.mediaId && n.shot === r.shot)), ...references].slice(-40);
    f.sounds = [...f.sounds.filter((s) => !sounds.some((n) => n.mediaId === s.mediaId && n.startSec === s.startSec)), ...sounds].slice(-400);
  });
  const given = await mediaLines({ references, sounds });
  const use = given.length ? `\n\nFor this change the person gave these (already in film.json; look at every picture first and compare the new preview with them; role motion = follow how it moves):\n${given.join("\n")}\n\n` : " ";
  const where = at ? ` The person pointed at ${Math.round(at.x * 100)}% from the left and ${Math.round(at.y * 100)}% from the top of ${shot?.preview ? `the preview ${join(folder, shot.preview)}` : "the picture"}: look there first.` : "";
  const prompt = shot
    ? `Change shot ${shot.id} ("${shot.title}") of the video "${film.title}": ${text}.${where}${use}Change only what this needs, in the code that builds it, then make its preview again and show it to me. When I agree, render only this shot again (video_render with shots ["${shot?.id}"]): the video is put together again by itself. Mark change ${id} done in film.json.`
    : `Change the video "${film.title}": ${text}.${where}${use}Say which shots this touches, change only those, show me their previews, then render only them again (video_render with those shots). Mark change ${id} done in film.json.`;
  return { id, prompt };
}

// ---- rendering and putting together ----------------------------------------------------------------------------

export interface FilmRun {
  folder: string;
  state: "rendering" | "assembling" | "done" | "failed" | "stopped";
  shots: { id: string; renderId?: string; state: string; framesDone: number; frames: number; error?: string; /** On a far machine: the frames asked. */ ranges?: [number, number][] }[];
  video?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Done, but the video is put together only when these other scenes are rendered too. */
  waiting?: string[];
  /** On a rented GPU: what to stop. */
  far?: string;
  /** The process that runs it: another process reads this file (`bitpull video status` from a terminal, 2026-12-09). */
  pid?: number;
  boot?: number;
  /** With `far`: the hours given to it. */
  hours?: number;
}
declare const __BITPULL_VERSION__: string | undefined;
const runs = new Map<string, FilmRun>();
/** Saved next to film.json, so every process (app, terminal, another AI) sees the same render. */
const runFile = (folder: string) => join(folder, ".bitpull-render.json");
async function saveRun(run: FilmRun) {
  await writeFile(runFile(run.folder), JSON.stringify({ ...run, ...workStamp() }, null, 2)).catch(() => undefined);
}
async function loadRun(folder: string): Promise<FilmRun | null> {
  const live = runs.get(folder);
  if (live) return live;
  try {
    const r = JSON.parse(await readFile(runFile(folder), "utf8")) as FilmRun;
    // A render whose process is gone (the terminal was closed) is not running any more.
    if ((r.state === "rendering" || r.state === "assembling") && !workAlive(r)) return { ...r, state: "stopped", error: r.error ?? "The program that ran this render was closed: render again to finish the missing shots." };
    return r;
  } catch {
    return null;
  }
}
/** Videos this process is rendering: an update must not cut them. */
export const filmsRunning = () => runs.size;

/** How many shots render at once: the next one starts while the current one waits for its last parts (2026-12-09). */
const SHOTS_AT_ONCE = 2;

/**
 * Renders the shots (all, or the ones named) on BitPull, two at a time, then puts the video together. One shot that
 * fails or is stuck never blocks the others; the video is put together only when every shot has all its frames.
 */
export async function renderFilm(ctx: AgentContext, folder: string, o: { shots?: string[]; placement?: RenderPlace; engine?: Engine; teamId?: string; maxCredits?: number; /** Work sent before BitPull was closed. */ resume?: FilmRun } = {}): Promise<FilmRun> {
  const film = await readFilm(folder);
  const engine: Engine = o.engine ?? film.engine ?? "cycles";
  if (engine === "eevee" && o.placement && o.placement !== "mine") throw new ToolError("eevee_own_only: Eevee renders only on the person's own computers. Choose their computers, or Cycles.");
  // A scene that is a clip of Studio has its frames and no Blender scene: there is nothing to render.
  const chosen = film.shots.filter((s) => (o.shots?.length ? o.shots.includes(s.id) : existsSync(join(folder, s.file)) || !existsSync(shotFrames(folder, s.file))));
  if (!chosen.length) throw new ToolError("This video has no shots yet: ask the AI in Projects to build it first.");
  for (const s of chosen) if (!existsSync(join(folder, s.file))) throw new ToolError(`Shot ${s.id} has no Blender scene yet (${s.file}): ask the AI to build it.`);
  const before = await loadRun(folder);
  if (before?.state === "rendering" || before?.state === "assembling") throw new ToolError("This video is already rendering: wait for it (video_wait) or stop it (video_stop).");
  // Its frames are being read: they must not change under it.
  const real = await (await import("./realistic.js")).realisticRun(folder);
  if (real?.state === "making" || real?.state === "assembling") throw new ToolError("realistic_running");
  await roomFor(folder, film, chosen);
  const run: FilmRun = { folder, state: "rendering", shots: chosen.map((s) => ({ id: s.id, state: "waiting", framesDone: 0, frames: 0 })), startedAt: new Date().toISOString() };
  if (o.engine && o.engine !== film.engine) await editFilm(folder, (f) => void (f.engine = o.engine));
  runs.set(folder, run);
  await saveRun(run);
  // Rendered again: the realistic version of these scenes was made from the old pictures.
  const rendered = (id: string) => editFilm(folder, async (f) => {
    const shot = f.shots.find((x) => x.id === id);
    if (!shot) return;
    shot.status = "rendered";
    if (engine === "eevee") shot.engine = "eevee";
    else delete shot.engine;
    if (shot.realistic) await rm(join(folder, shot.realistic), { recursive: true, force: true });
    delete shot.realistic;
  });
  void (async () => {
    try {
      // A rented GPU: every scene in one go on the same machine.
      if (o.placement && isFar(o.placement)) for (const s of chosen) await framesOfEngine(dirname(shotFrames(folder, s.file)), engine);
      if (o.placement && isFar(o.placement)) await renderFilmFar(ctx, o.placement, folder, chosen, run, { maxCredits: o.maxCredits, resume: o.resume, onlyMissing: !!before && before.state !== "done" }, rendered);
      const queue = o.placement && isFar(o.placement) ? [] : [...chosen];
      const one = async () => {
        for (let s = queue.shift(); s; s = queue.shift()) {
          const r = run.shots.find((x) => x.id === s!.id)!;
          if (run.state === "stopped") return;
          try {
            const wanted = (frames?: string) => planRender(ctx, { file: join(folder, s.file), placement: o.placement ?? "mine", engine, ...(frames ? { frames } : {}), ...(o.teamId ? { teamId: o.teamId } : {}), ...(o.maxCredits ? { maxCredits: o.maxCredits } : {}) });
            let plan = await wanted();
            // All rendered already and the scene did not change since: kept (2026-12-23: a long film stopped at half began again).
            const framesDir = join(plan.outputDir, "frames");
            await framesOfEngine(plan.outputDir, engine);
            const have = await framesSince(framesDir, join(folder, s.file));
            const all = plan.parts.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i));
            const missing = all.filter((n) => !have.has(n));
            if (!o.shots?.length && !missing.length) {
              Object.assign(r, { state: "done", frames: plan.frames, framesDone: plan.frames });
              if (plan.scene.packed) await rm(plan.scene.packed, { force: true }).catch(() => undefined);
              await saveRun(run);
              if (s.status !== "rendered") await rendered(s.id);
              continue;
            }
            // Some are missing and the scene did not change since: only those (one frame lost made all 36 again, 2026-12-24).
            const kept = missing.length ? all.length - missing.length : 0;
            if (kept) {
              for (const f of await readdir(framesDir)) if (!have.has(Number(/^frame_(\d+)\./.exec(f)?.[1]))) await rm(join(framesDir, f), { recursive: true, force: true });
              if (plan.scene.packed) await rm(plan.scene.packed, { force: true }).catch(() => undefined);
              plan = await wanted(splitRuns(missing).map(([from, to]) => `${from}-${to}`).join(","));
            } else await rm(framesDir, { recursive: true, force: true });
            const done = await new Promise<RenderState>((resolve) => {
              void startRender(ctx, plan, (st) => {
                r.renderId = st.id;
                r.state = st.state;
                r.framesDone = kept + st.framesDone;
                r.frames = kept + st.frames;
                r.error = st.error;
                void saveRun(run);
                if (["done", "failed", "stopped"].includes(st.state)) resolve(st);
              });
            });
            if (done.state === "done") await rendered(s.id);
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
      // Some scenes of a longer film: these are done, the video waits for the others (it used to end as "failed").
      const still = (await readFilm(folder)).shots.filter((x) => !run.shots.some((y) => y.id === x.id) && !(existsSync(shotFrames(folder, x.file)) && x.status === "rendered"));
      if (still.length) {
        run.state = "done";
        run.waiting = still.map((x) => x.id);
        return;
      }
      run.state = "assembling";
      await saveRun(run);
      run.video = await makeVideo(folder, { look: "render" });
      // The realistic version was of the scenes as they were.
      const f = await readFilm(folder);
      if (f.videoRealistic) {
        delete f.videoRealistic;
        await saveFilm(folder, f);
      }
      run.state = "done";
    } catch (err) {
      if (run.state !== "stopped") run.state = "failed";
      run.error = (err as Error).message.slice(0, 800);
    } finally {
      run.finishedAt = new Date().toISOString();
      // Stopped and started again at once: the new render is not touched by the end of the old one.
      if (runs.get(folder) === run) {
        await saveRun(run);
        // Started again while this was being saved: that one stays.
        if (runs.get(folder) === run) runs.delete(folder);
      }
    }
  })();
  return run;
}

/**
 * Room on the disk for the pictures of these scenes, before hours of work (an hour of Full HD is over 100 GB). About
 * 1.3 bytes a pixel for a PNG; what is already rendered is there and does not count.
 */
export async function roomFor(folder: string, film: FilmFile, chosen: FilmFile["shots"]): Promise<void> {
  const { freeDiskBytes, MIN_FREE_DISK_BYTES } = await import("./sandbox.js");
  const free = await freeDiskBytes(folder).catch(() => null);
  if (free === null) return;
  let frames = 0;
  for (const s of chosen) {
    const dir = shotFrames(folder, s.file);
    const have = existsSync(dir) ? (await readdir(dir)).length : 0;
    frames += Math.max(0, Math.round((s.seconds ?? 0) * film.format.fps) - have);
  }
  const need = frames * film.format.width * film.format.height * 1.3;
  const gb = (n: number) => Math.max(1, Math.ceil(n / 1e9));
  if (need > free - MIN_FREE_DISK_BYTES) throw new ToolError(`video_disk_full: these scenes need about ${gb(need)} GB on this disk and ${gb(Math.max(0, free - MIN_FREE_DISK_BYTES))} GB can be used. Free some space, choose a smaller size (draft or HD), or render fewer scenes at a time.`);
}

/**
 * The video as it takes shape (2026-12-23), for the live preview on the Video page and in Projects: each scene with its
 * newest pictures, how far it is, where it runs and why it waits. Only names and numbers from the disk: no AI, no cost.
 */
export interface LiveScene { id: string; title: string; seconds: number | null; state: "planned" | "built" | "waiting" | "rendering" | "rendered" | "problem"; done: number; total: number; still: string | null; frames: string[]; computers: string[]; /** When its pictures were made: a scene made again is shown again. */ version: number; why?: string }
export async function filmLive(folder: string): Promise<{ title: string; format: FilmFile["format"]; scenes: LiveScene[]; frames: { done: number; total: number }; leftSeconds: number | null; state: string; error: string | null; newest: { path: string; scene: string | null; at: number } | null; video: string | null }> {
  const st = await filmStatus(folder);
  const run = st.run;
  const active = run?.state === "rendering" || run?.state === "assembling";
  let newest: { path: string; scene: string | null; at: number } | null = null;
  const see = (path: string, scene: string | null, at: number) => void (!newest || at > newest.at ? (newest = { path, scene, at }) : null);
  const scenes: LiveScene[] = [];
  for (const s of st.film.shots) {
    const dir = shotFrames(folder, s.file);
    const all = existsSync(dir) ? (await readdir(dir)).flatMap((f) => { const m = /^frame_(\d+)\.(png|jpe?g|webp)$/i.exec(f); return m ? [{ f, n: Number(m[1]) }] : []; }).sort((a, b) => a.n - b.n) : [];
    const total = Math.round((s.seconds ?? 0) * st.film.format.fps);
    let version = all.length ? await stat(join(dir, all[0]!.f)).then((x) => Math.round(x.mtimeMs), () => 0) : 0;
    // Up to 12 pictures spread over the scene: enough to see it move, light enough to load.
    const pick = all.length <= 12 ? all : Array.from({ length: 12 }, (_, i) => all[Math.round((i * (all.length - 1)) / 11)]!);
    if (all.length) see(join(dir, all.at(-1)!.f), s.id, await stat(join(dir, all.at(-1)!.f)).then((x) => x.mtimeMs, () => 0));
    const preview = s.preview && existsSync(join(folder, s.preview)) ? join(folder, s.preview) : [".png", ".jpg"].map((e) => join(folder, "previews", `${s.id}${e}`)).find((p) => existsSync(p)) ?? null;
    if (preview) {
      const at = await stat(preview).then((x) => x.mtimeMs, () => 0);
      see(preview, s.id, at);
      if (!all.length) version = Math.round(at);
    }
    const i = run?.shots.findIndex((x) => x.id === s.id) ?? -1;
    const r = active && i >= 0 ? run!.shots[i]! : null;
    const parts = r ? (run!.parts[i] ?? []) : [];
    const computers = [...new Set(parts.filter((p) => p.status === "running").map((p) => p.computer).filter((x): x is string => !!x))];
    const failed = run && i >= 0 && run.shots[i]!.state === "failed" ? run.shots[i]! : null;
    const full = total > 0 && all.length >= total;
    const done = Math.min(total || all.length, Math.max(all.length, r?.framesDone ?? 0));
    const why = failed?.error ?? parts.find((p) => p.status === "queued" && p.waiting)?.waiting;
    scenes.push({
      id: s.id, title: s.title || s.id, seconds: s.seconds ?? null, done, total, still: preview, frames: pick.map((x) => join(dir, x.f)), computers, version,
      state: failed ? "problem" : r && r.state !== "done" ? (computers.length || r.state === "rendering" ? "rendering" : "waiting") : full || s.status === "rendered" ? "rendered" : existsSync(join(folder, s.file)) ? "built" : "planned",
      ...(why && !full ? { why: String(why).slice(0, 300) } : {}),
    });
  }
  // The other pictures the AI makes while it works (tries, details), newest only.
  for (const f of await readdir(join(folder, "previews")).catch(() => [] as string[])) {
    if (/\.(png|jpe?g|webp)$/i.test(f)) see(join(folder, "previews", f), null, await stat(join(folder, "previews", f)).then((x) => x.mtimeMs, () => 0));
  }
  const total = scenes.reduce((n, s) => n + s.total, 0);
  const done = scenes.reduce((n, s) => n + s.done, 0);
  // From this render's own pace, once it has one.
  const mine = active ? run!.shots.reduce((n, s) => n + (s.framesDone || 0), 0) : 0;
  const want = active ? run!.shots.reduce((n, s) => n + (s.frames || 0), 0) : 0;
  const spent = active && run!.startedAt ? (Date.now() - Date.parse(run!.startedAt)) / 1000 : 0;
  return {
    title: st.film.title, format: st.film.format, scenes, frames: { done, total }, leftSeconds: mine >= 3 && want > mine && spent > 30 ? Math.round((spent / mine) * (want - mine)) : null,
    state: run?.state ?? "none", error: run?.error ?? null, newest, video: st.video,
  };
}

/** The most a render of these scenes may cost: in all, and for each scene (a rented machine makes them all together). */
export async function renderCost(ctx: AgentContext, folder: string, place: "auto" | "rented", shots?: string[]): Promise<{ credits: number; scenes: number; each: number }> {
  const film = await readFilm(folder);
  const chosen = film.shots.filter((s) => !shots?.length || shots.includes(s.id));
  if (!chosen.length) throw new ToolError("This video has no shots yet: ask the AI in Projects to build it first.");
  let most = 0;
  for (const s of place === "rented" ? chosen.slice(0, 1) : chosen) {
    const p = await planRender(ctx, { file: join(folder, s.file), placement: place });
    if (p.scene.packed) await rm(p.scene.packed, { force: true }).catch(() => undefined);
    most = Math.max(most, p.maxCredits);
  }
  const up = (n: number) => Math.ceil(n * 100) / 100;
  return place === "rented" ? { credits: up(most), scenes: chosen.length, each: up(most) } : { credits: up(most * chosen.length), scenes: chosen.length, each: up(most) };
}

async function renderFilmFar(ctx: AgentContext, place: FarPlace, folder: string, chosen: FilmFile["shots"], run: FilmRun, o: { maxCredits?: number; resume?: FilmRun; onlyMissing: boolean }, rendered: (id: string) => Promise<void>) {
  const plans: RenderPlan[] = [];
  const stopped = () => run.state === "stopped" || existsSync(join(folder, STOP_FILE));
  await rm(join(folder, STOP_FILE), { force: true });
  const back = o.resume?.far ? o.resume : null;
  try {
    let scenes: FarScene[];
    if (back) {
      Object.assign(run, { far: back.far, hours: back.hours });
      run.shots.forEach((r) => Object.assign(r, back.shots.find((x) => x.id === r.id)));
      scenes = chosen.map((s, i) => ({ blend: "", ranges: run.shots[i]!.ranges ?? [], frames: shotFrames(folder, s.file) }));
    } else {
      for (const s of chosen) plans.push(await planRender(ctx, { file: join(folder, s.file), placement: place, ...(o.maxCredits ? { maxCredits: o.maxCredits } : {}) }));
      const rate = plans[0]!.price.creditsPerGpuHour;
      if (rate) run.hours = hoursFor(plans[0]!.maxCredits, rate);
      scenes = [];
      for (const [i, p] of plans.entries()) {
        const frames = join(p.outputDir, "frames");
        // The last render did not finish: only what is missing, unless the scene changed since.
        const have = o.onlyMissing ? await framesSince(frames, p.file) : new Set<number>();
        if (!have.size) await rm(frames, { recursive: true, force: true });
        const ranges = splitRuns(p.parts.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)).filter((n) => !have.has(n)));
        scenes.push({ blend: p.scene.packed ?? p.file, ranges, frames });
        Object.assign(run.shots[i]!, { state: "waiting", frames: p.frames, framesDone: have.size, ranges });
      }
    }
    await saveRun(run);
    // Scenes with nothing left to make stay out of the machine.
    const todo = scenes.map((s, i) => ({ s, i })).filter((x) => x.s.ranges.length);
    if (todo.length || back) {
      await renderFar(ctx, place, todo.map((x) => x.s), { title: (await readFilm(folder)).title, ...(run.hours ? { hours: run.hours } : {}), ...(back ? { handle: back.far } : {}) }, {
        stopped,
        started: async (handle) => {
          run.far = handle;
          await saveRun(run);
        },
        phase: (phase) => {
          const state = phase === "rendering" ? "rendering" : "waiting";
          if (run.shots[0]?.state === state) return;
          for (const r of run.shots) r.state = state;
          void saveRun(run);
        },
      });
    }
    for (const r of run.shots) {
      Object.assign(r, { state: "done", framesDone: r.frames });
      await rendered(r.id);
    }
    delete run.far;
  } catch (err) {
    if (stopped()) run.state = "stopped";
    // Kaggle ended it: the choice is over, so nothing sends it there again before the person decides.
    if (place === "kaggle" && /^kaggle_render_stopped/.test((err as Error).message)) await (await import("./videostudio.js")).forgetPlace(folder);
    for (const r of run.shots) Object.assign(r, { state: stopped() ? "stopped" : "failed", error: (err as Error).message.slice(0, 300) });
  } finally {
    await rm(join(folder, STOP_FILE), { force: true });
    for (const p of plans) if (p.scene.packed) await rm(p.scene.packed, { force: true }).catch(() => undefined);
    await saveRun(run);
  }
}
/**
 * Puts one engine's frames in "frames": the other's are kept beside ("frames-eevee", "frames-cycles"), never mixed in one
 * scene, and going back to an engine finds what it had made. A file says whose they are (none: Cycles, as before 1.78.0).
 */
export async function framesOfEngine(outputDir: string, engine: Engine): Promise<void> {
  const frames = join(outputDir, "frames");
  const mark = join(outputDir, "engine.txt");
  const has = (await readFile(mark, "utf8").catch(() => "cycles")).trim() === "eevee" ? "eevee" : "cycles";
  if (has !== engine) {
    if (existsSync(frames)) {
      await rm(join(outputDir, `frames-${has}`), { recursive: true, force: true });
      await rename(frames, join(outputDir, `frames-${has}`));
    }
    if (existsSync(join(outputDir, `frames-${engine}`))) await rename(join(outputDir, `frames-${engine}`), frames);
  }
  await mkdir(outputDir, { recursive: true });
  await writeFile(mark, engine);
}

/** The frames already here that were made after the scene was last saved. */
async function framesSince(dir: string, scene: string): Promise<Set<number>> {
  const out = new Set<number>();
  if (!existsSync(dir)) return out;
  const changed = (await stat(scene)).mtimeMs;
  for (const f of await readdir(dir)) {
    const n = /^frame_(\d+)\./.exec(f);
    if (n && (await stat(join(dir, f))).mtimeMs > changed) out.add(Number(n[1]));
  }
  return out;
}
function splitRuns(frames: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const n of frames) out.length && out.at(-1)![1] === n - 1 ? (out.at(-1)![1] = n) : out.push([n, n]);
  return out;
}

/** After BitPull was closed: renders still on a rented machine or on Kaggle are followed again, to their video. */
export async function resumeFilms(ctx: AgentContext): Promise<void> {
  for (const { folder } of await listFilms()) {
    const r = await readFile(runFile(folder), "utf8").then((t) => JSON.parse(t) as FilmRun, () => null);
    if (!r?.far || r.state !== "rendering" || workAlive(r) || runs.has(folder)) continue;
    if (Date.now() - Date.parse(r.startedAt ?? "") > 36 * 3600_000) await stopFar(ctx, r.far);
    else await renderFilm(ctx, folder, { shots: r.shots.map((s) => s.id), placement: r.far.startsWith("kaggle:") ? "kaggle" : "rented", resume: r }).catch(() => undefined);
  }
}
/** Asks the process that renders this video on a far machine to stop, whichever it is. */
const STOP_FILE = ".bitpull-stop";

/** Stops the video's render, whoever started it: every shot's parts are canceled (the frames already made stay). */
export async function stopFilm(ctx: AgentContext, folder: string): Promise<boolean> {
  const run = await loadRun(folder);
  if (!run || !["rendering", "assembling"].includes(run.state)) return false;
  if (run.far) {
    await writeFile(join(folder, STOP_FILE), "");
    await stopFar(ctx, run.far);
  }
  for (const s of run.shots) if (s.renderId) await stopRender(s.renderId, ctx).catch(() => false);
  const live = runs.get(folder);
  if (live) live.state = "stopped";
  await saveRun({ ...(live ?? run), state: "stopped", finishedAt: new Date().toISOString() });
  return true;
}

export async function filmStatus(folder: string) {
  const film = await withLibraryIds(await readFilm(folder));
  const run = await loadRun(folder);
  const renders = run ? await Promise.all(run.shots.map(async (s) => (s.renderId ? ((await renderStatus(s.renderId).catch(() => null)) as RenderState | null) : null))) : [];
  return {
    film,
    folder,
    // Not built yet: the first request, for "Open in Projects".
    ...(film.shots.length ? {} : { prompt: await filmPrompt(folder) }),
    video: film.video && existsSync(join(folder, film.video)) ? join(folder, film.video) : film.videoRealistic && existsSync(join(folder, film.videoRealistic)) ? join(folder, film.videoRealistic) : null,
    realistic: film.videoRealistic && existsSync(join(folder, film.videoRealistic)) ? join(folder, film.videoRealistic) : null,
    making: await (await import("./realistic.js")).realisticRun(folder),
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
  if (!run) return [st.video ? `No render running. Video: ${st.video}` : `No render started yet: ${st.film.shots.length ? `${st.film.shots.length} scenes planned, ${st.film.shots.filter((s) => existsSync(join(folder, s.file))).length} of them built` : "no scene planned yet"}.`, await (await import("./realistic.js")).realisticText(folder)].filter(Boolean).join("\n");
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
  const real = await (await import("./realistic.js")).realisticText(folder);
  if (real) lines.push(real);
  if (run.waiting?.length) lines.push(`These scenes are ready. The video is put together by itself after the last ones: ${run.waiting.slice(0, 40).join(", ")}${run.waiting.length > 40 ? "…" : ""}.`);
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
 * Whether a render waits for something the person could do. A part whose only reason is that the computers are busy,
 * while other parts of the same video go on, is just the next in line: waking the AI for it cost about 10 credits
 * every ten minutes, for nothing (seen 2026-12-24).
 */
export function needsPerson(parts: { status: string; waiting?: string | null }[]): boolean {
  const going = parts.some((p) => p.status === "running" || p.status === "assigned");
  return parts.some((p) => {
    if (p.status !== "queued" || !p.waiting || /in a few seconds/.test(p.waiting)) return false;
    const reasons = p.waiting.replace(/^Waiting for one of your computers:\s*/, "").split(";");
    return !(going && reasons.every((r) => /is busy with another job\.?\s*$/.test(r)));
  });
}

/**
 * Waits (up to `minutes`) for the render to end or to need attention, then answers with the short status: an AI
 * waits with one call instead of asking every few minutes (2026-12-09: 227 answers to follow one render).
 */
export async function waitFilm(folder: string, minutes = 20, pollMs = 10_000, signal?: AbortSignal): Promise<string> {
  const end = Date.now() + Math.min(55, Math.max(1, minutes)) * 60_000;
  let stuckSince: number | null = null;
  for (;;) {
    const run = await loadRun(folder);
    const real = await (await import("./realistic.js")).realisticRun(folder);
    const making = real?.state === "making" || real?.state === "assembling";
    if ((!run || !["rendering", "assembling"].includes(run.state)) && !making) return filmStatusText(folder);
    // A part that waits with a reason for 10 minutes: the person may need to act (a computer off, too little memory).
    const st = await filmStatus(folder);
    const waiting = needsPerson((st.run?.parts ?? []).flat());
    stuckSince = waiting ? (stuckSince ?? Date.now()) : null;
    if (stuckSince && Date.now() - stuckSince > 10 * 60_000) return `Needs attention:\n${await filmStatusText(folder)}`;
    if (Date.now() > end || signal?.aborted) return `Still rendering:\n${await filmStatusText(folder)}`;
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
def size(path):
    img = bpy.data.images.load(path)
    wh = (img.size[0], img.size[1])
    bpy.data.images.remove(img)
    return wh
# Realistic scenes may be larger than the render (a better quality): the video is as large as the largest of them.
grow = 1
for d in args.get("larger", []):
    first = sorted(f for f in os.listdir(d) if f.startswith("frame_"))[:1] if os.path.isdir(d) else []
    if first:
        w, h = size(os.path.join(d, first[0]))
        grow = max(grow, min(w / args["width"], h / args["height"]))
if grow > 1:
    args["width"], args["height"] = round(args["width"] * grow / 2) * 2, round(args["height"] * grow / 2) * 2
def fill(strip, w, h):
    if grow > 1:
        strip.transform.scale_x = strip.transform.scale_y = max(args["width"] / w, args["height"] / h)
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
        if grow > 1:
            fill(strip, *bpy.data.movieclips.load(item["movie"]).size)
        if fade > 0:
            try:
                seq.new_effect("fade%d" % n, "CROSS", 3, start, length=fade, input1=prev[0], input2=strip)
            except TypeError:
                seq.new_effect("fade%d" % n, "CROSS", 3, start, frame_end=start + fade, seq1=prev[0], seq2=strip)
        frame = start + strip.frame_final_duration
        prev = (strip, item.get("fade", 0))
        continue
    files = sorted((f for f in os.listdir(shot) if f.startswith("frame_")), key=lambda f: int(f[6:].split(".")[0]))
    if not isinstance(item, str):
        files = files[item.get("skipStart", 0): max(0, len(files) - item.get("skipEnd", 0))]
    if not files:
        continue
    fade = 0 if isinstance(item, str) or prev is None else min(prev[1], len(files) - 1, prev[0].frame_final_duration - 1)
    start = frame - fade
    strip = seq.new_image("shot%d" % n, os.path.join(shot, files[0]), 1 + (n % 2), start)
    for f in files[1:]:
        strip.elements.append(f)
    if grow > 1:
        fill(strip, *size(os.path.join(shot, files[0])))
    if fade > 0:
        # A dissolve from the previous shot into this one, over the frames where they overlap.
        try:
            seq.new_effect("fade%d" % n, "CROSS", 3, start, length=fade, input1=prev[0], input2=strip)
        except TypeError:
            seq.new_effect("fade%d" % n, "CROSS", 3, start, frame_end=start + fade, seq1=prev[0], seq2=strip)
    frame = start + len(files)
    prev = (strip, 0 if isinstance(item, str) else item.get("fade", 0))
end = frame - 1
tracks = []
for i, snd in enumerate(args["sounds"]):
    start = 1 + int(round(snd["startSec"] * args["fps"]))
    if start > end:
        continue
    a = seq.new_sound("sound%d" % i, snd["path"], 4 + i % 120, start)
    a.volume = snd["volume"]
    if snd.get("seconds"):
        a.frame_final_duration = max(1, min(a.frame_final_duration, int(round(snd["seconds"] * args["fps"]))))
    last = a.frame_final_end
    tracks.append((a, snd, start, last if not snd.get("loop") else end + 1))
    # Rain, traffic: one after the other to the end of the video.
    n = 0
    while snd.get("loop") and last <= end and a.frame_final_duration >= args["fps"] / 2 and n < 200:
        b = seq.new_sound("sound%d_%d" % (i, n), snd["path"], 4 + (i + 1 + n) % 120, last)
        b.volume = snd["volume"]
        if snd.get("seconds"):
            b.frame_final_duration = a.frame_final_duration
        tracks.append((b, snd, start, end + 1))
        last = b.frame_final_end
        n += 1
# The mix: fades, and music and ambience lowered while someone speaks. Only for the sounds that ask for it.
voices = sorted((t[0].frame_final_start, t[0].frame_final_end) for t in tracks if t[1].get("role") == "voice")
bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"
for a, snd, first, stop in tracks:
    fin = int(round(snd.get("fadeIn", 0) * args["fps"]))
    fout = int(round(snd.get("fadeOut", 0) * args["fps"]))
    stop = min(stop, end + 1)
    talk = voices if snd.get("duck") else []
    if not (fin or fout or talk):
        continue
    ramp = max(1, args["fps"] // 4)
    def level(f):
        v = 1.0
        if fin:
            v = min(v, max(0.0, (f - first) / fin))
        if fout:
            v = min(v, max(0.0, (stop - 1 - f) / fout))
        low = 1.0
        for x, y in talk:
            out_of = max(x - f, f - y, 0) / ramp
            low = min(low, 0.3 + 0.7 * min(1.0, out_of))
        return v * low
    marks = {a.frame_final_start, a.frame_final_end - 1, first, first + fin, stop - 1 - fout, stop - 1}
    for x, y in talk:
        marks.update((x - ramp, x, y, y + ramp))
    for f in sorted(m for m in marks if a.frame_final_start <= m <= min(a.frame_final_end, end + 1)):
        a.volume = snd["volume"] * level(f)
        a.keyframe_insert("volume", frame=f)
s.render.resolution_x, s.render.resolution_y = args["width"], args["height"]
# The pictures already have their look (AgX): once more on top of it made the finished video grey (2026-12-25).
s.view_settings.view_transform = "Standard"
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

/**
 * `look`: "render" the scenes as Blender made them, "realistic" with the AI's version of the scenes that have one, in
 * a second file. Left out: realistic when a scene has one, so nothing made is ever left unseen.
 */
export async function makeVideos(folder: string, o: { allowIncomplete?: boolean } = {}): Promise<{ video: string; realistic: string | null }> {
  const film = await readFilm(folder);
  // A clip of an earlier version (one scene at a time) took the place of the render: it still does.
  const old = film.shots.some((s) => /\.mp4$/i.test(s.realistic ?? ""));
  const both = !!film.videoRealistic && film.shots.every((s) => s.realistic);
  const video = old ? await makeVideo(folder, o) : await makeVideo(folder, { ...o, look: "render" });
  return { video, realistic: both && !old ? await makeVideo(folder, { ...o, look: "realistic" }) : null };
}

export async function makeVideo(folder: string, o: { allowIncomplete?: boolean; look?: "render" | "realistic" } = {}): Promise<string> {
  await syncSounds(folder);
  const film = await readFilm(folder);
  const has = (s: { realistic?: string }) => !!s.realistic && existsSync(join(folder, s.realistic));
  const realistic = o.look !== "render" && film.shots.some(has);
  const clip = (s: FilmFile["shots"][number]) => realistic && has(s) && /\.mp4$/i.test(s.realistic!);
  const framesOf = (s: FilmFile["shots"][number]) => (realistic && has(s) && !clip(s) ? join(folder, s.realistic!) : shotFrames(folder, s.file));
  // Never a video with holes without saying so (2026-12-09: a video was made while one shot had 67 of 72 frames).
  const missing = await missingFrames(folder);
  if (missing.length && !o.allowIncomplete) throw new ToolError(`Not every shot is complete: ${missing.join("; ")}. Render those shots again, or put it together anyway with allowIncomplete (--allow-incomplete).`);
  const fps = film.format.fps;
  const shots = film.timeline?.length
    ? film.timeline.flatMap((t) => {
        const s = film.shots.find((x) => x.id === t.shot);
        const dir = s ? framesOf(s) : "";
        if (!s || !existsSync(dir)) return [];
        return [{ dir, ...(clip(s) ? { movie: join(folder, s.realistic!) } : {}), skipStart: Math.round((t.cutStart ?? 0) * fps), skipEnd: Math.round((t.cutEnd ?? 0) * fps), fade: Math.round((t.fade ?? 0) * fps) }];
      })
    : film.shots.flatMap((s): (string | { dir: string; movie: string })[] => {
        const dir = framesOf(s);
        if (!existsSync(dir)) return [];
        return clip(s) ? [{ dir, movie: join(folder, s.realistic!) }] : [dir];
      });
  if (!shots.length) throw new ToolError("No shot is rendered yet: render the video first.");
  const blender = await findBlender();
  if (!blender) throw new ToolError("Putting the video together needs Blender on this computer (blender.org).");
  const sounds = [];
  for (const s of film.sounds) {
    const m = await mediaById(s.mediaId);
    const own = film.sounds.some((x) => x.fadeIn || x.fadeOut || x.duck || x.loop || x.at || x.role === "ambience");
    const duck = s.duck ?? (own && (s.role === "music" || s.role === "ambience"));
    if (m) sounds.push({ path: mediaPath(m), role: s.role, startSec: s.startSec, volume: s.volume, fadeIn: s.fadeIn, fadeOut: s.fadeOut, seconds: s.seconds, duck, loop: s.loop });
  }
  // The AI's own soundtrack, if it made one (make-film skill): audio/mix.wav from the start.
  if (existsSync(join(folder, "audio", "mix.wav")) && !(realistic && film.realisticNoMix)) sounds.push({ path: join(folder, "audio", "mix.wav"), startSec: 0, volume: 1 });
  const name = `${slug(film.title)}${realistic ? "-realistic" : ""}.mp4`;
  const out = join(folder, "output", name);
  await mkdir(join(folder, "output"), { recursive: true });
  const script = join(tmpdir(), `bitpull-film-${randomUUID()}.py`);
  await writeFile(script, ASSEMBLE);
  try {
    await exec(blender, ["-b", "--factory-startup", "-P", script, "--", JSON.stringify({ shots, sounds, out, fps: film.format.fps, width: film.format.width, height: film.format.height, ...(realistic ? { larger: film.shots.filter((s) => has(s) && !clip(s)).map((s) => join(folder, s.realistic!)) } : {}) })], { timeout: Math.max(2 * 3600_000, film.format.seconds * film.format.fps * 1000), maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  } finally {
    await rm(script, { force: true });
  }
  // Blender may add the frame range to the name: take what it wrote.
  const made = existsSync(out) ? name : (await readdir(join(folder, "output"))).find((f) => f.startsWith(name.replace(/\.mp4$/, "")) && f.endsWith(".mp4") && (realistic || !f.includes("-realistic")));
  if (!made) throw new ToolError("Blender did not write the video.");
  // AI-generated content is marked as such in the file's metadata (EU AI Act art. 50, 2026-12-11).
  await markFile(join(folder, "output", made));
  const f = await readFilm(folder);
  if (realistic) f.videoRealistic = join("output", made);
  else f.video = join("output", made);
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
  const eevee = film.engine === "eevee";
  const ready = nodes.filter((n) => n.online && n.inNetwork && n.capacity && (eevee ? n.capacity.eevee : n.capacity.nativeBlender || n.capacity.containers) && n.capacity.memoryMb >= 2048);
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
    `Your computers (${ready.length} can render now${eevee ? " with Eevee, the quick engine chosen for this video" : ""}):`,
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
    // The MP4 always has an audio track, also an empty one: only the film says whether something is heard (2026-12-25).
    if (!film.sounds.length && !existsSync(join(folder, "audio", "mix.wav"))) lines.push("This video is silent: no sound was chosen or made. Say so to the person.");
    // Scenes built again, but not rendered: the MP4 is still the one of before.
    const at = (await stat(video)).mtimeMs;
    const newer: string[] = [];
    for (const s of film.shots) if ((await stat(join(folder, s.file)).then((x) => x.mtimeMs, () => 0)) > at) newer.push(s.id);
    if (newer.length) lines.push(`This is the video of before: ${newer.join(", ")} changed after it was made. Render those scenes again.`);
    if (!f.tracks.includes("audio") && (film.sounds.length || existsSync(join(folder, "audio", "mix.wav")))) lines.push("No sound track, although the video has sounds: make it again with make_video.");
  }
  if (video && film.sounds.length) {
    // Really heard, not only a track: measured scene by scene in the video people will get.
    const { soundLevels } = await import("./videocheck.js");
    const best = film.videoRealistic && existsSync(join(folder, film.videoRealistic)) ? join(folder, film.videoRealistic) : video;
    let from = 0;
    const parts: { id: string; at: [number, number] }[] = [];
    for (const s of film.timeline?.length ? film.timeline.flatMap((t) => film.shots.find((x) => x.id === t.shot) ?? []) : film.shots) {
      const n = (await readdir(shotFrames(folder, s.file)).catch(() => [])).filter((f) => f.startsWith("frame_")).length / film.format.fps || (s.seconds ?? 0);
      if (n) parts.push({ id: s.id, at: [from, from + n] });
      from += n;
    }
    const heard = parts.length ? await soundLevels(best, parts.map((p) => p.at)) : null;
    if (heard) {
      const quiet = parts.filter((_, i) => heard.parts[i]! < -60).map((p) => p.id);
      lines.push(quiet.length === parts.length ? "Nothing is heard in the whole video, although it has sounds: check their volume and moment (video_mix), then make_video." : `Sound by scene: ${parts.map((p, i) => `${p.id} ${heard.parts[i]} dB`).join(", ")}.${quiet.length ? ` Silent: ${quiet.join(", ")}. Add an ambience or effects there, unless silence is wanted.` : ""}`);
      if (heard.peak >= 0.999) lines.push("The sound is distorted at its loudest: lower the volumes (video_mix).");
    }
  }
  const missing = await missingFrames(folder);
  if (missing.length) lines.push(`Missing frames: ${missing.join("; ")}.`);
  const { contactSheet } = await import("./videocheck.js");
  await mkdir(join(folder, "output"), { recursive: true });
  const sheet = await contactSheet(film.shots.map((s) => shotFrames(folder, s.file)), join(folder, "output", "contact-sheet.png"));
  lines.push(sheet ? `Contact sheet (9 frames across the shots, in order): ${sheet} — look at this one picture instead of single frames.` : "No contact sheet: no rendered frames, or no Blender on this computer.");
  return lines.join("\n");
}

export interface ReferencePicture { path: string; role: string; note?: string; shot?: string }
/**
 * The pictures a video follows, on this disk: what its previews are compared with (2026-12-25). With `shot`, the ones of
 * that scene first, then those of the whole video; without, all of them.
 */
export async function referencePictures(folder: string, shot?: string): Promise<ReferencePicture[]> {
  const film = await readFilm(folder);
  const library = await listMedia();
  const all = film.references
    .filter((r) => r.role !== "motion")
    .map((r) => { const m = r.mediaId ? library.find((i) => sameMedia(i, r.mediaId!)) : null; return { path: m ? mediaPath(m) : r.path ? resolve(folder, r.path) : "", role: r.role, ...(r.note ? { note: r.note } : {}), ...(r.shot ? { shot: r.shot } : {}) }; })
    .filter((r) => /\.(png|jpe?g|webp|gif)$/i.test(r.path) && existsSync(r.path));
  return shot ? [...all.filter((r) => r.shot === shot), ...all.filter((r) => !r.shot)] : all;
}

/** The scene a picture of the video shows, from its name (previews/s1.png, previews/s1_120.png); null: more than one, or none. */
export function sceneOfPicture(path: string, shots: { id: string }[]): string | null {
  const name = basename(path).replace(/\.\w+$/, "").toLowerCase();
  const inside = path.replaceAll("\\", "/").toLowerCase();
  return shots.map((x) => x.id).sort((a, b) => b.length - a.length).find((id) => { const k = id.toLowerCase(); return name === k || (name.startsWith(k) && /^[^a-z0-9]/.test(name.slice(k.length))) || inside.includes(`shots/${k}-render/`); }) ?? null;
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
