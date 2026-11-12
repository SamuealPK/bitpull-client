import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildIndex,
  canonicalJson,
  createAccessPolicy,
  generateNodeKeys,
  listFiles,
  signRelease,
  validateManifest,
  verifyRelease,
} from "../src/index.js";

const manifest = (() => {
  const r = validateManifest({
    name: "demo",
    summary: "Repo di prova per la firma",
    license: "MIT",
    allow: ["**"],
    updated: "2026-11-02",
  });
  if (!r.ok) throw new Error("bad fixture");
  return r.manifest;
})();

describe("signed releases", () => {
  it("canonical JSON ignores key order", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
  });

  it("indexes only shareable files and verifies signatures", async () => {
    const root = await mkdtemp(join(tmpdir(), "bitpull-rel-"));
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/a.ts"), "export const a = 1;\n");
    await writeFile(join(root, "src/leak.ts"), 'const password = "supersecret123";\n');
    await writeFile(join(root, "img.bin"), Buffer.from([0, 1, 2, 3]));
    await writeFile(join(root, ".env"), "X=1\n");

    const files = await buildIndex(root, await listFiles(root), createAccessPolicy(manifest));
    expect(files.map((f) => f.path)).toEqual(["src/a.ts"]);

    const keys = generateNodeKeys();
    const signed = signRelease({ manifest, files }, keys);
    expect(verifyRelease(signed)).toBe(true);
    expect(verifyRelease(signed, generateNodeKeys().publicKey)).toBe(false);

    const tampered = { ...signed, files: [{ ...files[0]!, sha256: "0".repeat(64) }] };
    expect(verifyRelease(tampered)).toBe(false);
    const forged = signRelease({ manifest, files: tampered.files }, generateNodeKeys());
    expect(verifyRelease(forged, keys.publicKey)).toBe(false);
  });
});
