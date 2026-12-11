import { describe, expect, it } from "vitest";
import { advisedLimits, calibrate, DEFAULT_QUIET, macThermHot, tooWarm } from "../src/quiet.js";

// Quiet lending (gap analysis, 2026-12-11).
describe("quiet lending", () => {
  it("measures the rest temperatures and advises limits", async () => {
    const reads = [{ cpuC: 48, gpuC: 41, macHot: null }, { cpuC: 45, gpuC: 39, macHot: null }];
    const c = await calibrate({ seconds: 10, read: async () => reads.shift() ?? { cpuC: 50, gpuC: 40, macHot: null }, wait: async () => {} });
    expect(c.rest).toEqual({ cpuC: 45, gpuC: 39 });
    expect(c.cpuMaxC).toBe(65);
    expect(c.gpuMaxC).toBe(64);
    expect(advisedLimits({ cpuC: 70, gpuC: 60 })).toEqual({ cpuMaxC: 80, gpuMaxC: 75 });
  });
  it("stops new jobs above the limits, only when on", () => {
    const q = { ...DEFAULT_QUIET, on: true, cpuMaxC: 65, gpuMaxC: 64 };
    expect(tooWarm({ cpuC: 60, gpuC: 50, macHot: null }, q)).toBeNull();
    expect(tooWarm({ cpuC: 66, gpuC: 50, macHot: null }, q)).toBe("too_warm");
    expect(tooWarm({ cpuC: null, gpuC: null, macHot: true }, q)).toBe("too_warm");
    expect(tooWarm({ cpuC: 99, gpuC: 99, macHot: true }, { ...q, on: false })).toBeNull();
    expect(macThermHot("CPU_Speed_Limit \t= 100")).toBe(false);
    expect(macThermHot("CPU_Speed_Limit \t= 80")).toBe(true);
  });
});
