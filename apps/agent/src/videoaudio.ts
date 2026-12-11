import { readFile } from "node:fs/promises";
import { addMedia, type MediaItem } from "./films.js";
import { ToolError, useOpenModel, type AgentContext } from "./tools.js";

/**
 * Sound for videos at no cost to BitPull (owner's request, 2026-12-09):
 * - sounds and music from Openverse (sounds of Freesound, music of Jamendo and others), only CC0 or CC BY: the
 *   person's own computer asks Openverse directly; CC BY ones carry their credit line in the media's note;
 * - a voice read from text by Kokoro, and music made by ACE-Step: free on the person's own computers that have the
 *   model, otherwise on the network in credits like any open model. They go into the media library.
 */

const OPENVERSE = "https://api.openverse.org/v1/audio/";
const UA = "BitPull (+https://bitpull.cloud)";
const MAX_SOUND_BYTES = 40 * 1024 * 1024;

export interface SoundItem {
  id: string;
  title: string;
  creator: string;
  license: string;
  duration: number | null;
  source: string;
  page: string;
  preview: string;
}

type OvItem = { id: string; title?: string; creator?: string; license?: string; license_version?: string; duration?: number | null; source?: string; foreign_landing_url?: string; url?: string; filetype?: string };

const view = (r: OvItem): SoundItem => ({
  id: r.id, title: (r.title ?? "").slice(0, 120), creator: (r.creator ?? "").slice(0, 80), license: `${(r.license ?? "").toUpperCase()}${r.license_version ? ` ${r.license_version}` : ""}`,
  duration: typeof r.duration === "number" ? Math.round(r.duration / 100) / 10 : null, source: r.source ?? "", page: r.foreign_landing_url ?? "", preview: r.url ?? "",
});

/** Sounds or music free to use in a video: CC0 or CC BY only. */
export async function searchSounds(o: { q: string; kind?: "sound" | "music"; page?: number }) {
  const q = o.q.trim().slice(0, 100);
  if (!q) throw new ToolError("sound_query_missing");
  const p = new URLSearchParams({ q, license: "cc0,by", page_size: "20", page: String(Math.max(1, Math.min(20, o.page ?? 1))), mature: "false" });
  if (o.kind) p.set("category", o.kind === "music" ? "music" : "sound_effect");
  const res = await fetch(`${OPENVERSE}?${p}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (res.status === 429) throw new ToolError("sounds_busy");
  if (!res.ok) throw new ToolError(`sounds_unreachable: HTTP ${res.status}`);
  const data = (await res.json()) as { results?: OvItem[] };
  return { sounds: (data.results ?? []).filter((r) => r.url && /^(cc0|by)$/.test(r.license ?? "")).map(view), note: "From Openverse: CC0 is free for any use; CC BY needs the credit line, which BitPull keeps in the sound's note (put it in the video's description)." };
}

/** A sound of Openverse into the media library, with its credit line. Its address comes from Openverse, never from the caller. */
export async function takeSound(ctx: AgentContext, id: string, name?: string): Promise<MediaItem> {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new ToolError("sound_not_found");
  const res = await fetch(`${OPENVERSE}${id}/`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new ToolError("sound_not_found");
  const r = (await res.json()) as OvItem;
  if (!r.url || !/^(cc0|by)$/.test(r.license ?? "")) throw new ToolError("sound_license");
  const file = await fetch(r.url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(10 * 60_000) });
  if (!file.ok) throw new ToolError(`sound_download_failed: HTTP ${file.status}`);
  const buf = Buffer.from(await file.arrayBuffer());
  if (buf.length > MAX_SOUND_BYTES) throw new ToolError("media_too_large");
  const ext = /^(mp3|wav|ogg|flac|m4a|aac)$/i.test(r.filetype ?? "") ? r.filetype!.toLowerCase() : "mp3";
  const it = view(r);
  const credit = r.license === "cc0" ? `${it.title} by ${it.creator} (${it.source}), CC0. ${it.page}` : `Credit (CC BY): "${it.title}" by ${it.creator}, ${it.license}, ${it.page}`;
  return addMedia(ctx, { name: name || it.title || "Sound", note: credit, data: `data:audio/${ext === "mp3" ? "mpeg" : ext};base64,${buf.toString("base64")}`, fileName: `${(it.title || "sound").replace(/[^\w -]+/g, "").slice(0, 50) || "sound"}.${ext}` });
}

/** A voice reading `text`, into the media library: Kokoro on the person's computers (free), else on the network in credits. */
export async function makeVoice(ctx: AgentContext, o: { text: string; voice?: string; name?: string; placement?: "mine" | "auto" }) {
  const text = o.text.trim().slice(0, 20_000);
  if (!text) throw new ToolError("voice_text_missing");
  const r = await useOpenModel(ctx, { task: "tts", text, voice: o.voice, placement: o.placement });
  const file = r.files?.[0];
  if (!file) throw new ToolError("voice_failed");
  const item = await addMedia(ctx, { name: o.name || text.slice(0, 40), note: `Voice made by ${r.model}: "${text.slice(0, 200)}"`, data: `data:audio/mpeg;base64,${(await readFile(file)).toString("base64")}`, fileName: "voice.mp3", transcript: text });
  return { media: item, model: r.model, cost: r.cost };
}

/** Music from a description (ACE-Step), into the media library: free on the person's computers that have it, else in credits. */
export async function makeMusic(ctx: AgentContext, o: { prompt: string; seconds?: number; lyrics?: string; name?: string; placement?: "mine" | "auto" }) {
  const prompt = o.prompt.trim().slice(0, 2000);
  if (!prompt) throw new ToolError("music_prompt_missing");
  const r = await useOpenModel(ctx, { task: "music", prompt, seconds: Math.max(5, Math.min(600, Math.round(o.seconds ?? 30))), lyrics: o.lyrics, placement: o.placement });
  const file = r.files?.[0];
  if (!file) throw new ToolError("music_failed");
  const item = await addMedia(ctx, { name: o.name || prompt.slice(0, 40), note: `Music made by ${r.model}: ${prompt.slice(0, 200)}`, data: `data:audio/wav;base64,${(await readFile(file)).toString("base64")}`, fileName: "music.wav" });
  return { media: item, model: r.model, cost: r.cost };
}
