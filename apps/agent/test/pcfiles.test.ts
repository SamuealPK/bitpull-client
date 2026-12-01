import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PcFiles } from "../src/pcfiles.js";

function setup(terminal: boolean) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-pc-")));
  const folder = join(base, "work");
  const outside = join(base, "private");
  mkdirSync(join(folder, "src"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(folder, "a.txt"), "hello");
  writeFileSync(join(folder, ".env"), "SECRET=1");
  writeFileSync(join(outside, "diary.txt"), "mine");
  symlinkSync(outside, join(folder, "escape"));
  const config: any = { folders: [folder], terminal: { enabled: terminal } };
  return { pc: new PcFiles({ config }), folder, outside, config };
}

describe("the computer's files from the person's page (a phone)", () => {
  it("the whole computer, as when one sits at it, from the home folder; a relative path is refused", async () => {
    const { pc, folder, outside } = setup(false);
    expect(await pc.list({})).toMatchObject({ scope: "computer", dir: realpathSync(homedir()) });
    expect((await pc.list({ dir: outside })).entries.map((e) => e.name)).toEqual(["diary.txt"]);
    expect((await pc.list({ dir: folder })).entries.map((e) => e.name)).toEqual(["escape", "src", "a.txt"]);
    expect((await pc.read({ path: join(folder, "escape", "diary.txt") })).name).toBe("diary.txt");
    await expect(pc.list({ dir: "relative/path" })).rejects.toThrow("pcfiles_not_found");
    await expect(pc.list({ dir: join(folder, "missing") })).rejects.toThrow("pcfiles_not_found");
  });

  it("hidden files only when asked", async () => {
    const { pc, folder } = setup(false);
    expect((await pc.list({ dir: folder, hidden: true })).entries.map((e) => e.name)).toContain(".env");
  });

  it("reads a file in pieces, as the phone's link needs", async () => {
    const { pc, folder } = setup(false);
    const big = Buffer.alloc(2 * 1024 * 1024 + 5, 7);
    writeFileSync(join(folder, "big.bin"), big);
    const parts: Buffer[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const r = await pc.read({ path: join(folder, "big.bin"), offset });
      parts.push(Buffer.from(r.data, "base64"));
      offset = r.next;
    }
    expect(parts.length).toBe(3);
    expect(Buffer.concat(parts).equals(big)).toBe(true);
    await expect(pc.read({ path: join(folder, "src") })).rejects.toThrow("pcfiles_not_a_file");
  });
});
