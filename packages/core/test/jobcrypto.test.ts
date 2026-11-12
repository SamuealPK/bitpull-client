import { describe, expect, it } from "vitest";
import { decryptJson, encryptJson, generateBoxKeys, newJobKey, openJobKey, resultCommitment, sealJobKey } from "../src/index.js";

describe("end-to-end job encryption", () => {
  it("only the chosen node opens the job key and reads the payload", () => {
    const node = generateBoxKeys();
    const other = generateBoxKeys();
    const key = newJobKey();
    const payload = encryptJson(key, { image: "python:3.12", inputs: { "a.txt": "c2VncmV0bw==" } });
    expect(payload).not.toContain("python");

    const sealed = sealJobKey(key, node.publicKey);
    expect(openJobKey(sealed, node).equals(key)).toBe(true);
    expect(() => openJobKey(sealed, other)).toThrow();
    expect(decryptJson(openJobKey(sealed, node), payload)).toEqual({ image: "python:3.12", inputs: { "a.txt": "c2VncmV0bw==" } });
  });

  it("rejects tampered ciphertext and commits to results", () => {
    const key = newJobKey();
    const blob = Buffer.from(encryptJson(key, { x: 1 }), "base64");
    blob[20] = blob[20]! ^ 1;
    expect(() => decryptJson(key, blob.toString("base64"))).toThrow();
    expect(resultCommitment(key, { b: 1, a: 2 })).toBe(resultCommitment(key, { a: 2, b: 1 }));
    expect(resultCommitment(key, { a: 1 })).not.toBe(resultCommitment(newJobKey(), { a: 1 }));
  });
});
