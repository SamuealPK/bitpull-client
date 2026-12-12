import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFile, markPng, pngMarked } from "../src/aimark.js";
import { decodePng, detect, embed, encodePng, MARK_THRESHOLD, videoDeltas, watermarkPng, type Raster } from "@bitpull/core";

// The invisible watermark of AI-made pictures and videos (2026-12-12).
/** A picture with gradients and noise, like a photo rather than a flat test card. */
function picture(w: number, h: number, seed = 1): Raster {
  const data = new Uint8Array(w * h * 4);
  let r = seed;
  const rnd = () => ((r = (r * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const base = 60 + 120 * (x / w) + 40 * Math.sin(y / 23) + 20 * Math.sin((x + y) / 7);
      data[i] = Math.max(0, Math.min(255, base + rnd() * 20));
      data[i + 1] = Math.max(0, Math.min(255, base * 0.8 + rnd() * 20));
      data[i + 2] = Math.max(0, Math.min(255, 255 - base + rnd() * 20));
      data[i + 3] = 255;
    }
  return { width: w, height: h, data };
}

/** Halves a picture (box filter), as a site or a social network does when it makes it smaller. */
function half(img: Raster): Raster {
  const w = img.width >> 1;
  const h = img.height >> 1;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      for (let c = 0; c < 4; c++) {
        const at = (yy: number, xx: number) => img.data[(yy * img.width + xx) * 4 + c]!;
        data[(y * w + x) * 4 + c] = Math.round((at(2 * y, 2 * x) + at(2 * y + 1, 2 * x) + at(2 * y, 2 * x + 1) + at(2 * y + 1, 2 * x + 1)) / 4);
      }
  return { width: w, height: h, data };
}

describe("invisible watermark", () => {
  it("is found in a marked picture, also halved, and not in a clean one; the change is a few levels at most", () => {
    const clean = picture(640, 480);
    const marked: Raster = { ...clean, data: clean.data.slice() };
    embed(marked);
    expect(Math.abs(detect(clean))).toBeLessThan(MARK_THRESHOLD / 2);
    expect(detect(marked)).toBeGreaterThan(MARK_THRESHOLD);
    expect(detect(half(marked))).toBeGreaterThan(MARK_THRESHOLD);
    let most = 0;
    for (let i = 0; i < clean.data.length; i++) most = Math.max(most, Math.abs(clean.data[i]! - marked.data[i]!));
    expect(most).toBeLessThanOrEqual(4);
  });

  it("reads and writes PNG, keeps the metadata, and markPng adds both marks once", () => {
    const png = encodePng(picture(320, 240, 7));
    const back = decodePng(png)!;
    expect(back.width).toBe(320);
    expect(Buffer.from(back.data)).toEqual(Buffer.from(picture(320, 240, 7).data));
    const once = markPng(png);
    expect(pngMarked(once)).toBe(true);
    expect(detect(decodePng(once)!)).toBeGreaterThan(MARK_THRESHOLD);
    expect(markPng(once)).toBe(once);
    // Already watermarked: left as it is.
    const wm = watermarkPng(png);
    expect(watermarkPng(wm)).toBe(wm);
    // Too small to carry it: unchanged.
    const tiny = encodePng(picture(40, 40));
    expect(watermarkPng(tiny)).toBe(tiny);
  });

  it("gives videos the same pattern as two pictures, added and subtracted", () => {
    const { add, sub } = videoDeltas(256, 144);
    const frame = picture(256, 144, 3);
    const out: Raster = { ...frame, data: frame.data.slice() };
    for (let i = 0; i < out.data.length; i++) if (i % 4 !== 3) out.data[i] = Math.max(0, Math.min(255, out.data[i]! + add.data[i]! - sub.data[i]!));
    expect(detect(out)).toBeGreaterThan(MARK_THRESHOLD);
    expect(Math.abs(detect(frame))).toBeLessThan(MARK_THRESHOLD / 2);
  });

  it("checkFile tells a marked PNG from a clean one (no Blender needed for PNG)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-wm-"));
    try {
      await writeFile(join(dir, "a.png"), markPng(encodePng(picture(400, 300, 5))));
      await writeFile(join(dir, "b.png"), encodePng(picture(400, 300, 5)));
      expect(await checkFile(join(dir, "a.png"))).toMatchObject({ metadata: true, verdict: "ai" });
      const b = await checkFile(join(dir, "b.png"));
      expect(b.verdict).toBe("none");
      expect(b.watermark).not.toBeNull();
      expect((await readFile(join(dir, "a.png"))).length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
