import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlServer } from "../src/control.js";
import type { ProjectOptions } from "../src/projects.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(git = true, custom?: (r: Parameters<NonNullable<ProjectOptions["model"]>>[0], saw: string[]) => { content: string } | Promise<{ content: string }>, more: ProjectOptions = {}, config: Record<string, unknown> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-delegate-")));
  if (git) {
    const g = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "pipe" });
    g("init", "-q", "-b", "main");
    g("config", "user.email", "test@example.com");
    g("config", "user.name", "Test");
    writeFileSync(join(root, "README.md"), "# app\n");
    g("add", "-A");
    g("commit", "-qm", "first");
  }
  const coordinatorSaw: string[] = [];
  // One scripted model for everybody: sub-agents write their part; the coordinator delegates, merges, ends.
  const model: ProjectOptions["model"] = async (r) => {
    if (custom) return custom(r, coordinatorSaw);
    const first = r.messages.find((m) => m.role === "user")!.content;
    const turns = r.messages.filter((m) => m.role === "assistant").length;
    const part = /Your part: "([^"]+)"/.exec(first);
    if (part) return { content: turns === 0 ? JSON.stringify({ action: "write_file", path: `${part[1]}.txt`, content: part[1] }) : JSON.stringify({ action: "done", message: `${part[1]} written` }) };
    coordinatorSaw.push(r.messages.at(-1)!.content);
    if (turns === 0) return { content: JSON.stringify({ action: "delegate", tasks: [{ title: "api", prompt: "write api" }, { title: "page", prompt: "write page" }], shared: "names: orders" }) };
    if (turns === 1) return { content: JSON.stringify({ action: "merge_agents" }) };
    return { content: JSON.stringify({ action: "done", message: "all done" }) };
  };
  const full = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, ...config };
  const server = await startControlServer({ config: full, client: {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }), saveSubagents: async () => undefined, ...more } });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body?: unknown) => (await (await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: body ? JSON.stringify(body) : undefined })).json()) as any;
  const until = async (id: string, statuses: string[], ms = 15_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const st = await api("/api/projects/state", { id });
      if (statuses.includes(st.status)) return st;
      if (Date.now() > end) throw new Error(`stuck in ${st.status}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { root, api, until, coordinatorSaw, config: full as typeof full & { subagents?: any } };
}

describe("a coordinator and its sub-agents", () => {
  it("splits the work after a yes, waits for each sub-agent in its own worktree, and merges after another yes", async () => {
    const p = await start();
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "edits" })).id;
    await p.api("/api/projects/send", { id, text: "build orders" });
    let st = await p.until(id, ["waiting"]);
    expect(st.pending).toMatchObject({ type: "delegate", tasks: ["api", "page"] });
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true });
    st = await p.until(id, ["waiting"]);
    expect(st.pending).toMatchObject({ type: "merge", tasks: ["api", "page"] });
    // The sub-agents worked in their copies: nothing in the project yet; they are listed under the coordinator.
    expect(existsSync(join(p.root, "api.txt"))).toBe(false);
    const list = (await p.api("/api/projects")).sessions;
    expect(list.filter((x: any) => x.parent === id).map((x: any) => x.title).sort()).toEqual(["api", "page"]);
    expect(p.coordinatorSaw[1]).toContain('<sub_agent title="api" status="done"');
    expect(p.coordinatorSaw[1]).toContain("api written");
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true });
    await p.until(id, ["done"]);
    expect(readFileSync(join(p.root, "api.txt"), "utf8")).toBe("api");
    expect(readFileSync(join(p.root, "page.txt"), "utf8")).toBe("page");
    expect(p.coordinatorSaw[2]).toContain("api: merged");
    expect(p.coordinatorSaw[2]).toContain("page: merged");
  });

  it("without git, or when the person says no, the coordinator is told to do the work itself", async () => {
    const p = await start(false);
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "edits" })).id;
    await p.api("/api/projects/send", { id, text: "build" });
    await p.until(id, ["done"]);
    expect(p.coordinatorSaw[1]).toContain("needs a git repository");

    const q = await start();
    const id2 = (await q.api("/api/projects/open", { folder: q.root, model: "m", placement: "mine", mode: "edits" })).id;
    await q.api("/api/projects/send", { id: id2, text: "build" });
    const st = await q.until(id2, ["waiting"]);
    await q.api("/api/projects/approve", { id: id2, action: st.pending.id, approved: false });
    await q.until(id2, ["done", "waiting"]);
    expect(q.coordinatorSaw[1]).toContain("did not want sub-agents");
  });

  it("/multitask starts sub-agents without a yes, and a sub-agent can split its part once more (merged into its own copy)", async () => {
    const write = (name: string) => JSON.stringify({ action: "write_file", path: `${name}.txt`, content: name });
    const p = await start(true, (r, saw) => {
      const first = r.messages.find((m) => m.role === "user")!.content;
      const turns = r.messages.filter((m) => m.role === "assistant").length;
      const part = /Your part: "([^"]+)"/.exec(first)?.[1];
      if (part === "api") {
        saw.push(`api:${r.messages.at(-1)!.content}`);
        if (turns === 0) return { content: write("api") };
        if (turns === 1) return { content: JSON.stringify({ action: "delegate", tasks: [{ title: "api-a", prompt: "a" }, { title: "api-b", prompt: "b" }] }) };
        if (turns === 2) return { content: JSON.stringify({ action: "merge_agents" }) };
        return { content: JSON.stringify({ action: "done", message: "api with two parts" }) };
      }
      if (part) return { content: turns === 0 ? write(part) : JSON.stringify({ action: "done", message: `${part} written` }) };
      saw.push(r.messages.at(-1)!.content);
      if (turns === 0) return { content: JSON.stringify({ action: "delegate", tasks: [{ title: "api", prompt: "api" }, { title: "page", prompt: "page" }] }) };
      if (turns === 1) return { content: JSON.stringify({ action: "merge_agents" }) };
      return { content: JSON.stringify({ action: "done", message: "all done" }) };
    });
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "edits" })).id;
    await p.api("/api/projects/send", { id, text: "build orders", multitask: true });
    // Only the merges ask: the api sub-agent's (its two parts into its copy), then the coordinator's.
    const end = Date.now() + 20_000;
    const asked: string[] = [];
    for (;;) {
      const list = (await p.api("/api/projects")).sessions as { id: string; status: string; title: string }[];
      for (const x of list.filter((x) => x.status === "waiting")) {
        const st = await p.api("/api/projects/state", { id: x.id });
        if (!st.pending) continue;
        asked.push(`${st.pending.type}:${(st.pending.tasks ?? []).join(",")}`);
        await p.api("/api/projects/approve", { id: x.id, action: st.pending.id, approved: true });
      }
      if ((await p.api("/api/projects/state", { id })).status === "done") break;
      if (Date.now() > end) throw new Error(`stuck: ${JSON.stringify(list)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(p.coordinatorSaw[0]).toContain("/multitask");
    expect(asked).toEqual(["merge:api-a,api-b", "merge:api,page"]);
    for (const f of ["api", "api-a", "api-b", "page"]) expect(readFileSync(join(p.root, `${f}.txt`), "utf8")).toBe(f);
    const list = (await p.api("/api/projects")).sessions as { id: string; parent?: string; title: string }[];
    const api = list.find((x) => x.title === "api")!;
    expect(list.filter((x) => x.parent === api.id).map((x) => x.title).sort()).toEqual(["api-a", "api-b"]);
  });

  it("stops at three levels", async () => {
    const p = await start(true, (r) => {
      const turns = r.messages.filter((m) => m.role === "assistant").length;
      const last = r.messages.at(-1)!.content;
      if (/levels down cannot start more/.test(last)) return { content: JSON.stringify({ action: "done", message: "deepest" }) };
      if (turns === 0) return { content: JSON.stringify({ action: "delegate", tasks: [{ title: `t${Math.random()}`, prompt: "x" }, { title: `u${Math.random()}`, prompt: "y" }] }) };
      return { content: JSON.stringify({ action: "done", message: "ok" }) };
    });
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "edits" })).id;
    await p.api("/api/projects/send", { id, text: "deep", multitask: true });
    await p.until(id, ["done"], 30_000);
    const list = (await p.api("/api/projects")).sessions as { id: string; parent?: string }[];
    // 2 + 4 + 8 would be 14: the total stops at 12, and nobody at the third level delegates.
    expect(list.length - 1).toBeLessThanOrEqual(12);
    const depth = (x: { parent?: string }): number => (x.parent ? 1 + depth(list.find((y) => y.id === x.parent)!) : 0);
    expect(Math.max(...list.map(depth))).toBe(3);
  });
});

/** A paid main model, two cheaper ones of the same maker, one of another, and a model on the person's computer. */
const MODELS = {
  own: [
    { model: "gemma4:12b", name: "Gemma 4 12B", tasks: ["chat"], group: false, available: true },
    { model: "qwen3.5:4b", name: "Qwen 3.5 4B", tasks: ["chat"], group: false, available: true },
  ],
  paid: [
    { id: "opus", name: "Claude Opus", provider: "Anthropic", modality: "chat", creditsPerMillionInputTokens: 50, creditsPerMillionOutputTokens: 250, available: true },
    { id: "sonnet", name: "Claude Sonnet", provider: "Anthropic", modality: "chat", creditsPerMillionInputTokens: 30, creditsPerMillionOutputTokens: 150, available: true },
    { id: "haiku", name: "Claude Haiku", provider: "Anthropic", modality: "chat", creditsPerMillionInputTokens: 10, creditsPerMillionOutputTokens: 50, available: true },
    { id: "other", name: "Cheap One", provider: "Elsewhere", modality: "chat", creditsPerMillionInputTokens: 1, creditsPerMillionOutputTokens: 1, available: true },
  ],
};
const THREE = [{ title: "find", prompt: "find", level: "light" }, { title: "tests", prompt: "tests", level: "normal" }, { title: "pay", prompt: "pay" }];

describe("a model for each sub-agent", () => {
  type Saw = { part: string; model: string; paid: boolean };
  async function setup(o: { light?: (r: any) => void; models?: unknown; config?: Record<string, unknown>; tasks?: unknown[]; more?: ProjectOptions } = {}) {
    const used: Saw[] = [];
    const p = await start(
      true,
      (r, saw) => {
        const first = r.messages.find((m) => m.role === "user")!.content;
        const part = /Your part: "([^"]+)"/.exec(first)?.[1];
        const turns = r.messages.filter((m) => m.role === "assistant").length;
        if (part) {
          used.push({ part, model: r.model, paid: r.paid });
          o.light?.(r);
          return { content: turns === 0 ? JSON.stringify({ action: "write_file", path: `${part}.txt`, content: r.model }) : JSON.stringify({ action: "done", message: `${part} done` }) };
        }
        saw.push(r.messages.at(-1)!.content);
        return { content: turns === 0 ? JSON.stringify({ action: "delegate", tasks: o.tasks ?? THREE }) : JSON.stringify({ action: "done", message: "end" }) };
      },
      { modelInfo: async (_m, paid) => ({ size: "large", creditsPerMillion: paid ? 150 : 1 }), chatModels: async () => (o.models ?? MODELS) as never, ...o.more },
      o.config,
    );
    const open = async (mode: string, main: "paid" | "own" | "community" = "paid") =>
      (await p.api("/api/projects/open", { folder: p.root, remoteConfirmed: true, mode, ...(main === "paid" ? { model: "opus", modelName: "Claude Opus", paid: true } : { model: "main-own", modelName: "Mine", placement: main === "own" ? "mine" : "auto" }) })).id as string;
    const modelOf = (part: string) => [...new Set(used.filter((u) => u.part === part).map((u) => u.model))];
    return { ...p, used, open, modelOf };
  }

  it("in Auto mode starts by itself: easy parts free or cheaper, the rest with the person's model", async () => {
    const p = await setup();
    const id = await p.open("auto");
    await p.api("/api/projects/send", { id, text: "go" });
    const st = await p.until(id, ["done", "waiting"]);
    expect(st.status).toBe("done");
    expect(p.modelOf("find")).toEqual(["gemma4:12b"]);
    expect(p.used.find((u) => u.part === "find")!.paid).toBe(false);
    // No model on the computer is big enough for ordinary code: the best of the cheaper ones of the same maker.
    expect(p.modelOf("tests")).toEqual(["sonnet"]);
    // No level given: as hard, never lighter by mistake.
    expect(p.modelOf("pay")).toEqual(["opus"]);
    expect(st.events.filter((e: any) => e.code === "delegated").map((e: any) => e.text)).toEqual(["find · Gemma 4 12B", "tests · Claude Sonnet", "pay · Claude Opus"]);
  });

  it("in the other modes proposes the models, and the person may change them and have it remembered", async () => {
    const p = await setup();
    const id = await p.open("edits");
    await p.api("/api/projects/send", { id, text: "go" });
    const st = await p.until(id, ["waiting"]);
    expect(st.pending.parts).toEqual([
      { title: "find", level: "light", model: "own:gemma4:12b" },
      { title: "tests", level: "normal", model: "paid:sonnet" },
      { title: "pay", level: "hard", model: "main" },
    ]);
    expect(st.pending.models[0]).toMatchObject({ key: "main", name: "Claude Opus", own: false });
    expect(st.pending.models.find((m: any) => m.key === "own:gemma4:12b")).toMatchObject({ own: true, leaves: false, upTo: 0 });
    // Only what was offered, one for each part.
    for (const models of [["main", "main"], ["main", "main", "paid:unknown"]]) expect((await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true, models })).error).toBeTruthy();
    expect((await p.api("/api/projects/state", { id })).status).toBe("waiting");
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true, models: ["paid:other", "paid:sonnet", "main"], remember: true });
    await p.until(id, ["done"]);
    expect(p.modelOf("find")).toEqual(["other"]);
    expect(p.config.subagents.models).toEqual({ light: "paid:other" });
    expect(await p.api("/api/projects/subagents")).toEqual({ choice: "auto", models: { light: "paid:other" } });
    expect(await p.api("/api/projects/subagents", { choice: "same", forget: true })).toEqual({ choice: "same", models: {} });
  });

  it("never sends the project out by itself when the agent works on the person's computers", async () => {
    // Even with a paid model remembered.
    const p = await setup({ config: { subagents: { models: { light: "paid:haiku" } } } });
    const id = await p.open("auto", "own");
    await p.api("/api/projects/send", { id, text: "go" });
    await p.until(id, ["done"]);
    expect(new Set(p.used.map((u) => u.model))).toEqual(new Set(["main-own"]));

    const q = await setup();
    const id2 = await q.open("edits", "own");
    await q.api("/api/projects/send", { id: id2, text: "go" });
    const st = await q.until(id2, ["waiting"]);
    const body = { id: id2, action: st.pending.id, approved: true, models: ["paid:haiku", "main", "main"] };
    expect((await q.api("/api/projects/approve", body)).error).toContain("project_needs_remote_confirmation");
    await q.api("/api/projects/approve", { ...body, remoteConfirmed: true });
    await q.until(id2, ["done"]);
    expect(q.modelOf("find")).toEqual(["haiku"]);
  });

  it("always my model, always ask, and a community model", async () => {
    const same = await setup({ config: { subagents: { choice: "same" } } });
    const a = await same.open("auto");
    await same.api("/api/projects/send", { id: a, text: "go" });
    await same.until(a, ["done"]);
    expect(new Set(same.used.map((u) => u.model))).toEqual(new Set(["opus"]));

    const ask = await setup({ config: { subagents: { choice: "ask" } } });
    const b = await ask.open("auto");
    await ask.api("/api/projects/send", { id: b, text: "go" });
    expect((await ask.until(b, ["waiting", "done"])).pending?.type).toBe("delegate");

    const net = await setup();
    const c = await net.open("auto", "community");
    await net.api("/api/projects/send", { id: c, text: "go" });
    expect((await net.until(c, ["waiting", "done"])).pending?.type).toBe("delegate");
  });

  it("goes on with the person's model when the lighter one fails", async () => {
    const p = await setup({ light: (r) => { if (r.model === "gemma4:12b") throw new Error("out of memory"); } });
    const id = await p.open("auto");
    await p.api("/api/projects/send", { id, text: "go" });
    const st = await p.until(id, ["done"]);
    expect(p.modelOf("find")).toEqual(["gemma4:12b", "opus"]);
    expect(st.events.find((e: any) => e.code === "sub_fallback").text).toBe("find: Gemma 4 12B → Claude Opus");
    expect(p.coordinatorSaw[1]).toContain('<sub_agent title="find" status="done"');
  });

  it("sub-agents keep working while only the coordinator is open, and their questions reach it", async () => {
    const p = await start(
      true,
      async (r) => {
        const part = /Your part: "([^"]+)"/.exec(r.messages.find((m) => m.role === "user")!.content)?.[1];
        const turns = r.messages.filter((m) => m.role === "assistant").length;
        if (part) {
          await new Promise((done) => setTimeout(done, 250));
          return { content: turns < 4 ? JSON.stringify({ action: "list_dir", path: "." }) : turns === 4 ? JSON.stringify({ action: "write_file", path: `${part}.txt`, content: "x" }) : JSON.stringify({ action: "done", message: "ok" }) };
        }
        return { content: turns === 0 ? JSON.stringify({ action: "delegate", tasks: [{ title: "a", prompt: "a" }, { title: "b", prompt: "b" }] }) : JSON.stringify({ action: "done", message: "end" }) };
      },
      { pageTimeoutMs: 400 },
    );
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "ask" })).id;
    await p.api("/api/projects/send", { id, text: "go", multitask: true });
    const asked = new Set<string>();
    const end = Date.now() + 15_000;
    for (;;) {
      const st = await p.api("/api/projects/state", { id });
      if (st.status === "done") break;
      for (const w of st.waiting) {
        const c = await p.api("/api/projects/state", { id: w.id });
        if (!c.pending) continue;
        asked.add(w.title);
        await p.api("/api/projects/approve", { id: w.id, action: c.pending.id, approved: true });
      }
      if (Date.now() > end) throw new Error("stuck");
      await new Promise((done) => setTimeout(done, 30));
    }
    expect([...asked].sort()).toEqual(["a", "b"]);
  });
});

describe("merging the sub-agents' work in Auto mode", () => {
  // `say` writes the coordinator's merge action; `part` may make a sub-agent fail.
  const auto = async (merge: object, part?: (title: string) => void, config: Record<string, unknown> = {}, open: object = { model: "m", placement: "mine" }, delegate: object = {}) => {
    const p = await start(true, (r, saw) => {
      const title = /Your part: "([^"]+)"/.exec(r.messages.find((m) => m.role === "user")!.content)?.[1];
      const turns = r.messages.filter((m) => m.role === "assistant").length;
      if (title) {
        if (turns > 0) part?.(title);
        return { content: JSON.stringify(turns === 0 ? { action: "write_file", path: `${title}.txt`, content: title } : { action: "done", message: "ok" }) };
      }
      saw.push(r.messages.at(-1)!.content);
      return { content: JSON.stringify(turns === 0 ? { action: "delegate", tasks: [{ title: "api", prompt: "a" }, { title: "page", prompt: "b" }], ...delegate } : turns === 1 ? { action: "merge_agents", ...merge } : { action: "done", message: "end" }) };
    }, {}, config);
    const id = (await p.api("/api/projects/open", { folder: p.root, mode: "auto", remoteConfirmed: true, ...open })).id as string;
    await p.api("/api/projects/send", { id, text: "go" });
    return { ...p, id, st: await p.until(id, ["done", "waiting"]) };
  };

  it("happens by itself when every part is finished", async () => {
    const p = await auto({});
    expect(p.st.status).toBe("done");
    for (const f of ["api", "page"]) expect(readFileSync(join(p.root, `${f}.txt`), "utf8")).toBe(f);
  });

  it("asks when the person asked for it, in the request or with always ask", async () => {
    const p = await auto({ ask: true });
    expect(p.st.pending).toMatchObject({ type: "merge", tasks: ["api", "page"] });
    expect(existsSync(join(p.root, "api.txt"))).toBe(false);
    await p.api("/api/projects/approve", { id: p.id, action: p.st.pending.id, approved: false });
    await p.until(p.id, ["done"]);
    expect(existsSync(join(p.root, "api.txt"))).toBe(false);

    const q = await auto({}, undefined, { subagents: { choice: "ask" } });
    expect(q.st.pending.type).toBe("delegate");
    await q.api("/api/projects/approve", { id: q.id, action: q.st.pending.id, approved: true });
    expect((await q.until(q.id, ["done", "waiting"])).pending?.type).toBe("merge");

    // The split too, when they asked to see it first.
    expect((await auto({}, undefined, {}, undefined, { ask: true })).st.pending?.type).toBe("delegate");
  });

  it("asks when a part was not finished, and says which", async () => {
    const p = await auto({}, (title) => { if (title === "page") throw new Error("broken"); });
    expect(p.st.pending).toMatchObject({ type: "merge", unfinished: ["page"] });
    expect(existsSync(join(p.root, "page.txt"))).toBe(false);
  });

  it("a conflict leaves the project as it was", async () => {
    const p = await start(true, (r, saw) => {
      const title = /Your part: "([^"]+)"/.exec(r.messages.find((m) => m.role === "user")!.content)?.[1];
      const turns = r.messages.filter((m) => m.role === "assistant").length;
      if (title) return { content: JSON.stringify(turns === 0 ? { action: "write_file", path: "same.txt", content: title } : { action: "done", message: "ok" }) };
      saw.push(r.messages.at(-1)!.content);
      return { content: JSON.stringify(turns === 0 ? { action: "delegate", tasks: [{ title: "a", prompt: "a" }, { title: "b", prompt: "b" }] } : turns === 1 ? { action: "merge_agents" } : { action: "done", message: "end" }) };
    });
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "auto" })).id;
    await p.api("/api/projects/send", { id, text: "go" });
    await p.until(id, ["done"]);
    expect(p.coordinatorSaw[2]).toContain("a: merged");
    expect(p.coordinatorSaw[2]).toContain("b: not merged, conflicts in same.txt");
    expect(readFileSync(join(p.root, "same.txt"), "utf8")).toBe("a");
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: p.root }).toString()).toBe("");
  });
});
