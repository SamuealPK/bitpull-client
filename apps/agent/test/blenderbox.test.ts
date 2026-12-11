import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { containerArgs, foreignAssets } from "../src/blenderbox.js";

// Code of resources made by others runs in the sandboxed Blender (gap analysis, 2026-12-11).
describe("bitpull blender", () => {
  it("finds resources made by others and maps paths into the container", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-film-"));
    for (const [name, from] of [["tree", "bitpull"], ["mine", "mine"], ["hdri", "library"]] as const) {
      await mkdir(join(dir, "assets", name), { recursive: true });
      await writeFile(join(dir, "assets", name, ".bitpull-asset.json"), JSON.stringify({ from }));
    }
    expect(await foreignAssets(dir)).toEqual(["tree"]);
    expect(containerArgs(dir, ["-b", join(dir, "shots", "s1.blend"), "-P", "src/x.py"])).toEqual(["-b", "/work/shots/s1.blend", "-P", "src/x.py"]);
    expect(() => containerArgs(dir, ["/etc/passwd"])).toThrow(/outside/);
  });
});
