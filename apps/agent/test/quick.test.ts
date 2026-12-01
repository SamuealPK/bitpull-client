import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bitpullHome } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import type { ProjectOptions } from "../src/projects.js";
import { expandSkill, frontmatter, listSkills, splitArgs, trustSkill } from "../src/quick.js";

/** The quick commands of the composer: custom commands, "!", /compact, /btw, /context and the keymap. */
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  rmSync(join(bitpullHome(), "skills"), { recursive: true, force: true });
  rmSync(join(bitpullHome(), "keybindings.json"), { force: true });
  rmSync(join(bitpullHome(), "BITPULL.md"), { force: true });
  rmSync(join(bitpullHome(), "trusted-skills.json"), { force: true });
});

async function start(replies: string[], terminal = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-quick-")));
  const seen: { role: string; content: string }[][] = [];
  const script = [...replies];
  let answer: ((messages: { role: string; content: string }[]) => string) | null = null;
  const model: ProjectOptions["model"] = async (r) => {
    seen.push(r.messages);
    if (answer) return { content: answer(r.messages) };
    return { content: script.shift() ?? '{"action":"done","message":"finished"}' };
  };
  const config = { folders: [root], controlToken: "secret-token", controlPort: 0, lending: { sandbox: "auto" }, terminal: { enabled: terminal } };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { modelInfo: async () => ({ size: "small", creditsPerMillion: 2 }), model } });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body?: unknown) => {
    const res = await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": "secret-token" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as any };
  };
  const open = async () => (await api("/api/projects/open", { folder: root, model: "m", placement: "mine", mode: "ask" })).body.id as string;
  const until = async (id: string, statuses: string[]) => {
    const end = Date.now() + 8000;
    for (;;) {
      const s = (await api("/api/projects/state", { id })).body;
      if (statuses.includes(s.status)) return s;
      if (Date.now() > end) throw new Error(`stuck in ${s.status}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  return { root, seen, api, open, until, config, reply: (f: (messages: { role: string; content: string }[]) => string) => void (answer = f) };
}

const skill = (dir: string, name: string, text: string) => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), text);
};

describe("custom commands (skills)", () => {
  it("read their YAML header", () => {
    const f = frontmatter("---\nname: fix\ndescription: \"Fix it\"  # a comment\narguments: [issue, branch]\nallowed:\n  - Read\n  - Bash\ndisable-model-invocation: true\n---\nBody $ARGUMENTS\n");
    expect(f.data).toEqual({ name: "fix", description: "Fix it", arguments: ["issue", "branch"], allowed: ["Read", "Bash"], "disable-model-invocation": true });
    expect(f.body).toBe("Body $ARGUMENTS\n");
    expect(frontmatter("no header").body).toBe("no header");
    expect(splitArgs(`one "two words" 'three'`)).toEqual(["one", "two words", "three"]);
  });

  it("the person's beat the project's, a skill beats an older command, plugins have a prefix", async () => {
    const p = await start([]);
    skill(join(p.root, ".bitpull", "skills"), "deploy", "---\ndescription: project deploy\n---\nproject");
    skill(join(bitpullHome(), "skills"), "deploy", "---\ndescription: my deploy\n---\nmine");
    mkdirSync(join(p.root, ".bitpull", "commands", "git"), { recursive: true });
    writeFileSync(join(p.root, ".bitpull", "commands", "git", "log.md"), "Show the log");
    skill(join(p.root, ".bitpull", "plugins", "tools", "skills"), "lint", "Lint it");
    skill(join(p.root, ".bitpull", "skills"), "../bad name", "x");
    const list = await listSkills(p.config as never, p.root);
    expect(list.map((s) => s.name)).toEqual(["deploy", "git:log", "tools:lint"]);
    expect(list.find((s) => s.name === "deploy")).toMatchObject({ description: "my deploy", source: "user" });
    // Only the person's, with no folder.
    expect((await listSkills(p.config as never)).map((s) => s.name)).toEqual(["deploy"]);
    // A plugin's command also by its short name.
    expect((await expandSkill(p.config as never, { folder: p.root, name: "lint" })).prompt).toBe("Lint it");
  });

  it("put the arguments in, run their shell lines in the project, and keep \\$ as a dollar", async () => {
    const p = await start([]);
    writeFileSync(join(p.root, "version.txt"), "1.2.3");
    skill(join(p.root, ".bitpull", "skills"), "fix", "---\narguments: [issue, branch]\n---\nFix #$issue on $branch ($0 / $ARGUMENTS[1]). All: $ARGUMENTS. Cost \\$5. Version !`cat version.txt`.");
    skill(join(p.root, ".bitpull", "skills"), "plain", "Explain this.");
    await trustSkill(p.config as never, { folder: p.root, name: "fix" });
    const r = await expandSkill(p.config as never, { folder: p.root, name: "fix", args: `42 "main branch"` });
    expect(r.prompt).toBe(`Fix #42 on main branch (42 / main branch). All: 42 "main branch". Cost $5. Version 1.2.3.`);
    // No placeholder: the arguments are added at the end.
    expect((await expandSkill(p.config as never, { folder: p.root, name: "plain", args: "the cache" })).prompt).toBe("Explain this.\n\nARGUMENTS: the cache");
  });

  it("a failing or dangerous shell line cancels the command; without a folder there is none to run in", async () => {
    const p = await start([]);
    skill(join(p.root, ".bitpull", "skills"), "fails", "Before !`exit 3` after");
    skill(join(p.root, ".bitpull", "skills"), "danger", "Before !`rm -rf /` after");
    skill(join(bitpullHome(), "skills"), "mine", "Status !`echo hi`");
    await trustSkill(p.config as never, { folder: p.root, name: "fails" });
    await trustSkill(p.config as never, { folder: p.root, name: "danger" });
    await expect(expandSkill(p.config as never, { folder: p.root, name: "fails" })).rejects.toThrow(/skill_command_failed/);
    await expect(expandSkill(p.config as never, { folder: p.root, name: "danger" })).rejects.toThrow(/skill_command_blocked/);
    await expect(expandSkill(p.config as never, { name: "mine" })).rejects.toThrow(/skill_needs_folder/);
    await expect(expandSkill(p.config as never, { folder: p.root, name: "nope" })).rejects.toThrow(/unknown_command/);
    // A folder that was not authorised gives only the person's own.
    expect((await listSkills(p.config as never, tmpdir())).map((s) => s.name)).toEqual(["mine"]);
  });

  it("are listed and expanded through the app's routes, and never shown to an AI as an action", async () => {
    const p = await start([]);
    skill(join(p.root, ".bitpull", "skills"), "hello", "---\ndescription: Say hello\nargument-hint: <name>\n---\nHello $ARGUMENTS");
    skill(join(p.root, ".bitpull", "skills"), "hidden", "---\nuser-invocable: false\n---\nOnly for the model");
    const list = await p.api("/api/quick/commands", { folder: p.root });
    expect(list.body.skills).toEqual([expect.objectContaining({ name: "hello", description: "Say hello", argumentHint: "<name>", source: "project" })]);
    expect((await p.api("/api/quick/expand", { folder: p.root, name: "hello", args: "Ada" })).body).toMatchObject({ prompt: "Hello Ada", name: "hello" });
    const { NOT_FOR_AI } = await import("../src/actions.js");
    for (const r of ["POST /api/projects/shell", "POST /api/quick/expand", "POST /api/quick/trust", "POST /api/quick/commands", "GET /api/quick/keymap"]) expect(NOT_FOR_AI).toHaveProperty([r]);
  });
});

describe("a project's custom command that runs commands", () => {
  it("asks first, runs nothing until the person says yes, and asks again when its text changes", async () => {
    const p = await start([]);
    const file = join(p.root, ".bitpull", "skills", "build", "SKILL.md");
    skill(join(p.root, ".bitpull", "skills"), "build", "Output: !`echo made > made.txt && echo ok`");
    const first = (await p.api("/api/quick/expand", { folder: p.root, name: "build" })).body;
    expect(first).toEqual({ needsTrust: true, name: "build", commands: ["echo made > made.txt && echo ok"] });
    expect(existsSync(join(p.root, "made.txt"))).toBe(false);
    await p.api("/api/quick/trust", { folder: p.root, name: "build" });
    expect((await p.api("/api/quick/expand", { folder: p.root, name: "build" })).body.prompt).toBe("Output: ok");
    expect(existsSync(join(p.root, "made.txt"))).toBe(true);
    // Changed by someone (a git pull): asked again.
    writeFileSync(file, "Output: !`echo changed`");
    expect((await p.api("/api/quick/expand", { folder: p.root, name: "build" })).body.needsTrust).toBe(true);
    // The person's own, in ~/.bitpull, are theirs: never asked.
    skill(join(bitpullHome(), "skills"), "mine", "Now !`echo fine`");
    expect((await p.api("/api/quick/expand", { folder: p.root, name: "mine" })).body.prompt).toBe("Now fine");
  });
});

describe("! commands", () => {
  it("run in the project's folder without the model, show their output, then the model answers about it", async () => {
    const p = await start(['{"action":"done","message":"The file says hi."}']);
    writeFileSync(join(p.root, "note.txt"), "hi there");
    const id = await p.open();
    await p.api("/api/projects/shell", { id, command: process.platform === "win32" ? "type note.txt" : "cat note.txt" });
    const s = await p.until(id, ["done"]);
    expect(s.events.find((e: any) => e.kind === "user").text).toMatch(/^! /);
    expect(s.events.filter((e: any) => e.kind === "output").map((e: any) => e.text).join("")).toContain("hi there");
    const asked = p.seen[0]!.at(-1)!.content;
    expect(asked).toContain("I ran this command myself");
    expect(asked).toContain("hi there");
    expect(asked).toContain("answer me about it");
    expect(s.events.some((e: any) => e.kind === "assistant" && /says hi/.test(e.text))).toBe(true);
  });

  it("with the answer turned off, only the output joins the conversation", async () => {
    const p = await start([]);
    const id = await p.open();
    await p.api("/api/projects/shell", { id, command: "echo quiet", reply: false });
    await p.until(id, ["done"]);
    expect(p.seen).toHaveLength(0);
  });

  it("need the terminal turned on", async () => {
    const p = await start([], false);
    const id = await p.open();
    const r = await p.api("/api/projects/shell", { id, command: "echo no" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("terminal_off");
  });
});

describe("session commands", () => {
  it("/compact turns the conversation into a summary; /context says how full it is; /rename names it", async () => {
    const p = await start(['{"action":"done","message":"first"}', "Goal: fix login. Changed auth.ts. Left: tests."]);
    const id = await p.open();
    expect((await p.api("/api/projects/compact", { id })).body.error).toBe("project_nothing_to_compact");
    await p.api("/api/projects/send", { id, text: "fix the login please" });
    await p.until(id, ["done"]);
    const before = (await p.api("/api/projects/context", { id })).body;
    expect(before.messages).toBe(2);
    expect(before.used).toBeGreaterThan(before.parts.system);
    expect(before.limit).toBeGreaterThan(before.used);
    const r = await p.api("/api/projects/compact", { id, instructions: "the tests" });
    expect(r.body.summary).toContain("fix login");
    expect(p.seen[1]!.at(-1)!.content).toContain("Focus on: the tests");
    expect((await p.api("/api/projects/context", { id })).body.messages).toBe(2);
    expect((await p.api("/api/projects/state", { id, after: 0 })).body.events.some((e: any) => e.kind === "notice" && e.code === "compacted")).toBe(true);
    expect((await p.api("/api/projects/rename", { id, title: "Login\u0007 fix" })).body.title).toBe("Login fix");
  });

  it("a long session summarises its older part by itself and keeps the last messages", async () => {
    const p = await start([]);
    // Summaries answer as summaries, every other step is done.
    p.reply((messages) => (/Summarise this for yourself/.test(messages.at(-1)!.content) ? "SUMMARY-OF-THE-START" : '{"action":"done","message":"ok"}'));
    const id = await p.open();
    for (let i = 1; i <= 6; i++) {
      await p.api("/api/projects/send", { id, text: `part ${i} ${"x".repeat(6000)}` });
      await p.until(id, ["done"]);
    }
    expect(p.seen.some((m) => /Summarise this for yourself/.test(m.at(-1)!.content))).toBe(true);
    const last = p.seen.at(-1)!;
    expect(last[0]!.content).toContain("SUMMARY-OF-THE-START");
    expect(last.at(-1)!.content).toContain("part 6");
    expect((await p.api("/api/projects/state", { id, after: 0 })).body.events.some((e: any) => e.kind === "notice" && e.code === "compacted")).toBe(true);
  });

  it("/btw answers on the side and leaves the conversation as it was", async () => {
    const p = await start(["Because of the cache."]);
    const id = await p.open();
    const r = await p.api("/api/projects/aside", { id, question: "why slow?" });
    expect(r.body.answer).toBe("Because of the cache.");
    expect((await p.api("/api/projects/context", { id })).body.messages).toBe(0);
  });

  it("the project's and the person's instruction files reach the model with the first message", async () => {
    const p = await start([]);
    writeFileSync(join(p.root, "AGENTS.md"), "Always run npm test.");
    writeFileSync(join(bitpullHome(), "BITPULL.md"), "Answer in Italian.");
    const id = await p.open();
    await p.api("/api/projects/send", { id, text: "go" });
    await p.until(id, ["done"]);
    const first = p.seen[0]!.at(-1)!.content;
    expect(first).toContain('<instructions from="AGENTS.md">\nAlways run npm test.');
    expect(first).toContain("Answer in Italian.");
  });
});

describe("keymap", () => {
  it("is read from ~/.bitpull/keybindings.json, and is empty when the file is missing or wrong", async () => {
    const p = await start([]);
    expect((await p.api("/api/quick/keymap")).body.keymap).toEqual({});
    writeFileSync(join(bitpullHome(), "keybindings.json"), '{"ctrl+x ctrl+s": "chat:sendNow", "ctrl+s": null}');
    const r = (await p.api("/api/quick/keymap")).body;
    expect(r.keymap).toEqual({ "ctrl+x ctrl+s": "chat:sendNow", "ctrl+s": null });
    expect(r.file).toBe(join(bitpullHome(), "keybindings.json"));
    writeFileSync(join(bitpullHome(), "keybindings.json"), "not json");
    expect((await p.api("/api/quick/keymap")).body.keymap).toEqual({});
  });
});
