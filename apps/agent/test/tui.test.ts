import { describe, expect, it } from "vitest";
import { fromCsiU } from "../src/tui.js";

describe("keys from terminals with the kitty keyboard protocol", () => {
  it("tells Shift+Enter from Enter", () => {
    expect(fromCsiU({ sequence: "\x1b[13;2u", code: "[13;2u" })).toMatchObject({ name: "return", shift: true, ctrl: false, meta: false });
    expect(fromCsiU({ sequence: "\x1b[13u", code: "[13u" })).toMatchObject({ name: "return", shift: false });
  });

  it("keeps Ctrl+C, Esc and Alt+letters working", () => {
    expect(fromCsiU({ sequence: "\x1b[99;5u" })).toMatchObject({ name: "c", ctrl: true, sequence: "\x03" });
    expect(fromCsiU({ sequence: "\x1b[27u" })).toMatchObject({ name: "escape" });
    expect(fromCsiU({ sequence: "\x1b[98;3u" })).toMatchObject({ name: "b", meta: true });
  });

  it("leaves ordinary keys as they are", () => {
    const k = { name: "return", sequence: "\r" };
    expect(fromCsiU(k)).toBe(k);
    expect(fromCsiU({ name: "a", sequence: "a" })).toEqual({ name: "a", sequence: "a" });
  });
});

describe("the conversation in full screen", () => {
  it("cuts long lines at the terminal's width and keeps their colour on the next row", async () => {
    const { wrapAnsi } = await import("../src/tui.js");
    expect(wrapAnsi("", 10)).toEqual([""]);
    expect(wrapAnsi("abcdefghij", 4)).toEqual(["abcd\x1b[0m", "efgh\x1b[0m", "ij"]);
    const rows = wrapAnsi("\x1b[31mredredred\x1b[0m", 3);
    expect(rows).toHaveLength(3);
    expect(rows[1]!.startsWith("\x1b[31m")).toBe(true);
    expect(wrapAnsi("\x1b[1mhi\x1b[0m ok", 10)).toEqual(["\x1b[1mhi\x1b[0m ok"]);
  });
});
