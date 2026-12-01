import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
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

describe("Plan mode", () => {
  it("only reads, refuses changes and commands, and asks for a plan; then the person switches mode and it acts", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-plan-")));
    writeFileSync(join(root, "a.txt"), "hello");
    const replies = [
      '{"action":"read_file","path":"a.txt"}',
      '{"action":"write_file","path":"b.txt","content":"x"}',
      '{"action":"run","command":"touch c.txt"}',
      '{"action":"done","message":"Plan: 1. write b.txt"}',
      '{"action":"write_file","path":"b.txt","content":"x"}',
      '{"action":"done","message":"done"}',
    ];
    const seen: { system: string; last: string }[] = [];
    const model: ProjectOptions["model"] = async (r) => (seen.push({ system: r.system, last: r.messages.at(-1)!.content }), { content: replies.shift()! });
    const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" } };
    const server = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }) } });
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const api = async (path: string, body: unknown) => (await (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json()) as any;
    const until = async (id: string) => {
      for (let i = 0; i < 300; i++) {
        const s = await api("/api/projects/state", { id });
        if (s.status === "done") return s;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error("stuck");
    };
    const id = (await api("/api/projects/open", { folder: root, model: "m", placement: "mine", mode: "plan" })).id;
    await api("/api/projects/send", { id, text: "add b.txt" });
    const st = await until(id);
    expect(seen[0]!.system).toContain("PLAN MODE is on");
    expect(seen[1]!.last).toContain("hello");
    expect(seen[2]!.last).toContain("plan mode: nothing may change");
    expect(seen[3]!.last).toContain("plan mode: nothing may change");
    expect(existsSync(join(root, "b.txt"))).toBe(false);
    expect(existsSync(join(root, "c.txt"))).toBe(false);
    expect(st.events.filter((e: any) => e.code === "plan_only").map((e: any) => e.text)).toEqual(["write_file", "run"]);
    await api("/api/projects/mode", { id, mode: "edits" });
    await api("/api/projects/send", { id, text: "The plan is approved: carry it out." });
    await until(id);
    expect(seen[4]!.system).not.toContain("PLAN MODE");
    expect(existsSync(join(root, "b.txt"))).toBe(true);
  });
});
