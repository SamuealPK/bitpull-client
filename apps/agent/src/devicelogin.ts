import { readFile } from "node:fs/promises";
import { hostname, platform } from "node:os";
import { join } from "node:path";
import { CoordinatorClient } from "./client.js";
import { bitpullHome, saveConfig, type Config } from "./config.js";
import { leaveCompany } from "./company.js";

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  interval: number;
  expiresIn: number;
}

/**
 * Logs this computer out of its account: the session is ended on the server and removed here.
 * Lending stops until someone logs in again (with the same or another account). Welcome credits
 * are not given again: the server knows this computer was already used by an account.
 */
export async function logoutComputer(cfg: Config): Promise<{ wasLoggedIn: boolean }> {
  if (!cfg.token) return { wasLoggedIn: false };
  await new CoordinatorClient(cfg.coordinatorUrl, cfg.token).logout().catch(() => undefined);
  delete cfg.token;
  leaveCompany(cfg);
  await saveConfig(cfg);
  return { wasLoggedIn: true };
}

/** Asks the website for a login code; the person approves it there (no password on this computer). */
export async function startDeviceLogin(cfg: Config, via?: "github" | "google" | "apple" | "microsoft" | "email"): Promise<DeviceStart> {
  const base = cfg.coordinatorUrl.replace(/\/+$/, "");
  const res = await fetch(`${base}/public/device/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceName: `${hostname()} (${platform()})` }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<DeviceStart> & { error?: string };
  if (!res.ok || !data.deviceCode) throw new Error(data.error ?? `could not start the login (${res.status})`);
  // The website goes straight to GitHub or Google when the person chose one in the app.
  if (via && via !== "email") data.verificationUrl = `${data.verificationUrl}&via=${via}`;
  return data as DeviceStart;
}

/** Waits until the person approves or denies the code; returns the new session token. */
export async function waitDeviceLogin(cfg: Config, start: DeviceStart, signal?: AbortSignal): Promise<string> {
  const base = cfg.coordinatorUrl.replace(/\/+$/, "");
  const end = Date.now() + start.expiresIn * 1000;
  while (Date.now() < end && !signal?.aborted) {
    await new Promise((r) => setTimeout(r, start.interval * 1000));
    const res = await fetch(`${base}/public/device/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceCode: start.deviceCode }),
    }).catch(() => null);
    if (!res) continue;
    const r = (await res.json().catch(() => ({}))) as { status?: string; token?: string };
    if (r.token) return r.token;
    if (r.status === "denied") throw new Error("The login was denied on the website.");
    if (r.status === "expired") break;
  }
  throw new Error("The code expired. Start the login again.");
}

/** A background agent started before a new login keeps the old account: stop it, the app restarts it. */
export async function restartRunningAgent() {
  try {
    const { pid } = JSON.parse(await readFile(join(bitpullHome(), "agent.json"), "utf8")) as { pid: number };
    if (pid && pid !== process.pid) process.kill(pid);
  } catch {
    /* no agent running */
  }
}
