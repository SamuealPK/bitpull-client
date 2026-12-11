import { describe, expect, it } from "vitest";
import { cues, splitLines, srt } from "../src/subtitles.js";

// Subtitles from the voices' text (gap analysis, 2026-12-11).
describe("subtitles", () => {
  it("cuts the text into short cues and shares the time by characters", () => {
    const lines = splitLines("Hello there. This is a much longer sentence that goes on and on until it needs two lines on the screen.");
    expect(lines[0]).toBe("Hello there.");
    expect(lines.slice(1).every((l) => l.split("\n").every((x) => x.length <= 60))).toBe(true);
    const c = cues("One. Two words.", 10, 3);
    expect(c[0]!.from).toBe(10);
    expect(c.at(-1)!.to).toBeCloseTo(13);
    expect(srt([{ from: 1.5, to: 3, text: "Hi" }])).toBe("1\n00:00:01,500 --> 00:00:03,000\nHi\n");
  });
});
