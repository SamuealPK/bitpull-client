import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateBoxKeys, newJobKey } from "@bitpull/core";
import { checkKey, fingerprint, forgetKey } from "../src/knownkeys.js";
import { answerKeyRequests, checkRepoAuthor } from "../src/tools.js";

describe("keys remembered the first time (2026-12-07)", () => {
  it("refuses a repo signed later with another key, until the person accepts it", async () => {
    const home = await mkdtemp(join(tmpdir(), "bp-known-"));
    await checkRepoAuthor("r1", "KEY-A", home);
    await checkRepoAuthor("r1", "KEY-A", home);
    await expect(checkRepoAuthor("r1", "KEY-B", home)).rejects.toThrow(/different key .* trust-repo r1/);
    expect(await forgetKey("repo", "r1", home)).toBe(true);
    await checkRepoAuthor("r1", "KEY-B", home);
    expect(fingerprint("KEY-A")).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  });

  it("never gives a job's key to a computer that comes back with another sealing key", async () => {
    const home = await mkdtemp(join(tmpdir(), "bp-known-"));
    const delivered: string[] = [];
    const ctx: any = { home, config: { nodeId: "me", boxKeys: generateBoxKeys() }, client: { deliverJobKey: async (_j: string, n: string, sealed: string) => void delivered.push(`${n}:${sealed.length > 0}`) } };
    const first = generateBoxKeys().publicKey;
    const swapped = generateBoxKeys().publicKey;
    const key = newJobKey();
    await answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-555555555555", keyRequests: [{ nodeId: "n1", boxKey: first }] } as never, key);
    await answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-666666666666", keyRequests: [{ nodeId: "n1", boxKey: swapped }] } as never, key);
    // This computer's own key is known without asking anyone.
    await answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-777777777777", keyRequests: [{ nodeId: "me", boxKey: swapped }] } as never, key);
    expect(delivered).toEqual(["n1:true"]);
    expect(await checkKey("node", "n1", first, home)).toBe("same");
  });
});
