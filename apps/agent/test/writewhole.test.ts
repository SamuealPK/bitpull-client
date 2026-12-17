import { lstat, mkdtemp, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeWhole } from "../src/vault.js";

describe("files with settings and keys are written in one step (2026-12-16)", () => {
  it("whoever reads meanwhile finds a whole file, never an empty or cut one", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-whole-"));
    const file = join(dir, "config.json");
    const text = (n: number) => JSON.stringify({ n, fill: "x".repeat(300_000) });
    await writeWhole(file, text(0));
    let writing = true;
    const reader = (async () => {
      let reads = 0;
      while (writing) {
        expect(JSON.parse(await readFile(file, "utf8")).fill).toHaveLength(300_000);
        reads++;
      }
      return reads;
    })();
    // Two at once, as two BitPull programs do.
    for (let i = 1; i <= 60; i++) await Promise.all([writeWhole(file, text(i)), writeWhole(file, text(i))]);
    writing = false;
    expect(await reader).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(file, "utf8")).n).toBe(60);
    // Nothing left behind, and only the person can read it.
    expect(await readdir(dir)).toEqual(["config.json"]);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
  it.skipIf(process.platform === "win32")("a link to a file kept elsewhere stays a link", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-whole-"));
    await writeFile(join(dir, "real.json"), "{}");
    await symlink(join(dir, "real.json"), join(dir, "config.json"));
    await writeWhole(join(dir, "config.json"), "{\"a\":1}");
    expect((await lstat(join(dir, "config.json"))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(dir, "real.json"), "utf8")).toBe("{\"a\":1}");
  });
});
