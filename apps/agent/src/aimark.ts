import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { findBlender } from "./blenderlocal.js";
import { decodePng, detect, encodePng, MARK_THRESHOLD, videoDeltas } from "@bitpull/core";

/**
 * Marking of AI-generated content (EU AI Act, article 50; gap analysis, 2026-12-11). Images, videos (Blender videos
 * included: the AI writes the scene), voice and music that BitPull makes carry a machine-readable mark of their
 * origin: the IPTC "digital source type" trainedAlgorithmicMedia (the vocabulary the IPTC, C2PA and the big platforms
 * read) in XMP for PNG files, and the same words in the file's metadata for video and audio (through ffmpeg, without
 * re-encoding). The mark says "made with AI by BitPull", never who asked or what.
 *
 * From 2026-12-12 pictures and videos also carry an invisible watermark in the image itself (watermark.ts), because
 * social networks often strip metadata on upload: PNGs directly, videos through a pass in this computer's Blender.
 * `checkFile` reads both.
 */
export { AI_NOTE, AI_SOURCE_TYPE, markPng, pngMarked } from "@bitpull/core";
import { AI_NOTE, markPng } from "@bitpull/core";

const MEDIA = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv", ".wav", ".mp3", ".m4a", ".ogg", ".flac"]);

/**
 * Marks a generated file in place: PNG directly, video and audio through ffmpeg (stream copy, no quality change).
 * Without ffmpeg a video or audio file stays as it is. Never throws.
 */
export async function markFile(path: string, run = promisify(execFile)): Promise<boolean> {
  try {
    const ext = extname(path).toLowerCase();
    if (ext === ".png") {
      const buf = await readFile(path);
      const marked = markPng(buf);
      if (marked !== buf) await writeFile(path, marked);
      return true;
    }
    if (!MEDIA.has(ext)) return false;
    // Blender writes MP4: other kinds keep their name and only get the metadata.
    if (ext === ".mp4") await watermarkVideo(path).catch(() => false);
    const tmp = `${path}.marking${ext}`;
    await run("ffmpeg", ["-y", "-v", "error", "-i", path, "-map", "0", "-c", "copy", "-map_metadata", "0", "-metadata", `comment=${AI_NOTE}`, "-metadata", `description=${AI_NOTE}`, "-metadata", "encoded_by=BitPull", ...(ext === ".mp4" || ext === ".mov" || ext === ".m4v" || ext === ".m4a" ? ["-movflags", "use_metadata_tags"] : []), tmp], { timeout: 10 * 60_000, windowsHide: true });
    await rename(tmp, path);
    return true;
  } catch {
    await rm(`${path}.marking${extname(path).toLowerCase()}`, { force: true }).catch(() => undefined);
    return false;
  }
}

const VIDEO = new Set([".mp4", ".mov", ".m4v", ".webm", ".mkv"]);
/** A watermark score between this and MARK_THRESHOLD: probably marked (a heavily changed copy), not certain. */
const LIKELY = 4.5;

const run = promisify(execFile);
const tmpScript = async (code: string) => {
  const p = join(tmpdir(), `bitpull-mark-${randomUUID()}.py`);
  await writeFile(p, code);
  return p;
};

// Blender's sequencer adds the watermark to every frame (one picture added, one subtracted) and writes the video again
// with the same sound. Blender is what BitPull's videos are made with, on every system.
const WATERMARK_VIDEO = `
import bpy, json, sys
args = json.loads(sys.argv[sys.argv.index("--") + 1])
s = bpy.context.scene
s.sequence_editor_create()
seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
v = seq.new_movie("video", args["in"], 1, 1)
n = v.frame_final_duration
el = v.elements[0] if len(v.elements) else None
w = getattr(el, "orig_width", 0) or args["width"]
h = getattr(el, "orig_height", 0) or args["height"]
try:
    fps = v.fps
except AttributeError:
    fps = 24
try:
    a = seq.new_sound("sound", args["in"], 2, 1)
except Exception:
    a = None
for name, path, ch, mode in (("add", args["add"], 3, "ADD"), ("sub", args["sub"], 4, "SUBTRACT")):
    m = seq.new_image(name, path, ch, 1)
    m.frame_final_duration = n
    m.blend_type = mode
s.render.resolution_x, s.render.resolution_y = int(w), int(h)
# The pictures already have their look (AgX): once more on top of it made the finished video grey (2026-12-25).
s.view_settings.view_transform = "Standard"
s.render.resolution_percentage = 100
s.render.fps = max(1, int(round(fps)))
s.render.fps_base = s.render.fps / fps if fps else 1
s.frame_start, s.frame_end = 1, n
if hasattr(s.render.image_settings, "media_type"):
    s.render.image_settings.media_type = "VIDEO"
s.render.image_settings.file_format = "FFMPEG"
s.render.ffmpeg.format = "MPEG4"
s.render.ffmpeg.codec = "H264"
s.render.ffmpeg.constant_rate_factor = "HIGH"
s.render.ffmpeg.audio_codec = "AAC" if a else "NONE"
s.render.ffmpeg.audio_bitrate = 256
s.render.filepath = args["out"]
bpy.ops.render.render(animation=True)
print("SIZE", w, h)
`;

// A few frames of a video (or a picture of any kind Blender reads) as PNG files, to read the watermark.
const FRAMES = `
import bpy, json, os, sys
args = json.loads(sys.argv[sys.argv.index("--") + 1])
s = bpy.context.scene
s.view_settings.view_transform = "Standard"
if hasattr(s.render.image_settings, "media_type"):
    s.render.image_settings.media_type = "IMAGE"
s.render.image_settings.file_format = "PNG"
s.render.image_settings.color_mode = "RGB"
if args["video"]:
    s.sequence_editor_create()
    seq = s.sequence_editor.sequences if hasattr(s.sequence_editor, "sequences") else s.sequence_editor.strips
    v = seq.new_movie("video", args["in"], 1, 1)
    el = v.elements[0] if len(v.elements) else None
    s.render.resolution_x = getattr(el, "orig_width", 0) or 1280
    s.render.resolution_y = getattr(el, "orig_height", 0) or 720
    s.render.resolution_percentage = 100
    n = v.frame_final_duration
    for i, f in enumerate(sorted(set([max(1, n // 4), max(1, n // 2), max(1, (3 * n) // 4)]))):
        s.frame_set(f)
        s.render.filepath = os.path.join(args["dir"], "f%d.png" % i)
        bpy.ops.render.render(write_still=True)
else:
    img = bpy.data.images.load(args["in"])
    img.save_render(os.path.join(args["dir"], "f0.png"), scene=s)
`;

/** Adds the invisible watermark to a video with this computer's Blender. False when there is no Blender or it fails. */
export async function watermarkVideo(path: string): Promise<boolean> {
  const blender = await findBlender();
  if (!blender) return false;
  const dir = join(tmpdir(), `bitpull-mark-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const script = await tmpScript(WATERMARK_VIDEO);
  try {
    // The size of the video, from a first frame, so the pictures match it pixel for pixel.
    const probe = await tmpScript(FRAMES);
    await run(blender, ["-b", "--factory-startup", "-P", probe, "--", JSON.stringify({ in: path, dir, video: true })], { timeout: 10 * 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).finally(() => rm(probe, { force: true }));
    const first = decodePng(await readFile(join(dir, "f0.png")));
    if (!first) return false;
    const { add, sub } = videoDeltas(first.width, first.height);
    await writeFile(join(dir, "add.png"), encodePng(add));
    await writeFile(join(dir, "sub.png"), encodePng(sub));
    const out = join(dir, "marked.mp4");
    await run(blender, ["-b", "--factory-startup", "-P", script, "--", JSON.stringify({ in: path, out, add: join(dir, "add.png"), sub: join(dir, "sub.png"), width: first.width, height: first.height })], { timeout: 4 * 3600_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    // Blender may add the frame range to the name.
    const made = existsSync(out) ? out : (await readdir(dir)).filter((f) => f.startsWith("marked") && f.endsWith(".mp4")).map((f) => join(dir, f))[0];
    if (!made) return false;
    await rename(made, path).catch(async () => {
      await writeFile(path, await readFile(made));
    });
    return true;
  } finally {
    await rm(script, { force: true });
    await rm(dir, { recursive: true, force: true });
  }
}

export type MarkCheck = {
  /** IPTC/XMP or the metadata note is in the file. */
  metadata: boolean;
  /** The watermark's score (z), or null when the file could not be read (no Blender for this kind of file). */
  watermark: number | null;
  /** "ai": BitPull's mark is there; "likely": a weak watermark; "none": no mark found (which does not prove anything). */
  verdict: "ai" | "likely" | "none";
};

/**
 * Whether a picture or a video carries BitPull's AI mark: the metadata and the invisible watermark (PNG read here,
 * other pictures and videos through Blender). A file without the mark is not proof that no AI made it.
 */
export async function checkFile(path: string): Promise<MarkCheck> {
  const buf = await readFile(path);
  const metadata = buf.includes(Buffer.from("trainedAlgorithmicMedia", "latin1")) || buf.includes(Buffer.from("made with BitPull", "latin1"));
  let scores: number[] = [];
  const ext = extname(path).toLowerCase();
  if (ext === ".png") {
    const img = decodePng(buf);
    if (img) scores = [detect(img)];
  }
  if (!scores.length) {
    const blender = await findBlender();
    if (blender) {
      const dir = join(tmpdir(), `bitpull-check-${randomUUID()}`);
      await mkdir(dir, { recursive: true });
      const script = await tmpScript(FRAMES);
      try {
        await run(blender, ["-b", "--factory-startup", "-P", script, "--", JSON.stringify({ in: path, dir, video: VIDEO.has(ext) })], { timeout: 10 * 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
        for (const f of (await readdir(dir)).filter((x) => x.endsWith(".png"))) {
          const img = decodePng(await readFile(join(dir, f)));
          if (img) scores.push(detect(img));
        }
      } catch {
        scores = [];
      } finally {
        await rm(script, { force: true });
        await rm(dir, { recursive: true, force: true });
      }
    }
  }
  // Frames of one video look alike, so their scores are averaged (adding them would inflate a clean video's too).
  const watermark = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const verdict = metadata || (watermark ?? 0) > MARK_THRESHOLD ? "ai" : (watermark ?? 0) > LIKELY ? "likely" : "none";
  return { metadata, watermark: watermark === null ? null : Math.round(watermark * 10) / 10, verdict };
}
