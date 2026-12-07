import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostOnly, newSharedPath, sharedPath } from "../src/collab.js";

let dir = "";
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("what a collaboration guest may open", () => {
  it("never git's or BitPull's folders, whatever the case of the name", async () => {
    dir = await mkdtemp(join(tmpdir(), "bp-collab-"));
    await mkdir(join(dir, ".git"));
    await writeFile(join(dir, ".git", "config"), "[core]\n");
    await writeFile(join(dir, "index.html"), "<p>hi</p>");
    expect(await sharedPath(dir, "index.html")).toContain("index.html");
    for (const p of [".git/config", ".GIT/config", ".Git/config", "NODE_MODULES/x.js", ".ENV"]) await expect(sharedPath(dir, p), p).rejects.toThrow();
    await expect(newSharedPath(dir, "Node_Modules/evil.js")).rejects.toThrow();
  });

  it("keeps for the host the files that run on its computer or guide its AI", () => {
    for (const p of ["package.json", "web/package.json", "AGENTS.md", "docs/CLAUDE.md", "BITPULL.md", ".github/workflows/ci.yml", ".vscode/tasks.json", ".husky/pre-commit", "Makefile", ".devcontainer/devcontainer.json", ".cursor/rules/x.mdc"]) expect(hostOnly(p), p).toBe(true);
    for (const p of ["index.html", "src/app.ts", "README.md", "docs/agents.html"]) expect(hostOnly(p), p).toBe(false);
  });
});
