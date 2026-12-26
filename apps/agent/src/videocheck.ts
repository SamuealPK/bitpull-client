/**
 * Checking a finished video without ffmpeg or ffprobe (second video test, 2026-12-09: the AI wrote a Swift script to
 * look at the MP4): its length, picture size and tracks read from the MP4 file itself, and one picture with frames
 * from the whole video side by side (a contact sheet), so an AI looks at one image instead of many.
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { open, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { findBlender } from "./blenderlocal.js";

const exec = promisify(execFile);

export interface Mp4Facts {
  seconds: number | null;
  width: number | null;
  height: number | null;
  tracks: ("video" | "audio" | "other")[];
  bytes: number;
}

/** Reads the boxes of an MP4 (moov › mvhd, trak › tkhd and hdlr): no external program. */
export async function mp4Facts(path: string): Promise<Mp4Facts> {
  const fh = await open(path, "r");
  try {
    const size = (await fh.stat()).size;
    const read = async (at: number, n: number) => {
      const b = Buffer.alloc(n);
      await fh.read(b, 0, n, at);
      return b;
    };
    const facts: Mp4Facts = { seconds: null, width: null, height: null, tracks: [], bytes: size };
    // Walks boxes between `from` and `to`, calling `on` for each (type, start of its content, end).
    const walk = async (from: number, to: number, on: (type: string, start: number, end: number) => Promise<void>) => {
      for (let at = from; at + 8 <= to; ) {
        const h = await read(at, 16);
        let len = h.readUInt32BE(0);
        const type = h.toString("latin1", 4, 8);
        let start = at + 8;
        if (len === 1) {
          len = Number(h.readBigUInt64BE(8));
          start = at + 16;
        } else if (len === 0) len = to - at;
        if (len < 8) break;
        await on(type, start, Math.min(to, at + len));
        at += len;
      }
    };
    await walk(0, size, async (type, start, end) => {
      if (type !== "moov") return;
      await walk(start, end, async (t, s, e) => {
        if (t === "mvhd") {
          const b = await read(s, 32);
          const v = b[0];
          const scale = v === 1 ? b.readUInt32BE(20) : b.readUInt32BE(12);
          const dur = v === 1 ? Number(b.readBigUInt64BE(24)) : b.readUInt32BE(16);
          if (scale) facts.seconds = Math.round((dur / scale) * 100) / 100;
        }
        if (t !== "trak") return;
        let kind = "other" as Mp4Facts["tracks"][number];
        let w = 0;
        let hgt = 0;
        const inner = async (tt: string, ss: number, ee: number): Promise<void> => {
          if (tt === "tkhd") {
            const b = await read(ss, Math.min(100, ee - ss));
            const off = b[0] === 1 ? 88 : 76;
            if (b.length >= off + 8) {
              w = b.readUInt32BE(off) / 65536;
              hgt = b.readUInt32BE(off + 4) / 65536;
            }
          } else if (tt === "mdia" || tt === "minf") await walk(ss, ee, inner);
          else if (tt === "hdlr") {
            const handler = (await read(ss + 8, 4)).toString("latin1");
            kind = handler === "vide" ? "video" : handler === "soun" ? "audio" : "other";
          }
        };
        await walk(s, e, inner);
        facts.tracks.push(kind);
        if (kind === "video" && w && hgt) [facts.width, facts.height] = [Math.round(w), Math.round(hgt)];
      });
    });
    return facts;
  } finally {
    await fh.close();
  }
}

const SHEET = `
import bpy, json, sys
args = json.loads(sys.argv[sys.argv.index("--") + 1])
files, out, cols, cw = args["files"], args["out"], args["cols"], args["width"]
tiles = []
for f in files:
    img = bpy.data.images.load(f)
    w, h = img.size
    ch = max(1, round(cw * h / w))
    img.scale(cw, ch)
    tiles.append((img, ch))
ch = max(t[1] for t in tiles)
rows = (len(tiles) + cols - 1) // cols
W, H = cols * cw, rows * ch
sheet = bpy.data.images.new("sheet", W, H, alpha=False)
px = [0.08, 0.09, 0.12, 1.0] * (W * H)
for i, (img, th) in enumerate(tiles):
    c, r = i % cols, rows - 1 - i // cols
    src = list(img.pixels)
    for y in range(th):
        row = ((r * ch + y) * W + c * cw) * 4
        px[row:row + cw * 4] = src[y * cw * 4:(y + 1) * cw * 4]
sheet.pixels = px
sheet.filepath_raw = out
sheet.file_format = "PNG"
sheet.save()
`;

/**
 * One PNG with `count` frames spread over the rendered shots (in order), 3 per row, each 320 pixels wide: written to
 * `out`. Needs this computer's Blender. Returns null when there are no frames or no Blender.
 */
export async function contactSheet(frameDirs: string[], out: string, count = 9): Promise<string | null> {
  const all: string[] = [];
  for (const d of frameDirs) {
    const files = (await readdir(d).catch(() => [] as string[])).filter((f) => /^frame_\d+\.(png|jpe?g)$/i.test(f)).sort();
    all.push(...files.map((f) => join(d, f)));
  }
  if (!all.length) return null;
  const blender = await findBlender();
  if (!blender) return null;
  const n = Math.min(count, all.length);
  const picked = Array.from({ length: n }, (_, i) => all[Math.round((i * (all.length - 1)) / Math.max(1, n - 1))]!);
  const script = join(tmpdir(), `bitpull-sheet-${randomUUID()}.py`);
  await writeFile(script, SHEET);
  try {
    await exec(blender, ["-b", "--factory-startup", "-P", script, "--", JSON.stringify({ files: picked, out, cols: 3, width: 320 })], { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    return out;
  } catch {
    return null;
  } finally {
    await rm(script, { force: true });
  }
}

const LEVELS = `
import aud, json, sys
import numpy as np
a = json.loads(sys.argv[sys.argv.index("--") + 1])
s = aud.Sound(a["path"])
d = s.data()
r = int(s.specs[0])
db = lambda x: round(float(20 * np.log10(max(1e-6, np.sqrt((x ** 2).mean())))), 1) if len(x) else -120.0
print("BITPULL_LEVELS " + json.dumps({"parts": [db(d[int(f * r):max(int(f * r) + 1, int(t * r))]) for f, t in a["parts"]], "peak": round(float(np.abs(d).max()), 3) if len(d) else 0}))
`;
/** How loud a video or sound really is, in dB, in each stretch of seconds given (2026-12-25: a silent track looked like sound). */
export async function soundLevels(path: string, parts: [number, number][]): Promise<{ parts: number[]; peak: number } | null> {
  const blender = await findBlender();
  if (!blender) return null;
  const script = join(tmpdir(), `bitpull-levels-${randomUUID()}.py`);
  await writeFile(script, LEVELS);
  try {
    const { stdout } = await exec(blender, ["-b", "--factory-startup", "-P", script, "--", JSON.stringify({ path, parts })], { timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    const line = stdout.split("\n").find((l) => l.startsWith("BITPULL_LEVELS "));
    return line ? (JSON.parse(line.slice(15)) as { parts: number[]; peak: number }) : null;
  } catch {
    return null;
  } finally {
    await rm(script, { force: true });
  }
}
