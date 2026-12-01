import { describe, expect, it } from "vitest";
import type { RentedStartup } from "../src/client.js";
import { startupLines, startupPrinter } from "../src/startbars.js";

const startup = (activeAt: number, extra: Partial<RentedStartup["phases"][number]> = {}): RentedStartup => ({
  machine: "starting",
  percent: 40,
  secondsLeft: 150,
  withVolume: false,
  phases: (["waiting", "machine", "image", "model", "loading", "joining"] as const).map((phase, i) => ({
    phase,
    state: i < activeAt ? "done" : i === activeAt ? "active" : "waiting",
    percent: i < activeAt ? 100 : i === activeAt ? 50 : 0,
    estimated: true,
    secondsLeft: i < activeAt ? 0 : 30,
    ...(i === activeAt ? extra : {}),
  })),
});

describe("bars of a rented GPU starting", () => {
  it("show the whole start and each of the six steps, with bytes for the model download", () => {
    const lines = startupLines(startup(3, { estimated: false, bytes: { completed: 3.3e9, total: 6.6e9 }, secondsLeft: 40 }));
    expect(lines).toHaveLength(7);
    expect(lines[0]).toContain("40%");
    expect(lines[0]).toContain("about 3 min left");
    expect(lines[1]).toMatch(/✓ Wait for a community computer\s+█{20} 100%/);
    expect(lines[4]).toContain("▸ Download the model");
    expect(lines[4]).toContain("3.3 GB / 6.6 GB · 40 s left");
    expect(lines[4]).toContain("██████████░░░░░░░░░░  50%");
    expect(lines[6]).toMatch(/^ {4}Join the BitPull network\s+░{20}\s+0%$/);
  });

  it("say when a step is an estimate", () => {
    expect(startupLines(startup(2))[3]).toContain("estimate");
  });

  it("outside a terminal, write a line only when the step changes", () => {
    const out: string[] = [];
    const stream = { isTTY: false, write: (s: string) => out.push(s) } as unknown as NodeJS.WriteStream;
    const p = startupPrinter(stream);
    p.update(startup(1));
    p.update(startup(1));
    p.update(startup(2));
    expect(out).toEqual(["RunPod assigns a GPU (40%, about 3 min left)\n", "Download the machine's software (40%, about 3 min left)\n"]);
  });
});
