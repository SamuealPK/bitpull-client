import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { LspClient } from "../src/javadebug.js";

// Java debugging through jdtls (gap analysis, 2026-12-11): the small LSP client that asks jdtls for the debug server.
describe("Java debug: LSP client", () => {
  it("sends requests, answers the server's own requests, and waits for ServiceReady", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const proc = Object.assign(new EventEmitter(), { stdin, stdout });
    const lsp = new LspClient(proc as never);
    const frame = (o: object) => { const b = JSON.stringify({ jsonrpc: "2.0", ...o }); stdout.write(`Content-Length: ${Buffer.byteLength(b)}\r\n\r\n${b}`); };
    const sent: any[] = [];
    stdin.on("data", (d: Buffer) => { for (const part of d.toString().split(/Content-Length: \d+\r\n\r\n/).filter(Boolean)) sent.push(JSON.parse(part)); });
    const answer = lsp.request("workspace/executeCommand", { command: "vscode.java.startDebugSession", arguments: [] });
    const ready = lsp.waitReady(5000);
    await new Promise((r) => setTimeout(r, 10));
    frame({ id: 99, method: "workspace/configuration", params: { items: [{}, {}] } });
    frame({ method: "language/status", params: { type: "ServiceReady", message: "ServiceReady" } });
    frame({ id: sent[0].id, result: 5005 });
    await ready;
    expect(await answer).toBe(5005);
    await new Promise((r) => setTimeout(r, 10));
    expect(sent.find((m) => m.id === 99)).toMatchObject({ result: [null, null] });
  });
});
