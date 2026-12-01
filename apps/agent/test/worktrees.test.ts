import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { addWorktree, canBranch, mergeWorktree, removeWorktree, worktreeDiff, worktreeHasWork } from "../src/worktrees.js";

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "bp-wt-"));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
  g("init", "-q", "-b", "main");
  g("config", "user.name", "Test");
  g("config", "user.email", "test@example.com");
  writeFileSync(join(dir, "app.js"), "const a = 1;\nconst b = 2;\n");
  writeFileSync(join(dir, ".env"), "KEY=local\n");
  writeFileSync(join(dir, ".gitignore"), ".env\n");
  g("add", "-A");
  g("commit", "-q", "-m", "first");
  return { dir, g };
}

describe("agents in their own copy (git worktree)", () => {
  it("needs a repository with a commit", async () => {
    expect(await canBranch(mkdtempSync(join(tmpdir(), "bp-wt-nogit-")))).toBe(false);
    expect(await canBranch(repo().dir)).toBe(true);
  });

  it("makes a copy on its own branch, with the local .env, without touching the project", async () => {
    const { dir, g } = repo();
    const home = mkdtempSync(join(tmpdir(), "bp-wt-home-"));
    const w = await addWorktree(dir, "abc12345", home);
    expect(w.branch).toBe("bitpull/agent-abc12345");
    expect(w.path.startsWith(realpathSync(home))).toBe(true);
    expect(readFileSync(join(w.path, ".env"), "utf8")).toBe("KEY=local\n");
    expect(await worktreeHasWork(w)).toBe(false);

    writeFileSync(join(w.path, "app.js"), "const a = 10;\nconst b = 2;\n");
    writeFileSync(join(w.path, "new.js"), "export {};\n");
    expect(readFileSync(join(dir, "app.js"), "utf8")).toBe("const a = 1;\nconst b = 2;\n");
    expect(await worktreeHasWork(w)).toBe(true);
    const d = await worktreeDiff(w);
    expect(d.files).toBe(2);
    expect(d.diff).toContain("+const a = 10;");
    expect(d.diff).toContain("new.js");
    expect(g("status", "--porcelain").trim()).toBe("");
  });

  it("merges the agent's work into the project and removes the copy", async () => {
    const { dir, g } = repo();
    const w = await addWorktree(dir, "m1", mkdtempSync(join(tmpdir(), "bp-wt-home-")));
    writeFileSync(join(w.path, "app.js"), "const a = 1;\nconst b = 20;\n");
    expect(await mergeWorktree(dir, w, "Change b")).toEqual({ merged: true });
    expect(readFileSync(join(dir, "app.js"), "utf8")).toContain("const b = 20;");
    expect(g("log", "--oneline")).toMatch(/Merge bitpull\/agent-m1: Change b/);
    expect(existsSync(w.path)).toBe(false);
    expect(g("branch", "--list", "bitpull/*").trim()).toBe("");
  });

  it("on a conflict merges nothing, names the files and keeps the copy", async () => {
    const { dir, g } = repo();
    const w = await addWorktree(dir, "c1", mkdtempSync(join(tmpdir(), "bp-wt-home-")));
    writeFileSync(join(w.path, "app.js"), "const a = 100;\nconst b = 2;\n");
    writeFileSync(join(dir, "app.js"), "const a = 200;\nconst b = 2;\n");
    g("commit", "-q", "-am", "project changed the same line");
    const r = await mergeWorktree(dir, w, "conflicting");
    expect(r).toEqual({ merged: false, conflicts: ["app.js"] });
    expect(readFileSync(join(dir, "app.js"), "utf8")).toBe("const a = 200;\nconst b = 2;\n");
    expect(g("status", "--porcelain").trim()).toBe("");
    expect(existsSync(w.path)).toBe(true);
  });

  it("discards the copy and its branch, leaving the project as it was", async () => {
    const { dir, g } = repo();
    const w = await addWorktree(dir, "d1", mkdtempSync(join(tmpdir(), "bp-wt-home-")));
    writeFileSync(join(w.path, "app.js"), "broken");
    await removeWorktree(dir, w);
    expect(existsSync(w.path)).toBe(false);
    expect(g("branch", "--list", "bitpull/*").trim()).toBe("");
    expect(readFileSync(join(dir, "app.js"), "utf8")).toBe("const a = 1;\nconst b = 2;\n");
  });
});
