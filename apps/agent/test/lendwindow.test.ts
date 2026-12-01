import { describe, expect, it } from "vitest";
import { checkWindow, endWindow, startWindow } from "../src/lendwindow.js";

const cfg = () => ({ lending: { enabled: false, paused: true, idleMinutes: 10, hours: [22, 8] as [number, number], window: null } }) as never;

describe("lending for a while", () => {
  it("lends at any hour for the time asked, then the rules from before come back by themselves", async () => {
    const c: any = cfg();
    const now = new Date("2026-11-28T10:00:00Z");
    const w = startWindow(c, { hours: 24 }, now);
    expect(w.until).toBe("2026-11-29T10:00:00.000Z");
    expect(c.lending).toMatchObject({ enabled: true, paused: false, idleMinutes: 0, hours: null });
    let saved = 0;
    expect(await checkWindow(c, async () => void saved++, new Date("2026-11-29T09:59:00Z"), async () => false)).toBe("active");
    expect(await checkWindow(c, async () => void saved++, new Date("2026-11-29T10:00:00Z"), async () => false)).toBe("ended");
    expect(saved).toBe(1);
    expect(c.lending).toMatchObject({ enabled: false, paused: true, idleMinutes: 10, hours: [22, 8], window: null });
  });

  it("a second window keeps the rules from before the first; stopping restores them", () => {
    const c: any = cfg();
    startWindow(c, { hours: 2 });
    startWindow(c, { hours: 5 });
    expect(endWindow(c)).toBe(true);
    expect(c.lending).toMatchObject({ enabled: false, idleMinutes: 10 });
    expect(endWindow(c)).toBe(false);
  });

  it("refuses a time in the past or longer than a week", () => {
    expect(() => startWindow(cfg(), { until: "2000-01-01T00:00:00Z" })).toThrow("window_end_in_past");
    expect(() => startWindow(cfg(), { hours: 200 })).toThrow("window_too_long");
  });
});
