
import { join } from "node:path";
import { bitpullHome } from "./config.js";
import { readSecretJson, writeSecretJson } from "./vault.js";
import { ToolError } from "./tools.js";

/**
 * Gmail, Calendar and Drive (2026-12-29). Google does not let an app register itself, as the other connectors do: it
 * wants a client made in its console. Two ways, the same code:
 * - the person's own, made in Google's "personal mode" on one page: only for their account, no review by Google;
 * - BitPull's, once Google has verified it: given by the website, then connecting is one click.
 * A desktop client's "secret" is not confidential by Google's own rules; the person's stays on this computer anyway.
 */
export const GOOGLE_SETUP = "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true";
export interface GoogleClient { client_id: string; client_secret: string }
const file = () => join(bitpullHome(), "google-client.json");
const valid = (c: Partial<GoogleClient> | null | undefined): c is GoogleClient => /^[\w.-]{3,200}\.apps\.googleusercontent\.com$/.test(c?.client_id ?? "") && /^[\w-]{10,200}$/.test(c?.client_secret ?? "");

let site = "";
export const setGoogleSite = (url: string) => void (site = url);
let ours: { at: number; client: GoogleClient | null } | null = null;
async function bitpulls(): Promise<GoogleClient | null> {
  if (!site || process.env.VITEST) return null;
  if (ours && Date.now() - ours.at < 3600_000) return ours.client;
  const c = await fetch(new URL("/api/google-apps-client", site), { signal: AbortSignal.timeout(6000) }).then((r) => (r.ok ? (r.json() as Promise<{ client: GoogleClient | null }>) : null)).catch(() => null);
  ours = { at: Date.now(), client: valid(c?.client) ? c.client : null };
  return ours.client;
}
export async function googleClient(): Promise<GoogleClient | null> {
  const own = await readSecretJson<GoogleClient | null>(file(), null, bitpullHome());
  return valid(own) ? own : bitpulls();
}
/** The two values from Google's page, or the whole file it downloads. */
export async function saveGoogleClient(b: { id?: unknown; secret?: unknown }) {
  let c: Partial<GoogleClient> = { client_id: String(b.id ?? "").trim(), client_secret: String(b.secret ?? "").trim() };
  if (c.client_id!.startsWith("{")) {
    try {
      const j = JSON.parse(c.client_id!) as { installed?: GoogleClient; web?: GoogleClient };
      c = j.installed ?? j.web ?? {};
    } catch {
      c = {};
    }
  }
  if (!valid(c)) throw new ToolError("integration_google_bad_client");
  await writeSecretJson(file(), { client_id: c.client_id, client_secret: c.client_secret }, bitpullHome(), 1);
  return { ready: true };
}
