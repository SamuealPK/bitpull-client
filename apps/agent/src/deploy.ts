import { readLink } from "./websync.js";
import { readSecretJson, writeSecretJson } from "./vault.js";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import {
  DomainError,
  fillWorkerAnnotations,
  isVercelDeploymentId,
  isWorkerVersionId,
  liveWorkerVersion,
  maskSecrets,
  normalizeHostname,
  record,
  registeredDomain,
  SITE_VERSIONS_MAX,
  SITE_VERSIONS_SHOWN,
  workerAnnotations,
  workerVersionList,
  type DnsRecord,
  type DomainState,
  type SiteVersion,
  type WorkerDeployment,
  type WorkerVersionItem,
  connectorEntries,
  isCustomConnectorId,
} from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { cleanEnv, isSecretPath } from "./projects.js";
import { PORTABLE_NODE, prepareCommand } from "./toolpath.js";
import { ToolError } from "./tools.js";
import { describe as describeFinding, securityCheck, SecurityCheckError, type Finding } from "./securitycheck.js";

/**
 * Publishing a site and creating its services on the person's OWN accounts (Cloudflare, Vercel, Supabase,
 * Neon, Upstash), or on free temporary ones the person claims (Neon, Upstash). The keys the person pastes
 * stay on this computer (~/.bitpull/accounts.json, readable only by them): BitPull's server never sees
 * them, nor the site's files. Every call goes from this computer straight to the provider.
 */

export type Provider = "bitpull" | "cloudflare" | "vercel" | "supabase" | "neon" | "upstash";
export const PROVIDERS: Record<Provider, { kind: "hosting" | "database" | "redis"; name: string; tokenUrl: string; signupUrl: string; instant: boolean; needsEmail?: boolean }> = {
  // Hosted by BitPull itself: no account or key of the person's own, only their BitPull login.
  bitpull: { kind: "hosting", name: "BitPull", tokenUrl: "https://bitpull.cloud/for/creators", signupUrl: "https://bitpull.cloud/signup", instant: false },
  cloudflare: {
    kind: "hosting",
    name: "Cloudflare",
    // Prefilled: the token page opens with the one permission needed (Workers Scripts: Edit) already chosen.
    tokenUrl: `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify([{ key: "workers_scripts", type: "edit" }, { key: "account_settings", type: "read" }]))}&accountId=*&zoneId=all&name=${encodeURIComponent("BitPull")}`,
    signupUrl: "https://dash.cloudflare.com/sign-up",
    instant: false,
  },
  vercel: { kind: "hosting", name: "Vercel", tokenUrl: "https://vercel.com/account/tokens", signupUrl: "https://vercel.com/signup", instant: false },
  supabase: { kind: "database", name: "Supabase", tokenUrl: "https://supabase.com/dashboard/account/tokens", signupUrl: "https://supabase.com/dashboard/sign-up", instant: false },
  neon: { kind: "database", name: "Neon", tokenUrl: "https://console.neon.tech/app/settings/api-keys", signupUrl: "https://console.neon.tech/signup", instant: true },
  upstash: { kind: "redis", name: "Upstash", tokenUrl: "https://console.upstash.com/account/api", signupUrl: "https://console.upstash.com/login", instant: true, needsEmail: true },
};
export const isProvider = (p: unknown): p is Provider => typeof p === "string" && p in PROVIDERS;

interface Account {
  token: string;
  email?: string;
  /** Who the key belongs to, to show: an account, team or organisation name. */
  label: string;
  accountId?: string;
  org?: string;
  connectedAt: string;
}

const accountsFile = () => join(bitpullHome(), "accounts.json");
const sitesFile = () => join(bitpullHome(), "sites.json");

async function readJson<T>(file: string, empty: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return empty;
  }
}
/** Hosting accounts' keys: sealed with the system's key store when there is one (vault.ts, 2026-12-07). */
async function writeSecret(file: string, value: unknown) {
  await mkdir(bitpullHome(), { recursive: true, mode: 0o700 });
  await writeSecretJson(file, value, bitpullHome());
  await chmod(file, 0o600).catch(() => undefined);
}

const loadAccounts = () => readSecretJson<Partial<Record<Provider, Account>>>(accountsFile(), {}, bitpullHome());

/** The connected accounts, without their keys. */
/** What BitPull's own hosting needs from the logged-in BitPull account (set by the dashboard). */
export interface HostingClient {
  hostingStart(body: { site?: string; name: string; manifest: Record<string, { hash: string; size: number }> }): Promise<{ site: string; jwt: string; buckets: string[][]; uploadUrl: string }>;
  hostingFinish(body: { site: string; completion: string; files: number; bytes: number; spa: boolean; server?: ServerPart }): Promise<{ site: string; url: string; expiresAt?: string | null; backend?: { migrations: string[] } }>;
  hostingDomainAdd?(site: string, hostname: string): Promise<DomainState & { site: string }>;
  hostingDomainCheck?(hostname: string): Promise<DomainState & { site: string }>;
  hostingDomainRemove?(hostname: string): Promise<unknown>;
  hostingVersions?(site: string, limit?: number): Promise<{ versions: SiteVersion[] }>;
  hostingRollback?(site: string, version: string): Promise<{ already?: boolean }>;
  statsCreate?(label: string): Promise<{ id: string }>;
  machineQuote?(): Promise<{ available: boolean; creditsPerHour: number; creditsPerMonth: number; paidCredits: number }>;
  machineStart?(body: { site?: string; name: string; kind: MachineKind; bytes: number }): Promise<{ site: string; upload: string }>;
  machineFinish?(site: string): Promise<{ site: string; url: string }>;
  /** The account's connectors (names only), and the values of some, for one local project (device login only). */
  connectorsAccount?(): Promise<{ connectors: { id: string; name: string; secrets: string[]; public: string[] }[] }>;
  connectorDeviceSecrets?(connectorIds: string[], projectRef: string): Promise<{ connectors: { id: string; name: string; values: Record<string, string>; public: string[] }[]; missing: string[] }>;
  /** A site on BitPull's hosting: the server sets these connectors' keys on its Worker (nothing comes back). */
  connectorsHosted?(site: string, connectorIds: string[]): Promise<{ connectors: { id: string; secrets: string[] }[]; missing: string[] }>;
  readonly baseUrl?: string;
}
let hostingClient: () => HostingClient | null = () => null;

/** The server part of an app with BitPull's backend: its bundled code and its database migrations. */
export interface ServerPart {
  /** JavaScript: one bundled module. Python: the .py files of server/, entry.py first. */
  script: string;
  migrations: { name: string; sql: string }[];
  language?: "js" | "python";
  modules?: { name: string; text: string; binary?: boolean }[];
}

/** Whether a folder is an "App with BitPull backend" (bitpull.json says so). */
export async function hasBackend(folder: string): Promise<boolean> {
  return (await readJson<{ backend?: boolean }>(join(folder, "bitpull.json"), {})).backend === true;
}
export const backendLanguage = async (folder: string) => (await readJson<{ language?: string }>(join(folder, "bitpull.json"), {})).language ?? "js";

/** Servers published on a machine BitPull rents: PHP, and from 1.68.0 Node.js, Python, Ruby and Go ("machine" in bitpull.json). */
export const MACHINE_KINDS = ["php", "node", "python", "ruby", "go"] as const;
export type MachineKind = (typeof MACHINE_KINDS)[number];
export async function machineKind(folder: string): Promise<MachineKind | null> {
  const b = await readJson<{ language?: string; machine?: string }>(join(folder, "bitpull.json"), {});
  if (b.language === "php") return "php";
  return MACHINE_KINDS.find((k) => k === b.machine) ?? null;
}
/** The server a folder has, from its files: what it needs to run on a machine. */
export async function detectMachine(folder: string): Promise<MachineKind | null> {
  const has = (f: string) => stat(join(folder, f)).then((s) => s.isFile(), () => false);
  if (await has("index.php")) return "php";
  if (await has("go.mod")) return "go";
  if ((await has("config.ru")) || ((await has("Gemfile")) && (await has("app.rb")))) return "ruby";
  if ((await has("requirements.txt")) || (await has("pyproject.toml"))) if ((await has("main.py")) || (await has("app.py")) || (await has("Procfile")) || (await has("start.sh"))) return "python";
  const pkg = await readJson<{ scripts?: Record<string, string> }>(join(folder, "package.json"), {});
  return pkg.scripts?.start ? "node" : null;
}
/** Writes the choice in bitpull.json, keeping what is there. */
export async function chooseMachine(folder: string): Promise<MachineKind> {
  const kind = await detectMachine(folder);
  if (!kind) throw new ToolError("machine_not_recognised");
  const file = join(folder, "bitpull.json");
  await writeFile(file, `${JSON.stringify({ ...(await readJson<Record<string, unknown>>(file, {})), machine: kind }, null, 2)}\n`);
  return kind;
}

/** Bundles the server (wrangler, already among the project's packages) and reads the migrations. */
async function serverPart(folder: string, say: (line: string) => void): Promise<ServerPart> {
  const migDir0 = join(folder, "db", "migrations");
  const readMigrations = async () => Promise.all((await readdir(migDir0).catch(() => [] as string[])).filter((n) => /^[A-Za-z0-9_.-]+\.sql$/.test(n)).sort().map(async (name) => ({ name, sql: await readFile(join(migDir0, name), "utf8") })));
  const lang = await backendLanguage(folder);
  if (lang === "python") {
    // Python Workers: the .py files as they are, no bundling.
    const names = (await readdir(join(folder, "server")).catch(() => [] as string[])).filter((n) => /^[A-Za-z0-9_]+\.py$/.test(n)).sort();
    if (!names.includes("entry.py")) throw new ToolError("backend_bundle_failed");
    const modules = await Promise.all(names.map(async (name) => ({ name, text: await readFile(join(folder, "server", name), "utf8") })));
    // External packages (2026-12-11): server/requirements.txt, pure-Python wheels from PyPI under python_modules/.
    const req = await readFile(join(folder, "server", "requirements.txt"), "utf8").catch(() => "");
    if (req.trim()) {
      const { vendorPackages } = await import("./pyvendor.js");
      const v = await vendorPackages(req);
      modules.push(...v.modules);
      say(`BitPull: Python packages ${v.packages.join(", ")}`);
    }
    const migrations = await readMigrations();
    say(`BitPull: Python server, ${names.length} files, ${migrations.length} migrations`);
    return { script: "", language: "python", modules, migrations };
  }
  const out = join(folder, ".bitpull", "server");
  say("$ npx wrangler deploy --dry-run --outdir .bitpull/server");
  await runHere("npx wrangler deploy --dry-run --outdir .bitpull/server", folder, say, 300);
  const js = (await readdir(out).catch(() => [] as string[])).filter((n) => n.endsWith(".js"));
  const main = js.includes("index.js") ? "index.js" : js[0];
  if (!main) throw new ToolError("backend_bundle_failed");
  const script = await readFile(join(out, main), "utf8");
  const migDir = join(folder, "db", "migrations");
  const names = (await readdir(migDir).catch(() => [] as string[])).filter((n) => /^[A-Za-z0-9_.-]+\.sql$/.test(n)).sort();
  const migrations = await Promise.all(names.map(async (name) => ({ name, sql: await readFile(join(migDir, name), "utf8") })));
  say(`BitPull: server ${Math.round(Buffer.byteLength(script) / 1024)} KB, ${migrations.length} migrations`);
  return { script, migrations };
}
export function setHostingClient(get: () => HostingClient | null) {
  hostingClient = get;
}

export async function accounts() {
  const a = await loadAccounts();
  return (Object.keys(PROVIDERS) as Provider[]).map((p) =>
    p === "bitpull"
      ? { provider: p, ...PROVIDERS[p], connected: !!hostingClient(), label: "BitPull", connectedAt: null }
      : { provider: p, ...PROVIDERS[p], connected: !!a[p], label: a[p]?.label ?? null, connectedAt: a[p]?.connectedAt ?? null },
  );
}

// ---- talking to the providers ----------------------------------------------------------------------

export class ProviderError extends ToolError {}

/** A provider's call, with its error in words. Keys never appear in errors. */
async function call(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000) });
  } catch (err) {
    throw new ProviderError(`cannot reach ${new URL(url).host}: ${(err as Error).message}`);
  }
  const text = await res.text();
  let data: any = text;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const detail =
      (data?.errors?.[0]?.message as string | undefined) ?? data?.error?.message ?? (typeof data?.error === "string" ? data.error : undefined) ?? data?.message ?? (typeof data === "string" ? data.slice(0, 300) : "");
    if (res.status === 401 || res.status === 403) throw new ProviderError(`key_refused: ${new URL(url).host} refused the key (${res.status}) ${maskSecrets(String(detail)).slice(0, 300)}`);
    throw new ProviderError(`${new URL(url).host} answered ${res.status}: ${maskSecrets(String(detail)).slice(0, 500)}`);
  }
  return data;
}
const bearer = (token: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...extra });
const CF = "https://api.cloudflare.com/client/v4";
const VERCEL = "https://api.vercel.com";
const SUPABASE = "https://api.supabase.com";
const NEON = "https://console.neon.tech/api/v2";
const NEON_CLAIM = "https://claimable.neon.tech";
const UPSTASH = "https://api.upstash.com";

/** Checks a key with the provider, then keeps it on this computer. */
export async function connect(provider: Provider, input: { token?: unknown; email?: unknown }) {
  if (provider === "bitpull") throw new ToolError("invalid_request");
  const token = String(input.token ?? "").trim();
  const email = String(input.email ?? "").trim();
  if (token.length < 8 || token.length > 2000 || /\s/.test(token)) throw new ToolError("account_bad_key");
  if (PROVIDERS[provider].needsEmail && !/^[^@\s]+@[^@\s]+$/.test(email)) throw new ToolError("account_email_needed");
  let account: Account;
  const now = new Date().toISOString();
  switch (provider) {
    case "cloudflare": {
      const r = await call(`${CF}/accounts?per_page=50`, { headers: bearer(token) });
      const list = (r.result ?? []) as { id: string; name: string }[];
      if (!list.length) throw new ToolError("cloudflare_no_account");
      account = { token, label: list[0]!.name, accountId: list[0]!.id, connectedAt: now };
      break;
    }
    case "vercel": {
      const r = await call(`${VERCEL}/v2/user`, { headers: bearer(token) });
      account = { token, label: r.user?.username ?? r.user?.email ?? "Vercel", connectedAt: now };
      break;
    }
    case "supabase": {
      const orgs = (await call(`${SUPABASE}/v1/organizations`, { headers: bearer(token) })) as { slug: string; name: string }[];
      if (!orgs.length) throw new ToolError("supabase_no_organization");
      account = { token, label: orgs[0]!.name, org: orgs[0]!.slug, connectedAt: now };
      break;
    }
    case "neon": {
      const me = await call(`${NEON}/users/me`, { headers: bearer(token) });
      // A personal key needs the organisation for new projects; an organisation key does not.
      const orgs = await call(`${NEON}/users/me/organizations`, { headers: bearer(token) }).catch(() => null);
      const org = orgs?.organizations?.[0];
      account = { token, label: org?.name ?? me.email ?? me.name ?? "Neon", org: org?.id, connectedAt: now };
      break;
    }
    case "upstash": {
      await call(`${UPSTASH}/v2/redis/databases`, { headers: { authorization: `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}` } });
      account = { token, email, label: email, connectedAt: now };
      break;
    }
  }
  const all = await loadAccounts();
  all[provider] = account;
  await writeSecret(accountsFile(), all);
  return { provider, label: account.label };
}

export async function disconnect(provider: Provider) {
  const all = await loadAccounts();
  delete all[provider];
  await writeSecret(accountsFile(), all);
  return { provider, connected: false };
}

async function account(provider: Provider): Promise<Account> {
  const a = (await loadAccounts())[provider];
  if (!a) throw new ToolError(`account_not_connected_${provider}`);
  return a;
}

// ---- what was published, per folder ------------------------------------------------------------------

export interface SiteRecord {
  hosting?: { provider: "bitpull" | "cloudflare" | "vercel"; name: string; url: string; projectId?: string; at: string; domains?: DomainState[] };
  services: { service: Provider; mode: "account" | "instant"; name: string; vars: string[]; claimUrl?: string; expiresAt?: string; at: string; ref?: string; migrations?: string[] }[];
  /** Visit statistics: the counter's id (not a secret) and whether its script goes in the pages. */
  stats?: { id?: string; on: boolean };
  /**
   * The account's connectors used by this folder (use_connector): the NAMES of the variables written to .env.local
   * (`vars`: the service's own names; `browser`: copies of its public keys with the framework's prefix). Values: only
   * in .env.local, and on the hosting when published.
   */
  connectors?: { id: string; name: string; vars: string[]; browser: string[]; at: string }[];
}
interface SitesFile {
  sites: Record<string, SiteRecord>;
  /** Secrets to ask a temporary Neon database for a new claim link. */
  neonIdentity?: Record<string, { assertion: string; projectId: string }>;
}
const loadSites = () => readSecretJson<SitesFile>(sitesFile(), { sites: {} }, bitpullHome());

export async function siteInfo(folder: string): Promise<SiteRecord> {
  return (await loadSites()).sites[folder] ?? { services: [] };
}
/**
 * Every site this computer published, with its folder, plus the sites BitPull hosts for the account that no
 * folder here knows (published from another computer, or a folder forgotten since): the panel's "My sites".
 */
export async function publishedSites(
  list: { id: string; url: string; status: string; created_at: string; updated_at: string; expires_at?: string | null; bytes: number }[] | null,
  hostedDomains: { enabled: boolean; domains: (DomainState & { site: string })[] } = { enabled: false, domains: [] },
) {
  const hosted = list ?? [];
  const out: { folder: string | null; provider: "bitpull" | "cloudflare" | "vercel"; name: string; url: string; at: string; expiresAt: string | null; status: string; domains: DomainState[]; domainsOk: boolean }[] = [];
  const ofSite = (id: string) => hostedDomains.domains.filter((d) => d.site === id).map(({ site: _site, ...d }) => d);
  const seen = new Set<string>();
  for (const [folder, s] of Object.entries((await loadSites()).sites)) {
    if (!s.hosting) continue;
    const h = s.hosting.provider === "bitpull" ? hosted.find((x) => x.id === s.hosting!.name) : undefined;
    if (h) seen.add(h.id);
    // A BitPull site that the server no longer has was deleted (by its owner elsewhere, or after its 5 days).
    const gone = s.hosting.provider === "bitpull" && list !== null && !h;
    const bp = s.hosting.provider === "bitpull";
    out.push({
      folder,
      provider: s.hosting.provider,
      name: s.hosting.name,
      url: s.hosting.url,
      at: h?.updated_at ?? s.hosting.at,
      expiresAt: h?.expires_at ?? null,
      status: gone ? "gone" : h?.status ?? "live",
      domains: bp ? ofSite(s.hosting.name) : s.hosting.domains ?? [],
      domainsOk: bp ? hostedDomains.enabled : true,
    });
  }
  for (const h of hosted)
    if (!seen.has(h.id) && h.status !== "pending") out.push({ folder: null, provider: "bitpull", name: h.id, url: h.url, at: h.updated_at, expiresAt: h.expires_at ?? null, status: h.status, domains: ofSite(h.id), domainsOk: hostedDomains.enabled });
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** Forgets the published site of a folder (it was deleted on the provider's side). */
export async function forgetPublished(folder: string) {
  await saveSite(folder, (s) => {
    delete s.hosting;
  });
}

async function saveSite(folder: string, change: (s: SiteRecord, f: SitesFile) => void) {
  const f = await loadSites();
  const s = f.sites[folder] ?? { services: [] };
  change(s, f);
  f.sites[folder] = s;
  await writeSecret(sitesFile(), f);
}

// ---- the project's files ------------------------------------------------------------------------------

/** A name the providers accept: lowercase letters, digits and dashes, 3–50 characters. */
export function projectName(folder: string): string {
  const s = basename(folder)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s.length >= 3 ? s : `site-${s || randomBytes(3).toString("hex")}`;
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".vercel", ".wrangler", ".next", ".bitpull", ".svelte-kit", ".turbo", ".cache"]);
const MAX_FILE = 25 * 1024 * 1024;
const MAX_FILES = 20_000;

/** The files to upload from `dir`: never hidden files, keys, .env files or installed packages. */
export async function collectFiles(dir: string, skip: Set<string> = new Set()): Promise<{ rel: string; abs: string; size: number }[]> {
  const out: { rel: string; abs: string; size: number }[] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const abs = join(d, e.name);
      const rel = relative(dir, abs).split(sep).join("/");
      if (e.name.startsWith(".") && e.name !== ".well-known") continue;
      if (isSecretPath(rel) || /(^|\/)\.env/.test(rel)) continue;
      // The agent's notes about the site are not part of the site.
      if (rel === "BITPULL.md") continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !skip.has(rel)) await walk(abs);
      } else if (e.isFile()) {
        const size = (await stat(abs)).size;
        if (size > MAX_FILE) throw new ToolError(`file_too_large_to_publish: ${rel}`);
        out.push({ rel, abs, size });
        if (out.length > MAX_FILES) throw new ToolError("too_many_files_to_publish");
      }
    }
  };
  await walk(dir);
  return out;
}

interface ProjectShape {
  pkg: { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } | null;
  framework: "vite" | "nextjs" | "astro" | "create-react-app" | "sveltekit" | null;
  build: boolean;
}
async function shape(folder: string): Promise<ProjectShape> {
  const pkg = await readJson<ProjectShape["pkg"]>(join(folder, "package.json"), null);
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const framework = deps.next ? "nextjs" : deps.astro ? "astro" : deps["@sveltejs/kit"] ? "sveltekit" : deps["react-scripts"] ? "create-react-app" : deps.vite ? "vite" : null;
  return { pkg, framework, build: !!pkg?.scripts?.build };
}

/** Runs a command in the project's folder, with its output for the person. */
async function runHere(command: string, cwd: string, say: (line: string) => void, seconds = 900): Promise<void> {
  // npm and npx found however the app was opened; BitPull's own Node.js when the computer has none.
  const prepared = await prepareCommand(command, cwd);
  if (prepared.installedNode) say(`BitPull uses its own Node.js ${PORTABLE_NODE.version}.`);
  return new Promise((resolve, reject) => {
    const windows = process.platform === "win32";
    const child = windows
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command], { cwd, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
      : spawn("/bin/sh", ["-c", command], { cwd, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const feed = (c: Buffer) => {
      tail = (tail + c.toString()).slice(-4000);
      for (const l of c.toString().split(/\r?\n/)) if (l.trim()) say(maskSecrets(l.slice(0, 300)));
    };
    child.stdout?.on("data", feed);
    child.stderr?.on("data", feed);
    const timer = setTimeout(() => child.kill(), seconds * 1000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new ToolError(`command_failed: ${command}: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new ToolError(`command_failed: ${command} (exit code ${code})\n${maskSecrets(tail).slice(-1500)}`));
    });
  });
}

/** Builds the site when it has a build step, and says which folder holds what to publish. */
async function buildSite(folder: string, say: (line: string) => void): Promise<string> {
  const s = await shape(folder);
  if (s.pkg) {
    const installed = await stat(join(folder, "node_modules")).then(() => true, () => false);
    if (!installed) {
      say("$ npm install");
      await runHere("npm install", folder, say);
    }
  }
  if (s.build) {
    say("$ npm run build");
    await runHere("npm run build", folder, say);
  }
  for (const d of ["dist", "build", "out", "public"]) {
    const dir = join(folder, d);
    if (await stat(join(dir, "index.html")).then(() => true, () => false)) return dir;
  }
  if (await stat(join(folder, "index.html")).then(() => true, () => false)) {
    if (s.framework === "nextjs" || s.framework === "sveltekit") throw new ToolError("needs_server_hosting");
    return folder;
  }
  throw new ToolError(s.framework === "nextjs" || s.framework === "sveltekit" || s.framework === "astro" ? "needs_server_hosting" : "no_index_html");
}

// ---- environment variables: .env.local --------------------------------------------------------------

/** Reads KEY=value lines (no expansion). */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2]!;
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

/** Adds or replaces variables in the project's .env.local (or another env file, such as .dev.vars), and keeps it out of Git. */
export async function writeEnv(folder: string, vars: Record<string, string>, name = ".env.local") {
  const file = join(folder, name);
  const before = await readFile(file, "utf8").catch(() => "");
  const lines = before ? before.split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(vars)) {
    const line = `${k}=${/[\s#"'$]/.test(v) ? JSON.stringify(v) : v}`;
    const i = lines.findIndex((l) => new RegExp(`^\\s*(export\\s+)?${k}\\s*=`).test(l));
    if (i >= 0) lines[i] = line;
    else lines.push(line);
  }
  await writeFile(file, `${lines.filter((l, i, a) => l || i < a.length - 1).join("\n")}\n`, { mode: 0o600 });
  // Keys: readable by the person only, also when the file was already there.
  await chmod(file, 0o600).catch(() => undefined);
  const gi = join(folder, ".gitignore");
  const ignore = await readFile(gi, "utf8").catch(() => null);
  if (ignore === null) await writeFile(gi, ".env\n.env.*\n!.env.example\n");
  else if (!/^\.env(\.\*|\.local)?\s*$/m.test(ignore)) await appendFile(gi, `${ignore.endsWith("\n") ? "" : "\n"}.env\n.env.*\n!.env.example\n`);
  if (name === ".dev.vars") {
    const now = await readFile(gi, "utf8").catch(() => "");
    if (!/^\.dev\.vars\s*$/m.test(now)) await appendFile(gi, `${now.endsWith("\n") || !now ? "" : "\n"}.dev.vars\n`);
  }
}

async function projectEnv(folder: string): Promise<Record<string, string>> {
  return { ...parseEnv(await readFile(join(folder, ".env"), "utf8").catch(() => "")), ...parseEnv(await readFile(join(folder, ".env.local"), "utf8").catch(() => "")) };
}

// ---- hosting -------------------------------------------------------------------------------------------

const MIME: Record<string, string> = {
  ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".txt": "text/plain", ".xml": "application/xml", ".pdf": "application/pdf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".wasm": "application/wasm", ".map": "application/json", ".webmanifest": "application/manifest+json",
};

/** Cloudflare's hash of an asset: SHA-256 of its base64 text plus its extension, first 32 hex digits. */
export function cloudflareHash(bytes: Buffer, rel: string): string {
  return createHash("sha256").update(bytes.toString("base64") + extname(rel).slice(1)).digest("hex").slice(0, 32);
}

/** The name itself when free, otherwise the name with a short random ending. */
async function freeName(base: string, taken: (name: string) => Promise<boolean>): Promise<string> {
  if (!(await taken(base))) return base;
  for (let i = 0; i < 5; i++) {
    const n = `${base.slice(0, 50)}-${randomBytes(2).toString("hex")}`;
    if (!(await taken(n))) return n;
  }
  throw new ToolError("no_free_name");
}

const WORKER = "export default { fetch(request, env) { return env.ASSETS.fetch(request); } };\n";

/** The files Cloudflare does not have yet, in the groups it asked for; returns the token that completes the upload. */
async function uploadAssets(url: string, session: { jwt: string; buckets?: string[][] }, byHash: Map<string, { abs: string; rel: string }>, say: (line: string) => void): Promise<string> {
  let completion = session.jwt;
  const buckets = session.buckets ?? [];
  for (const [i, bucket] of buckets.entries()) {
    const form = new FormData();
    for (const hash of bucket) {
      const f = byHash.get(hash);
      if (!f) continue;
      form.append(hash, new Blob([(await readFile(f.abs)).toString("base64")], { type: MIME[extname(f.rel).toLowerCase()] ?? "application/octet-stream" }), hash);
    }
    say(`Uploading ${i + 1}/${buckets.length}`);
    const r = await call(url, { method: "POST", headers: bearer(session.jwt), body: form, timeoutMs: 300_000 });
    if (r.result?.jwt) completion = r.result.jwt;
  }
  return completion;
}

/** Hashes the site's files the way Cloudflare names them. */
async function assetManifest(files: { rel: string; abs: string; size: number }[]) {
  const manifest: Record<string, { hash: string; size: number }> = {};
  const byHash = new Map<string, { abs: string; rel: string }>();
  for (const f of files) {
    const hash = cloudflareHash(await readFile(f.abs), f.rel);
    manifest[`/${f.rel}`] = { hash, size: f.size };
    byHash.set(hash, f);
  }
  return { manifest, byHash };
}

/**
 * On BitPull's own hosting: the server checks the limits and opens the upload; the files go from this
 * computer straight to Cloudflare with a token valid only for this upload.
 */
/** What a PHP app's machine costs, before publishing. */
export async function machineQuote() {
  const c = hostingClient();
  if (!c?.machineQuote) throw new ToolError("not_logged_in");
  return c.machineQuote();
}

/** An app with a server of its own: its sources go to a machine BitPull rents, always on, and the site passes every request to it. */
async function publishMachine(folder: string, kind: MachineKind, say: (line: string) => void, previous: SiteRecord["hosting"] | undefined, force: boolean) {
  const client = hostingClient();
  if (!client?.machineStart || !client.machineFinish || !client.machineQuote) throw new ToolError("not_logged_in");
  const files = (await collectFiles(folder, new Set(["data"]))).filter((f) => f.rel !== "data" && !f.rel.startsWith("data/"));
  if (kind === "php" && !files.some((f) => f.rel === "index.php" || f.rel === "public/index.php" || f.rel === "index.html")) throw new ToolError("no_index_php");
  await guard(folder, files, say, force);
  const q = await client.machineQuote();
  say(`BitPull: a machine for this app, about ${q.creditsPerHour} credits an hour (${q.creditsPerMonth} a month), always on, bought credits only.`);
  const dir = await mkdtemp(join(tmpdir(), "bitpull-app-"));
  const list = join(dir, "files.txt");
  const archive = join(dir, "code.tgz");
  await writeFile(list, files.map((f) => f.rel).join("\n"));
  await runHere(`tar -czf "${archive}" -T "${list}"`, folder, say, 600);
  const size = (await stat(archive)).size;
  const start = await client.machineStart({ site: previous?.provider === "bitpull" ? previous.name : undefined, name: projectName(folder), kind, bytes: size });
  say(`BitPull: uploading ${files.length} files`);
  const res = await fetch(start.upload, { method: "PUT", body: await readFile(archive), headers: { "content-length": String(size) } });
  if (!res.ok) throw new ToolError(`hosting_provider_error: upload ${res.status}`);
  say("BitPull: starting the machine (the first time takes a few minutes)…");
  const r = await client.machineFinish(start.site);
  return { name: r.site, url: r.url };
}

/** The site a project of Crea con BitPull already has, when its folder was brought from the browser and is the person's own. */
async function madeInBrowser(folder: string): Promise<SiteRecord["hosting"] | undefined> {
  const link = await readLink(folder).catch(() => null);
  // A shared workspace's site belongs to its owner's account: published from the browser.
  if (!link?.site || link.workspace || !/^[a-z0-9-]{1,80}$/.test(link.site)) return undefined;
  return { provider: "bitpull", name: link.site, url: link.siteUrl ?? "", at: link.syncedAt ?? "" };
}

async function publishBitpull(folder: string, say: (line: string) => void, previous?: SiteRecord["hosting"], force = false) {
  const client = hostingClient();
  if (!client) throw new ToolError("not_logged_in");
  const machine = await machineKind(folder);
  if (machine) return publishMachine(folder, machine, say, previous, force);
  const dir = await buildSite(folder, say);
  const server = (await hasBackend(folder)) ? await serverPart(folder, say) : undefined;
  let files = await collectFiles(dir);
  if (!files.some((f) => f.rel === "index.html")) throw new ToolError("no_index_html");
  await guard(folder, files, say, force);
  files = await withStats(folder, files, say);
  const { manifest, byHash } = await assetManifest(files);
  say(`BitPull: ${files.length} files`);
  const fresh = () => client.hostingStart({ name: projectName(folder), manifest });
  // A site removed in the meantime (by its owner on another computer) is simply published anew.
  const session = previous?.provider === "bitpull" ? await client.hostingStart({ site: previous.name, name: projectName(folder), manifest }).catch((e) => (e?.code === "hosting_not_found" ? fresh() : Promise.reject(e))) : await fresh();
  // The files go only to Cloudflare's upload address, whatever the answer says.
  if (!session.uploadUrl.startsWith(`${CF}/accounts/`)) throw new ToolError("hosting_provider_error");
  const completion = await uploadAssets(session.uploadUrl, session, byHash, say);
  const r = await client.hostingFinish({ site: session.site, completion, files: files.length, bytes: files.reduce((n, f) => n + f.size, 0), spa: !files.some((f) => f.rel === "404.html"), ...(server ? { server } : {}) });
  if (r.backend) say(r.backend.migrations.length ? `BitPull: database updated (${r.backend.migrations.join(", ")})` : "BitPull: database up to date");
  // Pay as you go, or more sites than the plan keeps: the site is deleted on this date unless a plan covers it.
  if (r.expiresAt) say(`BitPull: this site will be deleted on ${new Date(r.expiresAt).toISOString().slice(0, 10)} unless you choose a plan (Base, Pro or Max) before then.`);
  return { name: r.site, url: r.url, expiresAt: r.expiresAt ?? undefined };
}

/** Names to try for a new account's workers.dev address: from the account's name, then with a number. */
export function workersSubdomainNames(label: string, random: () => number = Math.random): string[] {
  const base = label.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "my-sites";
  return [base, ...Array.from({ length: 3 }, () => `${base.slice(0, 33)}-${Math.floor(1000 + random() * 9000)}`)];
}

/**
 * A new Cloudflare account has no workers.dev address until the dashboard's Workers page is opened once.
 * Creating it here saves people that detour; if Cloudflare refuses, the person is told what to do.
 */
async function createWorkersSubdomain(base: string, a: Account, say: (line: string) => void): Promise<string | undefined> {
  for (const subdomain of workersSubdomainNames(a.label)) {
    const r = await call(`${base}/subdomain`, { method: "PUT", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ subdomain }) }).catch(() => null);
    const made = r?.result?.subdomain as string | undefined;
    if (made) {
      say(`Cloudflare: created your address ${made}.workers.dev`);
      return made;
    }
  }
  return undefined;
}

/**
 * An app's backend on the person's OWN Cloudflare account (gap analysis, 2026-12-11): its D1 database and R2 bucket
 * are made there (named after the app), the migrations are applied (remembered in the table _bitpull_migrations),
 * and the server runs as the Worker beside the files, like on BitPull's hosting. What BitPull's servers give an app
 * (sign-in through BitPull with Google/GitHub, emails, AI, error reports, scheduled tasks) needs BitPull's hosting:
 * on the person's account the app uses its own sign-in (email and password, or its own Google/GitHub keys).
 */
async function ownBackend(base: string, a: Account, name: string, server: ServerPart, first: boolean, say: (line: string) => void) {
  const acct = base.replace(/\/workers$/, "");
  const h = bearer(a.token, { "content-type": "application/json" });
  const dbName = `${name}-db`.slice(0, 60);
  let d1 = ((await call(`${acct}/d1/database?name=${encodeURIComponent(dbName)}`, { headers: bearer(a.token) })).result as { uuid: string; name: string }[]).find((x) => x.name === dbName)?.uuid;
  if (!d1) {
    d1 = (await call(`${acct}/d1/database`, { method: "POST", headers: h, body: JSON.stringify({ name: dbName }) })).result.uuid as string;
    say(`Cloudflare: database ${dbName} created`);
  }
  const bucket = `${name}-files`.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 63);
  if (!(await call(`${acct}/r2/buckets/${bucket}`, { headers: bearer(a.token) }).catch(() => null))) {
    await call(`${acct}/r2/buckets`, { method: "POST", headers: h, body: JSON.stringify({ name: bucket }) });
    say(`Cloudflare: file storage ${bucket} created`);
  }
  const q = (sql: string, params: unknown[] = []) => call(`${acct}/d1/database/${d1}/query`, { method: "POST", headers: h, body: JSON.stringify({ sql, params }) });
  await q("CREATE TABLE IF NOT EXISTS _bitpull_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  const done = new Set((((await q("SELECT name FROM _bitpull_migrations")).result?.[0]?.results ?? []) as { name: string }[]).map((r) => r.name));
  const applied: string[] = [];
  for (const m of [...server.migrations].sort((x, y) => x.name.localeCompare(y.name))) {
    if (done.has(m.name)) continue;
    await q(m.sql).catch((err: Error) => {
      throw new ToolError(`backend_migration_failed: ${m.name}: ${err.message}`);
    });
    await q("INSERT INTO _bitpull_migrations (name, applied_at) VALUES (?, ?)", [m.name, new Date().toISOString()]);
    applied.push(m.name);
  }
  say(applied.length ? `Cloudflare: database updated (${applied.join(", ")})` : "Cloudflare: database up to date");
  return [
    { name: "DB", type: "d1", id: d1 },
    { name: "FILES", type: "r2_bucket", bucket_name: bucket },
    // The app's sign-in secret: made once, then kept by Cloudflare across publications (keep_bindings).
    ...(first ? [{ name: "AUTH_SECRET", type: "secret_text", text: randomBytes(32).toString("base64url") }] : []),
    { name: "SITE_ID", type: "plain_text", text: `own:${name}` },
  ];
}

async function publishCloudflare(folder: string, say: (line: string) => void, previous?: SiteRecord["hosting"], force = false) {
  const a = await account("cloudflare");
  const dir = await buildSite(folder, say);
  let files = await collectFiles(dir);
  if (!files.some((f) => f.rel === "index.html")) throw new ToolError("no_index_html");
  await guard(folder, files, say, force);
  files = await withStats(folder, files, say);
  const base = `${CF}/accounts/${a.accountId}/workers`;
  // A first publication never replaces a Worker the person already has with the same name.
  const name =
    previous?.provider === "cloudflare"
      ? previous.name
      : await freeName(projectName(folder), async (n) => !!(await call(`${base}/scripts/${n}/settings`, { headers: bearer(a.token) }).catch(() => null)));
  const { manifest, byHash } = await assetManifest(files);
  say(`Cloudflare: ${files.length} files`);
  const session = (await call(`${base}/scripts/${name}/assets-upload-session`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ manifest }) })).result as { jwt: string; buckets: string[][] };
  const completion = await uploadAssets(`${base}/assets/upload?base64=true`, session, byHash, say);
  const spa = !files.some((f) => f.rel === "404.html");
  // An app with a backend: its server, database and files on this same account (2026-12-11).
  const server = (await hasBackend(folder)) ? await serverPart(folder, say) : undefined;
  const python = server?.language === "python";
  const extra = server ? await ownBackend(base, a, name, server, previous?.provider !== "cloudflare", say) : [];
  const metadata = {
    main_module: python ? "entry.py" : "worker.js",
    compatibility_date: "2026-10-01",
    ...(server ? { compatibility_flags: [python ? "python_workers" : "nodejs_compat"] } : {}),
    assets: { jwt: completion, config: { not_found_handling: spa ? "single-page-application" : "404-page", html_handling: "auto-trailing-slash", ...(server ? { run_worker_first: ["/api/*", "/auth/*"] } : {}) } },
    bindings: [{ name: "ASSETS", type: "assets" }, ...extra],
    // The Worker's secrets (connectors' keys, set after the upload) stay from one publication to the next.
    keep_bindings: ["secret_text"],
    // Each upload is a Cloudflare version: marked as BitPull's, with its size, for "Versions".
    annotations: workerAnnotations(files.length, files.reduce((n, f) => n + f.size, 0)),
  };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  if (python) for (const m of server!.modules ?? []) form.append(m.name, m.binary ? new Blob([new Uint8Array(Buffer.from(m.text, "base64"))], { type: "application/octet-stream" }) : new Blob([m.text], { type: "text/x-python" }), m.name);
  else form.append("worker.js", new Blob([server ? server.script : WORKER], { type: "application/javascript+module" }), "worker.js");
  await call(`${base}/scripts/${name}`, { method: "PUT", headers: bearer(a.token), body: form, timeoutMs: 120_000 });
  const sub = await call(`${base}/subdomain`, { headers: bearer(a.token) }).catch(() => null);
  const subdomain = (sub?.result?.subdomain as string | undefined) ?? (await createWorkersSubdomain(base, a, say));
  if (!subdomain) throw new ToolError("cloudflare_no_subdomain");
  await call(`${base}/scripts/${name}/subdomain`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ enabled: true }) });
  return { name, url: `https://${name}.${subdomain}.workers.dev` };
}

async function publishVercel(folder: string, say: (line: string) => void, previous?: SiteRecord["hosting"], force = false) {
  const a = await account("vercel");
  const s = await shape(folder);
  const exists = async (n: string) => !!(await call(`${VERCEL}/v9/projects/${encodeURIComponent(n)}`, { headers: bearer(a.token) }).catch(() => null));
  // A first publication never goes into a project the person already has with the same name.
  const name = previous?.provider === "vercel" ? previous.name : await freeName(projectName(folder), exists);
  // Vercel builds the site itself: the sources go, never installed packages or earlier builds.
  const files = await collectFiles(folder, new Set(s.build ? ["dist", "build", "out"] : []));
  if (!files.length) throw new ToolError("no_files_to_publish");
  await guard(folder, files, say, force);
  // The project first, so that its settings and variables are there before the first build.
  let project = await call(`${VERCEL}/v9/projects/${encodeURIComponent(name)}`, { headers: bearer(a.token) }).catch(() => null);
  if (!project) {
    project = await call(`${VERCEL}/v11/projects`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ name, framework: s.framework }) });
    // New projects may ask visitors to log in to Vercel: a published site is for everyone.
    await call(`${VERCEL}/v9/projects/${project.id}`, { method: "PATCH", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ ssoProtection: null }) }).catch(() => undefined);
  }
  const env = await projectEnv(folder);
  const keys = Object.keys(env);
  if (keys.length) {
    say(`Vercel: ${keys.length} variables from .env.local (${keys.join(", ")})`);
    await call(`${VERCEL}/v10/projects/${project.id}/env?upsert=true`, {
      method: "POST",
      headers: bearer(a.token, { "content-type": "application/json" }),
      body: JSON.stringify(keys.map((key) => ({ key, value: env[key], type: "encrypted", target: ["production", "preview", "development"] }))),
    });
  }
  say(`Vercel: uploading ${files.length} files`);
  const list: { file: string; sha: string; size: number }[] = [];
  for (const f of files) {
    const bytes = await readFile(f.abs);
    const sha = createHash("sha1").update(bytes).digest("hex");
    await call(`${VERCEL}/v2/files`, { method: "POST", headers: bearer(a.token, { "content-type": "application/octet-stream", "x-vercel-digest": sha }), body: new Uint8Array(bytes), timeoutMs: 300_000 });
    list.push({ file: f.rel, sha, size: f.size });
  }
  let d = await call(`${VERCEL}/v13/deployments?skipAutoDetectionConfirmation=1`, {
    method: "POST",
    headers: bearer(a.token, { "content-type": "application/json" }),
    body: JSON.stringify({
      name,
      project: project.id,
      files: list,
      target: "production",
      // Shown in "Versions": published by BitPull, when and how big.
      meta: { bitpull: "1", bitpullPublishedAt: new Date().toISOString(), bitpullFiles: String(files.length), bitpullBytes: String(files.reduce((n, f) => n + f.size, 0)) },
      projectSettings: { framework: s.framework, buildCommand: null, outputDirectory: null, installCommand: null },
    }),
  });
  say("Vercel: building…");
  const end = Date.now() + 15 * 60_000;
  while (!["READY", "ERROR", "CANCELED"].includes(d.readyState) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, timing.pollMs));
    d = await call(`${VERCEL}/v13/deployments/${d.id}`, { headers: bearer(a.token) });
  }
  if (d.readyState !== "READY") throw new ToolError(`vercel_build_failed: ${d.readyState} ${d.errorMessage ?? ""} ${d.inspectorUrl ?? ""}`.trim());
  // After a rollback Vercel stops putting new production deployments online by itself: publishing the
  // current files is what the person asked for, so this one is promoted (which also ends the rolled-back state).
  const info = await call(`${VERCEL}/v9/projects/${project.id}?rollbackInfo=true`, { headers: bearer(a.token) }).catch(() => null);
  if (info?.lastAliasRequest?.type === "rollback") {
    say("Vercel: putting the new version online (the site had been put back to an earlier version)");
    await call(`${VERCEL}/v10/projects/${project.id}/promote/${d.id}`, { method: "POST", headers: bearer(a.token) });
    if (previous?.provider === "vercel" && previous.url) return { name, url: previous.url, projectId: project.id as string };
  }
  const aliases = [...(d.alias ?? []), ...(d.automaticAliases ?? [])] as string[];
  const best = aliases.find((x) => x === `${name}.vercel.app`) ?? aliases.filter((x) => x.endsWith(".vercel.app")).sort((x, y) => x.length - y.length)[0] ?? d.url;
  return { name, url: `https://${best}`, projectId: project.id as string };
}

// ---- services -------------------------------------------------------------------------------------------

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
const area = () => (/^(America|US|Canada|Brazil|Chile|Mexico)\//.test(zone()) ? "americas" : /^(Asia|Australia|Pacific|Indian)\//.test(zone()) ? "apac" : "emea");

/** The SQL files of supabase/migrations, by name, run one after the other; the first failure stops and says which. */
export async function applySupabaseMigrations(folder: string, run: (query: string) => Promise<void>, skip: Set<string> = new Set()): Promise<string[]> {
  const dir = join(folder, "supabase", "migrations");
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => /^[\w.-]+\.sql$/.test(n)).sort();
  const done: string[] = [];
  for (const n of names.slice(0, 200)) {
    if (skip.has(n)) continue;
    const query = await readFile(join(dir, n), "utf8");
    if (!query.trim()) continue;
    try {
      await run(query);
    } catch (err) {
      throw new ToolError(`supabase_migration_failed: ${n}: ${(err as Error).message.slice(0, 300)}`);
    }
    done.push(n);
  }
  return done;
}

async function supabaseService(folder: string, say: (line: string) => void) {
  const a = await account("supabase");
  const name = projectName(folder);
  const password = randomBytes(24).toString("base64url");
  say("Supabase: creating the project…");
  const p = await call(`${SUPABASE}/v1/projects`, {
    method: "POST",
    headers: bearer(a.token, { "content-type": "application/json" }),
    body: JSON.stringify({ name, organization_slug: a.org, db_pass: password, region_selection: { type: "smartGroup", code: area() } }),
  });
  const end = Date.now() + 8 * 60_000;
  let status = p.status as string;
  while (status !== "ACTIVE_HEALTHY" && Date.now() < end) {
    if (status === "INIT_FAILED") throw new ToolError("supabase_project_failed");
    await new Promise((r) => setTimeout(r, timing.pollMs));
    status = (await call(`${SUPABASE}/v1/projects/${p.ref}`, { headers: bearer(a.token) })).status;
    say(`Supabase: ${status.toLowerCase().replace(/_/g, " ")}`);
  }
  const keys = (await call(`${SUPABASE}/v1/projects/${p.ref}/api-keys?reveal=true`, { headers: bearer(a.token) })) as { name: string; api_key: string; type?: string | null }[];
  const pub = keys.find((k) => k.type === "publishable") ?? keys.find((k) => k.name === "anon");
  const secret = keys.find((k) => k.type === "secret") ?? keys.find((k) => k.name === "service_role");
  if (!pub) throw new ToolError("supabase_no_keys");
  const url = `https://${p.ref}.supabase.co`;
  // Sign-in links (email, Google, GitHub) may come back to the preview on this computer; the published
  // site's address is added after the first publication. Best effort: the app works without it.
  await call(`${SUPABASE}/v1/projects/${p.ref}/config/auth`, {
    method: "PATCH",
    headers: bearer(a.token, { "content-type": "application/json" }),
    body: JSON.stringify({ site_url: "http://localhost:5173", uri_allow_list: "http://localhost:*/**,http://127.0.0.1:*/**" }),
  }).catch(() => say("Supabase: add the preview's address in Authentication › URL Configuration if sign-in links do not come back."));
  // The project's own tables (an app made with "New app" has them): every file of supabase/migrations, in order.
  const applied = await applySupabaseMigrations(folder, async (query) => {
    await call(`${SUPABASE}/v1/projects/${p.ref}/database/query`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ query }) });
  });
  if (applied.length) say(`Supabase: applied ${applied.join(", ")}`);
  const migrations = applied;
  const vars: Record<string, string> = {
    VITE_SUPABASE_URL: url,
    VITE_SUPABASE_ANON_KEY: pub.api_key,
    SUPABASE_URL: url,
    ...(secret ? { SUPABASE_SERVICE_ROLE_KEY: secret.api_key } : {}),
    SUPABASE_DB_PASSWORD: password,
  };
  return { name, vars, mode: "account" as const, ref: p.ref as string, migrations };
}

async function neonService(folder: string, instant: boolean, say: (line: string) => void) {
  const name = projectName(folder);
  if (!instant) {
    const a = await account("neon");
    say("Neon: creating the database…");
    const r = await call(`${NEON}/projects`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ project: { name, ...(a.org ? { org_id: a.org } : {}) } }) });
    const uri = r.connection_uris?.[0]?.connection_uri as string | undefined;
    if (!uri) throw new ToolError("neon_no_connection");
    return { name, vars: { DATABASE_URL: uri }, mode: "account" as const };
  }
  say("Neon: creating a free temporary database…");
  const region = area() === "americas" ? "aws-us-east-2" : area() === "apac" ? "aws-ap-southeast-1" : "aws-eu-central-1";
  const id = await call(`${NEON_CLAIM}/v1/agent/identity`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "anonymous", capabilities: ["postgres"], source: "bitpull", region_id: region, project_name: name }) });
  const projectId = id.project?.id as string;
  if (!projectId || !id.identity_assertion) throw new ToolError("neon_no_connection");
  const token = await neonToken(id.identity_assertion);
  const cred = await call(`${NEON_CLAIM}/v1/projects/${projectId}/credentials`, { headers: bearer(token) });
  const claim = await call(`${NEON_CLAIM}/v1/projects/${projectId}/claim`, { method: "POST", headers: bearer(token) });
  await saveSite(folder, (_s, f) => {
    f.neonIdentity = { ...f.neonIdentity, [folder]: { assertion: id.identity_assertion, projectId } };
  });
  return { name, vars: { DATABASE_URL: cred.database_url as string }, mode: "instant" as const, claimUrl: claim.verification_uri_complete as string, expiresAt: (id.project?.expires_at ?? cred.expires_at) as string | undefined };
}

async function neonToken(assertion: string): Promise<string> {
  const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion, resource: `${NEON_CLAIM}/` });
  const r = await call(`${NEON_CLAIM}/v1/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  return r.access_token as string;
}

/** A new link to claim a temporary Neon database (each one lasts 15 minutes). */
export async function neonClaimLink(folder: string) {
  const f = await loadSites();
  const id = f.neonIdentity?.[folder];
  if (!id) throw new ToolError("nothing_to_claim");
  const claim = await call(`${NEON_CLAIM}/v1/projects/${id.projectId}/claim`, { method: "POST", headers: bearer(await neonToken(id.assertion)) });
  return { claimUrl: claim.verification_uri_complete as string };
}

/** Upstash answers its free database in Markdown: the REST address, the token and the claim link in it. */
export function parseUpstash(markdown: string): { url: string; token: string; claimUrl?: string } | null {
  const url = /https:\/\/[a-z0-9-]+\.upstash\.io\b/i.exec(markdown)?.[0];
  const token = /(?:REST[_ ]?TOKEN|token)[^A-Za-z0-9]{1,40}([A-Za-z0-9_=-]{30,})/i.exec(markdown)?.[1];
  const claimUrl = /https:\/\/console\.upstash\.com[^\s)"'>`]*/i.exec(markdown)?.[0];
  return url && token ? { url, token, claimUrl } : null;
}

async function upstashService(folder: string, instant: boolean, say: (line: string) => void) {
  const name = projectName(folder);
  if (instant) {
    say("Upstash: creating a free temporary Redis…");
    const res = await fetch("https://upstash.com/start-redis", { method: "POST", headers: { "user-agent": "BitPull", "idempotency-key": randomUUID() }, signal: AbortSignal.timeout(60_000) }).catch((err: Error) => {
      throw new ProviderError(`cannot reach upstash.com: ${err.message}`);
    });
    const text = await res.text();
    if (!res.ok) throw new ProviderError(`upstash.com answered ${res.status}`);
    const got = parseUpstash(text);
    if (!got) throw new ToolError("upstash_unexpected_answer");
    const expires = new Date(Date.now() + 72 * 3600_000).toISOString();
    return { name, vars: { UPSTASH_REDIS_REST_URL: got.url, UPSTASH_REDIS_REST_TOKEN: got.token }, mode: "instant" as const, claimUrl: got.claimUrl, expiresAt: expires };
  }
  const a = await account("upstash");
  say("Upstash: creating the Redis database…");
  const region = area() === "americas" ? "us-east-1" : area() === "apac" ? "ap-southeast-1" : "eu-central-1";
  const r = await call(`${UPSTASH}/v2/redis/database`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${a.email}:${a.token}`).toString("base64")}`, "content-type": "application/json" },
    body: JSON.stringify({ database_name: name, platform: "aws", primary_region: region, tls: true }),
  });
  if (!r.rest_token) throw new ToolError("upstash_no_token");
  const host = String(r.endpoint).includes(".") ? String(r.endpoint) : `${r.endpoint}.upstash.io`;
  return { name, vars: { UPSTASH_REDIS_REST_URL: `https://${host}`, UPSTASH_REDIS_REST_TOKEN: r.rest_token as string }, mode: "account" as const };
}

// ---- the security check before publishing ----------------------------------------------------------

/** Stops a publication that would put keys or data at risk, unless the person chose "publish anyway". */
async function guard(folder: string, files: { rel: string; abs: string; size: number }[], say: (line: string) => void, force: boolean) {
  say("Security check…");
  const { findings } = await securityCheck(folder, { published: files, audit: true });
  for (const f of findings) say(`${f.level === "block" ? "✗" : "!"} ${describeFinding(f)}`);
  const blocking = findings.filter((f) => f.level === "block");
  if (!findings.length) say("Security check: no problems found.");
  if (blocking.length && !force) throw new SecurityCheckError(findings);
  if (blocking.length) say(`Security check: ${blocking.length} problems left as they are, by your choice.`);
}

// ---- visit statistics ----------------------------------------------------------------------------

/** The line that loads BitPull's counter in a page. */
export const statsTag = (base: string, id: string) => `<script defer src="${base}/s.js" data-site="${id}"></script>`;

/** Pages with the counter's script, written to a copy: the person's own files are never changed. */
export async function injectStats(files: { rel: string; abs: string; size: number }[], tag: string): Promise<{ rel: string; abs: string; size: number }[]> {
  const out: { rel: string; abs: string; size: number }[] = [];
  let stage = "";
  for (const f of files) {
    if (!/\.html?$/i.test(f.rel) || f.size > 5 * 1024 * 1024) {
      out.push(f);
      continue;
    }
    const html = await readFile(f.abs, "utf8");
    if (html.includes("/s.js\" data-site=")) {
      out.push(f);
      continue;
    }
    const changed = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${tag}</head>`) : /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${tag}</body>`) : `${html}\n${tag}`;
    stage = stage || (await mkdtemp(join(tmpdir(), "bitpull-publish-")));
    const abs = join(stage, f.rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, changed);
    out.push({ rel: f.rel, abs, size: Buffer.byteLength(changed) });
  }
  return out;
}

async function withStats(folder: string, files: { rel: string; abs: string; size: number }[], say: (line: string) => void) {
  const client = hostingClient();
  const rec = await siteInfo(folder);
  if (rec.stats?.on === false || !client?.statsCreate || !client.baseUrl) return files;
  try {
    let id = rec.stats?.id;
    if (!id) {
      id = (await client.statsCreate(projectName(folder))).id;
      await saveSite(folder, (s) => {
        s.stats = { id, on: true };
      });
    }
    say("Visit statistics: on (no cookies; turn them off in Publish).");
    return await injectStats(files, statsTag(client.baseUrl.replace(/\/$/, ""), id));
  } catch {
    // Statistics never stop a publication.
    return files;
  }
}

/** Turns the counter on or off for a folder (it applies from the next publication). */
export async function setStats(folder: string, on: boolean) {
  await saveSite(folder, (s) => {
    s.stats = { ...s.stats, on };
  });
  return { on };
}

/** The visits of a folder's site. */
export async function statsReport(folder: string, days = 30) {
  const rec = await siteInfo(folder);
  const client = hostingClient() as (HostingClient & { statsReport?: (id: string, days: number) => Promise<unknown> }) | null;
  if (!rec.stats?.id) return { none: true };
  if (!client?.statsReport) throw new ToolError("not_logged_in");
  return client.statsReport(rec.stats.id, days);
}

// ---- the jobs, with their progress -------------------------------------------------------------------

export interface DeployJob {
  id: string;
  kind: "publish" | "service";
  folder: string;
  provider: Provider;
  status: "running" | "done" | "error";
  lines: string[];
  result?: { url?: string; vars?: string[]; claimUrl?: string; expiresAt?: string; name?: string };
  error?: string;
  /** What the security check found, when it stopped the publication. */
  findings?: Finding[];
}
const jobs = new Map<string, DeployJob>();
/** How often a provider is asked whether a build or a database is ready (tests shorten it). */
export const timing = { pollMs: 4000 };

export function deployJob(id: string): DeployJob {
  const j = jobs.get(id);
  if (!j) throw new ToolError("job_not_found");
  return j;
}

/** Takes a site hosted by BitPull off the internet and forgets it for this folder. */
export async function unpublishBitpull(folder: string, remove: (site: string) => Promise<unknown>) {
  const hosting = (await siteInfo(folder)).hosting;
  if (hosting?.provider !== "bitpull") throw new ToolError("hosting_not_found");
  await remove(hosting.name);
  await saveSite(folder, (s) => {
    delete s.hosting;
  });
  return { ok: true };
}

// ---- the person's own domain on a published site -------------------------------------------------------
//
// BitPull's hosting: the server adds it (Cloudflare for SaaS on BitPull's zone) and says which CNAME to create.
// Cloudflare (the person's account): a Workers Custom Domain; the domain must be on that same Cloudflare
// account, then Cloudflare creates the DNS record and the certificate by itself.
// Vercel: the domain is added to the project; Vercel says which A or CNAME record to create.

type Hosted = NonNullable<SiteRecord["hosting"]>;

/** The published site a domain goes on: a folder's, or a BitPull site known only by its name. */
async function hostedSite(folder: string | null, site: string | null): Promise<Hosted> {
  if (folder) {
    const h = (await siteInfo(folder)).hosting;
    if (!h) throw new ToolError("site_not_published");
    return h;
  }
  if (site && /^[a-z0-9-]{1,80}$/.test(site)) return { provider: "bitpull", name: site, url: "", at: "" };
  throw new ToolError("invalid_request");
}

function hostname(input: unknown): string {
  try {
    return normalizeHostname(String(input ?? ""));
  } catch (err) {
    if (err instanceof DomainError) throw new ToolError(err.code);
    throw err;
  }
}

/** Whether the address already answers over HTTPS (DNS and certificate in place). */
async function answersHttps(host: string): Promise<boolean> {
  try {
    await fetch(`https://${host}/`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(10_000) });
    return true;
  } catch {
    return false;
  }
}

function bitpullDomains() {
  const c = hostingClient();
  if (!c) throw new ToolError("not_logged_in");
  if (!c.hostingDomainAdd || !c.hostingDomainCheck || !c.hostingDomainRemove) throw new ToolError("domains_unavailable");
  return c as Required<HostingClient>;
}
const withoutSite = ({ site: _site, ...d }: DomainState & { site?: string }): DomainState => d;

/** Cloudflare: attaches the domain to the site's Worker (the same call again is harmless: it is the check too). */
async function cloudflareDomain(h: Hosted, host: string): Promise<DomainState> {
  const a = await account("cloudflare");
  try {
    await call(`${CF}/accounts/${a.accountId}/workers/domains`, { method: "PUT", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ hostname: host, service: h.name, environment: "production" }) });
  } catch (err) {
    const msg = (err as Error).message;
    if (msg.startsWith("key_refused")) throw new ToolError("cloudflare_domain_permission");
    // The domain is not on this Cloudflare account: the person adds it there first (free plan is enough).
    if (/zone/i.test(msg)) return { hostname: host, status: "needs_zone", records: [], zone: registeredDomain(host) };
    if (/cname|already|exist|conflict/i.test(msg)) return { hostname: host, status: "error", records: [], error: "cloudflare_domain_record_exists" };
    throw err;
  }
  return { hostname: host, status: (await answersHttps(host)) ? "active" : "certificate", records: [] };
}

/** Vercel: the records Vercel wants, and whether they are there. */
async function vercelDomain(h: Hosted, host: string, add: boolean): Promise<DomainState> {
  const a = await account("vercel");
  const project = encodeURIComponent(h.projectId ?? h.name);
  if (add) {
    try {
      await call(`${VERCEL}/v10/projects/${project}/domains`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ name: host }) });
    } catch (err) {
      const msg = (err as Error).message;
      // Already on this project: fine. On another project or account: say so.
      if (!/answered 409/.test(msg) || !(await call(`${VERCEL}/v9/projects/${project}/domains/${host}`, { headers: bearer(a.token) }).catch(() => null))) {
        if (/answered 409/.test(msg)) throw new ToolError("domain_taken");
        throw err;
      }
    }
  }
  const d = await call(`${VERCEL}/v9/projects/${project}/domains/${host}`, { headers: bearer(a.token) }).catch((err: Error) => {
    if (/answered 404/.test(err.message)) throw new ToolError("domain_not_found");
    throw err;
  });
  let verified = !!d.verified;
  if (!verified) verified = !!(await call(`${VERCEL}/v9/projects/${project}/domains/${host}/verify`, { method: "POST", headers: bearer(a.token) }).catch(() => null))?.verified;
  const cfg = await call(`${VERCEL}/v6/domains/${host}/config?projectIdOrName=${project}`, { headers: bearer(a.token) }).catch(() => null);
  const best = <T,>(list: { rank: number | string; value: T }[] | undefined) => [...(list ?? [])].sort((x, y) => Number(x.rank) - Number(y.rank))[0]?.value;
  const records: DnsRecord[] = [];
  if (registeredDomain(host) === host) {
    const ip = best<string[]>(cfg?.recommendedIPv4)?.[0] ?? "76.76.21.21";
    records.push(record("A", host, ip, host));
  } else {
    records.push(record("CNAME", host, String(best<string>(cfg?.recommendedCNAME) ?? "cname.vercel-dns.com").replace(/\.$/, ""), host));
  }
  if (!verified) for (const v of (d.verification ?? []) as { type: string; domain: string; value: string }[]) if (v.type === "TXT") records.push(record("TXT", v.domain, v.value, host));
  const status = !verified || !cfg || cfg.misconfigured ? "dns" : (await answersHttps(host)) ? "active" : "certificate";
  return { hostname: host, status, records };
}

/** Keeps the last known state of a folder's domains (BitPull's are kept by the server). */
async function rememberDomain(folder: string | null, state: DomainState | null, host: string) {
  if (!folder) return;
  await saveSite(folder, (s) => {
    if (!s.hosting || s.hosting.provider === "bitpull") return;
    const list = (s.hosting.domains ?? []).filter((d) => d.hostname !== host);
    if (state) list.push(state);
    s.hosting.domains = list;
  });
}

/** The person's own domain on a published site: adds it and says which records to create at the registrar. */
export async function addDomain(target: { folder?: string | null; site?: string | null }, input: unknown): Promise<DomainState> {
  const h = await hostedSite(target.folder ?? null, target.site ?? null);
  const host = hostname(input);
  const state = h.provider === "bitpull" ? withoutSite(await bitpullDomains().hostingDomainAdd(h.name, host)) : h.provider === "cloudflare" ? await cloudflareDomain(h, host) : await vercelDomain(h, host, true);
  await rememberDomain(target.folder ?? null, state, host);
  return state;
}

/** Where the domain stands now: waiting for DNS, the certificate, active, or the error. */
export async function checkDomain(target: { folder?: string | null; site?: string | null }, input: unknown): Promise<DomainState> {
  const h = await hostedSite(target.folder ?? null, target.site ?? null);
  const host = hostname(input);
  if (h.provider !== "bitpull" && !(h.domains ?? []).some((d) => d.hostname === host)) throw new ToolError("domain_not_found");
  const state = h.provider === "bitpull" ? withoutSite(await bitpullDomains().hostingDomainCheck(host)) : h.provider === "cloudflare" ? await cloudflareDomain(h, host) : await vercelDomain(h, host, false);
  await rememberDomain(target.folder ?? null, state, host);
  return state;
}

/** Takes the domain off the site (the site stays at its own address). */
export async function removeDomain(target: { folder?: string | null; site?: string | null }, input: unknown) {
  const h = await hostedSite(target.folder ?? null, target.site ?? null);
  const host = hostname(input);
  if (h.provider === "bitpull") await bitpullDomains().hostingDomainRemove(host);
  else if (h.provider === "cloudflare") {
    const a = await account("cloudflare");
    const list = (await call(`${CF}/accounts/${a.accountId}/workers/domains?hostname=${encodeURIComponent(host)}`, { headers: bearer(a.token) })).result as { id: string; hostname: string; service: string }[] | undefined;
    for (const d of list ?? []) if (d.hostname === host && d.service === h.name) await call(`${CF}/accounts/${a.accountId}/workers/domains/${d.id}`, { method: "DELETE", headers: bearer(a.token) });
  } else {
    const a = await account("vercel");
    await call(`${VERCEL}/v9/projects/${encodeURIComponent(h.projectId ?? h.name)}/domains/${host}`, { method: "DELETE", headers: bearer(a.token) }).catch((err: Error) => {
      if (!/answered 404/.test(err.message)) throw err;
    });
  }
  await rememberDomain(target.folder ?? null, null, host);
  return { ok: true };
}

// ---- versions of a published site, and putting an earlier one back online --------------------------------
//
// From the providers' own history (nothing is copied here): Cloudflare Workers versions and deployments
// (BitPull's hosting asks its server, which does the same on BitPull's account); Vercel production deployments.

export interface SiteVersions {
  provider: "bitpull" | "cloudflare" | "vercel";
  versions: SiteVersion[];
  /** Vercel: the site was put back to an earlier deployment (the next publish puts the new one online). */
  rolledBack?: boolean;
}

const versionLimit = (n: unknown) => Math.max(1, Math.min(SITE_VERSIONS_MAX, Number(n) || SITE_VERSIONS_SHOWN));

/** A provider's refusal in words: the version is gone, the plan does not allow it, or what the provider said. */
function rollbackError(err: unknown, provider: "cloudflare" | "vercel"): never {
  const msg = (err as Error).message ?? String(err);
  if (err instanceof ToolError && !(err instanceof ProviderError)) throw err;
  if (msg.startsWith("key_refused")) {
    if (provider === "vercel" && /plan|hobby|upgrade|previous/i.test(msg)) throw new ToolError("vercel_rollback_plan");
    throw new ToolError(`rollback_key_refused_${provider}`);
  }
  if (/answered 402/.test(msg)) throw new ToolError("vercel_rollback_plan");
  if (/answered 409/.test(msg)) throw new ToolError("rollback_busy");
  if (/answered (404|410)/.test(msg)) throw new ToolError("version_not_found");
  throw new ToolError(`rollback_refused: ${msg.replace(/^[^:]*answered \d+:\s*/, "").slice(0, 300)}`);
}

/** Cloudflare (the person's account): the Worker's deployable versions and its deployments, latest first. */
async function cloudflareHistory(a: Account, name: string) {
  const base = `${CF}/accounts/${a.accountId}/workers/scripts/${encodeURIComponent(name)}`;
  const [v, d] = await Promise.all([call(`${base}/versions?deployable=true`, { headers: bearer(a.token) }), call(`${base}/deployments`, { headers: bearer(a.token) })]);
  return { base, items: ((v.result?.items ?? []) as WorkerVersionItem[]).filter((x) => isWorkerVersionId(x.id)), deployments: (d.result?.deployments ?? []) as WorkerDeployment[] };
}

async function vercelProject(a: Account, h: Hosted) {
  return call(`${VERCEL}/v9/projects/${encodeURIComponent(h.projectId ?? h.name)}?rollbackInfo=true`, { headers: bearer(a.token) });
}

/** Vercel: the project's production deployments that are ready, newest first, and which one is live. */
async function vercelVersions(a: Account, h: Hosted, limit: number): Promise<SiteVersions> {
  const project = await vercelProject(a, h);
  const r = await call(`${VERCEL}/v7/deployments?projectId=${encodeURIComponent(project.id)}&target=production&state=READY&limit=${limit}`, { headers: bearer(a.token) });
  const list = ((r.deployments ?? []) as any[]).filter((x) => isVercelDeploymentId(x.uid)).sort((x, y) => Number(y.created ?? y.createdAt ?? 0) - Number(x.created ?? x.createdAt ?? 0));
  const last = project.lastAliasRequest;
  const live: string | undefined = project.targets?.production?.id ?? (last?.jobStatus === "succeeded" ? last.toDeploymentId : undefined) ?? list[0]?.uid;
  const versions = list.slice(0, limit).map((x): SiteVersion => {
    const meta = (x.meta ?? {}) as Record<string, string>;
    const ours = meta.bitpull === "1";
    const files = Number(meta.bitpullFiles);
    const bytes = Number(meta.bitpullBytes);
    const message = meta.githubCommitMessage ?? meta.gitlabCommitMessage ?? meta.bitbucketCommitMessage;
    return {
      id: x.uid,
      at: new Date(Number(x.created ?? x.createdAt ?? 0)).toISOString(),
      via: ours ? "bitpull" : "other",
      ...(x.creator?.username ? { by: String(x.creator.username) } : {}),
      ...(!ours && message ? { message: String(message).slice(0, 300) } : {}),
      ...(ours && Number.isFinite(files) && Number.isFinite(bytes) ? { files, bytes } : {}),
      live: x.uid === live,
    };
  });
  return { provider: "vercel", versions, ...(last?.type === "rollback" ? { rolledBack: true } : {}) };
}

/** The versions of a published site (a folder's, or a BitPull site by its name), newest first. */
export async function siteVersions(target: { folder?: string | null; site?: string | null }, limit?: unknown): Promise<SiteVersions> {
  const h = await hostedSite(target.folder ?? null, target.site ?? null);
  const n = versionLimit(limit);
  if (h.provider === "bitpull") {
    const c = hostingClient();
    if (!c) throw new ToolError("not_logged_in");
    if (!c.hostingVersions) throw new ToolError("versions_unavailable");
    return { provider: "bitpull", versions: (await c.hostingVersions(h.name, n)).versions };
  }
  if (h.provider === "cloudflare") {
    const a = await account("cloudflare");
    const { base, items, deployments } = await cloudflareHistory(a, h.name);
    await fillWorkerAnnotations(items, n, async (id) => (await call(`${base}/versions/${id}`, { headers: bearer(a.token) })).result);
    return { provider: "cloudflare", versions: workerVersionList(items, deployments, { limit: n, showAuthor: true }) };
  }
  return vercelVersions(await account("vercel"), h, n);
}

/**
 * Puts an earlier version back online. The site keeps its address and its own domains; a later
 * "Publish changes" publishes the folder's files as a new version, as usual.
 */
export async function siteRollback(target: { folder?: string | null; site?: string | null }, version: unknown): Promise<{ provider: string; version: string; already?: boolean }> {
  const h = await hostedSite(target.folder ?? null, target.site ?? null);
  const id = String(version ?? "");
  if (h.provider === "bitpull") {
    if (!isWorkerVersionId(id)) throw new ToolError("version_not_found");
    const c = hostingClient();
    if (!c) throw new ToolError("not_logged_in");
    if (!c.hostingRollback) throw new ToolError("versions_unavailable");
    const r = await c.hostingRollback(h.name, id);
    return { provider: "bitpull", version: id, ...(r.already ? { already: true } : {}) };
  }
  if (h.provider === "cloudflare") {
    if (!isWorkerVersionId(id)) throw new ToolError("version_not_found");
    const a = await account("cloudflare");
    const { base, items, deployments } = await cloudflareHistory(a, h.name);
    const v = items.find((x) => x.id === id);
    // Cloudflare keeps the 100 most recent versions and any younger than 30 days: older ones cannot come back.
    if (!v) throw new ToolError("version_not_found");
    if (liveWorkerVersion(deployments) === id) return { provider: "cloudflare", version: id, already: true };
    await call(`${base}/deployments`, {
      method: "POST",
      headers: bearer(a.token, { "content-type": "application/json" }),
      body: JSON.stringify({ strategy: "percentage", versions: [{ version_id: id, percentage: 100 }], annotations: { "workers/message": `Put back online with BitPull${v.number ? `: version ${v.number}` : ""}` } }),
    }).catch((err) => rollbackError(err, "cloudflare"));
    return { provider: "cloudflare", version: id };
  }
  if (!isVercelDeploymentId(id)) throw new ToolError("version_not_found");
  const a = await account("vercel");
  const now = await vercelVersions(a, h, SITE_VERSIONS_MAX);
  if (now.versions.find((v) => v.id === id)?.live) return { provider: "vercel", version: id, already: true };
  const project = await vercelProject(a, h);
  await call(`${VERCEL}/v1/projects/${encodeURIComponent(project.id)}/rollback/${id}?description=${encodeURIComponent("Put back online with BitPull")}`, { method: "POST", headers: bearer(a.token) }).catch((err) => rollbackError(err, "vercel"));
  return { provider: "vercel", version: id };
}

/** Starts publishing a folder; the job's lines say how it goes. */
export function startPublish(folder: string, provider: Provider, o: { force?: boolean } = {}): DeployJob {
  if (provider !== "bitpull" && provider !== "cloudflare" && provider !== "vercel") throw new ToolError("not_a_hosting_provider");
  const host = provider;
  return track("publish", folder, provider, async (say) => {
    // The backend included runs on BitPull's hosting or on the person's own Cloudflare (2026-12-11); Vercel has no
    // D1 database nor R2 bucket for it (an app on Vercel uses Supabase or Neon instead).
    if (provider === "vercel" && (await hasBackend(folder))) throw new ToolError("backend_needs_bitpull_hosting");
    const info = await siteInfo(folder);
    // Made in a browser and already online on BitPull: the same site is updated, not a second one (2026-12-16).
    const previous = info.hosting ?? (provider === "bitpull" ? await madeInBrowser(folder) : undefined);
    const force = o.force === true;
    // The account's connectors this folder uses: their newest values first (a key changed in the account).
    if (info.connectors?.length) await refreshConnectors(folder, say);
    const r = provider === "bitpull" ? await publishBitpull(folder, say, previous, force) : provider === "cloudflare" ? await publishCloudflare(folder, say, previous, force) : await publishVercel(folder, say, previous, force);
    if (info.connectors?.length) await pushConnectors(folder, provider, r.name, say);
    await saveSite(folder, (s) => {
      const domains = s.hosting?.provider === host && s.hosting.name === r.name ? s.hosting.domains : undefined;
      s.hosting = { provider: host, name: r.name, url: r.url, projectId: (r as { projectId?: string }).projectId, at: new Date().toISOString(), ...(domains?.length ? { domains } : {}) };
    });
    say(`Published: ${r.url}`);
    return { url: r.url, name: r.name, expiresAt: (r as { expiresAt?: string }).expiresAt };
  });
}

// ---- the account's connectors on this computer (owner's decision, 2026-12-05) ----------------------------
// One list per BitPull account (the website's Connectors): the person saves a service's keys once, encrypted on
// BitPull's server. The AI of Projects (use_connector) or an outside AI (bitpull_use_connector) asks for one by
// name; the values come through the device-login session only (POST /v1/connectors/device-secrets, audited) and go
// straight into the folder's .env.local, which no AI reads. The AI only ever gets variable NAMES.

/** The prefix a framework gives the variables its pages may read; null when the folder has no build step. */
const BROWSER_PREFIX: Record<NonNullable<ProjectShape["framework"]>, string> = { vite: "VITE_", nextjs: "NEXT_PUBLIC_", astro: "PUBLIC_", sveltekit: "PUBLIC_", "create-react-app": "REACT_APP_" };
export async function browserPrefix(folder: string): Promise<string | null> {
  const f = (await shape(folder)).framework;
  return f ? BROWSER_PREFIX[f] : null;
}

/** A service of the catalogue (or a custom one, "custom-…") by its id, its name or its MCP id. */
export function findConnector(service: string): { id: string; name: string; keys: boolean; mcp: boolean } | null {
  const q = String(service ?? "").trim().toLowerCase();
  if (!q) return null;
  if (isCustomConnectorId(q)) return { id: q, name: q.slice(7), keys: true, mcp: false };
  const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const all = connectorEntries();
  const c = all.find((x) => x.id === q) ?? all.find((x) => x.mcp?.id === q) ?? all.find((x) => norm(x.name) === norm(q) || norm(x.id) === norm(q));
  return c ? { id: c.id, name: c.name, keys: c.secrets.length > 0, mcp: !!c.mcp } : null;
}

export type UseConnectorResult =
  | { status: "ready"; service: string; name: string; file: ".env.local"; server: string[]; public: string[]; browser: string[]; devVars?: boolean }
  | { status: "not_connected"; service: string; name: string }
  | { status: "no_keys"; service: string; name: string }
  | { status: "unknown"; service: string };

const projectRef = (folder: string) => basename(folder).slice(0, 120);

/** Writes one connector's values in the folder's env files; returns the names written (never a value). */
async function writeConnector(folder: string, c: { id: string; name: string; values: Record<string, string>; public: string[] }) {
  const prefix = await browserPrefix(folder);
  const pub = c.public.filter((n) => c.values[n] !== undefined);
  // Public keys (publishable keys, site keys…) also under the name the framework's pages can read.
  const browser = prefix ? Object.fromEntries(pub.filter((n) => !n.startsWith(prefix)).map((n) => [`${prefix}${n}`, c.values[n]!])) : {};
  await writeEnv(folder, { ...c.values, ...browser });
  // An app with a server run by wrangler: when .dev.vars exists, wrangler reads only it, so the keys go there too.
  const devVars = await stat(join(folder, ".dev.vars")).then(() => true, () => false);
  if (devVars) await writeEnv(folder, c.values, ".dev.vars");
  const vars = Object.keys(c.values).sort();
  await saveSite(folder, (s) => {
    s.connectors = [...(s.connectors ?? []).filter((x) => x.id !== c.id), { id: c.id, name: c.name, vars, browser: Object.keys(browser).sort(), at: new Date().toISOString() }];
  });
  return { server: vars.filter((n) => !pub.includes(n)), public: pub, browser: Object.keys(browser).sort(), devVars };
}

/**
 * Uses one of the account's connectors in a folder: its keys go to .env.local (and .dev.vars when the folder has
 * one). Returns only names. Not connected in the account: "not_connected" (the app shows "Connect X").
 */
export async function useConnector(folder: string, service: string): Promise<UseConnectorResult> {
  const entry = findConnector(service);
  if (!entry) return { status: "unknown", service: String(service ?? "").slice(0, 60) };
  if (!entry.keys) return { status: "no_keys", service: entry.id, name: entry.name };
  const client = hostingClient();
  if (!client?.connectorDeviceSecrets) throw new ToolError("not_logged_in");
  let got: Awaited<ReturnType<NonNullable<HostingClient["connectorDeviceSecrets"]>>>;
  try {
    got = await client.connectorDeviceSecrets([entry.id], projectRef(folder));
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "device_login_required" || code === "too_many_attempts") throw new ToolError(code);
    throw err;
  }
  const c = got.connectors.find((x) => x.id === entry.id);
  if (!c) return { status: "not_connected", service: entry.id, name: entry.name };
  return { status: "ready", service: c.id, name: c.name, file: ".env.local", ...(await writeConnector(folder, c)) };
}

/** Before publishing: the newest values of the folder's connectors (keys changed or removed in the account). */
async function refreshConnectors(folder: string, say: (line: string) => void) {
  const used = (await siteInfo(folder)).connectors ?? [];
  const client = hostingClient();
  if (!used.length || !client?.connectorDeviceSecrets) return;
  try {
    const got = await client.connectorDeviceSecrets(used.map((c) => c.id), projectRef(folder));
    for (const c of got.connectors) await writeConnector(folder, c);
    for (const id of got.missing) say(`Connectors: ${used.find((c) => c.id === id)?.name ?? id} is no longer connected in your BitPull account; the keys already in .env.local are used.`);
  } catch (err) {
    say(`Connectors: could not get the newest keys (${(err as { code?: string }).code ?? (err as Error).message}); the keys already in .env.local are used.`);
  }
}

/**
 * After publishing: the connectors' keys where the published site's server reads them. BitPull's hosting: the server
 * sets them on the site's Worker (values never travel from here). The person's own Cloudflare: Worker secrets, with
 * the person's saved token. Vercel: already sent as the project's variables with the rest of .env.local.
 * A failure is said, never fatal: the site is online.
 */
async function pushConnectors(folder: string, provider: Provider, siteName: string, say: (line: string) => void) {
  const used = (await siteInfo(folder)).connectors ?? [];
  if (!used.length) return;
  const label = used.map((c) => c.name).join(", ");
  try {
    if (provider === "bitpull") {
      // Only an app with a server reads secrets; a page uses the public keys built into it.
      if (!(await hasBackend(folder))) return;
      const client = hostingClient();
      if (!client?.connectorsHosted) return;
      const r = await client.connectorsHosted(siteName, used.map((c) => c.id));
      say(`BitPull: keys of ${r.connectors.map((c) => c.id).join(", ") || "no connector"} set on the app's server (${r.connectors.flatMap((c) => c.secrets).join(", ")})`);
    } else if (provider === "cloudflare") {
      const a = await account("cloudflare");
      const env = await projectEnv(folder);
      const names = [...new Set(used.flatMap((c) => c.vars))].filter((n) => env[n] !== undefined);
      for (const name of names)
        await call(`${CF}/accounts/${a.accountId}/workers/scripts/${encodeURIComponent(siteName)}/secrets`, { method: "PUT", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ name, text: env[name], type: "secret_text" }) });
      say(`Cloudflare: keys of ${label} set as the Worker's secrets (${names.join(", ")})`);
    } else if (provider === "vercel") {
      say(`Vercel: keys of ${label} sent as the project's variables (${[...new Set(used.flatMap((c) => [...c.vars, ...c.browser]))].join(", ")})`);
    }
  } catch (err) {
    say(`Connectors: the keys of ${label} could not be set on the hosting (${maskSecrets((err as Error).message).slice(0, 200)}). Publish again to retry.`);
  }
}

/** Starts creating a database or Redis for a folder; its keys go to the folder's .env.local. */
export function startService(folder: string, provider: Provider, instant: boolean): DeployJob {
  if (PROVIDERS[provider].kind === "hosting") throw new ToolError("not_a_service");
  if (instant && !PROVIDERS[provider].instant) throw new ToolError("no_instant_service");
  return track("service", folder, provider, async (say) => {
    const r = provider === "supabase" ? await supabaseService(folder, say) : provider === "neon" ? await neonService(folder, instant, say) : await upstashService(folder, instant, say);
    await writeEnv(folder, r.vars);
    const names = Object.keys(r.vars);
    const extra = r as { claimUrl?: string; expiresAt?: string; ref?: string; migrations?: string[] };
    await saveSite(folder, (s) => {
      s.services = s.services.filter((x) => x.service !== provider);
      s.services.push({ service: provider, mode: r.mode, name: r.name, vars: names, claimUrl: extra.claimUrl, expiresAt: extra.expiresAt, at: new Date().toISOString(), ...(extra.ref ? { ref: extra.ref, migrations: extra.migrations ?? [] } : {}) });
    });
    say(`${PROVIDERS[provider].name}: ready. Written to .env.local: ${names.join(", ")}`);
    return { vars: names, claimUrl: extra.claimUrl, expiresAt: extra.expiresAt, name: r.name };
  });
}

/** The new files of supabase/migrations, applied to the Supabase project this folder already has. */
export function startSupabaseMigrate(folder: string): DeployJob {
  return track("service", folder, "supabase", async (say) => {
    const svc = (await siteInfo(folder)).services.find((x) => x.service === "supabase");
    if (!svc?.ref) throw new ToolError("supabase_not_connected");
    const a = await account("supabase");
    const before = new Set(svc.migrations ?? []);
    const done = await applySupabaseMigrations(folder, async (query) => {
      await call(`${SUPABASE}/v1/projects/${svc.ref}/database/query`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ query }) });
    }, before);
    await saveSite(folder, (s) => {
      const x = s.services.find((y) => y.service === "supabase");
      if (x) x.migrations = [...before, ...done];
    });
    say(done.length ? `Supabase: applied ${done.join(", ")}` : "Supabase: no new migrations");
    return { vars: [], name: svc.name };
  });
}

function track(kind: DeployJob["kind"], folder: string, provider: Provider, work: (say: (line: string) => void) => Promise<DeployJob["result"]>): DeployJob {
  for (const j of jobs.values()) if (j.status === "running" && j.folder === folder && j.kind === kind) return j;
  const job: DeployJob = { id: randomUUID(), kind, folder, provider, status: "running", lines: [] };
  jobs.set(job.id, job);
  const say = (line: string) => {
    job.lines.push(line);
    if (job.lines.length > 400) job.lines.splice(0, job.lines.length - 400);
  };
  work(say).then(
    (result) => {
      job.result = result;
      job.status = "done";
    },
    (err: Error) => {
      job.error = err.message;
      if (err instanceof SecurityCheckError) job.findings = err.findings;
      job.status = "error";
      say(`Error: ${err.message}`);
    },
  );
  return job;
}

/** Waits for a job to end (for the agent and the MCP tools). */
export async function waitJob(job: DeployJob, ms = 20 * 60_000): Promise<DeployJob> {
  const end = Date.now() + ms;
  while (job.status === "running" && Date.now() < end) await new Promise((r) => setTimeout(r, 500));
  return job;
}
