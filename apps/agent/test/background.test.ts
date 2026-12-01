import { mkdtempSync, realpathSync } from "node:fs";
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

async function start(replies: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-bg-")));
  const told: string[] = [];
  const awake = { on: 0, off: 0 };
  const model: ProjectOptions["model"] = async () => {
    await new Promise((r) => setTimeout(r, 60));
    return { content: replies.shift() ?? '{"action":"done","message":"all good"}' };
  };
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, language: "it" };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0, {
    projects: {
      model,
      // The page "goes away" almost at once: a normal agent pauses, a background one goes on.
      pageTimeoutMs: 20,
      modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }),
      notify: (title) => told.push(title),
      keepAwake: () => (awake.on++, () => awake.off++),
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body: unknown) => (await (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json()) as any;
  return { root, api, told, awake };
}

const list = '{"action":"list_dir","path":"."}';

describe("background agents", () => {
  it("go on without the page, keep the computer awake, and notify at the end in the person's language", async () => {
    const p = await start([list, list]);
    const v = await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "auto", background: true });
    expect(v).toMatchObject({ background: true, limits: { steps: 500, minutes: 600, credits: 0 } });
    await p.api("/api/projects/send", { id: v.id, text: "tidy the project" });
    // Nobody looks at the page now.
    await new Promise((r) => setTimeout(r, 900));
    expect(p.told).toEqual(["Agente finito: tidy the project"]);
    expect(p.awake).toEqual({ on: 1, off: 1 });
    const st = await p.api("/api/projects/state", { id: v.id });
    expect(st.status).toBe("done");
  });

  it("a normal agent pauses when the page is not looked at", async () => {
    const p = await start([list, list]);
    const v = await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "auto" });
    await p.api("/api/projects/send", { id: v.id, text: "x" });
    await new Promise((r) => setTimeout(r, 400));
    expect(p.told).toEqual([]);
    expect(p.awake.on).toBe(0);
  });

  it("tells the person when it needs a yes", async () => {
    const p = await start(['{"action":"run","command":"echo hi"}']);
    const v = await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "ask", background: true });
    await p.api("/api/projects/send", { id: v.id, text: "say hi" });
    await new Promise((r) => setTimeout(r, 400));
    expect(p.told).toEqual(["All'agente serve il tuo sì: say hi"]);
  });
});
