import { mkdtempSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { actionByName, APP_ACTIONS, ApprovalQueue, mcpNeedsApproval } from "../src/actions.js";
import { NO_AI_LIMITS } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { createMcpServer, type McpApprover } from "../src/mcp.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** A stand-in for the BitPull app: it records which routes the MCP server reached. */
async function fakeApp() {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "job-1", status: "running" }));
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  return { seen, port: (server.address() as AddressInfo).port };
}

async function mcpWith(port: number, approve?: McpApprover, approvalWaitMs?: number) {
  const ctx: any = { config: { controlPort: port, controlToken: "local-control-token-1234567890" }, client: {}, save: async () => undefined, home: mkdtempSync(join(tmpdir(), "bp-mcp-home-")) };
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(ctx, { approve, approvalWaitMs }).connect(serverSide);
  const ai = new Client({ name: "Tricked AI", version: "0.0.0" });
  await ai.connect(clientSide);
  return { ai, ctx };
}
const textOf = (r: any) => (r.content as { text: string }[])[0]!.text;

describe("sensitive MCP tools wait for the person", () => {
  it("knows which steps need a click", () => {
    expect(mcpNeedsApproval(actionByName("start_preview")!, { folder: "/x" })).toBe(true);
    expect(mcpNeedsApproval(actionByName("preview_job")!, { id: "x" })).toBe(false);
    expect(mcpNeedsApproval(actionByName("set_lending_rules")!, { maxCpus: 2 })).toBe(false);
    expect(mcpNeedsApproval(actionByName("set_lending_rules")!, { enabled: true })).toBe(true);
    expect(mcpNeedsApproval(actionByName("authorize_folder")!, { path: "/x" })).toBe(true);
    for (const name of ["start_preview", "publish_site", "template_publish", "cloud_agent_start", "create_site_service", "claim_database", "unpublish_site", "site_domain_remove", "connect_account_page", "open_payment_page", "lend_for_a_while", "authorize_folder"]) {
      const a = actionByName(name);
      expect(a, name).toBeTruthy();
      expect(mcpNeedsApproval(a!, {}), name).toBe(true);
    }
    // Every action an MCP client reaches is either read-only, a plain change, or gated.
    expect(APP_ACTIONS.filter((a) => a.level === "sensitive" && a.mcp !== false).length).toBeGreaterThan(5);
  });

  it("does not run a sensitive tool without approval, and runs it after", async () => {
    const app = await fakeApp();
    const asked: string[] = [];
    let answer: "approved" | "denied" | "timeout" = "denied";
    const { ai } = await mcpWith(app.port, async ({ action, client }) => (asked.push(`${action.name}:${client}`), answer));

    const denied = await ai.callTool({ name: "bitpull_projects", arguments: { action: "start_preview", folder: "/tmp/site" } });
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toMatch(/denied/);
    const late = await (answer = "timeout", ai.callTool({ name: "bitpull_projects", arguments: { action: "start_preview", folder: "/tmp/site" } }));
    expect(textOf(late)).toMatch(/must approve this in the BitPull app: approval requested/);
    expect(app.seen.filter((r) => r.includes("/api/preview/auto"))).toEqual([]);

    answer = "approved";
    // An old client still calling the old name reaches the same step, with the same approval.
    const ok = await ai.callTool({ name: "bitpull_start_preview", arguments: { folder: "/tmp/site" } });
    expect(ok.isError).toBeFalsy();
    expect(app.seen).toContain("POST /api/preview/auto");
    expect(asked).toEqual(["start_preview:Tricked AI", "start_preview:Tricked AI", "start_preview:Tricked AI"]);

    // A read and a plain change ask nobody.
    await ai.callTool({ name: "bitpull_projects", arguments: { action: "preview_job", id: "job-1" } });
    await ai.callTool({ name: "bitpull_lending", arguments: { action: "set_lending_rules", maxCpus: 2 } });
    expect(asked.length).toBe(3);
    // Turning lending on opens the computer to others: asked.
    answer = "denied";
    await ai.callTool({ name: "bitpull_lending", arguments: { action: "set_lending_rules", enabled: true } });
    expect(asked.at(-1)).toBe("set_lending_rules:Tricked AI");
    await ai.close();
  });

  it("asks in the app, through the real local server: denied, not answered, approved", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "bp-approve-folder-")));
    const config: any = {
      controlToken: "local-control-token-1234567890",
      token: "session-token-abcdefghijklmnop",
      controlPort: 0,
      nodeId: "node-1",
      coordinatorUrl: "https://example.test",
      folders: [],
      repos: [],
      cacheMax: 3,
      answerWaitMinutes: 10,
      language: "en",
      lending: { enabled: false, paused: false, containers: false, sandbox: "auto", maxCpus: 2, maxMemoryMb: 2048, gpu: "none", models: [], serveModels: false, idleMinutes: 0, onlyOnAc: false, hours: null, aiLimits: NO_AI_LIMITS, keepAwake: true },
    };
    const ctx: any = { config, home: mkdtempSync(join(tmpdir(), "bp-approve-home-")), save: async () => undefined, client: { loggedIn: false } };
    const node: any = { status: { online: true }, tick: async () => undefined };
    const server = await startControlServer(ctx, node, 0, { scheduler: { everyMs: 0 } as never });
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    const api = async (path: string, body?: unknown) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": config.controlToken }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: (await res.json()) as any };
    };
    // Nobody asks the person for something that does not need it.
    expect((await api("/api/approvals/request", { action: "preview_job", args: { id: "x" } })).status).toBeGreaterThanOrEqual(400);

    const ctxPort = { ...ctx, config: { ...config, controlPort: port } };
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createMcpServer(ctxPort, { approvalWaitMs: 20_000 }).connect(serverSide);
    const ai = new Client({ name: "Tricked AI", version: "0.0.0" });
    await ai.connect(clientSide);
    const nextApproval = async () => {
      for (let i = 0; i < 100; i++) {
        const list = (await api("/api/approvals")).body.approvals;
        if (list.length) return list[0];
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error("no approval shown");
    };

    // Denied: nothing changes.
    const first = ai.callTool({ name: "bitpull_setup", arguments: { action: "authorize_folder", path: folder } });
    const shown = await nextApproval();
    expect(shown).toMatchObject({ kind: "mcp", action: "authorize_folder", client: "Tricked AI" });
    expect(shown.args).toContain(folder);
    expect((await api("/api/approvals/answer", { id: shown.id, answer: "deny" })).status).toBe(200);
    expect((await first).isError).toBe(true);
    expect(config.folders).toEqual([]);
    // Answered once only.
    expect((await api("/api/approvals/answer", { id: shown.id, answer: "approve" })).status).toBeGreaterThanOrEqual(400);

    // Approved: done.
    const second = ai.callTool({ name: "bitpull_setup", arguments: { action: "authorize_folder", path: folder } });
    await api("/api/approvals/answer", { id: (await nextApproval()).id, answer: "approve" });
    expect((await second).isError).toBeFalsy();
    expect(config.folders).toEqual([folder]);
    await ai.close();

    // Not answered in time: the AI is told the approval was requested, and nothing runs.
    const [c2, s2] = InMemoryTransport.createLinkedPair();
    await createMcpServer(ctxPort, { approvalWaitMs: 1200 }).connect(s2);
    const ai2 = new Client({ name: "Tricked AI", version: "0.0.0" });
    await ai2.connect(c2);
    const timedOut = await ai2.callTool({ name: "bitpull_setup", arguments: { action: "remove_folder", path: folder } }).catch((e) => e);
    // remove_folder is a plain change: it runs. Lending for a while is never automatic.
    expect(timedOut.isError).toBeFalsy();
    const lend = await ai2.callTool({ name: "bitpull_lending", arguments: { action: "lend_for_a_while", hours: 1 } });
    expect(lend.isError).toBe(true);
    expect(textOf(lend)).toMatch(/approval requested/);
    expect((await api("/api/approvals")).body.approvals).toEqual([]);
    await ai2.close();
  }, 30_000);

  it("expires and answers each approval once", async () => {
    let now = 1000;
    const q = new ApprovalQueue(() => now);
    const a = q.request({ kind: "mcp", action: "start_preview", args: "x".repeat(5000) }, 5000);
    expect(a.args!.length).toBeLessThan(1600);
    expect(q.pending().map((x) => x.id)).toEqual([a.id]);
    // "scripts" only means something for a template.
    expect(q.answer(a.id, "scripts").answer).toBe("approve");
    expect(() => q.answer(a.id, "deny")).toThrow(/approval_not_found/);
    const b = q.request({ kind: "template", folder: "/f" }, 5000);
    now += 6000;
    expect(q.state(b.id)).toBe("expired");
    expect(() => q.answer(b.id, "approve")).toThrow(/approval_not_found/);
    expect(q.pending()).toEqual([]);
  });
});
