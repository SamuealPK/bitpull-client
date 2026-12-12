import { createHash } from "node:crypto";
import { deflateSync, inflateSync, crc32 } from "node:zlib";

/**
 * Invisible watermark for AI-made pictures and videos (2026-12-12, after the gap review: social networks often strip
 * metadata, so aimark.ts's IPTC mark alone gets lost on upload).
 *
 * How it works: the picture is divided into a GRID × GRID grid of cells, relative to its size; in each cell the
 * brightness moves by at most a few levels (out of 255) along a smooth wave, sin(2πu)·sin(πv), whose sign follows a
 * fixed pseudo-random pattern derived from a public key phrase. The wave is zero at every cell edge, so there are no
 * seams, and it is low in frequency, so it survives JPEG recompression and resizing (cells are relative to the size).
 * It does not survive heavy cropping, rotation or strong filters: it is a signal for platforms and checkers, not
 * protection against someone who wants to remove it.
 *
 * Reading it needs no secret: the brightness of each cell is projected on the same wave and correlated with the
 * pattern; a score (z) far above chance says "made with AI by BitPull". The mark carries nothing about who asked or what.
 */
export const GRID = 64;
const KEY = "bitpull-ai-watermark-v1";
/** z above this means the mark is there (chance gives about ±3 at most, with 4,096 cells). */
export const MARK_THRESHOLD = 6;

let patternCache: Int8Array | null = null;
/** The ±1 sign of each cell, from the key (same on every computer). */
export function pattern(): Int8Array {
  if (patternCache) return patternCache;
  const out = new Int8Array(GRID * GRID);
  let block = Buffer.alloc(0);
  for (let i = 0, n = 0; i < out.length; i++) {
    if (i % 256 === 0) block = createHash("sha256").update(`${KEY}:${n++}`).digest();
    const byte = block[(i % 256) >> 3]!;
    out[i] = (byte >> (i & 7)) & 1 ? 1 : -1;
  }
  return (patternCache = out);
}

/** The wave in a cell at relative position (u, v), both in [0, 1). */
const wave = (u: number, v: number) => Math.sin(2 * Math.PI * u) * Math.sin(Math.PI * v);

export type Raster = { width: number; height: number; data: Uint8Array /* RGBA */ };

/**
 * Adds the mark to an RGBA picture in place. `strength` is the largest change in brightness, in levels out of 255;
 * it is lowered in flat, very dark or very bright areas, where a change would show more.
 */
export function embed(img: Raster, strength = 4): void {
  const { width: w, height: h, data } = img;
  if (w < 64 || h < 64) return;
  const p = pattern();
  for (let y = 0; y < h; y++) {
    const cy = Math.min(GRID - 1, Math.floor((y * GRID) / h));
    const v = (y * GRID) / h - cy;
    for (let x = 0; x < w; x++) {
      const cx = Math.min(GRID - 1, Math.floor((x * GRID) / w));
      const u = (x * GRID) / w - cx;
      const i = (y * w + x) * 4;
      const lum = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      // Less near black and white, where there is no room and changes show.
      const room = Math.min(1, lum / 40, (255 - lum) / 40);
      const d = strength * Math.max(0.35, room) * p[cy * GRID + cx]! * wave(u, v);
      for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, Math.round(data[i + c]! + d)));
    }
  }
}

/**
 * The mark for a video of a given size as two grey pictures, what to add and what to take away (Blender's sequencer
 * adds one and subtracts the other on every frame: it has no signed pictures). Same pattern and wave as `embed`.
 */
export function videoDeltas(width: number, height: number, strength = 3): { add: Raster; sub: Raster } {
  const add = new Uint8Array(width * height * 4);
  const sub = new Uint8Array(width * height * 4);
  const p = pattern();
  for (let y = 0; y < height; y++) {
    const cy = Math.min(GRID - 1, Math.floor((y * GRID) / height));
    const v = (y * GRID) / height - cy;
    for (let x = 0; x < width; x++) {
      const cx = Math.min(GRID - 1, Math.floor((x * GRID) / width));
      const u = (x * GRID) / width - cx;
      const d = Math.round(strength * p[cy * GRID + cx]! * wave(u, v));
      const i = (y * width + x) * 4;
      add[i] = add[i + 1] = add[i + 2] = Math.max(0, d);
      sub[i] = sub[i + 1] = sub[i + 2] = Math.max(0, -d);
      add[i + 3] = sub[i + 3] = 255;
    }
  }
  return { add: { width, height, data: add }, sub: { width, height, data: sub } };
}

/**
 * How strongly a picture carries the mark: z (about 0 without it, well above MARK_THRESHOLD with it). The picture
 * may have been resized or recompressed; it is read at its own size.
 */
export function detect(img: Raster): number {
  const { width: w, height: h, data } = img;
  if (w < 32 || h < 32) return 0;
  const n = GRID * GRID;
  const proj = new Float64Array(n);
  const norm = new Float64Array(n);
  const mean = new Float64Array(n);
  const count = new Float64Array(n);
  // The mean of each cell first, so a cell's overall brightness does not count.
  for (let y = 0; y < h; y++) {
    const cy = Math.min(GRID - 1, Math.floor((y * GRID) / h));
    for (let x = 0; x < w; x++) {
      const cx = Math.min(GRID - 1, Math.floor((x * GRID) / w));
      const i = (y * w + x) * 4;
      mean[cy * GRID + cx]! += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      count[cy * GRID + cx]! += 1;
    }
  }
  for (let k = 0; k < n; k++) mean[k] = count[k] ? mean[k]! / count[k]! : 0;
  for (let y = 0; y < h; y++) {
    const cy = Math.min(GRID - 1, Math.floor((y * GRID) / h));
    const v = (y * GRID) / h - cy;
    for (let x = 0; x < w; x++) {
      const cx = Math.min(GRID - 1, Math.floor((x * GRID) / w));
      const u = (x * GRID) / w - cx;
      const k = cy * GRID + cx;
      const i = (y * w + x) * 4;
      const lum = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      const s = wave(u, v);
      proj[k]! += (lum - mean[k]!) * s;
      norm[k]! += s * s;
    }
  }
  // What the picture itself puts on the wave changes slowly from a cell to the next, the mark's sign does not:
  // each cell minus the mean of its neighbours keeps the mark and drops most of the picture.
  const c = new Float64Array(n);
  for (let k = 0; k < n; k++) c[k] = norm[k] ? proj[k]! / norm[k]! : 0;
  const p = pattern();
  let num = 0;
  let den = 0;
  for (let cy = 0; cy < GRID; cy++) {
    for (let cx = 0; cx < GRID; cx++) {
      const k = cy * GRID + cx;
      const near: number[] = [];
      if (cx > 0) near.push(k - 1);
      if (cx < GRID - 1) near.push(k + 1);
      if (cy > 0) near.push(k - GRID);
      if (cy < GRID - 1) near.push(k + GRID);
      const d = c[k]! - near.reduce((s, j) => s + c[j]!, 0) / near.length;
      const e = p[k]! - near.reduce((s, j) => s + p[j]!, 0) / near.length;
      num += e * d;
      den += d * d * (e * e);
    }
  }
  return den > 0 ? num / Math.sqrt(den) : 0;
}

// ---- PNG in and out (8-bit grey, grey+alpha, RGB and RGBA, not interlaced): enough for what models and Blender write ----

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An RGBA raster from a PNG, or null for a kind this reader does not handle (palette, 16-bit, interlaced). */
export function decodePng(buf: Buffer): Raster | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null;
  let off = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const kind = buf.toString("latin1", off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8]!;
      type = body[9]!;
      interlace = body[12]!;
    } else if (kind === "IDAT") idat.push(body);
    else if (kind === "IEND") break;
    off += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!channels || depth !== 8 || interlace !== 0 || !width || !height || width * height > 60_000_000) return null;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels]! : 0;
      const b = prev[x]!;
      const c = x >= channels ? prev[x - channels]! : 0;
      let val = line[x]!;
      if (f === 1) val += a;
      else if (f === 2) val += b;
      else if (f === 3) val += (a + b) >> 1;
      else if (f === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a);
        const pb = Math.abs(pp - b);
        const pc = Math.abs(pp - c);
        val += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = val & 255;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const s = x * channels;
      if (channels === 1 || channels === 2) {
        out[o] = out[o + 1] = out[o + 2] = cur[s]!;
        out[o + 3] = channels === 2 ? cur[s + 1]! : 255;
      } else {
        out[o] = cur[s]!;
        out[o + 1] = cur[s + 1]!;
        out[o + 2] = cur[s + 2]!;
        out[o + 3] = channels === 4 ? cur[s + 3]! : 255;
      }
    }
    prev = cur;
  }
  return { width, height, data: out };
}

const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body) >>> 0);
  return Buffer.concat([head, body, crc]);
};

/** A PNG from an RGBA raster (RGB when every pixel is opaque); `extra` chunks (already built) go after the header. */
export function encodePng(img: Raster, extra: Buffer[] = []): Buffer {
  const { width, height, data } = img;
  let opaque = true;
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) { opaque = false; break; }
  const channels = opaque ? 3 : 4;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 1; // "Sub": each byte minus the one to its left
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < channels; c++) {
        const v = data[(y * width + x) * 4 + c]!;
        const left = x > 0 ? data[(y * width + x - 1) * 4 + c]! : 0;
        raw[row + 1 + x * channels + c] = (v - left) & 255;
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6;
  return Buffer.concat([SIG, chunk("IHDR", ihdr), ...extra, chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** The metadata chunks of a PNG (text, XMP, colour profile…), to keep them when the picture is written again. */
export function pngExtraChunks(buf: Buffer): Buffer[] {
  const keep = new Set(["iTXt", "tEXt", "zTXt", "iCCP", "sRGB", "gAMA", "cHRM", "pHYs"]);
  const out: Buffer[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const kind = buf.toString("latin1", off + 4, off + 8);
    if (keep.has(kind)) out.push(buf.subarray(off, off + 12 + len));
    if (kind === "IEND") break;
    off += 12 + len;
  }
  return out;
}

/** A PNG with the invisible mark (and its metadata kept), or the same PNG when it cannot be read or is too small. */
export function watermarkPng(png: Buffer): Buffer {
  const img = decodePng(png);
  if (!img || img.width < 64 || img.height < 64) return png;
  if (detect(img) > MARK_THRESHOLD) return png;
  embed(img);
  return encodePng(img, pngExtraChunks(png));
}
