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

async function start(rules: { instructions?: string; privacy?: boolean; agentsAsk?: boolean; noKaggle?: boolean }, reply?: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-teamrules-")));
  const seen: string[] = [];
  const model: ProjectOptions["model"] = async (r) => (seen.push(r.messages[0]!.content), { content: (seen.length === 1 && reply) || '{"action":"done","message":"ok"}' });
  const client = { teams: async () => ({ teams: [{ id: "t1", name: "Acme", rules }] }) };
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, token: "logged-in" };
  const server = await startControlServer({ config, client } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }) } });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body: unknown) => (await (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json()) as any;
  return { root, api, seen };
}

describe("a shared group's rules in Projects", () => {
  it("privacy mode: only models on the person's computers or the group's", async () => {
    const p = await start({ privacy: true });
    const paid = await p.api("/api/projects/open", { folder: p.root, model: "claude", paid: true, remoteConfirmed: true });
    expect(paid.error).toBe("team_privacy_mode: Acme");
    const network = await p.api("/api/projects/open", { folder: p.root, model: "llama", placement: "auto", remoteConfirmed: true });
    expect(network.error).toBe("team_privacy_mode: Acme");
    expect((await p.api("/api/projects/open", { folder: p.root, model: "group:custom:x/y", placement: "auto", remoteConfirmed: true })).id).toBeTruthy();
    expect((await p.api("/api/projects/open", { folder: p.root, model: "llama", placement: "mine" })).id).toBeTruthy();
    expect((await p.api("/api/projects/commit-message", { folder: p.root, model: "claude", paid: true, remoteConfirmed: true })).error).toBe("team_privacy_mode: Acme");
  });

  it("the group's guidance goes to every agent as instructions", async () => {
    const p = await start({ instructions: "Use pnpm. Never commit to main." });
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine" })).id;
    await p.api("/api/projects/send", { id, text: "go" });
    for (let i = 0; i < 100 && !p.seen.length; i++) await new Promise((r) => setTimeout(r, 20));
    expect(p.seen[0]).toContain('<instructions from="shared group Acme">\nUse pnpm. Never commit to main.\n</instructions>');
  });

  it("a company that wants agents to ask: Auto asks before a file changes, and cannot be chosen", async () => {
    const p = await start({ agentsAsk: true }, '{"action":"write_file","path":"a.txt","content":"x"}');
    const s = await p.api("/api/projects/open", { folder: p.root, model: "llama", placement: "mine", mode: "auto" });
    expect(s.mode).toBe("ask");
    expect((await p.api("/api/projects/mode", { id: s.id, mode: "auto" })).error).toBe("project_company_asks: Acme");
    await p.api("/api/projects/send", { id: s.id, text: "write it" });
    let v: any;
    for (let i = 0; i < 100 && !v?.pending; i++) { await new Promise((r) => setTimeout(r, 30)); v = await p.api("/api/projects/state", { id: s.id, after: 0 }); }
    expect(v.pending?.type).toBe("write");
  });

  it("a company that does not allow Kaggle: nothing goes there, also when BitPull does not answer", async () => {
    const { kaggleAllowed } = await import("../src/kaggle.js");
    const ctx = { config: { token: "t" }, client: { teams: async () => ({ teams: [{ id: "1", name: "Acme", company: true, rules: { noKaggle: true } }] }) } } as any;
    await expect(kaggleAllowed(ctx)).rejects.toThrow("kaggle_company: Acme");
    ctx.client.teams = async () => { throw new Error("offline"); };
    await expect(kaggleAllowed(ctx)).rejects.toThrow("kaggle_company: Acme");
  });
});
