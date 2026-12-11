import { describe, expect, it } from "vitest";
import { chunks, joinAudio } from "../src/dubbing.js";

// Dubbing into the 12 languages (gap analysis, 2026-12-11).
const wav = (pcm: number[]) => {
  const data = Buffer.from(pcm);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(8000, 24); h.writeUInt32LE(8000, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34);
  h.write("data", 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
};

describe("dubbing", () => {
  it("cuts long texts at sentence ends and joins the pieces of audio", () => {
    const text = "One sentence here. ".repeat(100);
    const parts = chunks(text, 200);
    expect(parts.every((p) => p.length <= 200)).toBe(true);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(text.trim().replace(/\s+/g, " "));
    const joined = joinAudio([wav([1, 2, 3]), wav([4, 5])], "audio/wav");
    expect(joined.readUInt32LE(40)).toBe(5);
    expect([...joined.subarray(44)]).toEqual([1, 2, 3, 4, 5]);
    expect(joinAudio([Buffer.from("ab"), Buffer.from("cd")], "audio/mpeg").toString()).toBe("abcd");
  });
});
