import { describe, expect, it } from "vitest";
import { sleepGuardCommand } from "../src/awake.js";
import { answerWaitMs } from "../src/tools.js";

describe("staying awake while running a job", () => {
  it("uses each system's own mechanism, released when the job ends", () => {
    expect(sleepGuardCommand("darwin")).toEqual(["caffeinate", ["-i"]]);
    const [cmd, args] = sleepGuardCommand("win32")!;
    expect(cmd).toBe("powershell.exe");
    const script = Buffer.from(args[args.indexOf("-EncodedCommand") + 1]!, "base64").toString("utf16le");
    expect(script).toContain("SetThreadExecutionState(0x80000001)");
    // Modern Standby laptops: a power request keeps the job's programs running with the screen off (2026-12-08).
    expect(script).toContain("PowerSetRequest(h, 3)");
    expect(sleepGuardCommand("linux")![1]).toContain("--what=sleep:idle");
    expect(sleepGuardCommand("freebsd")).toBeNull();
  });
});

describe("how long to wait for AI answers", () => {
  const ctx = (answerWaitMinutes?: number) => ({ config: { answerWaitMinutes } }) as never;
  it("follows the request, then the person's setting, then 10 minutes; at least 30 for images and music", () => {
    expect(answerWaitMs(ctx())).toBe(10 * 60_000);
    expect(answerWaitMs(ctx(25))).toBe(25 * 60_000);
    expect(answerWaitMs(ctx(25), 3)).toBe(3 * 60_000);
    expect(answerWaitMs(ctx(5), undefined, true)).toBe(30 * 60_000);
    expect(answerWaitMs(ctx(5), 2, true)).toBe(2 * 60_000);
    expect(answerWaitMs(ctx(), 500)).toBe(120 * 60_000);
  });
});
