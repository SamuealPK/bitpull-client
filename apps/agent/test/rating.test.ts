import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { partName, ratingBody } from "../src/rating.js";

const en = JSON.parse(readFileSync(join(__dirname, "../ui/i18n/en.json"), "utf8")) as Record<string, string>;

/** "How are you finding BitPull?" (2026-12-18). */
describe("rating BitPull from the desktop app", () => {
  it("sends the parts' English names and minutes, never anything else", () => {
    expect(partName("view.chat", en)).toBe("Chat");
    expect(partName("panel:cu.title", en)).toBe("Control panel › Volo: use my computer");
    expect(partName("ide:phone.agent", en)).toBe("Projects › Assistant");
    expect(partName("panel", en)).toBe("Control panel");
    expect(partName("/etc/passwd", en)).toBeNull();
    expect(partName("ide:<script>", en)).toBeNull();
    const body = ratingBody({ score: 4, comment: "  ok  ", feature: "view.chat", usage: { "view.chat": 7200, "panel:cu.title": 600, "ide:phone.agent": 20, "my secret file.txt": 9999 } }, en, { version: "1.70.0", platform: "darwin", language: "it" });
    expect(body).toEqual({ score: 4, comment: "ok", feature: "Chat", usage: { Chat: 120, "Control panel › Volo: use my computer": 10 }, minutes: 130, version: "1.70.0", os: "macos", language: "it" });
    expect(ratingBody({ score: 5, feature: "x", usage: {} }, en, { version: "1", platform: "win32", language: "en" })).toMatchObject({ feature: "Control panel", os: "windows", minutes: 0 });
  });

  it("asks at most once a day, after 3 hours of active use, and never after Don't ask again", () => {
    const win = { addEventListener() {}, localStorage: null } as Record<string, unknown>;
    runInNewContext(readFileSync(join(__dirname, "../ui/rating.js"), "utf8"), { window: win, addEventListener() {}, document: {}, localStorage: { getItem: () => null, setItem() {} }, setInterval() {} });
    const { tick, NEED, DAY } = win.BitPullRating as { tick: (s: object, o: object) => { s: any; ask: boolean }; NEED: number; DAY: number };
    const now = 10 * DAY;
    let s: any = { active: 0, usage: {}, asked: 0, never: false };
    const step = (o: object) => { const r = tick(s, { active: true, seconds: 15, feature: "view.chat", now, lastInput: now - 10_000, canAsk: true, ...o }); s = r.s; return r.ask; };
    // Not in front, or no input for 2 minutes: not counted.
    expect(step({ active: false })).toBe(false);
    expect(s.active).toBe(0);
    let asked = false;
    for (let i = 0; i < NEED / 15 && !asked; i++) asked = step({});
    expect(asked).toBe(true);
    expect(s.active).toBe(NEED);
    expect(s.usage["view.chat"]).toBe(NEED);
    // Asked less than a day ago: not again.
    s = { ...s, asked: now - DAY + 60_000 };
    expect(step({})).toBe(false);
    // Typing right now: wait for a pause.
    s = { ...s, asked: 0 };
    expect(step({ lastInput: now - 1000 })).toBe(false);
    expect(step({})).toBe(true);
    // Don't ask again.
    s = { ...s, never: true };
    expect(step({})).toBe(false);
  });

  it("is translated, and every button says what it does", () => {
    for (const k of ["rate.q", "rate.star", "rate.note", "rate.never", "rate.later", "rate.send", "rate.tip.star", "rate.tip.never", "rate.tip.later", "rate.tip.send"]) expect(en[k], k).toBeTruthy();
    const js = readFileSync(join(__dirname, "../ui/rating.js"), "utf8");
    expect((js.match(/<button /g) ?? []).length).toBe((js.match(/<button [^>]*data-tip=/g) ?? []).length);
  });
});
