import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { frame, lspSocket, reader } from "../src/lsp.js";

describe("language server messages", () => {
  it("frames and reads messages split in any way", () => {
    const got: string[] = [];
    const read = reader((t) => got.push(t));
    const all = Buffer.concat([frame({ a: 1 }), frame({ b: "è" }), frame({ c: [1, 2] })]);
    for (let i = 0; i < all.length; i += 7) read(all.subarray(i, i + 7));
    expect(got.map((t) => JSON.parse(t))).toEqual([{ a: 1 }, { b: "è" }, { c: [1, 2] }]);
  });
});

// A language server that answers every request with what it was asked.
const fakeServer = join(mkdtempSync(join(tmpdir(), "bp-lsp-")), "echo.cjs");
writeFileSync(
  fakeServer,
  `let buf = Buffer.alloc(0);
process.stdin.on("data", (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const end = buf.indexOf("\\r\\n\\r\\n");
    if (end < 0) return;
    const len = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, end).toString())[1]);
    if (buf.length < end + 4 + len) return;
    const m = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString());
    buf = buf.subarray(end + 4 + len);
    const out = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { echo: m.method, cwd: process.cwd() } }));
    process.stdout.write("Content-Length: " + out.length + "\\r\\n\\r\\n");
    process.stdout.write(out);
  }
});`,
);

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(cfg: { folders: string[]; lsp?: { enabled?: boolean } }) {
  let port = 0;
  const sock = lspSocket({ port: () => port, config: () => ({ controlToken: "tok", ...cfg }), prepare: async () => ({ cmd: process.execPath, args: [fakeServer] }) });
  const server = createServer();
  server.on("upgrade", (req, s, head) => { if (!sock.handleUpgrade(req, s, head)) s.destroy(); });
  server.on("close", () => sock.close());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  servers.push(server);
  port = (server.address() as AddressInfo).port;
  return port;
}

function open(port: number, origin = `http://127.0.0.1:${port}`) {
  return new WebSocket(`ws://127.0.0.1:${port}/api/lsp`, { origin });
}
const closed = (ws: WebSocket) => new Promise<number>((r) => ws.on("close", (code) => r(code)));
const next = (ws: WebSocket, t: string) => new Promise<any>((r) => ws.on("message", (d) => { const m = JSON.parse(String(d)); if (m.t === t) r(m); }));

describe("the language server's socket", () => {
  it("runs the server in an authorised folder and passes messages both ways", async () => {
    const folder = mkdtempSync(join(tmpdir(), "bp-lsp-proj-"));
    const port = await start({ folders: [folder] });
    const ws = open(port);
    await new Promise((r) => ws.on("open", r));
    const ready = next(ws, "status");
    ws.send(JSON.stringify({ t: "auth", token: "tok", folder, server: "typescript" }));
    expect((await ready).state).toBe("ready");
    const answer = next(ws, "msg");
    ws.send(JSON.stringify({ t: "msg", data: { jsonrpc: "2.0", id: 7, method: "initialize", params: {} } }));
    const m = await answer;
    expect(m.data).toMatchObject({ id: 7, result: { echo: "initialize" } });
    expect(m.data.result.cwd.endsWith(folder.split("/").pop()!)).toBe(true);
    ws.close();
  });

  it("refuses a wrong token, a folder that is not authorised, an unknown server, and when turned off", async () => {
    const folder = mkdtempSync(join(tmpdir(), "bp-lsp-proj-"));
    const port = await start({ folders: [folder] });
    const tryAuth = async (auth: object) => {
      const ws = open(port);
      await new Promise((r) => ws.on("open", r));
      const code = closed(ws);
      ws.send(JSON.stringify({ t: "auth", ...auth }));
      return code;
    };
    expect(await tryAuth({ token: "nope", folder, server: "typescript" })).toBe(4401);
    expect(await tryAuth({ token: "tok", folder: tmpdir(), server: "typescript" })).toBe(4403);
    expect(await tryAuth({ token: "tok", folder, server: "cobol" })).toBe(4400);
    const off = await start({ folders: [folder], lsp: { enabled: false } });
    const ws = open(off);
    await new Promise((r) => ws.on("open", r));
    const code = closed(ws);
    ws.send(JSON.stringify({ t: "auth", token: "tok", folder, server: "typescript" }));
    expect(await code).toBe(4409);
  });

  it("only answers the dashboard's own page", async () => {
    const port = await start({ folders: [] });
    const ws = open(port, "https://evil.example");
    const err = await new Promise<string>((r) => ws.on("error", (e) => r(e.message)));
    expect(err).toMatch(/403/);
  });
});
