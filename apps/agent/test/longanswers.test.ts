import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoordinatorClient } from "../src/client.js";
import { startControlServer } from "../src/control.js";
import { passingProblem } from "../src/projects.js";

// 2026-12-25: a file that took more than five minutes to write was thrown away, charged and asked again, four times.
const servers: Server[] = [];
afterEach(() => { vi.useRealTimers(); for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); } });

type Res = import("node:http").ServerResponse;
async function client(answer: (path: string, res: Res) => void) {
  const server = createServer((req, res) => { req.resume(); req.on("end", () => answer(req.url!, res)); });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return new CoordinatorClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "t");
}
const ask = { model: "m", messages: [{ role: "user" as const, content: "x" }] };
const line = (res: Res, o: object) => res.write(`${JSON.stringify(o)}\n`);
const done = { t: "done", model: "m", content: "ciao", toolCalls: [{ name: "write_file", arguments: { path: "a", content: "è".repeat(200_000) } }], cost: 1 };

describe("a paid model's answer", () => {
  it("can take twenty minutes, as long as the server gives signs of life", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let res!: Res;
    const opened = new Promise<void>((ok) => void client((_p, r) => { res = r; line(r, { t: "wait" }); ok(); }).then((c) => { answer = c.aiChat(ask); answer.catch(() => {}); }));
    let answer!: Promise<unknown>;
    await opened;
    for (let i = 0; i < 20; i++) {
      line(res, { t: "wait" });
      // The line really arrives, then a minute passes.
      await new Promise((r) => setImmediate(() => setImmediate(() => setImmediate(r))));
      await new Promise((r) => { const at = Date.now(); const spin = () => (Date.now() - at > 15 ? r(null) : setImmediate(spin)); spin(); });
      vi.advanceTimersByTime(60_000);
    }
    line(res, done);
    res.end();
    expect(await answer).toMatchObject({ content: "ciao", toolCalls: [{ name: "write_file" }] });
  });

  it("gives up on silence, and on an answer without its end: both are asked again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const silent = await client((_p, r) => { line(r, { t: "wait" }); });
    const a = silent.aiChat(ask).catch((e) => e);
    await new Promise((r) => { const at = Date.now(); const spin = () => (Date.now() - at > 100 ? r(null) : setImmediate(spin)); spin(); });
    vi.advanceTimersByTime(91_000);
    expect(passingProblem(await a)).toBe(true);
    vi.useRealTimers();
    const broken = await client((_p, r) => { line(r, { t: "text", text: "a" }); r.end(); });
    expect(passingProblem(await broken.aiChat(ask).catch((e) => e))).toBe(true);
  });

  it("puts together a long line that arrives in pieces cut inside a letter", async () => {
    const c = await client((_p, r) => {
      const all = Buffer.from(`${JSON.stringify(done)}\n`);
      for (let i = 0; i < all.length; i += 65_537) r.write(all.subarray(i, i + 65_537));
      r.end();
    });
    expect((await c.aiChat(ask)).toolCalls![0]!.arguments.content).toBe("è".repeat(200_000));
  });

  it("says the server's refusal with its code, and Stop closes the connection so the model stops too", async () => {
    const refused = await client((_p, r) => { line(r, { t: "error", error: "needs_paid_credits", status: 402, message: "no" }); r.end(); });
    await expect(refused.aiChat(ask)).rejects.toMatchObject({ status: 402, code: "needs_paid_credits" });
    let closed!: () => void;
    const gone = new Promise<void>((r) => (closed = r));
    const stop = new AbortController();
    const c = await client((_p, r) => { r.on("close", closed); line(r, { t: "wait" }); setTimeout(() => stop.abort(), 20); });
    await expect(c.aiChat(ask, stop.signal)).rejects.toThrow();
    await gone;
  });

  it("asks the old way a server that does not have it yet", async () => {
    const paths: string[] = [];
    const c = await client((p, r) => { paths.push(p); r.writeHead(p === "/v1/ai/chat" ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(p === "/v1/ai/chat" ? { content: "old" } : { error: "not_found" })); });
    expect((await c.aiChat(ask)).content).toBe("old");
    expect(paths).toEqual(["/v1/ai/agent/stream", "/v1/ai/chat"]);
  });
});

it("a picture described with nothing is asked once more with more room, then said, never passed on empty", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-look-")));
  writeFileSync(join(root, "a.png"), "x");
  const looks: number[] = [];
  const answers = [{ content: "", cutOff: true }, { content: "A red motorcycle" }, { content: "" }];
  const aiChat = async (b: { maxTokens: number }) => (looks.push(b.maxTokens), { cost: 0.001, ...answers.shift()! });
  const replies = ['{"action":"view_image","path":"a.png"}', '{"action":"view_image","path":"a.png"}', '{"action":"done","message":"ok"}'];
  const seen: string[] = [];
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, language: "en" };
  const server = await startControlServer({ config, client: { aiChat } } as never, {} as never, 0, { projects: { model: async (r) => (seen.push(r.messages.at(-1)!.content), { content: replies.shift()! }), pageTimeoutMs: 60_000, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }), notify: () => {}, keepAwake: () => () => {} } });
  servers.push(server);
  const api = async (path: string, body: unknown) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json() as Promise<any>;
  const s = await api("/api/projects/open", { folder: root, model: "m", placement: "auto", mode: "auto", paid: true, remoteConfirmed: true });
  await api("/api/projects/send", { id: s.id, text: "go" });
  for (let i = 0; i < 200 && (await api("/api/projects/state", { id: s.id })).status !== "done"; i++) await new Promise((r) => setTimeout(r, 25));
  expect(looks).toEqual([6000, 20_000, 6000]);
  expect(seen[1]).toContain("A red motorcycle");
  expect(seen[2]).toContain("empty answer");
});
