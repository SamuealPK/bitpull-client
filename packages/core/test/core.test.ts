import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createAccessPolicy,
  detectLicense,
  draftManifest,
  extractExports,
  listFiles,
  normalizeRepoPath,
  scanForSecrets,
  scanText,
  validateManifest,
} from "../src/index.js";

const valid = {
  name: "auth-jwt-express",
  summary: "Autenticazione JWT per Express con refresh token",
  license: "MIT",
  allow: ["src/**"],
  updated: "2026-11-02",
};

describe("manifest", () => {
  it("accepts a valid manifest and fills defaults", () => {
    const r = validateManifest(valid);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.deny).toEqual([]);
  });

  it("rejects missing licence and empty module descriptions", () => {
    const r = validateManifest({ ...valid, license: "", modules: [{ path: "a.ts", does: "" }] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.some((e) => e.startsWith("license"))).toBe(true);
      expect(r.errors.some((e) => e.startsWith("modules.0.does"))).toBe(true);
    }
  });
});

describe("access policy", () => {
  const policy = createAccessPolicy({ allow: ["**"], deny: ["secret/**"] });

  it("blocks path traversal and absolute paths", () => {
    expect(normalizeRepoPath("../etc/passwd")).toBeNull();
    expect(normalizeRepoPath("/etc/passwd")).toBeNull();
    expect(normalizeRepoPath("C:\\Windows")).toBeNull();
    expect(normalizeRepoPath("./src//a.ts")).toBe("src/a.ts");
    expect(policy("src/../../x")).toBe(false);
  });

  it("always hides credentials, even when allowed", () => {
    expect(policy(".env")).toBe(false);
    expect(policy("config/.env.production")).toBe(false);
    expect(policy("keys/server.pem")).toBe(false);
    expect(policy(".git/config")).toBe(false);
    expect(policy("node_modules/x/index.js")).toBe(false);
  });

  it("applies the manifest's allow and deny lists", () => {
    expect(policy("src/a.ts")).toBe(true);
    expect(policy("secret/plan.md")).toBe(false);
    const narrow = createAccessPolicy({ allow: ["src/**"], deny: [] });
    expect(narrow("README.md")).toBe(false);
    expect(narrow("bitpull.json")).toBe(true);
  });
});

describe("secret scanner", () => {
  it("finds real credentials and masks them", () => {
    const text = [
      'const key = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345";',
      "AWS=AKIAABCDEFGHIJKLMNOP",
      'password = "hunter2hunter2"',
      "-----BEGIN OPENSSH PRIVATE KEY-----",
    ].join("\n");
    const f = scanText("a.ts", text);
    expect(f.map((x) => x.rule)).toEqual(["anthropic-api-key", "aws-access-key", "hardcoded-credential", "private-key"]);
    expect(f[0]?.preview).not.toContain("abcdefghijklmnop");
  });

  it("ignores placeholders and env lookups", () => {
    const text = ['password = "changeme"', 'api_key: "<your-key>"', "const t = process.env.TOKEN"].join("\n");
    expect(scanText("a.ts", text)).toEqual([]);
  });
});

describe("folder scan and draft", () => {
  it("lists files, drafts a manifest and blocks published secrets", async () => {
    const root = await mkdtemp(join(tmpdir(), "bitpull-core-"));
    await mkdir(join(root, "src"));
    await mkdir(join(root, "node_modules/x"), { recursive: true });
    await writeFile(join(root, "src/index.ts"), "export function signToken() {}\nexport class Auth {}\n");
    await writeFile(join(root, "src/leak.ts"), 'export const k = "ghp_abcdefghijklmnopqrstuvwxyz0123456789AB";\n');
    await writeFile(join(root, ".env"), "TOKEN=abc\n");
    await writeFile(join(root, "LICENSE"), "MIT License\n\nPermission is hereby granted, free of charge...");
    await writeFile(join(root, "node_modules/x/index.js"), "x");

    const files = await listFiles(root);
    expect(files.map((f) => f.path)).toEqual([".env", "LICENSE", "src/index.ts", "src/leak.ts"]);

    const draft = await draftManifest(root, files, new Date("2026-11-02T10:00:00Z"));
    expect(draft.license).toBe("MIT");
    expect(draft.languages).toEqual(["typescript"]);
    expect(draft.entrypoints).toEqual(["src/index.ts"]);
    expect(draft.modules[0]).toEqual({ path: "src/index.ts", does: "", exports: ["signToken", "Auth"] });
    expect(draft.updated).toBe("2026-11-02");

    const findings = await scanForSecrets(root, files, createAccessPolicy(draft));
    expect(findings.map((f) => `${f.file}:${f.rule}`)).toEqual(["src/leak.ts:github-token"]);
  });

  it("extracts exports for python and recognises licences", () => {
    expect(extractExports("a.py", "def run():\n  pass\nclass Job:\n  pass\ndef _hidden(): pass\n")).toEqual(["run", "Job"]);
    expect(detectLicense("Apache License, Version 2.0")).toBe("Apache-2.0");
    expect(detectLicense("nothing here")).toBe("");
  });
});
