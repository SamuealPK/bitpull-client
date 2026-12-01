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

const write = (path: string, content: string) => JSON.stringify({ action: "write_file", path, content });
const done = '{"action":"done","message":"ok"}';

describe("restore points, one per message", () => {
  it("goes back to just before a message: files changed after it take back their content, new ones go, the conversation too", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-restore-")));
    writeFileSync(join(root, "a.txt"), "v0");
    const replies = [write("a.txt", "v1"), done, write("a.txt", "v2"), write("b.txt", "new"), done];
    const lens: number[] = [];
    const model: ProjectOptions["model"] = async (r) => (lens.push(r.messages.length), { content: replies.shift() ?? done });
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
    const id = (await api("/api/projects/open", { folder: root, model: "m", placement: "mine", mode: "edits" })).id;
    await api("/api/projects/send", { id, text: "first" });
    await until(id);
    await api("/api/projects/send", { id, text: "second" });
    await until(id);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("v2");
    const { points } = await api("/api/projects/restore-points", { id });
    expect(points.map((p: any) => [p.text, p.files])).toEqual([["first", ["a.txt"]], ["second", ["a.txt", "b.txt"]]]);
    // Before "second": a.txt as after "first", b.txt gone.
    await api("/api/projects/restore", { id, index: 1 });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("v1");
    expect(existsSync(join(root, "b.txt"))).toBe(false);
    expect((await api("/api/projects/restore-points", { id })).points).toHaveLength(1);
    // Before "first": as it was.
    await api("/api/projects/restore", { id, index: 0 });
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("v0");
    // The conversation went back too: the next message starts with an empty history.
    await api("/api/projects/send", { id, text: "again" });
    await until(id);
    expect(lens.at(-1)).toBe(1);
  });
});
