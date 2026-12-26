import { readFilm, editFilm, addMedia, mediaById, type FilmFile } from "./films.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * The sound of a video, with BitPull Studio (1.73.0; owner, 2026-12-21: "with Blender the voices and the audio are not
 * perfect: Make it realistic must have separate and specific control when needed").
 *
 * Each voice of the film can be made again by Studio, alone: a system voice, one of BitPull's or the person's own
 * cloned voice, with the words and the emotion wanted. Music and sound effects made by Studio can be added at a chosen
 * second. The new file goes to the media library and takes the place of the old one in the film; the old one is kept
 * and can be put back. Both versions of the video use the new sound; when a scene is made realistic, the lips follow
 * the new voice. Every price is asked first: nothing is made above the most the person approved.
 */

export type AudioAsk =
  | { kind: "voice"; index: number; text: string; voice: string; language?: string; emotion?: string; speed?: number; model?: string }
  | { kind: "music" | "sound" | "ambience"; prompt: string; seconds: number; startSec: number; volume?: number; model?: string };

const SPEECH = "elevenlabs-v4";
const MUSIC = "elevenlabs-music";
const SOUND = "elevenlabs-sfx";

/** The film's sounds, in order, with what each is and whether it replaced another one. */
export async function audioList(folder: string) {
  const film = await readFilm(folder);
  return {
    shots: film.shots.map((s) => ({ id: s.id, title: s.title })),
    sounds: await Promise.all(film.sounds.map(async (s, index) => {
      const m = await mediaById(s.mediaId);
      return { index, role: s.role, startSec: s.startSec, volume: s.volume, name: m?.name ?? s.mediaId, at: s.at ?? null, fadeIn: s.fadeIn ?? 0, fadeOut: s.fadeOut ?? 0, loop: !!s.loop, duck: s.duck ?? null, seconds: s.seconds ?? null, words: m?.transcript ?? s.note ?? null, replaced: !!s.original };
    })),
  };
}

/** What Studio is asked: a voice reading the words, or music or a sound effect of the given length. */
function inputOf(film: FilmFile, a: AudioAsk): Record<string, unknown> {
  if (a.kind === "voice") {
    const s = film.sounds[a.index];
    if (!s || s.role !== "voice") throw new ToolError("audio_not_a_voice");
    if (!a.text.trim()) throw new ToolError("audio_needs_words");
    return { model: a.model ?? SPEECH, mode: "text", prompt: "", text: a.text.trim().slice(0, 5000), voice: a.voice, ...(a.language ? { language: a.language } : {}), ...(a.emotion ? { emotion: a.emotion } : {}), ...(a.speed ? { speed: a.speed } : {}) };
  }
  if (!a.prompt.trim()) throw new ToolError("audio_needs_words");
  return { model: a.model ?? (a.kind === "music" ? MUSIC : SOUND), mode: "text", prompt: a.prompt.trim().slice(0, 2000), seconds: Math.max(1, Math.min(a.kind === "music" ? 300 : 30, Math.round(a.seconds))) };
}

/** The price in credits, before anything is made. */
export async function audioQuote(ctx: AgentContext, folder: string, a: AudioAsk) {
  const q = await ctx.client.studioQuote(inputOf(await readFilm(folder), a));
  return { credits: q.credits, usable: q.usable };
}

/** Makes it with Studio (at most `maxCredits`), waits for it, and puts it in the film. */
export async function audioMake(ctx: AgentContext, folder: string, a: AudioAsk & { maxCredits: number }, o: { every?: number; waitMs?: number } = {}) {
  const film = await readFilm(folder);
  const input = inputOf(film, a);
  const q = await ctx.client.studioQuote(input);
  if (q.credits > a.maxCredits + 1e-9) throw new ToolError(`audio_price: ${q.credits}`);
  const job = await ctx.client.studioGenerate(input);
  const until = Date.now() + (o.waitMs ?? 15 * 60_000);
  let url: string | undefined;
  let cost = 0;
  for (;;) {
    const st = await ctx.client.studioJob(job.id).catch(() => null);
    if (st?.status === "done") {
      url = st.files.find((f) => f.kind === "audio")?.url ?? st.files[0]?.url;
      cost = st.cost ?? q.credits;
      break;
    }
    if (st?.status === "failed") throw new ToolError(`audio_failed: ${st.error ?? ""}`);
    if (Date.now() > until) throw new ToolError("audio_too_slow");
    await new Promise((r) => setTimeout(r, o.every ?? 3000));
  }
  if (!url) throw new ToolError("audio_failed: no file");
  const bytes = await ctx.client.studioDownload(url);
  const ext = (/\.(mp3|wav|m4a|ogg)(\?|$)/i.exec(url)?.[1] ?? "mp3").toLowerCase();
  const name = a.kind === "voice" ? `voice-${a.index + 1}` : a.kind;
  const media = await addMedia(ctx, { data: `data:audio/${ext === "mp3" ? "mpeg" : ext};base64,${bytes.toString("base64")}`, fileName: `${name}.${ext}`, note: a.kind === "voice" ? a.text.slice(0, 300) : a.prompt.slice(0, 300), ...(a.kind === "voice" ? { transcript: a.text.slice(0, 5000) } : {}) }, { chosenByPerson: true });
  await editFilm(folder, (f) => {
    if (a.kind === "voice") {
      const s = f.sounds[a.index];
      if (!s) return;
      // The first voice is kept, to be put back.
      if (!s.original) s.original = s.mediaId;
      s.mediaId = media.id;
    } else f.sounds.push({ mediaId: media.id, role: a.kind, startSec: Math.max(0, a.startSec), volume: a.volume ?? (a.kind === "music" ? 0.5 : a.kind === "ambience" ? 0.4 : 1), note: a.prompt.slice(0, 200), ...(a.kind === "ambience" ? { loop: true, fadeIn: 0.5, fadeOut: 1 } : {}) });
  });
  // Scenes already made realistic where this voice is heard: their lips followed the old one (made again on request).
  let redo: string[] = [];
  if (a.kind === "voice") {
    const { sceneWindows } = await import("./realistic.js");
    const after = await readFilm(folder);
    const at = after.sounds[a.index]!.startSec;
    const wins = await sceneWindows(folder, after);
    redo = after.shots.filter((x) => x.realistic && wins[x.id] && at < wins[x.id]!.start + wins[x.id]!.seconds && at + 1 > wins[x.id]!.start - 30).map((x) => x.id);
  }
  return { mediaId: media.id, credits: Math.round(cost * 100) / 100, redo };
}

/** The voice the film had before, back in its place (free). */
export async function audioUndo(folder: string, index: number) {
  let done = false;
  await editFilm(folder, (f) => {
    const s = f.sounds[index];
    if (s?.original) {
      s.mediaId = s.original;
      delete s.original;
      done = true;
    }
  });
  if (!done) throw new ToolError("audio_nothing_to_undo");
  return { ok: true };
}

/** A sound added with Studio, taken away (the file stays in the media library). */
export async function audioRemove(folder: string, index: number) {
  await editFilm(folder, (f) => {
    if (index < 0 || index >= f.sounds.length) throw new ToolError("audio_not_found");
    f.sounds.splice(index, 1);
  });
  return { ok: true };
}
