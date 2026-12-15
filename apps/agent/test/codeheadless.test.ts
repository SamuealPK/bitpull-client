import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCodeHeadless } from "../src/codeheadless.js";
import { ProjectManager } from "../src/projects.js";

function setup(replies: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-headless-")));
  const cfg = { folders: [root], lending: { sandbox: "auto" } } as never;
  const pm = new ProjectManager({ config: { folders: [root], lending: { sandbox: "auto" }, terminal: { enabled: true } }, client: {} } as never, {
    model: async () => ({ content: replies.shift() ?? '{"action":"done","message":"finished"}' }),
    modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }),
    notify: () => {},
    keepAwake: () => () => {},
  });
  const lines: string[] = [];
  return { root, cfg, pm, lines, out: (l: string) => lines.push(l) };
}

describe("bitpull code -p (no terminal)", () => {
  it("changes files in edits mode, refuses commands, prints JSON lines and ends with 0", async () => {
    const s = setup(['{"action":"write_file","path":"a.txt","content":"hi"}', '{"action":"run","command":"touch b.txt"}', '{"action":"done","message":"all done"}']);
    const code = await runCodeHeadless(s.cfg, {} as never, { prompt: "make a.txt", cwd: s.root, json: true, out: s.out, manager: s.pm });
    expect(code).toBe(0);
    expect(readFileSync(join(s.root, "a.txt"), "utf8")).toBe("hi");
    expect(existsSync(join(s.root, "b.txt"))).toBe(false);
    const parsed = s.lines.map((l) => JSON.parse(l));
    expect(parsed).toContainEqual(expect.objectContaining({ kind: "decision", type: "command", approved: false, command: "touch b.txt" }));
    expect(parsed).toContainEqual({ kind: "answer", text: "all done" });
    expect(parsed.at(-1)).toMatchObject({ kind: "end", status: "done" });
  });

  it("in ask mode nothing changes; a folder not authorised needs --allow-folder", async () => {
    const s = setup(['{"action":"write_file","path":"a.txt","content":"hi"}']);
    expect(await runCodeHeadless(s.cfg, {} as never, { prompt: "x", cwd: s.root, mode: "ask", out: s.out, manager: s.pm })).toBe(0);
    expect(existsSync(join(s.root, "a.txt"))).toBe(false);
    expect(s.lines).toContain("· refused write: a.txt");
    const other = realpathSync(mkdtempSync(join(tmpdir(), "bp-headless-other-")));
    await expect(runCodeHeadless({ folders: [] } as never, {} as never, { prompt: "x", cwd: other, out: s.out, manager: s.pm })).rejects.toThrow("--allow-folder");
  });

  it("answers the sub-agents' questions by the same rules, so the job ends", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-headless-sub-")));
    for (const a of [["init", "-q"], ["config", "user.email", "t@example.com"], ["config", "user.name", "T"], ["commit", "-q", "--allow-empty", "-m", "x"]]) execFileSync("git", a, { cwd: root, stdio: "pipe" });
    const config = { folders: [root], lending: { sandbox: "auto" }, terminal: { enabled: true } };
    const pm = new ProjectManager({ config, client: {} } as never, {
      model: async (r) => {
        const sub = /Your part:/.test(r.messages.find((m) => m.role === "user")!.content);
        const turns = r.messages.filter((m) => m.role === "assistant").length;
        if (turns) return { content: '{"action":"done","message":"ok"}' };
        return { content: sub ? '{"action":"run","command":"touch x"}' : '{"action":"delegate","tasks":[{"title":"a","prompt":"a"},{"title":"b","prompt":"b"}]}' };
      },
      modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }),
      notify: () => {},
      keepAwake: () => () => {},
    });
    const lines: string[] = [];
    expect(await runCodeHeadless(config as never, {} as never, { prompt: "x", cwd: root, mode: "edits", yes: true, out: (l) => lines.push(l), manager: pm })).toBe(0);
    expect(lines).toContain("· approved delegate");
    expect(lines.filter((l) => /^· [ab]: refused command/.test(l)).length).toBeGreaterThan(0);
  }, 20_000);
});
