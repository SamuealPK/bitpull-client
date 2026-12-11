import { execFile } from "node:child_process";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";

/**
 * Marking of AI-generated content (EU AI Act, article 50; gap analysis, 2026-12-11). Images, videos (Blender videos
 * included: the AI writes the scene), voice and music that BitPull makes carry a machine-readable mark of their
 * origin: the IPTC "digital source type" trainedAlgorithmicMedia (the vocabulary the IPTC, C2PA and the big platforms
 * read) in XMP for PNG files, and the same words in the file's metadata for video and audio (through ffmpeg, without
 * re-encoding). The mark says "made with AI by BitPull", never who asked or what.
 */
export const AI_SOURCE_TYPE = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
export const AI_NOTE = "AI-generated content (made with BitPull, https://bitpull.cloud). IPTC DigitalSourceType: trainedAlgorithmicMedia";

const XMP = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" Iptc4xmpExt:DigitalSourceType="${AI_SOURCE_TYPE}" xmp:CreatorTool="BitPull"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">${AI_NOTE}</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([head, body, crc]);
};

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Whether a PNG already carries BitPull's mark. */
export const pngMarked = (png: Buffer) => png.includes(Buffer.from("trainedAlgorithmicMedia", "latin1"));

/** A PNG with the AI mark added right after its header (XMP in iTXt, and a plain-text note). Other data unchanged. */
export function markPng(png: Buffer): Buffer {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIG) || pngMarked(png)) return png;
  const ihdrEnd = 8 + 8 + png.readUInt32BE(8) + 4;
  const itxt = chunk("iTXt", Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0", "latin1"), Buffer.from(XMP, "utf8")]));
  const text = chunk("tEXt", Buffer.from(`Comment\0${AI_NOTE}`, "latin1"));
  return Buffer.concat([png.subarray(0, ihdrEnd), itxt, text, png.subarray(ihdrEnd)]);
}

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
    const tmp = `${path}.marking${ext}`;
    await run("ffmpeg", ["-y", "-v", "error", "-i", path, "-map", "0", "-c", "copy", "-map_metadata", "0", "-metadata", `comment=${AI_NOTE}`, "-metadata", `description=${AI_NOTE}`, "-metadata", "encoded_by=BitPull", ...(ext === ".mp4" || ext === ".mov" || ext === ".m4v" || ext === ".m4a" ? ["-movflags", "use_metadata_tags"] : []), tmp], { timeout: 10 * 60_000, windowsHide: true });
    await rename(tmp, path);
    return true;
  } catch {
    await rm(`${path}.marking${extname(path).toLowerCase()}`, { force: true }).catch(() => undefined);
    return false;
  }
}
