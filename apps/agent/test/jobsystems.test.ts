import { describe, expect, it } from "vitest";
import { DEFAULT_LENDING } from "../src/config.js";
import { dockerMemoryMb, nativePlatform, sandboxArgs, sandboxPlatforms, safeEntrypoint } from "../src/sandbox.js";
import { containerJobFrom, nativeRenderRange, ownRenderCpus } from "../src/worker.js";

// 2026-12-08, the owner's first Blender video: images made only for amd64 on Macs, an s6 image that needed root in its
// entrypoint, Docker with 2 GB on a Windows PC, renders that only the Mac's own Blender could do.
describe("which system, which entrypoint, how much memory", () => {
  const docker = { runtime: "docker" as const, isolation: "container" as const, cli: "docker" };
  const base = { image: "blendergrid/blender:5.3.0", command: ["-b", "x.blend"], cpus: 2, memoryMb: 2048, gpu: "none" };

  it("runs an image of another system with --platform, and can replace its entrypoint", () => {
    const args = sandboxArgs(docker, "n", "/w", { ...base, platform: "linux/amd64", entrypoint: "/usr/local/blender/blender" });
    const at = args.indexOf("--");
    expect(args.slice(0, at)).toContain("--platform");
    expect(args.slice(0, at)).toContain("--entrypoint=/usr/local/blender/blender");
    expect(() => sandboxArgs(docker, "n", "/w", { ...base, entrypoint: "--privileged" })).toThrow(/entrypoint/);
    expect(safeEntrypoint("")).toBe(true);
    expect(safeEntrypoint("-v")).toBe(false);
  });

  it("asks for the image's system only when it is not this computer's own", () => {
    const job = (platforms: string[]) => containerJobFrom({ spec: { cpus: 1, memoryMb: 512, platforms }, timeoutSec: 60 }, { image: "busybox:1.36", command: ["true"] }, DEFAULT_LENDING);
    const other = nativePlatform() === "linux/amd64" ? "linux/arm64" : "linux/amd64";
    expect(job([other]).platform).toBe(other);
    expect(job([nativePlatform(), other]).platform).toBeUndefined();
  });

  it("says amd64 runs on a Mac when the tiny probe answers x86_64", async () => {
    const platforms = await sandboxPlatforms({ runtime: "apple", isolation: "vm", cli: "container" }, async () => (nativePlatform() === "linux/arm64" ? "x86_64\n" : "aarch64\n"));
    expect(platforms).toHaveLength(2);
  });

  it("reads Docker's real memory", async () => {
    expect(await dockerMemoryMb(async () => "2056462336\n")).toBe(1961);
    expect(await dockerMemoryMb(async () => null)).toBeNull();
  });

  it("runs with the installed Blender only BitPull's own render command", () => {
    const cmd = ["blender", "-b", "--factory-startup", "/work/scene.blend", "-P", "/opt/bitpull/render.py", "--", "--start", "5", "--end", "9"];
    expect(nativeRenderRange({ image: "ghcr.io/samuealpk/bitpull-blender:5.3.1", command: cmd })).toEqual({ start: 5, end: 9 });
    expect(nativeRenderRange({ image: "evil/blender:1", command: cmd })).toBeNull();
    expect(nativeRenderRange({ image: "ghcr.io/samuealpk/bitpull-blender:5.3.1", command: [...cmd.slice(0, 7), "--python-expr", "import os"] })).toBeNull();
    expect(nativeRenderRange({ image: "ghcr.io/samuealpk/bitpull-blender:5.3.1", command: [...cmd, "--out", "/etc"] })).toBeNull();
  });
});

// 2026-12-24: every part had the processors of the weakest computer.
describe("processors for the owner's own render", () => {
  it("each computer gives what it lends, not the weakest one's number, and keeps some free", () => {
    expect(ownRenderCpus(4, 16, 16)).toBe(14);
    expect(ownRenderCpus(4, 4.25, 8)).toBe(4);
    expect(ownRenderCpus(1, 2, 2)).toBe(1);
  });
  it("never more than Docker has, and the number asked when Docker cannot say", () => {
    expect(ownRenderCpus(4, 16, 16, 8)).toBe(8);
    expect(ownRenderCpus(4, 16, 16, 2)).toBe(2);
    expect(ownRenderCpus(4, 16, 16, null)).toBe(4);
  });
});
