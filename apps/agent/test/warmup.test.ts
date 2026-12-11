import { describe, expect, it } from "vitest";
import { inWarmup, magicPacket, scheduleWake, wakeTime } from "../src/warmup.js";

// Morning warm-up of group models (gap analysis, 2026-12-11).
describe("morning warm-up", () => {
  const ready = { at: "08:30", days: [1, 2, 3, 4, 5], tz: "Europe/Rome" };
  it("is in the window from 30 minutes before, on the chosen days, in the group's time zone", () => {
    // Thursday 2026-12-10, 08:10 in Rome = 07:10 UTC.
    expect(inWarmup(ready, new Date("2026-12-10T07:10:00Z"))).toBe(true);
    expect(inWarmup(ready, new Date("2026-12-10T06:50:00Z"))).toBe(false);
    expect(inWarmup(ready, new Date("2026-12-10T07:40:00Z"))).toBe(false);
    // Saturday: not chosen.
    expect(inWarmup(ready, new Date("2026-12-12T07:10:00Z"))).toBe(false);
    // Ready at 00:10 on Monday: the window starts on Sunday at 23:40.
    expect(inWarmup({ at: "00:10", days: [1], tz: "UTC" }, new Date("2026-12-13T23:45:00Z"))).toBe(true);
  });
  it("builds the magic packet and the wake time", () => {
    const p = magicPacket("aa:bb:cc:dd:ee:ff");
    expect(p.length).toBe(102);
    expect(p.subarray(0, 6).toString("hex")).toBe("ffffffffffff");
    expect(p.subarray(6, 12).toString("hex")).toBe("aabbccddeeff");
    expect(wakeTime(ready)).toBe("08:00");
    expect(wakeTime({ ...ready, at: "00:10" })).toBe("23:40");
  });
  it.runIf(process.platform === "darwin")("gives macOS the one command to wake by itself", async () => {
    expect(await scheduleWake(ready, null)).toBe("sudo pmset repeat wakeorpoweron MTWRF 08:00:00");
    expect(await scheduleWake(null, null)).toBeNull();
  });
});
