/**
 * Local secrets kept with the system's own protection (2026-12-07): the login token, the computer's private keys, the
 * phone link's key and the tokens of hosting accounts are no longer readable in plain text in ~/.bitpull.
 *
 * One random 32-byte key is kept by the system — the Keychain on macOS, DPAPI on Windows (bound to the Windows user),
 * the Secret Service (GNOME Keyring, KWallet) on Linux — and the secrets in the files are sealed with it (AES-256-GCM,
 * "bpv1:" values). The key is read once when the app starts, so nothing gets slower.
 *
 * Nothing is ever lost: where the system has no such store (a Linux server without a keyring) the files stay as they
 * were; a key is created only while no sealed value exists yet, so a store that fails to answer once never makes a
 * new key that could not open the old values.
 */
import { execFile, spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const PREFIX = "bpv1:";
const SERVICE = "BitPull";
const ACCOUNT = "local-secrets";

/** Where the key is kept: the system's store, or (tests, and computers without one) nowhere. */
export interface KeyStore {
  get(): Promise<Buffer | null>;
  set(key: Buffer): Promise<boolean>;
}

/** Runs a program with text on its standard input (never in its arguments, which other programs can list). */
function withInput(cmd: string, args: string[], input: string, timeout = 15_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    let out = "";
    const timer = setTimeout(() => child.kill(), timeout);
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => resolve({ code: -1, out: "" }));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out });
    });
    child.stdin.end(input);
  });
}

const decode = (s: string | undefined) => {
  const b = Buffer.from(String(s ?? "").trim(), "base64");
  return b.length === 32 ? b : null;
};

export function systemKeyStore(os = platform(), home = ""): KeyStore {
  if (os === "darwin") {
    return {
      get: async () => decode(await exec("security", ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"], { timeout: 15_000 }).then((r) => r.stdout, () => "")),
      // `security -i` reads the command from standard input: the key never appears in the list of processes.
      set: async (key) => (await withInput("security", ["-i"], `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w ${key.toString("base64")}\n`)).code === 0,
    };
  }
  if (os === "win32") {
    // DPAPI: only this Windows user, on this computer, can unprotect it. Kept in a file next to the settings.
    const file = join(home, "vault.dpapi");
    const ps = (script: string, input: string) => withInput("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], input, 30_000);
    const pre = "Add-Type -AssemblyName System.Security; $in = [Console]::In.ReadToEnd().Trim(); ";
    return {
      get: async () => {
        const sealed = await readFile(file, "utf8").catch(() => "");
        if (!sealed) return null;
        return decode((await ps(`${pre}[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in), $null, 'CurrentUser'))`, sealed)).out);
      },
      set: async (key) => {
        const r = await ps(`${pre}[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($in), $null, 'CurrentUser'))`, key.toString("base64"));
        if (r.code !== 0 || !r.out.trim()) return false;
        await writeFile(file, r.out.trim(), { mode: 0o600 });
        return true;
      },
    };
  }
  if (os === "linux") {
    return {
      get: async () => decode(await exec("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT], { timeout: 15_000 }).then((r) => r.stdout, () => "")),
      set: async (key) => (await withInput("secret-tool", ["store", "--label=BitPull local secrets", "service", SERVICE, "account", ACCOUNT], key.toString("base64"))).code === 0,
    };
  }
  return { get: async () => null, set: async () => false };
}

/** Tests: a store in memory (never the real Keychain or keyring). */
export function memoryKeyStore(start: Buffer | null = null): KeyStore & { key: Buffer | null } {
  const s = { key: start, get: async () => s.key, set: async (k: Buffer) => ((s.key = k), true) };
  return s;
}

export const isSealed = (v: unknown): v is string => typeof v === "string" && v.startsWith(PREFIX);

export class Vault {
  private key: Buffer | null = null;
  private ready: Promise<void> | null = null;
  constructor(private store: KeyStore) {}

  /** Reads the key; makes one only when `mayCreate` (nothing sealed exists yet). False when there is none. */
  async open(mayCreate: boolean): Promise<boolean> {
    this.ready ??= (async () => {
      this.key = await this.store.get().catch(() => null);
      if (!this.key && mayCreate) {
        const fresh = randomBytes(32);
        // Written, then read back: only a key the store really keeps is ever used.
        if (await this.store.set(fresh).catch(() => false)) this.key = await this.store.get().catch(() => null);
        if (this.key && !this.key.equals(fresh)) this.key = null;
      }
    })();
    await this.ready;
    return !!this.key;
  }

  get available() {
    return !!this.key;
  }

  /** A secret as it is written to a file: sealed when there is a key, as it is otherwise. */
  seal(value: string | undefined): string | undefined {
    if (value === undefined || !this.key || isSealed(value)) return value;
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([c.update(value, "utf8"), c.final()]);
    return PREFIX + Buffer.concat([iv, c.getAuthTag(), data]).toString("base64");
  }

  /** A secret as read from a file; a sealed one that cannot be opened stays sealed (never lost, never overwritten). */
  open1(value: string | undefined): string | undefined {
    if (!isSealed(value) || !this.key) return value;
    try {
      const raw = Buffer.from(value.slice(PREFIX.length), "base64");
      const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
    } catch {
      return value;
    }
  }
}

let shared: Vault | null = null;
/** The app's vault: the system's store, except in the tests (never the real Keychain) or when BITPULL_NO_VAULT is set. */
export function appVault(home: string): Vault {
  if (!shared) {
    const off = process.env.VITEST || process.env.BITPULL_NO_VAULT;
    shared = new Vault(off ? { get: async () => null, set: async () => false } : systemKeyStore(platform(), home));
  }
  return shared;
}
export const resetAppVaultForTests = (v: Vault | null = null) => {
  shared = v;
};

/**
 * A whole JSON file of secrets (hosting accounts, connectors' logins): `{"bpv1": "…"}` when sealed, plain JSON as
 * before otherwise. A sealed file this computer cannot open reads as empty and is never overwritten.
 */
export async function readSecretJson<T>(file: string, empty: T, home: string): Promise<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return empty;
  }
  const sealed = raw && typeof raw === "object" && !Array.isArray(raw) && isSealed((raw as { bpv1?: unknown }).bpv1) ? (raw as { bpv1: string }).bpv1 : null;
  if (!sealed) return raw as T;
  const v = appVault(home);
  await v.open(false);
  const text = v.open1(sealed);
  if (!text || isSealed(text)) return empty;
  try {
    return JSON.parse(text) as T;
  } catch {
    return empty;
  }
}

/**
 * Writes a file in one step: whoever reads it meanwhile finds the old text or the new one, never an empty or cut one
 * (2026-12-16: read at the wrong moment, the Kaggle accounts looked gone and a finished run was marked as failed).
 */
export async function writeWhole(path: string, text: string): Promise<void> {
  // A link (settings kept elsewhere by the person) stays a link.
  const file = await realpath(path).catch(() => path);
  const part = `${file}.${process.pid}-${randomBytes(4).toString("hex")}.part`;
  try {
    await writeFile(part, text, { mode: 0o600 });
    for (let i = 0; ; i++) {
      try {
        return await rename(part, file);
      } catch (err) {
        // Windows refuses while another program has the file open: for a moment, usually.
        if (i >= 20 || !/^(EPERM|EACCES|EBUSY)$/.test((err as NodeJS.ErrnoException).code ?? "")) throw err;
        await new Promise((r) => setTimeout(r, 25));
      }
    }
  } catch (err) {
    await rm(part, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function writeSecretJson(file: string, value: unknown, home: string, indent = 2): Promise<void> {
  const v = appVault(home);
  const current = await readFile(file, "utf8").catch(() => "");
  const wasSealed = /"bpv1"\s*:\s*"bpv1:/.test(current);
  await v.open(!wasSealed);
  if (wasSealed && !v.available) throw new Error("secrets_locked: the system's key store did not answer; nothing was changed");
  const text = JSON.stringify(value, null, indent);
  await writeWhole(file, v.available ? JSON.stringify({ bpv1: v.seal(text) }) : text);
}
