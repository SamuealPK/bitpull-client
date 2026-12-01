import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createProject, expandHome } from "../src/projectkit.js";

describe("a new project", () => {
  it("makes a folder that did not exist, with a git repository when asked", async () => {
    const parent = mkdtempSync(join(tmpdir(), "bp-proj-"));
    const r = await createProject({ name: "La mia App!", parent, git: true });
    expect(r.folder).toBe(join(parent, "la-mia-app"));
    expect(readFileSync(join(r.folder, "README.md"), "utf8")).toBe("# La mia App!\n");
    expect(r.git).toBe(true);
    expect(existsSync(join(r.folder, ".git"))).toBe(true);
    expect(existsSync(join(r.folder, ".gitignore"))).toBe(true);
  });

  it("never writes into a folder that has files: the next name is used", async () => {
    const parent = mkdtempSync(join(tmpdir(), "bp-proj-"));
    mkdirSync(join(parent, "app"));
    writeFileSync(join(parent, "app", "keep.txt"), "mine");
    const r = await createProject({ name: "app", parent });
    expect(r.folder).toBe(join(parent, "app-2"));
    expect(r.git).toBe(false);
    expect(readFileSync(join(parent, "app", "keep.txt"), "utf8")).toBe("mine");
  });

  it("needs a name, and reads ~ as the home folder", async () => {
    await expect(createProject({ name: "  " })).rejects.toThrow("project_name_missing");
    expect(expandHome("~/x")).toMatch(/\/x$/);
    expect(expandHome("")).toMatch(/BitPull Projects$/);
  });
});
