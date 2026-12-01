import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bitpullHome } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import type { ProjectOptions } from "../src/projects.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(replies: string[], hooks: object) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-hooks-")));
  mkdirSync(join(root, ".bitpull"), { recursive: true });
  writeFileSync(join(root, ".bitpull", "hooks.json"), JSON.stringify(hooks));
  const seen: string[] = [];
  const model: ProjectOptions["model"] = async (r) => (seen.push(r.messages.at(-1)!.content), { content: replies.shift() ?? '{"action":"done","message":"ok"}' });
  const config: any = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" } };
  const server = await startControlServer({ config, client: {}, save: async () => {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }) } });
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
  return { root, seen, api, until, config };
}

describe("hooks of the agent", () => {
  it("a project's hooks run only after the person's yes to that file; afterFileEdit, beforeCommand and stop", async () => {
    const p = await start(
      [
        '{"action":"write_file","path":"a.txt","content":"x"}',
        '{"action":"run","command":"echo forbidden"}',
        '{"action":"done","message":"first done"}',
        '{"action":"write_file","path":"ok.txt","content":"fixed"}',
        '{"action":"done","message":"really done"}',
      ],
      {
        afterFileEdit: [{ command: "echo edited {path} >> edits.log" }],
        beforeCommand: [{ command: 'case "$BITPULL_COMMAND" in *forbidden*) exit 3;; esac' }],
        stop: [{ command: "test -f ok.txt" }],
      },
    );
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "auto" })).id;
    await p.api("/api/projects/send", { id, text: "go" });
    const st = await p.until(id, ["waiting"]);
    expect(st.pending).toMatchObject({ type: "tool", tool: "project hooks (.bitpull/hooks.json)" });
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: true });
    const end = await p.until(id, ["done"]);
    expect(readFileSync(join(p.root, "edits.log"), "utf8")).toContain("edited a.txt");
    expect(p.seen.find((x) => x.includes("blocked this command"))).toBeTruthy();
    // The stop hook failed once (no ok.txt): the agent went on and fixed it.
    expect(p.seen.find((x) => x.includes("A stop hook of the person failed"))).toBeTruthy();
    expect(existsSync(join(p.root, "ok.txt"))).toBe(true);
    expect(end.events.filter((e: any) => e.kind === "assistant").map((e: any) => e.text)).toEqual(["really done"]);
    expect(p.config.trustedHooks).toHaveLength(1);
  });

  it("without the yes, the project's hooks do not run", async () => {
    const p = await start(['{"action":"write_file","path":"a.txt","content":"x"}'], { afterFileEdit: [{ command: "touch hooked" }] });
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "auto" })).id;
    await p.api("/api/projects/send", { id, text: "go" });
    const st = await p.until(id, ["waiting"]);
    await p.api("/api/projects/approve", { id, action: st.pending.id, approved: false });
    await p.until(id, ["done"]);
    expect(existsSync(join(p.root, "a.txt"))).toBe(true);
    expect(existsSync(join(p.root, "hooked"))).toBe(false);
  });

  it("the person's own hooks (~/.bitpull/hooks.json) run without asking", async () => {
    mkdirSync(bitpullHome(), { recursive: true });
    writeFileSync(join(bitpullHome(), "hooks.json"), JSON.stringify({ afterFileEdit: [{ command: "touch own-hook" }] }));
    try {
      const p = await start(['{"action":"write_file","path":"a.txt","content":"x"}'], {});
      const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "auto" })).id;
      await p.api("/api/projects/send", { id, text: "go" });
      await p.until(id, ["done"]);
      expect(existsSync(join(p.root, "own-hook"))).toBe(true);
    } finally {
      writeFileSync(join(bitpullHome(), "hooks.json"), "{}");
    }
  });
});
