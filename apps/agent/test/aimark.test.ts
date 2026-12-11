import { describe, expect, it } from "vitest";
import { inflateSync } from "node:zlib";
import { AI_SOURCE_TYPE, markPng, pngMarked } from "../src/aimark.js";

// Marking AI-generated content (EU AI Act art. 50, gap analysis, 2026-12-11).
describe("AI content mark", () => {
  // A 1×1 PNG.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  it("adds the IPTC digital source type to a PNG once, keeping a valid file", () => {
    const m = markPng(png);
    expect(pngMarked(png)).toBe(false);
    expect(pngMarked(m)).toBe(true);
    expect(m.toString("latin1")).toContain(AI_SOURCE_TYPE);
    expect(markPng(m)).toBe(m);
    // Chunks stay well formed: walk them to IEND, and the image data is unchanged.
    let at = 8;
    const types: string[] = [];
    while (at < m.length) {
      const len = m.readUInt32BE(at);
      types.push(m.toString("latin1", at + 4, at + 8));
      at += 12 + len;
    }
    expect(types[0]).toBe("IHDR");
    expect(types).toContain("iTXt");
    expect(types.at(-1)).toBe("IEND");
    const idat = (b: Buffer) => { const i = b.indexOf("IDAT"); return inflateSync(b.subarray(i + 4, i + 4 + b.readUInt32BE(i - 4))); };
    expect(idat(m).equals(idat(png))).toBe(true);
  });
  it("leaves what is not a PNG untouched", () => {
    expect(markPng(Buffer.from("not a png"))).toEqual(Buffer.from("not a png"));
  });
});
