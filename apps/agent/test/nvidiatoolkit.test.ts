import { describe, expect, it } from "vitest";
import { atLeast, MIN_NVIDIA_TOOLKIT, nvidiaToolkitVersion } from "../src/sandbox.js";

// CVE-2025-23266 (gap analysis, 2026-12-11): graphics-card jobs only with NVIDIA Container Toolkit 1.17.8 or later.
describe("NVIDIA Container Toolkit version", () => {
  it("compares versions", () => {
    expect(atLeast("1.17.8", MIN_NVIDIA_TOOLKIT)).toBe(true);
    expect(atLeast("1.18.0", MIN_NVIDIA_TOOLKIT)).toBe(true);
    expect(atLeast("2.0.0", MIN_NVIDIA_TOOLKIT)).toBe(true);
    expect(atLeast("1.17.7", MIN_NVIDIA_TOOLKIT)).toBe(false);
    expect(atLeast("1.9.12", MIN_NVIDIA_TOOLKIT)).toBe(false);
  });
  it.runIf(process.platform === "linux")("reads nvidia-ctk, then nvidia-container-cli", async () => {
    expect(await nvidiaToolkitVersion(async (cmd) => ({ stdout: cmd === "nvidia-ctk" ? "NVIDIA Container Toolkit CLI version 1.17.7\ncommit: abc" : "" }))).toBe("1.17.7");
    expect(await nvidiaToolkitVersion(async (cmd) => { if (cmd === "nvidia-ctk") throw new Error("not found"); return { stdout: "cli-version: 1.18.1\nlib-version: 1.18.1" }; })).toBe("1.18.1");
    expect(await nvidiaToolkitVersion(async () => { throw new Error("none"); })).toBeNull();
  });
  it.runIf(process.platform !== "linux")("is not looked for outside Linux", async () => {
    expect(await nvidiaToolkitVersion(async () => ({ stdout: "1.0.0" }))).toBeNull();
  });
});
