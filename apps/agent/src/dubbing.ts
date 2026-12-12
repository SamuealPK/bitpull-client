import { existsSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { addMedia, mediaById, readFilm, saveFilm } from "./films.js";
import { ToolError, useOpenModel, type AgentContext } from "./tools.js";
import { openVoiceFor, openVoicesSupported, speakOpen } from "./openvoices.js";
import { NATURAL_VOICES } from "./voice.js";

/**
 * Dubbing a video into another of the 12 languages (gap analysis, 2026-12-11). Each voice of the video made by BitPull
 * already has its text: it is translated with an open model (free on the person's computers, or the network in
 * credits) and read again in the new language, by Kokoro where it speaks that language (English, Spanish, French,
 * Italian, Portuguese, Hindi, Chinese: free), by an open Piper voice on this computer for German, Russian, Arabic and
 * Bengali (free, from 2026-12-12: openvoices.ts), or by a natural voice of BitPull's paid models for Indonesian (and
 * when the open voices cannot run on this computer), in credits. The result is a copy of the video's folder, "<name>-<lang>", with
 * the new voices in place of the old ones: render it, or put it together, as any video. Blender characters move their
 * mouths with the new voice through bitpull_film's lipsync() (the scenes are built again in the copy).
 */
export const DUB_LANGUAGES = ["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "ru", "id", "de", "it"] as const;
export type DubLanguage = (typeof DUB_LANGUAGES)[number];
const NAMES: Record<DubLanguage, string> = { en: "English", zh: "Chinese", hi: "Hindi", es: "Spanish", ar: "Arabic", fr: "French", bn: "Bengali", pt: "Portuguese", ru: "Russian", id: "Indonesian", de: "German", it: "Italian" };

/** Splits a text at sentence ends into pieces of at most `max` characters (the paid voices read 1200 at a time). */
export function chunks(text: string, max = 1100): string[] {
  const out: string[] = [];
  let cur = "";
  for (const s of text.match(/[^.!?。！？]+[.!?。！？]*\s*/g) ?? [text]) {
    if (cur && cur.length + s.length > max) {
      out.push(cur.trim());
      cur = "";
    }
    if (s.length > max) for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max).trim());
    else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

/** WAV pieces into one WAV (same format), or MP3 pieces one after the other (MP3 frames can follow each other). */
export function joinAudio(parts: Buffer[], mime: string): Buffer {
  if (!/wav/.test(mime) || parts.length < 2) return Buffer.concat(parts);
  const data = (b: Buffer) => {
    let p = 12;
    while (p + 8 <= b.length) {
      const id = b.toString("ascii", p, p + 4);
      const size = b.readUInt32LE(p + 4);
      if (id === "data") return b.subarray(p + 8, p + 8 + size);
      p += 8 + size + (size % 2);
    }
    return Buffer.alloc(0);
  };
  const first = parts[0]!;
  const header = Buffer.from(first.subarray(0, first.indexOf("data") + 8));
  const pcm = Buffer.concat(parts.map(data));
  header.writeUInt32LE(header.length - 8 + pcm.length, 4);
  header.writeUInt32LE(pcm.length, header.length - 4);
  return Buffer.concat([header, pcm]);
}

export async function dubFilm(ctx: AgentContext, folder: string, o: { language: DubLanguage; voice?: string; placement?: "mine" | "auto" }) {
  if (!DUB_LANGUAGES.includes(o.language)) throw new ToolError("dub_language_unknown");
  const film = await readFilm(folder);
  const voices = film.sounds.filter((s) => s.role === "voice");
  if (!voices.length) throw new ToolError("subtitles_no_voice");
  const kokoro = NATURAL_VOICES[o.language];
  // Open voices (free, on this computer) for German, Russian, Arabic and Bengali; a paid voice is chosen only by name.
  const open = !kokoro && openVoicesSupported() && !(o.voice && !o.voice.startsWith("piper:")) ? openVoiceFor(o.language) : [];
  const paidVoices = kokoro || open.length ? [] : ((await ctx.client.aiVoices().catch(() => ({ voices: [] }))).voices ?? []);
  if (!kokoro && !open.length && !paidVoices.length) throw new ToolError("dub_no_voice");
  const target = join(dirname(folder), `${basename(folder)}-${o.language}`);
  if (existsSync(target)) throw new ToolError("dub_folder_exists");
  await mkdir(target, { recursive: true });
  // The video's code, scenes and plan; renders and the finished video stay out (they are made again).
  await cp(folder, target, { recursive: true, filter: (src) => !/[\\/](output|[^\\/]+-render)([\\/]|$)/.test(src.slice(folder.length)) });
  const copy = await readFilm(target);
  copy.title = `${film.title} (${NAMES[o.language]})`.slice(0, 80);
  delete copy.video;
  const skipped: string[] = [];
  let cost = 0;
  for (const s of copy.sounds) {
    if (s.role !== "voice") continue;
    const m = await mediaById(s.mediaId);
    if (!m?.transcript) {
      skipped.push(m?.name ?? s.mediaId);
      continue;
    }
    const tr = await useOpenModel(ctx, { task: "translate", text: m.transcript, targetLanguage: NAMES[o.language], placement: o.placement });
    const text = String((tr as { result?: { text?: string }; text?: string }).result?.text ?? (tr as { text?: string }).text ?? (tr as { content?: string }).content ?? "").trim();
    if (!text) throw new ToolError("dub_translation_failed");
    cost += Number((tr as { cost?: number }).cost ?? 0);
    let item;
    if (kokoro) {
      const voice = o.voice && kokoro.some((v) => v.id === o.voice) ? o.voice : kokoro[0]!.id;
      const { makeVoice } = await import("./videoaudio.js");
      const r = await makeVoice(ctx, { text, voice, name: `${m.name} (${o.language})`.slice(0, 80), placement: o.placement });
      item = r.media;
      cost += Number(r.cost ?? 0);
    } else if (open.length) {
      const voice = open.find((v) => v.id === o.voice) ?? open[0]!;
      const parts: Buffer[] = [];
      for (const piece of chunks(text, 500)) parts.push(await speakOpen(voice.id, piece));
      item = await addMedia(ctx, { name: `${m.name} (${o.language})`.slice(0, 80), note: `Dubbed voice (${NAMES[o.language]}), open voice ${voice.name} (${voice.licence})`, data: `data:audio/wav;base64,${joinAudio(parts, "audio/wav").toString("base64")}`, fileName: "voice.wav", transcript: text });
    } else {
      const voice = o.voice && paidVoices.some((v) => v.id === o.voice) ? o.voice : paidVoices[0]!.id;
      const parts: Buffer[] = [];
      let mime = "audio/mpeg";
      for (const piece of chunks(text)) {
        const r = await ctx.client.aiSpeech({ voice, text: piece });
        parts.push(Buffer.from(r.audio, "base64"));
        mime = r.mime;
        cost += Number(r.cost ?? 0);
      }
      const wav = /wav/.test(mime);
      item = await addMedia(ctx, { name: `${m.name} (${o.language})`.slice(0, 80), note: `Dubbed voice (${NAMES[o.language]})`, data: `data:${wav ? "audio/wav" : "audio/mpeg"};base64,${joinAudio(parts, mime).toString("base64")}`, fileName: wav ? "voice.wav" : "voice.mp3", transcript: text });
    }
    s.mediaId = item.id;
  }
  copy.brief = `${copy.brief}\n\nDUBBED into ${NAMES[o.language]}: the voices were replaced. Characters that speak move their mouths with their voice (bitpull_film lipsync()); on-screen text in ${NAMES[o.language]}.`;
  await saveFilm(target, copy);
  return { folder: target, language: o.language, voices: voices.length - skipped.length, skipped, cost: Math.round(cost * 1000) / 1000 };
}
