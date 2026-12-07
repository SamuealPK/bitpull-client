import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_LENDING, loadConfig } from "../src/config.js";

describe("the disk rule of lending (owner, 2026-12-07)", () => {
  it("has no limit by default; the old 20 GB default becomes no limit once, a size chosen afterwards stays", async () => {
    expect(DEFAULT_LENDING.maxDiskGb).toBeNull();
    const home = await mkdtemp(join(tmpdir(), "bp-disk-"));
    await writeFile(join(home, "config.json"), JSON.stringify({ lending: { ...DEFAULT_LENDING, maxDiskGb: 20 } }));
    const cfg = await loadConfig(home);
    expect(cfg.lending.maxDiskGb).toBeNull();
    expect(cfg.diskDefaultMoved).toBe(true);
    await writeFile(join(home, "config.json"), JSON.stringify({ ...cfg, lending: { ...cfg.lending, maxDiskGb: 20 } }));
    expect((await loadConfig(home)).lending.maxDiskGb).toBe(20);
  });
});
