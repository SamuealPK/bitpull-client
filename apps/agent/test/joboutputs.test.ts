import { mkdir, mkdtemp, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectOutputs } from "../src/worker.js";

let dir = "";
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

// A job shares its folder with the sandbox: it must never be able to point "out" at the lender's files.
describe("job outputs", () => {
  it("reads only a real output folder and never follows links", async () => {
    dir = await mkdtemp(join(tmpdir(), "bp-out-"));
    const secret = join(dir, "lender");
    await mkdir(secret);
    await writeFile(join(secret, "config.json"), "token");
    const work = join(dir, "job");
    await mkdir(join(work, "out", "sub"), { recursive: true });
    await writeFile(join(work, "out", "a.txt"), "hello");
    await writeFile(join(work, "out", "sub", "b.txt"), "world");
    await symlink(join(secret, "config.json"), join(work, "out", "leak.json"));
    await symlink(secret, join(work, "out", "leakdir"));
    const ok = await collectOutputs(join(work, "out"));
    expect(Object.keys(ok.outputs).sort()).toEqual(["a.txt", "sub/b.txt"]);

    // The whole output folder replaced by a link to the lender's folder.
    await rm(join(work, "out"), { recursive: true });
    await symlink(secret, join(work, "out"));
    expect((await collectOutputs(join(work, "out"))).outputs).toEqual({});
    await rmdir(secret).catch(() => undefined);
  });
});
