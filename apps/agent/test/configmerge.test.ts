import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, mergeSettings, refreshConfig, saveConfig } from "../src/config.js";

// 2026-12-08: an MCP server started the day before saved its whole old copy of the settings, and the lending CPUs
// went back to 2 (and a new login could be replaced by an old token).
describe("settings shared by several BitPull processes", () => {
  it("merges three ways: my changes win, the others' stay", () => {
    const base = { token: "a", lending: { maxCpus: 2, enabled: false } };
    const mine = { token: "a", lending: { maxCpus: 2, enabled: true } };
    const theirs = { token: "b", lending: { maxCpus: 8, enabled: false } };
    expect(mergeSettings(base, mine, theirs)).toEqual({ token: "b", lending: { maxCpus: 8, enabled: true } });
    expect(mergeSettings(base, base, theirs)).toEqual(theirs);
    expect(mergeSettings(base, mine, base)).toEqual(mine);
  });

  it("an old process saving does not undo what another one wrote", async () => {
    const home = await mkdtemp(join(tmpdir(), "bp-cfg-"));
    const app = await loadConfig(home);
    const mcp = await loadConfig(home);
    app.lending.maxCpus = 8;
    app.token = "new-token";
    await saveConfig(app, home);
    // The MCP server changes something else and saves its (old) copy.
    mcp.folders = ["/tmp/x"];
    await saveConfig(mcp, home);
    const now = await loadConfig(home);
    expect(now.lending.maxCpus).toBe(8);
    expect(now.token).toBe("new-token");
    expect(now.folders).toEqual(["/tmp/x"]);
    // …and the MCP server's copy now has the new login too.
    expect(mcp.token).toBe("new-token");
  });

  it("refresh brings in a new login without saving", async () => {
    const home = await mkdtemp(join(tmpdir(), "bp-cfg-"));
    const app = await loadConfig(home);
    const mcp = await loadConfig(home);
    const lending = mcp.lending;
    expect(await refreshConfig(mcp, home)).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    app.token = "fresh";
    app.lending.maxCpus = 6;
    await saveConfig(app, home);
    expect(await refreshConfig(mcp, home)).toBe(true);
    expect(mcp.token).toBe("fresh");
    // Code holding config.lending sees the new rule.
    expect(lending.maxCpus).toBe(6);
  });
});
