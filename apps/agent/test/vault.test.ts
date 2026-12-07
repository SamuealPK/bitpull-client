import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { memoryKeyStore, resetAppVaultForTests, Vault } from "../src/vault.js";

describe("local secrets kept with the system's key store (2026-12-07)", () => {
  it("seals and opens secrets with one key the system keeps, and never loses a value", async () => {
    const store = memoryKeyStore();
    const v = new Vault(store);
    expect(await v.open(true)).toBe(true);
    const sealed = v.seal("tok_secret_value")!;
    expect(sealed).toMatch(/^bpv1:/);
    expect(sealed).not.toContain("tok_secret_value");
    expect(v.open1(sealed)).toBe("tok_secret_value");
    expect(v.seal(sealed)).toBe(sealed);
    // Another start of the app reads the same key.
    const again = new Vault(store);
    await again.open(false);
    expect(again.open1(sealed)).toBe("tok_secret_value");
    // The store does not answer and something is sealed: no new key, the value stays sealed as it was.
    const silent = new Vault({ get: async () => null, set: async () => { throw new Error("must not make a key"); } });
    expect(await silent.open(false)).toBe(false);
    expect(silent.open1(sealed)).toBe(sealed);
    expect(silent.seal("plain")).toBe("plain");
    // A key the store does not really keep is never used.
    const forgetful = new Vault({ get: async () => null, set: async () => true });
    expect(await forgetful.open(true)).toBe(false);
  });

  it("the app's settings: plain in the tests' home (no system store there), and readable by older files", async () => {
    const { loadConfig, saveConfig } = await import("../src/config.js");
    const home = await mkdtemp(join(tmpdir(), "bp-vault-"));
    await writeFile(join(home, "config.json"), JSON.stringify({ token: "plain-token" }));
    const cfg = await loadConfig(home);
    expect(cfg.token).toBe("plain-token");
    await saveConfig(cfg, home);
    expect(JSON.parse(await readFile(join(home, "config.json"), "utf8")).token).toBe("plain-token");
  });

  it("writes the token and the private keys sealed, and opens them at the next start", async () => {
    const { loadConfig, saveConfig } = await import("../src/config.js");
    const store = memoryKeyStore();
    resetAppVaultForTests(new Vault(store));
    try {
      const home = await mkdtemp(join(tmpdir(), "bp-vault-"));
      await writeFile(join(home, "config.json"), JSON.stringify({ token: "plain-token" }));
      const cfg = await loadConfig(home);
      const onDisk = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
      expect(onDisk.token).toMatch(/^bpv1:/);
      expect(onDisk.boxKeys.privateKey).toMatch(/^bpv1:/);
      expect(onDisk.boxKeys.publicKey).toBe(cfg.boxKeys.publicKey);
      expect(JSON.stringify(onDisk)).not.toContain(cfg.boxKeys.privateKey);
      resetAppVaultForTests(new Vault(store));
      const again = await loadConfig(home);
      expect(again.token).toBe("plain-token");
      expect(again.boxKeys.privateKey).toBe(cfg.boxKeys.privateKey);
      await saveConfig(again, home);
      expect(JSON.parse(await readFile(join(home, "config.json"), "utf8")).token).toMatch(/^bpv1:/);
    } finally {
      resetAppVaultForTests();
    }
  });
});
