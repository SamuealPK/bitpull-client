import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startControlServer, UPDATE_IDLE_MS } from "../src/control.js";
import { noteUpdated } from "../src/updatenote.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  vi.useRealTimers();
});

describe("what the person decides and reads about updates (2026-12-16)", () => {
  it("installs nothing by itself once turned off, and keeps the choice", async () => {
    const config: Record<string, unknown> = { folders: [], controlToken: "t", controlPort: 0, lending: {} };
    let saved = 0;
    const server = await startControlServer({ config, client: {}, save: async () => void saved++ } as never, { status: {} } as never, 0);
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, body: object) => fetch(`${base}${path}`, { method: "POST", headers: { "x-bitpull-token": "t", "content-type": "application/json" }, body: JSON.stringify(body) });
    const safe = async () => ((await (await fetch(`${base}/api/update/safe`, { headers: { "x-bitpull-token": "t" } })).json()) as { safe: boolean }).safe;
    expect((await post("/api/update/auto", { on: false })).status).toBe(200);
    expect(config.autoUpdate).toBe(false);
    expect(saved).toBe(1);
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + UPDATE_IDLE_MS + 1000);
    expect(await safe()).toBe(false);
    vi.restoreAllMocks();
    await post("/api/update/auto", { on: true });
    vi.spyOn(Date, "now").mockReturnValue(now + 2 * UPDATE_IDLE_MS + 1000);
    expect(await safe()).toBe(true);
    vi.restoreAllMocks();
    expect((await post("/api/update/auto", { on: "yes" })).status).toBe(400);
    config.updatedTo = "1.68.0";
    await post("/api/update/seen", {});
    expect(config.updatedTo).toBeNull();
  });
  it("says once that the app was updated, never on a new install", () => {
    const old: Parameters<typeof noteUpdated>[0] = { token: "x" };
    expect(noteUpdated(old, "1.68.0")).toBe(true);
    expect(old).toMatchObject({ seenVersion: "1.68.0", updatedTo: "1.68.0" });
    old.updatedTo = null;
    expect(noteUpdated(old, "1.68.0")).toBe(false);
    expect(old.updatedTo).toBeNull();
    expect(noteUpdated(old, "1.68.1") && old.updatedTo).toBe("1.68.1");
    expect(noteUpdated(old, "1.68.0") && old.updatedTo).toBeNull();
    const fresh: Parameters<typeof noteUpdated>[0] = {};
    expect(noteUpdated(fresh, "1.68.0") && fresh.updatedTo).toBeNull();
    expect(noteUpdated({ token: "x" }, "dev")).toBe(false);
  });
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
