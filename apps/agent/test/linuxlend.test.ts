import { describe, expect, it } from "vitest";
import { communitySafe, linuxSharedKernel } from "../src/sandbox.js";

describe("lending container jobs on Linux (owner, 2026-12-07)", () => {
  it("treats plain Docker as sharing the kernel, rootless Docker and Docker Desktop as not", async () => {
    expect(await linuxSharedKernel("linux", async () => '["name=apparmor","name=seccomp,profile=builtin"] Ubuntu 24.04 LTS')).toEqual({ sharedKernel: true });
    expect(await linuxSharedKernel("linux", async () => '["name=seccomp,profile=builtin","name=rootless","name=cgroupns"] Ubuntu 24.04 LTS')).toEqual({});
    expect(await linuxSharedKernel("linux", async () => '["name=seccomp"] Docker Desktop')).toEqual({});
    expect(await linuxSharedKernel("darwin", async () => "")).toEqual({});
    expect(communitySafe({ runtime: "docker", isolation: "container", cli: "docker", sharedKernel: true })).toBe(false);
    expect(communitySafe({ runtime: "gvisor", isolation: "container", cli: "docker" })).toBe(true);
    expect(communitySafe(null)).toBe(false);
  });
});
