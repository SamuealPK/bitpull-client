import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { remoteCommand, remoteOf, wslPath } from "../src/remotedev.js";

// SSH, WSL and dev containers in Projects (gap analysis, 2026-12-11).
describe("remote development", () => {
  it("finds where a project lives and wraps its commands", async () => {
    expect(wslPath("\\\\wsl$\\Ubuntu\\home\\me\\app")).toEqual({ distro: "Ubuntu", dir: "/home/me/app" });
    expect(wslPath("\\\\wsl.localhost\\Debian")).toEqual({ distro: "Debian", dir: "/" });
    expect(wslPath("C:\\Users\\me")).toBeNull();
    const dir = await mkdtemp(join(tmpdir(), "bp-remote-"));
    expect(await remoteOf(dir)).toBeNull();
    await mkdir(join(dir, ".bitpull"));
    await writeFile(join(dir, ".bitpull", "remote.json"), JSON.stringify({ kind: "ssh", host: "me@srv", dir: "/srv/it's" }));
    const r = await remoteOf(dir);
    expect(remoteCommand(r, dir, "npm test")).toEqual({ file: "ssh", args: ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "me@srv", "cd '/srv/it'\\''s' && npm test"] });
    expect(remoteCommand({ kind: "wsl", distro: "Ubuntu", dir: "/home/me" }, dir, "ls")!.args).toEqual(["-d", "Ubuntu", "--cd", "/home/me", "--", "sh", "-lc", "ls"]);
    await writeFile(join(dir, ".bitpull", "remote.json"), JSON.stringify({ kind: "ssh", host: "me@srv; rm -rf /", dir: "/" }));
    expect(await remoteOf(dir)).toBeNull();
  });
});
