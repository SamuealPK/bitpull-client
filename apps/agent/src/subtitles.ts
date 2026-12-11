import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { markFile } from "./aimark.js";
import { mediaById, mediaPath, readFilm } from "./films.js";
import { ToolError } from "./tools.js";

const exec = promisify(execFile);

/**
 * Subtitles of a video (gap analysis, 2026-12-11). The voices BitPull made (Kokoro) already have their text, so
 * nothing is transcribed: each voice's text is cut into short lines (two lines of at most 42 characters, at the ends
 * of sentences and commas when possible), and the voice's length is shared among them in proportion to their
 * characters. Out: an .srt file next to the video and, with ffmpeg, a copy of the video with the subtitles drawn in.
 * Zero credits: everything runs on the person's computer.
 */
export function splitLines(text: string, max = 84): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur && (cur.length + 1 + w.length > max || /[.!?…]$/.test(cur))) {
      out.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  // Two lines on screen: break a long cue near its middle space.
  return out.map((c) => {
    if (c.length <= 42) return c;
    const mid = c.lastIndexOf(" ", Math.ceil(c.length / 2));
    return mid > 0 ? `${c.slice(0, mid)}\n${c.slice(mid + 1)}` : c;
  });
}

const stamp = (sec: number) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/** Cues for a text spoken from `start` for `duration` seconds. */
export function cues(text: string, start: number, duration: number): { from: number; to: number; text: string }[] {
  const lines = splitLines(text);
  const total = lines.reduce((n, l) => n + l.length, 0) || 1;
  let t = start;
  return lines.map((l) => {
    const d = (duration * l.length) / total;
    const c = { from: t, to: t + d, text: l };
    t += d;
    return c;
  });
}

export const srt = (list: { from: number; to: number; text: string }[]) => list.map((c, i) => `${i + 1}\n${stamp(c.from)} --> ${stamp(c.to)}\n${c.text}\n`).join("\n");

async function seconds(file: string): Promise<number> {
  const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { timeout: 30_000, windowsHide: true });
  const d = Number(String(stdout).trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error("no duration");
  return d;
}

export async function makeSubtitles(folder: string, o: { burn?: boolean } = {}) {
  const film = await readFilm(folder);
  const all: { from: number; to: number; text: string }[] = [];
  for (const s of film.sounds.filter((x) => x.role === "voice")) {
    const m = await mediaById(s.mediaId);
    if (!m?.transcript) continue;
    const d = await seconds(mediaPath(m)).catch(() => m.transcript!.length / 15);
    all.push(...cues(m.transcript, s.startSec, d));
  }
  if (!all.length) throw new ToolError("subtitles_no_voice");
  all.sort((a, b) => a.from - b.from);
  const base = film.video ? film.video.replace(/\.mp4$/i, "") : join("output", "subtitles");
  const srtFile = join(folder, `${base}.srt`);
  await writeFile(srtFile, srt(all));
  let burned: string | null = null;
  if (o.burn && film.video && existsSync(join(folder, film.video))) {
    const out = join(folder, `${base}-subtitled.mp4`);
    // The subtitles filter reads the .srt path: written relative to the folder so no quoting of odd characters is needed.
    await exec("ffmpeg", ["-y", "-v", "error", "-i", film.video, "-vf", `subtitles=${base}.srt:force_style='FontSize=20,Outline=2,MarginV=40'`, "-c:a", "copy", `${base}-subtitled.mp4`], { cwd: folder, timeout: 2 * 3600_000, windowsHide: true });
    await markFile(out);
    burned = out;
  }
  return { srt: srtFile, cues: all.length, ...(burned ? { video: burned } : {}) };
}
