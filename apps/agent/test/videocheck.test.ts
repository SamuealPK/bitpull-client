import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mp4Facts } from "../src/videocheck.js";

// A finished video checked without ffmpeg (second video test, 2026-12-09).
const box = (type: string, ...body: Buffer[]) => {
  const content = Buffer.concat(body);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + content.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, content]);
};
const mvhd = (scale: number, duration: number) => {
  const b = Buffer.alloc(100);
  b.writeUInt32BE(scale, 12);
  b.writeUInt32BE(duration, 16);
  return box("mvhd", b);
};
const tkhd = (w: number, h: number) => {
  const b = Buffer.alloc(84);
  b.writeUInt32BE(w * 65536, 76);
  b.writeUInt32BE(h * 65536, 80);
  return box("tkhd", b);
};
const hdlr = (kind: string) => {
  const b = Buffer.alloc(24);
  b.write(kind, 8, "latin1");
  return box("hdlr", b);
};

describe("video check", () => {
  it("reads length, picture size and tracks from the MP4 itself", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "bp-mp4-")), "v.mp4");
    const mp4 = Buffer.concat([
      box("ftyp", Buffer.from("isom0000")),
      box("moov", mvhd(1000, 16020), box("trak", tkhd(854, 480), box("mdia", hdlr("vide"))), box("trak", tkhd(0, 0), box("mdia", hdlr("soun")))),
      box("mdat", Buffer.alloc(64)),
    ]);
    await writeFile(file, mp4);
    expect(await mp4Facts(file)).toEqual({ seconds: 16.02, width: 854, height: 480, tracks: ["video", "audio"], bytes: mp4.length });
  });
});
