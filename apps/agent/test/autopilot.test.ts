import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readChecks, readComments, roundPrompt, runAutopilot, type Gh, type PrView } from "../src/autopilot.js";
import { REPLY_MARK } from "../src/hookreply.js";
import { ProjectManager } from "../src/projects.js";

const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString();

function repo() {
  const origin = realpathSync(mkdtempSync(join(tmpdir(), "bp-ap-origin-")));
  g(origin, "init", "-q", "--bare", "-b", "main");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-ap-")));
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  writeFileSync(join(root, "app.txt"), "ok\n");
  g(root, "add", "-A");
  g(root, "commit", "-qm", "first");
  g(root, "remote", "add", "origin", origin);
  g(root, "push", "-q", "origin", "main");
  g(root, "checkout", "-q", "-b", "feat");
  writeFileSync(join(root, "app.txt"), "bug\n");
  g(root, "commit", "-qam", "feature");
  g(root, "push", "-q", "origin", "feat");
  g(root, "checkout", "-q", "main");
  return { origin, root, sha: g(root, "rev-parse", "feat").trim() };
}

const pr = (over: Partial<PrView>): PrView => ({
  number: 7, url: "https://github.com/o/r/pull/7", state: "OPEN", headRefName: "feat", baseRefName: "main", headRefOid: "x", mergeable: "MERGEABLE", isCrossRepository: false, statusCheckRollup: [], comments: [], reviews: [], ...over,
});

describe("pull request autopilot", () => {
  it("reads checks and comments, leaving out BitPull's own", () => {
    expect(readChecks([
      { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/o/r/actions/runs/42/job/1" },
      { __typename: "CheckRun", name: "lint", status: "IN_PROGRESS" },
      { __typename: "StatusContext", context: "ci/x", state: "SUCCESS" },
    ]).map((c) => `${c.name}:${c.state}`)).toEqual(["test:fail", "lint:pending", "ci/x:pass"]);
    const c = readComments(pr({ comments: [{ id: "1", author: { login: "ann" }, body: "rename foo" }, { id: "2", author: { login: "me" }, body: `${REPLY_MARK} done` }], reviews: [{ id: "3", author: { login: "bob" }, body: "", state: "APPROVED" }] }), [{ id: 9, user: { login: "bob" }, body: "off by one", path: "a.ts", line: 3 }]);
    expect(c).toEqual([{ id: "c:1", author: "ann", body: "rename foo" }, { id: "l:9", author: "bob", body: "off by one", where: "a.ts:3" }]);
    expect(roundPrompt(pr({}), { failed: [], conflict: true, comments: c })).toContain("Conflict with main");
  });

  it("fixes a failed check in a copy of the branch, pushes it, answers on the pull request and stops when merged", async () => {
    const r = repo();
    const views = [pr({ headRefOid: r.sha, statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/o/r/actions/runs/42/job/1" }] })];
    const posted: string[] = [];
    const asked: string[] = [];
    const gh: Gh = async (args, _cwd, input) => {
      if (args[0] === "pr" && args[1] === "view") return JSON.stringify(views.length > 1 ? views.shift() : views[0]);
      if (args[0] === "api") return "[]";
      if (args[0] === "run") return "Error: app.txt must say fixed";
      if (args[0] === "pr" && args[1] === "comment") {
        posted.push(input ?? "");
        // After the push, GitHub shows the pull request merged.
        views.splice(0, views.length, pr({ state: "MERGED" }));
        return "";
      }
      throw new Error(`unexpected gh ${args.join(" ")}`);
    };
    const pm = new ProjectManager({ config: { folders: [r.root], lending: { sandbox: "auto" }, terminal: { enabled: true } }, client: {} } as never, {
      model: async (q) => {
        const turns = q.messages.filter((m) => m.role === "assistant").length;
        asked.push(q.messages.at(-1)!.content);
        return { content: turns === 0 ? JSON.stringify({ action: "write_file", path: "app.txt", content: "fixed\n" }) : JSON.stringify({ action: "done", message: "Fixed app.txt for the test check." }) };
      },
      modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }),
      notify: () => {},
      keepAwake: () => () => {},
    });
    const lines: string[] = [];
    const end = await runAutopilot(pm, { folder: r.root, pr: "7", model: "m", own: true, mode: "edits", yes: false, gh, sleep: async () => {}, say: (_k, _d, t) => lines.push(t) });
    expect(end).toBe("merged");
    expect(asked[0]).toContain("Failed check: test");
    expect(asked[0]).toContain("app.txt must say fixed");
    expect(g(r.origin, "show", "feat:app.txt")).toBe("fixed\n");
    expect(posted[0]).toContain(REPLY_MARK);
    expect(posted[0]).toContain("Fixed app.txt");
    // The person's own folder stays on its branch, untouched.
    expect(g(r.root, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    expect(g(r.root, "worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("does not try the same failed check twice on the same commit, and stops after the rounds", async () => {
    const r = repo();
    const failing = pr({ headRefOid: r.sha, statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE" }] });
    let views = 0;
    const gh: Gh = async (args) => {
      if (args[1] === "view") {
        views++;
        // A new comment arrives on the fourth look: a second round.
        return JSON.stringify(views >= 4 ? { ...failing, comments: [{ id: "n1", author: { login: "ann" }, body: "please also update docs" }] } : failing);
      }
      if (args[0] === "api") return "[]";
      return "";
    };
    const pm = new ProjectManager({ config: { folders: [r.root], lending: { sandbox: "auto" }, terminal: { enabled: true } }, client: {} } as never, {
      model: async () => ({ content: JSON.stringify({ action: "done", message: "nothing to change" }) }),
      modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }),
      notify: () => {},
      keepAwake: () => () => {},
    });
    const kinds: string[] = [];
    const end = await runAutopilot(pm, { folder: r.root, pr: "8", model: "m", own: true, mode: "edits", yes: false, maxRounds: 1, gh, sleep: async () => {}, say: (k) => kinds.push(k) });
    expect(end).toBe("rounds");
    expect(kinds.filter((k) => k === "round")).toHaveLength(1);
    expect(kinds).toContain("wait");
  });
});
