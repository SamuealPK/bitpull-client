import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startControlServer, UPDATE_IDLE_MS } from "../src/control.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  vi.useRealTimers();
});

describe("an update never restarts the app in the middle of the person's work", () => {
  it("is safe only after a long time without using BitPull, and never with a lent job running", async () => {
    const config = { folders: [], controlToken: "t", controlPort: 0, lending: {} };
    const node = { status: { worker: { state: "waiting", completed: 0 } } };
    const server = await startControlServer({ config, client: {}, save: async () => {} } as never, node as never, 0);
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const safe = async () => (await (await fetch(`${base}/api/update/safe`, { headers: { "x-bitpull-token": "t" } })).json()) as { safe: boolean; awayMinutes: number; terminals: number; agents: number; jobs: number };
    expect((await fetch(`${base}/api/update/safe`)).status).toBe(401);
    // The page was just used: not now.
    await fetch(`${base}/api/ide/vscode`, { headers: { "x-bitpull-token": "t" } });
    expect(await safe()).toMatchObject({ safe: false, awayMinutes: 0, terminals: 0, agents: 0, jobs: 0 });
    // Asking does not count as using it: after the quiet time, it is safe.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + UPDATE_IDLE_MS + 1000);
    expect((await safe()).safe).toBe(true);
    // A lent job is running: not even then.
    (node.status.worker as Record<string, unknown>).currentJob = { id: "j", kind: "llm", since: "" };
    expect(await safe()).toMatchObject({ safe: false, jobs: 1 });
  });
});
