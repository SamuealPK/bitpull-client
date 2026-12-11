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
    let logged: string[] = [];
    const ctx: any = { home, config: { nodeId: "me", boxKeys: generateBoxKeys() }, client: { keyLogLookup: async () => logged.map((key, i) => ({ seq: i + 1, key, at: "" })), deliverJobKey: async (_j: string, n: string, sealed: string) => void delivered.push(`${n}:${sealed.length > 0}`) } };
    const first = generateBoxKeys().publicKey;
    const swapped = generateBoxKeys().publicKey;
    // BitPull's public key log has both keys (2026-12-11).
    logged = [first, swapped];
    const key = newJobKey();
    await answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-555555555555", keyRequests: [{ nodeId: "n1", boxKey: first }] } as never, key);
    await answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-666666666666", keyRequests: [{ nodeId: "n1", boxKey: swapped }] } as never, key);
    // This computer's own key is known without asking anyone.
    await answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-777777777777", keyRequests: [{ nodeId: "me", boxKey: swapped }] } as never, key);
    expect(delivered).toEqual(["n1:true"]);
    expect(await checkKey("node", "n1", first, home)).toBe("same");
  });

  it("never gives a job's key to a computer whose new key is not in BitPull's public key log (2026-12-11)", async () => {
    const home = await mkdtemp(join(tmpdir(), "bp-known-"));
    const delivered: string[] = [];
    const ctx: any = { home, config: { nodeId: "me", boxKeys: generateBoxKeys() }, client: { keyLogLookup: async () => [], deliverJobKey: async (_j: string, n: string) => void delivered.push(n) } };
    const secret = generateBoxKeys().publicKey;
    await answerKeyRequests(ctx, { id: "11111111-2222-3333-4444-555555555555", keyRequests: [{ nodeId: "n9", boxKey: secret }] } as never, newJobKey());
    expect(delivered).toEqual([]);
    // Not remembered either: the real key, once logged, is accepted later.
    expect(await checkKey("node", "n9", "OTHER", home)).toBe("new");
  });
});

