import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateBoxKeys, newJobKey } from "@bitpull/core";
import { answerKeyRequests, MAX_KEY_HOLDERS } from "../src/tools.js";

describe("who receives a job's key (2026-12-07)", () => {
  it("never more than MAX_KEY_HOLDERS different computers, whatever the server asks", async () => {
    const delivered: string[] = [];
    const box = generateBoxKeys().publicKey;
    const ctx: any = { home: await mkdtemp(join(tmpdir(), "bp-keys-")), config: { nodeId: "me", boxKeys: generateBoxKeys() }, client: { keyLogLookup: async () => [{ seq: 1, key: box, at: "" }], deliverJobKey: async (_job: string, node: string) => void delivered.push(node) } };
    const key = newJobKey();
    const ask = (ids: string[]) => answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-555555555555", keyRequests: ids.map((nodeId) => ({ nodeId, boxKey: box })) } as never, key);
    await ask(["a", "b", "c"]);
    await ask(["a", "d", "e", "f", "g", "h"]);
    expect(new Set(delivered).size).toBe(MAX_KEY_HOLDERS);
    expect(delivered).not.toContain("g");
    // A computer that already has it can ask again (a lost delivery).
    await ask(["b"]);
    expect(delivered.filter((n) => n === "b")).toHaveLength(2);
  });
});
