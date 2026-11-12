import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hostname, platform } from "node:os";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** The operating system's stable hardware id of this computer. */
async function machineId(): Promise<string | null> {
  try {
    if (platform() === "darwin") {
      const { stdout } = await exec("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"]);
      return /"IOPlatformUUID" = "([^"]+)"/.exec(stdout)?.[1] ?? null;
    }
    if (platform() === "win32") {
      const { stdout } = await exec("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"]);
      return /MachineGuid\s+REG_SZ\s+(\S+)/.exec(stdout)?.[1] ?? null;
    }
    for (const f of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      const id = (await readFile(f, "utf8").catch(() => "")).trim();
      if (id) return id;
    }
  } catch {
    /* fall through */
  }
  return null;
}

let cached: string | null = null;

/**
 * One-way fingerprint of this computer, so that the free allowance is given once per
 * device. The hardware id itself never leaves the computer; the coordinator hashes this
 * value again with its own secret key before storing it.
 */
export async function deviceHash(): Promise<string> {
  if (cached) return cached;
  const id = (await machineId()) ?? `fallback:${platform()}:${hostname()}`;
  cached = createHash("sha256").update(`bitpull-device-v1:${id}`).digest("hex");
  return cached;
}
