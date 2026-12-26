import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, extname, join } from "node:path";
import { bitpullHome } from "./config.js";
import type { AgentContext } from "./tools.js";
import { addMedia, AUDIO_TYPES, editFilm, filmStatus, IMAGE_TYPES, listFilms, listMedia, makeVideos, mediaPath, readFilm, sameMedia, shotFrames, syncSounds, VIDEO_TYPES, type FilmFile, type FilmSound, type MediaItem } from "./films.js";
import { ToolError } from "./tools.js";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { StudioFilm } from "./client.js";

/**
 * The Video page of the app and BitPull Studio in the browser as one library of the account (owner, 2026-12-25).
 *
 * - From the browser to here: what Studio made is listed live, never copied by itself (it can be many gigabytes); one
 *   click, or the AI, puts a result in this computer's library.
 * - From here to the browser: finished videos and the library's pictures, videos and sounds. A file leaves this computer
 *   only when the person sends it, or by itself once they turned the switch on (off at first). A video goes
 *   as a project too: a clip of each scene, the montage and the sound tracks. Frames, Blender files and the video's
 *   code stay here: only this computer can render them.
 * - The montage is the same in both places: changed in the browser, it comes back here and the video is put together
 *   again; if both changed, the browser's stays and the one of here is kept in .bitpull/montage-<date>.json.
 * - Deleting: something deleted in Studio is not sent again until it changes; nothing is ever deleted on this computer.
 */
const stateFile = () => join(bitpullHome(), "studio-sync.json");
type Sent = Record<string, { print: string; id: string; at: string; /** Studio refused it (full…): by itself it is tried again only after a day, never uploaded every few minutes. */ failed?: string }>;
const AGAIN_MS = 24 * 3600_000;
const readSent = async (): Promise<Sent> => JSON.parse(await readFile(stateFile(), "utf8").catch(() => "{}")) as Sent;
async function saveSent(s: Sent) {
  await mkdir(dirname(stateFile()), { recursive: true });
  await writeFile(stateFile(), JSON.stringify(s, null, 2), { mode: 0o600 });
}
const TYPES: Record<string, string> = { ...VIDEO_TYPES, ...IMAGE_TYPES, ...AUDIO_TYPES };
const MAX = 500 * 1024 * 1024;

interface Item { source: string; path: string; name: string; kind: "video" | "image" | "audio" }
/** A name for the thing on BitPull's side that says nothing of this computer's folders. */
const sourceOf = (what: string) => createHash("sha256").update(what).digest("hex").slice(0, 32);

async function filmItems(folder: string): Promise<Item[]> {
  const s = await filmStatus(folder);
  const { title } = await readFilm(folder);
  return ([[s.video, ""], [s.realistic, " · realistic"]] as const).flatMap(([path, more]) => (path && existsSync(path) ? [{ source: sourceOf(`film:${folder}:${more}`), path, name: `${title}${more}`.slice(0, 120), kind: "video" as const }] : []));
}
const mediaItem = (m: MediaItem): Item => ({ source: sourceOf(`media:${m.id}`), path: mediaPath(m), name: m.name, kind: m.kind });

let turn: Promise<unknown> = Promise.resolve();
/** Sends the items that changed since they were last sent; one at a time. */
function send(ctx: AgentContext, items: Item[], again: boolean) {
  const next = turn.catch(() => undefined).then(async () => {
    const sent = await readSent();
    const out: { name: string; id: string }[] = [];
    const skipped: { name: string; why: string }[] = [];
    for (const i of items) {
      const st = await stat(i.path).catch(() => null);
      if (!st) continue;
      const print = `${st.size}:${Math.round(st.mtimeMs)}`;
      const last = sent[i.source];
      if (!again && last?.print === print && (!last.failed || Date.now() - Date.parse(last.at) < AGAIN_MS)) continue;
      if (st.size > MAX) { skipped.push({ name: i.name, why: "over 500 MB" }); continue; }
      const type = TYPES[extname(i.path).toLowerCase()] ?? "application/octet-stream";
      let kept: { id: string };
      try {
        const ref = await ctx.client.studioPutFile(await readFile(i.path), type);
        kept = await ctx.client.studioKeep({ ref, kind: i.kind, name: i.name || basename(i.path), bytes: st.size, source: i.source, contentType: type });
      } catch (err) {
        if (again) throw err;
        sent[i.source] = { print, id: last?.id ?? "", at: new Date().toISOString(), failed: String((err as Error).message).slice(0, 200) };
        await saveSent(sent);
        skipped.push({ name: i.name, why: sent[i.source]!.failed! });
        continue;
      }
      sent[i.source] = { print, id: kept.id, at: new Date().toISOString() };
      await saveSent(sent);
      out.push({ name: i.name, id: kept.id });
    }
    return { sent: out, skipped };
  });
  turn = next;
  return next;
}

export async function studioShare(ctx: AgentContext, a: { folder?: string; mediaId?: string }) {
  if (a.folder) {
    const items = await filmItems(a.folder);
    if (!items.length) throw new ToolError("This video is not made yet.");
    const r = await send(ctx, items, true);
    // The finished video is there anyway; why its scenes are not is said.
    const project = await syncProject(ctx, a.folder, true).catch((err: Error) => ({ error: err.message }));
    return { ...r, project };
  }
  const m = (await listMedia()).find((x) => x.id === a.mediaId || x.also?.includes(a.mediaId ?? ""));
  if (!m) throw new ToolError("media_not_found");
  return send(ctx, [mediaItem(m)], true);
}

/** What Studio in the browser holds, newest first, with what is already in this computer's library marked. */
export async function studioLibrary(ctx: AgentContext, before?: string) {
  const { items } = await ctx.client.studioJobs(before);
  const media = await listMedia();
  const here = new Map(media.flatMap((m) => (m.studio ? [[m.studio, m.id] as const] : [])));
  return {
    auto: !!ctx.config.studioSync,
    before: items.at(-1)?.createdAt ?? null,
    items: items.filter((i) => i.status === "done" && i.model !== "computer").flatMap((i) => i.files.filter((f) => ["video", "image", "audio"].includes(f.kind)).map((f, n) => ({ id: i.id, n, kind: f.kind, name: i.prompt.slice(0, 80) || i.model, model: i.model, at: i.createdAt ?? null, mediaId: here.get(`${i.id}/${n}`) ?? null }))),
  };
}

/** One result of Studio into this computer's library: once, however many times it is asked. */
export async function studioBring(ctx: AgentContext, a: { id: string; n?: number }): Promise<MediaItem> {
  const n = a.n ?? 0;
  const had = (await listMedia()).find((m) => m.studio === `${a.id}/${n}`);
  if (had) return had;
  const job = await ctx.client.studioJob(a.id);
  const f = job.files.filter((x) => ["video", "image", "audio"].includes(x.kind))[n];
  if (job.status !== "done" || !f) throw new ToolError("This result is not ready in Studio.");
  const table = f.kind === "image" ? IMAGE_TYPES : f.kind === "audio" ? AUDIO_TYPES : VIDEO_TYPES;
  const named = extname(new URL(f.url).pathname).toLowerCase();
  const ext = table[named] ? named : f.kind === "image" ? ".png" : f.kind === "audio" ? ".mp3" : ".mp4";
  const name = (job.prompt || job.model || "Studio").replace(/[^\p{L}\p{N} _-]+/gu, " ").trim().slice(0, 60) || "Studio";
  const bytes = await ctx.client.studioDownload(f.url);
  return addMedia(ctx, { data: `data:${table[ext]};base64,${bytes.toString("base64")}`, fileName: `${name}${ext}`, name, studio: `${a.id}/${n}` });
}

/** With the switch on: every finished video and everything in the library that Studio does not have yet. */
export async function studioSyncTick(ctx: AgentContext) {
  if (!ctx.client.loggedIn) return { sent: [], skipped: [] };
  // Videos sent by hand: what was changed in the browser comes back also with the switch off; nothing leaves.
  if (!ctx.config.studioSync) {
    const known = await readProjects();
    if (Object.keys(known).length) await pullProjects(ctx, known).catch(() => undefined);
    return { sent: [], skipped: [] };
  }
  const films = (await Promise.all((await listFilms()).filter((f) => f.video).map((f) => filmItems(f.folder).catch(() => [])))).flat();
  for (const f of (await listFilms()).filter((x) => x.video)) await syncProject(ctx, f.folder, false).catch(() => null);
  const media = (await listMedia()).filter((m) => !m.studio).map(mediaItem);
  return send(ctx, [...films, ...media], false);
}

// ---- the video as a project: scenes, montage, tracks ----------------------------------------------------------------

const projectsFile = () => join(bitpullHome(), "studio-films.json");
/** What this computer knows of each project: the browser's last change seen, and the montage as it was then. */
type Known = Record<string, { folder: string; id: string; rev: number; montage: string; print: string; failed?: string; at: string }>;
const readProjects = async (): Promise<Known> => JSON.parse(await readFile(projectsFile(), "utf8").catch(() => "{}")) as Known;
async function saveProject(source: string, v: Known[string] | null) {
  const all = await readProjects();
  if (v) all[source] = v;
  else delete all[source];
  await mkdir(dirname(projectsFile()), { recursive: true });
  await writeFile(projectsFile(), JSON.stringify(all, null, 2), { mode: 0o600 });
}
const projectOf = (folder: string) => sourceOf(`project:${folder}`);
const montageOf = (f: FilmFile) => sourceOf(JSON.stringify([f.timeline ?? null, f.sounds.map(({ sid: _s, ...s }) => s)]));

/** A sound's name in the project: its file, and which one when the film uses the same file twice. */
function soundIds(sounds: FilmSound[]) {
  const used = new Set(sounds.flatMap((s) => (s.sid ? [s.sid] : [])));
  return sounds.map((s) => {
    if (s.sid) return s.sid;
    let k = 0;
    while (used.has(`${s.mediaId}#${k}`)) k++;
    used.add(`${s.mediaId}#${k}`);
    return `${s.mediaId}#${k}`;
  });
}

let projectTurn: Promise<unknown> = Promise.resolve();
/** Takes the browser's montage if it changed, then sends what changed here. One video at a time. */
export function syncProject(ctx: AgentContext, folder: string, byHand: boolean): Promise<{ id: string; sent: number; took: boolean } | null> {
  const next = projectTurn.catch(() => undefined).then(() => project(ctx, folder, byHand));
  projectTurn = next;
  return next;
}

async function project(ctx: AgentContext, folder: string, byHand: boolean) {
  const source = projectOf(folder);
  const known = (await readProjects())[source];
  const { films } = await ctx.client.studioFilms();
  const there = films.find((f) => f.source === source);
  // Deleted in Studio by the person: not sent again by itself.
  if (known && !there && !byHand) return null;
  const took = !!there && there.rev !== (known?.rev ?? 0) && (await takeMontage(ctx, folder, source, there, known));
  return push(ctx, folder, source, there?.rev ?? 0, took, byHand);
}

async function push(ctx: AgentContext, folder: string, source: string, seen: number, took: boolean, byHand: boolean) {
  const { sceneClip } = await import("./realistic.js");
  // Being made right now: half a scene is not sent, it goes when it is finished.
  const st = await filmStatus(folder);
  if ([st.run?.state, st.making?.state].some((x) => x === "rendering" || x === "making" || x === "assembling")) return null;
  // Each sound keeps its name from now on.
  if ((await readFilm(folder)).sounds.some((s) => !s.sid)) await editFilm(folder, (f) => { const ids = soundIds(f.sounds); f.sounds.forEach((s, i) => (s.sid = ids[i]!)); });
  const film = await readFilm(folder);
  const media = await listMedia();
  const scenes: { id: string; title: string; seconds: number; print: string; files: string[] }[] = [];
  for (const s of film.shots) {
    const real = s.realistic && !/\.mp4$/i.test(s.realistic) && existsSync(join(folder, s.realistic)) ? join(folder, s.realistic) : null;
    const dir = real ?? shotFrames(folder, s.file);
    const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => /^frame_\d+\.(png|jpe?g)$/i.test(f)).sort().map((f) => join(dir, f));
    if (!files.length) continue;
    const [a, b] = await Promise.all([stat(files[0]!), stat(files.at(-1)!)]);
    scenes.push({ id: s.id, title: s.title, seconds: Math.round((files.length / film.format.fps) * 1000) / 1000, print: sourceOf(`${real ? "r" : "b"}:${files.length}:${a.size}:${Math.round(a.mtimeMs)}:${b.size}:${Math.round(b.mtimeMs)}`), files });
  }
  if (!scenes.length) return null;
  const ids = soundIds(film.sounds);
  const sounds = (
    await Promise.all(
      film.sounds.map(async (s, i) => {
        const m = media.find((x) => sameMedia(x, s.mediaId));
        const st = m && (await stat(mediaPath(m)).catch(() => null));
        if (!m || !st || st.size > MAX) return null;
        const { mediaId: _m, note: _n, original: _o, made: _d, sid: _s, at, ...mix } = s;
        return { ...mix, id: ids[i]!, name: m.name, print: `${st.size}:${Math.round(st.mtimeMs)}`, bytes: st.size, path: mediaPath(m), ...(at ? { at } : {}) };
      }),
    )
  ).filter((x) => x !== null);
  const print = sourceOf(JSON.stringify([film.title, film.format, scenes.map((s) => [s.id, s.title, s.print]), sounds.map((s) => ({ ...s, path: "" })), film.timeline ?? null]));
  const known = (await readProjects())[source];
  if (!byHand && known?.print === print && (!known.failed || Date.now() - Date.parse(known.at) < AGAIN_MS)) return { id: known.id, sent: 0, took };
  const work = join(tmpdir(), `bitpull-project-${randomUUID()}`);
  await mkdir(work, { recursive: true });
  try {
    const refs = new Map<string, { ref?: string; bytes: number }>();
    const body = () => ({
      source, title: film.title.slice(0, 120) || "Video", seen, format: { width: film.format.width, height: film.format.height, fps: film.format.fps }, timeline: film.timeline ?? null,
      scenes: scenes.map(({ files: _f, ...s }) => ({ ...s, title: s.title ?? "", bytes: 1, ...refs.get(`scene:${s.id}`) })),
      sounds: sounds.map(({ path: _p, ...s }) => ({ ...s, ...refs.get(`sound:${s.id}`) })),
    });
    let r = await ctx.client.studioFilmPut(body());
    const sent = r.need.length;
    if (!r.changed && sent) {
      for (const need of r.need) {
        const scene = scenes.find((s) => `scene:${s.id}` === need);
        const file = scene ? join(work, `${scene.id}.mp4`) : sounds.find((s) => `sound:${s.id}` === need)!.path;
        if (scene) await sceneClip(scene.files, file, film.format.fps, { max: 1920, quality: "HIGH" });
        const bytes = await readFile(file);
        refs.set(need, { ref: await ctx.client.studioPutFile(bytes, TYPES[extname(file).toLowerCase()] ?? "application/octet-stream"), bytes: bytes.length });
      }
      r = await ctx.client.studioFilmPut(body());
    }
    // Changed in the browser at this very moment: taken at the next turn.
    if (r.changed || !r.id) return null;
    await saveProject(source, { folder, id: r.id, rev: r.rev, montage: montageOf(film), print, at: new Date().toISOString() });
    return { id: r.id, sent, took };
  } catch (err) {
    if (byHand) throw err;
    await saveProject(source, { folder, id: known?.id ?? "", rev: seen, montage: known?.montage ?? montageOf(film), print, at: new Date().toISOString(), failed: String((err as Error).message).slice(0, 200) });
    return null;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/** The montage of the browser into film.json; then the finished video is put together again. */
async function takeMontage(ctx: AgentContext, folder: string, source: string, there: { id: string; rev: number }, known: Known[string] | undefined): Promise<boolean> {
  const theirs: StudioFilm = await ctx.client.studioFilm(there.id);
  const film = await readFilm(folder);
  if (known && known.montage !== montageOf(film)) {
    await mkdir(join(folder, ".bitpull"), { recursive: true });
    await writeFile(join(folder, ".bitpull", `montage-${new Date().toISOString().replace(/[:.]/g, "-")}.json`), JSON.stringify({ timeline: film.timeline ?? null, sounds: film.sounds }, null, 2));
  }
  // Sounds chosen in the browser among Studio's results come into this computer's library.
  const brought = new Map<string, string>();
  for (const s of theirs.sounds) {
    const m = /^job:([0-9a-f-]{36})\/(\d+)$/.exec(s.id);
    if (m) brought.set(s.id, (await studioBring(ctx, { id: m[1]!, n: Number(m[2]) })).id);
  }
  await editFilm(folder, (f) => {
    const ids = soundIds(f.sounds);
    const shots = new Set(f.shots.map((x) => x.id));
    const timeline = theirs.timeline?.filter((c) => shots.has(c.shot));
    if (timeline?.length) f.timeline = timeline;
    else delete f.timeline;
    f.sounds = theirs.sounds.flatMap((s): FilmSound[] => {
      const had = f.sounds[ids.indexOf(s.id)];
      const mediaId = had?.mediaId ?? brought.get(s.id);
      if (!mediaId) return [];
      const { id: _i, name: _n, at, seconds, url: _u, ...mix } = s as typeof s & { url?: string };
      return [{ mediaId, sid: s.id, ...(had?.note ? { note: had.note } : {}), ...(had?.original ? { original: had.original } : {}), ...(had?.made ? { made: had.made } : {}), ...mix, ...(at && shots.has(at.shot) ? { at } : {}), ...(seconds ? { seconds } : {}) }];
    });
  });
  await syncSounds(folder);
  const now = await readFilm(folder);
  await saveProject(source, { folder, id: there.id, rev: there.rev, montage: montageOf(now), print: known?.print ?? "", at: new Date().toISOString() });
  if (now.video) await makeVideos(folder).catch(() => undefined);
  return true;
}

async function pullProjects(ctx: AgentContext, known: Known) {
  const { films } = await ctx.client.studioFilms();
  for (const [source, k] of Object.entries(known)) {
    const there = films.find((f) => f.source === source);
    if (!there || there.rev === k.rev || !existsSync(join(k.folder, "film.json"))) continue;
    const next = projectTurn.catch(() => undefined).then(() => takeMontage(ctx, k.folder, source, there, k));
    projectTurn = next;
    await next.catch(() => undefined);
  }
}

// ---- Studio's characters and boards, used here ------------------------------------------------------------------------

type Character = { id: string; name: string; note?: string; photos?: string[]; sheet?: string[]; voice?: string | null; usable?: unknown };
export async function studioPeople(ctx: AgentContext) {
  const [c, b] = await Promise.all([ctx.client.studioTool<{ characters: Character[] }>("studio_characters", {}), ctx.client.studioBoards()]);
  return {
    characters: c.characters.map((x) => ({ id: x.id, name: x.name, note: x.note ?? "", voice: x.voice ?? null, pictures: (x.sheet?.length ? x.sheet : x.photos ?? []).length, usable: x.usable !== false })),
    boards: b.boards,
  };
}
/** What is on a board: its pictures and videos, to bring here, and its written ideas. */
export async function studioBoardItems(ctx: AgentContext, id: string) {
  const b = await ctx.client.studioBoard(id);
  const nodes = b.data.nodes ?? [];
  return { id: b.id, name: b.name, items: nodes.flatMap((n, i) => (n.url && (n.kind === "image" || n.kind === "video") ? [{ n: i, kind: n.kind }] : [])), ideas: nodes.flatMap((n) => (n.type === "prompt" && n.prompt ? [n.prompt.slice(0, 500)] : [])) };
}
const pictureType = (b: Buffer) => (b[0] === 0x89 ? "png" : b[0] === 0xff ? "jpg" : b.subarray(8, 12).toString() === "WEBP" ? "webp" : null);
async function studioFile(ctx: AgentContext, url: string) {
  const data = /^data:[a-z]+\/[a-z0-9.+-]+;base64,(.+)$/s.exec(url);
  if (data) return Buffer.from(data[1]!, "base64");
  if (!/^https:\/\//.test(url)) throw new ToolError("This file is not available in Studio.");
  return ctx.client.studioDownload(url);
}
async function characterOf(ctx: AgentContext, id: string) {
  const c = (await ctx.client.studioTool<{ characters: Character[] }>("studio_characters", {})).characters.find((x) => x.id === id);
  if (!c) throw new ToolError("This character is not in Studio any more.");
  const pictures = [...(c.photos ?? []), ...(c.sheet ?? [])];
  if (!pictures.length || c.usable === false) throw new ToolError("This character has no pictures to use.");
  return { ...c, pictures };
}
/** A small picture for the page (its rules let it show only what comes from this app). */
export async function studioPicture(ctx: AgentContext, a: { character?: string; board?: string; n?: number }) {
  let url: string | undefined;
  if (a.character) url = (await characterOf(ctx, a.character)).pictures[0];
  else if (a.board) url = (await ctx.client.studioBoard(a.board)).data.nodes?.[a.n ?? 0]?.url;
  if (!url) throw new ToolError("media_not_found");
  const bytes = await studioFile(ctx, url);
  const type = pictureType(bytes);
  if (!type || bytes.length > 12 * 1024 * 1024) return { data: null };
  return { data: `data:image/${type === "jpg" ? "jpeg" : type};base64,${bytes.toString("base64")}` };
}

/** A character of Studio in a video: up to three of its pictures as character references, once. */
export async function studioCharacterTake(ctx: AgentContext, folder: string, id: string) {
  const c = await characterOf(ctx, id);
  const added: string[] = [];
  for (const [k, url] of c.pictures.slice(0, 3).entries()) {
    const mark = `character:${id}/${k}`;
    let m = (await listMedia()).find((x) => x.studio === mark);
    if (!m) {
      const bytes = await studioFile(ctx, url);
      const type = pictureType(bytes);
      if (!type) continue;
      m = await addMedia(ctx, { data: `data:image/${type === "jpg" ? "jpeg" : type};base64,${bytes.toString("base64")}`, fileName: `${c.name}.${type}`, name: `${c.name}${k ? ` ${k + 1}` : ""}`.slice(0, 80), studio: mark });
    }
    added.push(m.id);
  }
  if (!added.length) throw new ToolError("This character has no pictures to use.");
  await editFilm(folder, (f) => {
    for (const mediaId of added) if (!f.references.some((r) => r.mediaId === mediaId)) f.references.push({ mediaId, role: "character", note: [c.name, c.note].filter(Boolean).join(": ").slice(0, 300) });
  });
  return { name: c.name, voice: c.voice ?? null, references: added };
}
/** A picture or video of a board into this computer's library. */
export async function studioBoardBring(ctx: AgentContext, board: string, n: number): Promise<MediaItem> {
  const b = await ctx.client.studioBoard(board);
  const node = b.data.nodes?.[n];
  if (!node?.url || (node.kind !== "image" && node.kind !== "video")) throw new ToolError("media_not_found");
  const mark = `board:${sourceOf(node.url.split("?")[0]!)}`;
  const had = (await listMedia()).find((m) => m.studio === mark);
  if (had) return had;
  const bytes = await studioFile(ctx, node.url);
  const type = node.kind === "image" ? pictureType(bytes) ?? "png" : "mp4";
  return addMedia(ctx, { data: `data:${TYPES[`.${type}`]};base64,${bytes.toString("base64")}`, fileName: `${b.name}.${type}`, name: b.name.slice(0, 80), studio: mark });
}
