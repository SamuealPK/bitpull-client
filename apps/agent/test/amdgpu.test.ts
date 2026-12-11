import { describe, expect, it } from "vitest";
import { amdGpu, gpuDeviceArgs, rocmImage } from "../src/sandbox.js";

// AMD cards of Linux lenders for renders (gap analysis, 2026-12-11).
describe("AMD graphics cards", () => {
  it("are found on Linux through /dev/kfd and passed as devices with the ROCm image", () => {
    expect(amdGpu("linux", (p) => p === "/dev/kfd")).toBe(true);
    expect(amdGpu("linux", () => true)).toBe(false);
    expect(amdGpu("darwin", () => true)).toBe(false);
    expect(gpuDeviceArgs(false)).toEqual(["--gpus", "all"]);
    expect(gpuDeviceArgs(true).slice(0, 4)).toEqual(["--device", "/dev/kfd", "--device", "/dev/dri"]);
    expect(rocmImage("ghcr.io/samuealpk/bitpull-blender:5.3.1")).toBe("ghcr.io/samuealpk/bitpull-blender:5.3.1-rocm");
    expect(rocmImage("ghcr.io/samuealpk/bitpull-blender:5.3.1-rocm")).toBe("ghcr.io/samuealpk/bitpull-blender:5.3.1-rocm");
    expect(rocmImage("python:3.12")).toBe("python:3.12");
  });
});
