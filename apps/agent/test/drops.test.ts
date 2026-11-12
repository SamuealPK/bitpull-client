import { mkdtemp, mkdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Drops, DROP_TTL_MS } from "../src/drops.js";
import { remoteBlocked } from "../src/remote.js";

describe("what is dropped on the app's window", () => {
  it("is known by an id for a few minutes: folders, files, and nothing that was not dropped", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "bp-drop-")));
    await mkdir(join(root, "progetto"));
    await writeFile(join(root, "nota.txt"), "ciao");
    let t = 1_000;
    const drops = new Drops(() => t);
    const d = await drops.add([join(root, "progetto"), join(root, "nota.txt"), join(root, "non-esiste")]);
    expect(d.items.map((i) => [i.name, i.kind])).toEqual([["progetto", "folder"], ["nota.txt", "file"]]);
    expect(drops.get(d.id, 0)?.path).toBe(join(root, "progetto"));
    expect(drops.get(d.id, 5)).toBeNull();
    expect(drops.get("made-up", 0)).toBeNull();
    t += DROP_TTL_MS + 1;
    expect(drops.get(d.id, 0)).toBeNull();
  });

  it("can never be told or used from a phone", () => {
    expect(remoteBlocked("/api/drop")).toBe(true);
    expect(remoteBlocked("/api/drop/folder")).toBe(true);
    expect(remoteBlocked("/api/drop/file?id=x&i=0")).toBe(true);
    expect(remoteBlocked("/api/dropbox")).toBe(false);
  });
});
