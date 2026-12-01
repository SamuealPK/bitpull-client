import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { askReview, baseBranch, dropKeyFiles, reviewDiff } from "../src/review.js";

function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bp-review-")));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
  g("init", "-q", "-b", "main");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  writeFileSync(join(dir, "app.js"), "export const a = 1;\n");
  g("add", "-A");
  g("commit", "-qm", "first");
  return { dir, g };
}

describe("bitpull review", () => {
  it("reviews the branch against its base plus what is not committed, without key files and with keys masked", async () => {
    const { dir, g } = repo();
    g("checkout", "-qb", "feature");
    writeFileSync(join(dir, "app.js"), "export const a = 2;\n");
    writeFileSync(join(dir, ".env"), "TOKEN=1\n");
    g("add", "-A");
    g("commit", "-qm", "change a");
    writeFileSync(join(dir, "app.js"), "export const a = 3; // sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n");
    expect(await baseBranch(dir)).toBe("main");
    const r = await reviewDiff({ cwd: dir });
    expect(r.title).toBe("Changes on feature since main (with changes not committed yet)");
    expect(r.diff).toContain("+export const a = 2;");
    expect(r.diff).toContain("export const a = 3;");
    expect(r.diff).not.toContain("TOKEN=1");
    expect(r.diff).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  });

  it("says when there is nothing to review or no repository", async () => {
    const { dir } = repo();
    await expect(reviewDiff({ cwd: dir })).rejects.toThrow("nothing to review");
    await expect(reviewDiff({ cwd: realpathSync(mkdtempSync(join(tmpdir(), "bp-noreview-"))) })).rejects.toThrow("not a git repository");
    await expect(reviewDiff({ cwd: dir, pr: "abc" })).rejects.toThrow("number");
  });

  it("drops the key files from a pull request's diff", () => {
    const diff = "diff --git a/app.js b/app.js\n+x\ndiff --git a/config/.env b/config/.env\n+SECRET=1\ndiff --git a/certs/server.pem b/certs/server.pem\n+---\ndiff --git a/b.ts b/b.ts\n+y\n";
    expect(dropKeyFiles(diff)).toBe("diff --git a/app.js b/app.js\n+x\ndiff --git a/b.ts b/b.ts\n+y\n");
  });

  it("asks the chosen model with the review's rules, and the security review when asked", async () => {
    const asked: any[] = [];
    const ctx = { client: { aiChat: async (b: any) => (asked.push(b), { content: "app.js:1 — bug", cost: 0.3 }) } } as never;
    const m = { model: "claude", name: "Claude", paid: true, own: false };
    expect(await askReview(ctx, m, false, "Changes on x", "+a", false)).toEqual({ text: "app.js:1 — bug", cost: 0.3 });
    expect(asked[0].system).toContain("careful senior engineer");
    expect(asked[0].messages[0].content).toContain("```diff\n+a\n```");
    await askReview(ctx, m, true, "t", "+a", true);
    expect(asked[1].system).toContain("security review");
    expect(asked[1].messages[0].content).toContain("only its first part");
  });
});

describe("review comments on the lines (as Bugbot)", () => {
  it("reads the model's findings and knows which lines of the pull request can take a comment", async () => {
    const { parseFindings, commentableLines, findingsText } = await import("../src/review.js");
    const r = parseFindings('Here:\n```json\n{"summary":"One bug.","findings":[{"path":"b/src/a.ts","line":3,"severity":"bug","title":"Off by one","body":"i <= n reads past the end."},{"path":"x","line":"nope"}]}\n```');
    expect(r).toEqual({ summary: "One bug.", findings: [{ path: "src/a.ts", line: 3, severity: "bug", title: "Off by one", body: "i <= n reads past the end." }] });
    expect(findingsText(r!)).toContain("src/a.ts:3 — [bug] Off by one");
    expect(parseFindings("no json here")).toBeNull();
    const diff = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,4 @@\n line1\n-old\n+new2\n+new3\n line4\n";
    expect([...commentableLines(diff).get("src/a.ts")!]).toEqual([1, 2, 3, 4]);
  });
});

describe("review --fix and --describe", () => {
  it("applies only fixes whose text is found exactly once, and never outside the folder", async () => {
    const { applyFixes, parseFixes } = await import("../src/review.js");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-fix-")));
    writeFileSync(join(dir, "a.ts"), "const x = 1;\nconst y = x + x;\n");
    const fixes = parseFixes(`ok {"fixes":[{"path":"a.ts","find":"const x = 1;","replace":"const x = 2;","why":"wrong"},{"path":"a.ts","find":"x","replace":"z","why":"ambiguous"},{"path":"../etc/passwd","find":"a","replace":"b","why":"outside"}]}`);
    expect(fixes.map((f) => f.why)).toEqual(["wrong", "ambiguous"]);
    const r = await applyFixes(dir, fixes);
    expect(r.applied.map((f) => f.why)).toEqual(["wrong"]);
    expect(r.skipped.map((f) => f.why)).toEqual(["ambiguous"]);
    expect(execFileSync("cat", [join(dir, "a.ts")]).toString()).toBe("const x = 2;\nconst y = x + x;\n");
  });

  it("reads a pull request's title and description, also when the model answers in plain text", async () => {
    const { parseDescription } = await import("../src/review.js");
    expect(parseDescription('{"title":"Add login","body":"## Summary\\nIt adds login."}')).toEqual({ title: "Add login", body: "## Summary\nIt adds login." });
    expect(parseDescription("# Add login\n\nIt adds login.")).toEqual({ title: "Add login", body: "It adds login." });
  });
});
