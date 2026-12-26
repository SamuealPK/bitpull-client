import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { AUDIO_TYPES, IMAGE_TYPES, VIDEO_TYPES, addMedia, editFilm, readFilm, shotFrames, syncSounds, type FilmFile, type SoundRole } from "./films.js";
import { authorisedFolder } from "./config.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * All of BitPull Studio for a video made on this computer (owner, 2026-12-25: "the agent must have every tool a
 * professional would have in Studio"). The same tools as the remote connector (mcpremote.ts), with three differences:
 * files of this computer are sent by themselves, results go into the film instead of staying links, and one budget the
 * person approved once covers everything (projects.ts). The server refuses whatever would go over the price given.
 */

/** What costs credits: each one refuses to start above max_credits. */
export const STUDIO_PAID = ["studio_generate", "studio_edit", "director_approve", "director_redo", "director_final", "director_dub"] as const;
/** What only reads, prices or plans. */
export const STUDIO_FREE = ["studio_models", "studio_credits", "studio_quote", "studio_status", "studio_history", "studio_voices", "studio_inspect", "studio_characters", "studio_actors", "studio_avatars", "director_plan", "director_from_page", "director_variants", "director_status"] as const;
export const STUDIO_TOOLS = [...STUDIO_FREE, ...STUDIO_PAID] as const;
export type StudioToolName = (typeof STUDIO_TOOLS)[number];

/** People, voices and faces: taking, buying or making one is always the person's own choice, never the budget's. */
const PEOPLE = new Set<string>(["studio_characters", "studio_actors", "studio_avatars"]);
type ToolAsk = { tool?: string; arguments?: Record<string, unknown>; maxCredits?: number };
export const studioAboutPeople = (a: ToolAsk) => PEOPLE.has(a.tool ?? "") && !!a.arguments?.action && a.arguments.action !== "list";
export const studioSpends = (a: ToolAsk) => ((STUDIO_PAID as readonly string[]).includes(a.tool ?? "") && a.arguments?.quote !== true) || studioAboutPeople(a);

const FILE_KEYS = new Set(["image", "endImage", "references", "video", "sound", "music", "url"]);
const TYPES = { ...IMAGE_TYPES, ...VIDEO_TYPES, ...AUDIO_TYPES };

/** Files of the video's folder (or of an authorised one) become uploads; links and everything else stay as they are. */
async function withUploads(ctx: AgentContext, folder: string, v: unknown, key = ""): Promise<unknown> {
  if (Array.isArray(v)) return Promise.all(v.map((x) => withUploads(ctx, folder, x, key)));
  if (v && typeof v === "object") return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await withUploads(ctx, folder, x, k)])));
  if (typeof v !== "string" || !FILE_KEYS.has(key) || /^(https:|upload:|data:)/.test(v)) return v;
  const path = isAbsolute(v) ? v : resolve(folder, v);
  const type = TYPES[extname(path).toLowerCase()];
  if (!type) throw new ToolError(`${v} is not a picture, a video or a sound.`);
  const dir = await authorisedFolder(ctx.config, dirname(path));
  if (!dir || !existsSync(join(dir, basename(path)))) throw new ToolError(`${v} was not found in the video's folder or in a folder you authorised in BitPull.`);
  return ctx.client.studioPutFile(await readFile(join(dir, basename(path))), type);
}

export async function studioCall(ctx: AgentContext, folder: string, a: { tool: StudioToolName; arguments?: Record<string, unknown>; maxCredits?: number }) {
  const args = (await withUploads(ctx, folder, a.arguments ?? {})) as Record<string, unknown>;
  delete args.max_credits;
  if (studioSpends(a)) {
    if (!a.maxCredits) throw new ToolError("maxCredits is needed: ask the price first (studio_quote, or quote: true), then give it here.");
    args.max_credits = a.maxCredits;
  }
  return ctx.client.studioTool(a.tool, args);
}

export const TAKE_AS = ["voice", "music", "sound", "ambience", "reference", "scene"] as const;
export interface TakeAsk {
  /** A finished generation of Studio, or the link of a file it made (a Director film). */
  id?: string;
  url?: string;
  as: (typeof TAKE_AS)[number];
  name?: string;
  note?: string;
  /** Sounds: seconds from the start of the video, or of `shot`. Scenes: the one it takes the place of, or a new one. */
  startSec?: number;
  shot?: string;
  title?: string;
  volume?: number;
  /** References. */
  role?: string;
}

/** A file made by Studio put where it belongs: a sound at its moment, a reference, or a scene of the film. */
export async function studioTake(ctx: AgentContext, folder: string, a: TakeAsk): Promise<Record<string, unknown>> {
  let url = a.url;
  if (a.id) {
    const job = await ctx.client.studioJob(a.id);
    if (job.status !== "done") return { ready: false, status: job.status, ...(job.error ? { error: job.error } : {}) };
    const kind = a.as === "scene" ? "video" : a.as === "reference" ? "image" : "audio";
    url = (job.files.find((f) => f.kind === kind) ?? job.files[0])?.url;
  }
  if (!url || !/^https:\/\//.test(url)) throw new ToolError("Give the id of a finished generation, or the https link of its file.");
  const film = await readFilm(folder);
  if (a.shot && a.as !== "scene" && !film.shots.some((s) => s.id === a.shot)) throw new ToolError(`No scene ${a.shot} in this video.`);
  const ext = (/\.([a-z0-9]{2,4})(?:\?|$)/i.exec(url)?.[1] ?? "").toLowerCase();
  const bytes = await ctx.client.studioDownload(url);
  if (a.as === "scene") return takeScene(folder, film, a, bytes);
  const table = a.as === "reference" ? IMAGE_TYPES : AUDIO_TYPES;
  const kept = table[`.${ext}`] ? ext : a.as === "reference" ? "png" : "mp3";
  const media = await addMedia(ctx, { data: `data:${table[`.${kept}`]};base64,${bytes.toString("base64")}`, fileName: `${(a.name ?? a.as).replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 60) || a.as}.${kept}`, ...(a.note ? { note: a.note.slice(0, 300) } : {}) });
  await editFilm(folder, (f) => {
    if (a.as === "reference") f.references.push({ mediaId: media.id, role: a.role ?? "style", ...(a.note ? { note: a.note } : {}), ...(a.shot ? { shot: a.shot } : {}) });
    else f.sounds.push({ mediaId: media.id, role: a.as as SoundRole, startSec: a.startSec ?? 0, volume: a.volume ?? DEFAULT_VOLUME[a.as as SoundRole], ...(a.as === "ambience" ? { loop: true, fadeIn: 0.5, fadeOut: 1 } : {}), ...(a.note ? { note: a.note.slice(0, 200) } : {}), ...(a.shot ? { at: { shot: a.shot, sec: a.startSec ?? 0 } } : {}) });
  });
  await syncSounds(folder);
  const after = await readFilm(folder);
  return { ready: true, mediaId: media.id, ...(a.as === "reference" ? {} : { index: after.sounds.length - 1, startSec: after.sounds.at(-1)!.startSec }), next: "make_video puts it in the video." };
}
const DEFAULT_VOLUME: Record<SoundRole, number> = { voice: 1, music: 0.5, sound: 1, ambience: 0.4 };

/** A clip of Studio as a scene: its frames, at the video's size and speed, like a rendered one. */
async function takeScene(folder: string, film: FilmFile, a: TakeAsk, bytes: Buffer) {
  const id = a.shot ?? `s${film.shots.reduce((n, s) => Math.max(n, Number(/^s(\d+)$/.exec(s.id)?.[1] ?? 0)), 0) + 1}`;
  if (!/^[a-z0-9_-]{1,40}$/i.test(id)) throw new ToolError("A scene's id is letters, digits, - and _.");
  const old = film.shots.find((s) => s.id === id);
  const movie = join(tmpdir(), `bitpull-take-${randomUUID()}.mp4`);
  await writeFile(movie, bytes);
  try {
    const { movieSeconds, fitClip } = await import("./realistic.js");
    // As many frames as the render it takes the place of; a new scene is as long as its clip.
    const had = old && existsSync(shotFrames(folder, old.file)) ? (await readdir(shotFrames(folder, old.file))).filter((f) => f.startsWith("frame_")).length : 0;
    const frames = had || Math.max(1, Math.round((old?.seconds ?? (await movieSeconds(movie))) * film.format.fps));
    // An existing scene keeps its render: the clip is its realistic version. A new one has only the clip.
    const dir = old ? `shots/${id}-realistic` : `shots/${id}-render/frames`;
    await rm(join(folder, dir), { recursive: true, force: true });
    await fitClip(movie, join(folder, dir), { frames, fps: film.format.fps, width: film.format.width, height: film.format.height });
    await editFilm(folder, (f) => {
      const s = f.shots.find((x) => x.id === id);
      if (s) s.realistic = dir;
      else f.shots.push({ id, title: a.title ?? a.name ?? id, file: `shots/${id}.blend`, status: "rendered", seconds: Math.round((frames / f.format.fps) * 100) / 100 });
    });
    return { ready: true, shot: id, seconds: Math.round((frames / film.format.fps) * 100) / 100, bytes: (await stat(movie)).size, next: "make_video puts it in the video." };
  } finally {
    await rm(movie, { force: true });
  }
}

export interface MixAsk { index: number; role?: SoundRole; startSec?: number; shot?: string | null; volume?: number; fadeIn?: number; fadeOut?: number; duck?: boolean; loop?: boolean; seconds?: number | null; remove?: boolean }
/** The film's tracks, changed one sound at a time: nothing is made again and nothing is paid. */
export async function mixSounds(folder: string, changes: MixAsk[]) {
  await editFilm(folder, (f) => {
    for (const c of changes) if (!f.sounds[c.index]) throw new ToolError(`No sound ${c.index}: read them with video_audio.`);
    for (const c of changes) {
      const s = f.sounds[c.index]!;
      if (c.shot && !f.shots.some((x) => x.id === c.shot)) throw new ToolError(`No scene ${c.shot} in this video.`);
      for (const k of ["role", "volume", "fadeIn", "fadeOut", "duck", "loop"] as const) if (c[k] !== undefined) Object.assign(s, { [k]: c[k] });
      if (c.seconds === null) delete s.seconds;
      else if (c.seconds !== undefined) s.seconds = c.seconds;
      const shot = c.shot === null ? undefined : c.shot ?? s.at?.shot;
      const sec = c.startSec ?? (c.shot ? 0 : s.at?.sec);
      if (shot) s.at = { shot, sec: sec ?? 0 };
      else {
        delete s.at;
        if (c.startSec !== undefined) s.startSec = c.startSec;
      }
    }
    const gone = new Set(changes.filter((c) => c.remove).map((c) => c.index));
    f.sounds = f.sounds.filter((_, i) => !gone.has(i));
  });
  await syncSounds(folder);
  return { sounds: (await readFilm(folder)).sounds.map((s, index) => ({ index, ...s })) };
}
