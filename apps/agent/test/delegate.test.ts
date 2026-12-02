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

async function start(git = true, custom?: (r: Parameters<NonNullable<ProjectOptions["model"]>>[0], saw: string[]) => { content: string }) {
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
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" } };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }) } });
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
  return { root, api, until, coordinatorSaw };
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
    const id2 = (await q.api("/api/projects/open", { folder: q.root, model: "m", placement: "mine", mode: "auto" })).id;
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
