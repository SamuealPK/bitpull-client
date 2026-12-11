import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { runAcp } from "../src/acp.js";

// BitPull's agent in editors through the Agent Client Protocol (gap analysis, 2026-12-11).
describe("acp", () => {
  it("answers initialize and refuses unknown methods, over JSON lines", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: any[] = [];
    output.on("data", (b) => { for (const l of String(b).split("\n").filter(Boolean)) lines.push(JSON.parse(l)); });
    const done = runAcp({ folders: [], repos: [] } as never, { config: { folders: [] }, client: {} } as never, { input, output });
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "nope", params: {} })}\n`);
    await new Promise((r) => setTimeout(r, 50));
    input.end();
    await done;
    expect(lines.find((l) => l.id === 1).result).toMatchObject({ protocolVersion: 1, agentInfo: { name: "bitpull" } });
    expect(lines.find((l) => l.id === 2).error.code).toBe(-32601);
  });
});
