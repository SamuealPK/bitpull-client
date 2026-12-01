import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bitpullHome } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { appendMemory, parseAction, type ProjectOptions } from "../src/projects.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(replies: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-memory-")));
  const seen: string[] = [];
  const model: ProjectOptions["model"] = async (r) => {
    seen.push(r.messages.at(-1)!.content);
    return { content: replies.shift() ?? '{"action":"done","message":"ok"}' };
  };
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" } };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }) } });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body: unknown) => (await (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json()) as any;
  const until = async (id: string, statuses: string[]) => {
    for (let i = 0; i < 400; i++) {
      const st = await api("/api/projects/state", { id });
      if (statuses.includes(st.status)) return st;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error("stuck");
  };
  const open = async (mode = "auto") => (await api("/api/projects/open", { folder: root, model: "m", placement: "mine", mode })).id as string;
  return { root, seen, api, until, open };
}

const remember = (text: string, scope = "project") => JSON.stringify({ action: "remember", text, scope });

describe("memories: the agent proposes, the person decides", () => {
  it("asks even in auto mode, and writes the project's memory into BITPULL.md under Remembered", async () => {
    const p = await start([remember("Use pnpm, not npm")]);
    const id = await p.open("auto");
    await p.api("/api/projects/send", { id, text: "always use pnpm here" });
    const st = await p.until(id, ["waiting"]);
    expect(st.pending).toMatchObject({ type: "memory", memory: "Use pnpm, not npm", scope: "project" });
    expect(existsSync(join(p.root, "BITPULL.md"))).toBe(false);
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true });
    const done = await p.until(id, ["done"]);
    expect(readFileSync(join(p.root, "BITPULL.md"), "utf8")).toBe("## Remembered\n\n- Use pnpm, not npm\n");
    expect(done.events.some((e: any) => e.code === "memory_project")).toBe(true);
    expect(p.seen.at(-1)).toContain("remembered (in the project's instructions)");
  });

  it("uses the instruction file the project already has, and the person may choose every project instead", async () => {
    const p = await start([remember("Answer in Italian"), remember("Tests with vitest")]);
    writeFileSync(join(p.root, "AGENTS.md"), "# Rules\n\nBe brief.\n");
    const id = await p.open("ask");
    await p.api("/api/projects/send", { id, text: "x" });
    let st = await p.until(id, ["waiting"]);
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true, scope: "all" });
    st = await p.until(id, ["waiting"]);
    expect(readFileSync(join(bitpullHome(), "BITPULL.md"), "utf8")).toContain("- Answer in Italian");
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true });
    await p.until(id, ["done"]);
    expect(readFileSync(join(p.root, "AGENTS.md"), "utf8")).toBe("# Rules\n\nBe brief.\n\n## Remembered\n\n- Tests with vitest\n");
    expect(existsSync(join(p.root, "BITPULL.md"))).toBe(false);
  });

  it("writes nothing when the person says no, and never a key", async () => {
    const p = await start([remember("Prefer tabs"), remember("The token is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789")]);
    const id = await p.open("auto");
    await p.api("/api/projects/send", { id, text: "x" });
    const st = await p.until(id, ["waiting"]);
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: false });
    const done = await p.until(id, ["done"]);
    expect(existsSync(join(p.root, "BITPULL.md"))).toBe(false);
    expect(done.events.some((e: any) => e.code === "memory_refused")).toBe(true);
    expect(p.seen.at(-1)).toContain("looks like it holds a key");
  });

  it("adds under the existing section, before the next heading, and never twice", async () => {
    const f = join(realpathSync(mkdtempSync(join(tmpdir(), "bp-mem-"))), "BITPULL.md");
    writeFileSync(f, "# P\n\n## Remembered\n\n- one\n\n## Build\n\nnpm run build\n");
    await appendMemory(f, "two");
    await appendMemory(f, "two");
    expect(readFileSync(f, "utf8")).toBe("# P\n\n## Remembered\n\n- one\n- two\n\n## Build\n\nnpm run build\n");
    expect(parseAction('<action>remember</action><text>Use tabs</text><scope>all</scope>')).toMatchObject({ action: { action: "remember", text: "Use tabs", scope: "all" } });
  });
});
