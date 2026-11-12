import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";
import { maskSecrets } from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { cleanEnv, isSecretPath } from "./projects.js";
import { PORTABLE_NODE, prepareCommand } from "./toolpath.js";
import { ToolError } from "./tools.js";

/**
 * Publishing a site and creating its services on the person's OWN accounts (Cloudflare, Vercel, Supabase,
 * Neon, Upstash), or on free temporary ones the person claims (Neon, Upstash). The keys the person pastes
 * stay on this computer (~/.bitpull/accounts.json, readable only by them): BitPull's server never sees
 * them, nor the site's files. Every call goes from this computer straight to the provider.
 */

export type Provider = "cloudflare" | "vercel" | "supabase" | "neon" | "upstash";
export const PROVIDERS: Record<Provider, { kind: "hosting" | "database" | "redis"; name: string; tokenUrl: string; instant: boolean; needsEmail?: boolean }> = {
  cloudflare: {
    kind: "hosting",
    name: "Cloudflare",
    // Prefilled: the token page opens with the one permission needed (Workers Scripts: Edit) already chosen.
    tokenUrl: `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify([{ key: "workers_scripts", type: "edit" }, { key: "account_settings", type: "read" }]))}&accountId=*&zoneId=all&name=${encodeURIComponent("BitPull")}`,
    instant: false,
  },
  vercel: { kind: "hosting", name: "Vercel", tokenUrl: "https://vercel.com/account/tokens", instant: false },
  supabase: { kind: "database", name: "Supabase", tokenUrl: "https://supabase.com/dashboard/account/tokens", instant: false },
  neon: { kind: "database", name: "Neon", tokenUrl: "https://console.neon.tech/app/settings/api-keys", instant: true },
  upstash: { kind: "redis", name: "Upstash", tokenUrl: "https://console.upstash.com/account/api", instant: true, needsEmail: true },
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
async function writeSecret(file: string, value: unknown) {
  await mkdir(bitpullHome(), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(value, null, 2), { mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined);
}

const loadAccounts = () => readJson<Partial<Record<Provider, Account>>>(accountsFile(), {});

/** The connected accounts, without their keys. */
export async function accounts() {
  const a = await loadAccounts();
  return (Object.keys(PROVIDERS) as Provider[]).map((p) => ({ provider: p, ...PROVIDERS[p], connected: !!a[p], label: a[p]?.label ?? null, connectedAt: a[p]?.connectedAt ?? null }));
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
  hosting?: { provider: "cloudflare" | "vercel"; name: string; url: string; projectId?: string; at: string };
  services: { service: Provider; mode: "account" | "instant"; name: string; vars: string[]; claimUrl?: string; expiresAt?: string; at: string }[];
}
interface SitesFile {
  sites: Record<string, SiteRecord>;
  /** Secrets to ask a temporary Neon database for a new claim link. */
  neonIdentity?: Record<string, { assertion: string; projectId: string }>;
}
const loadSites = () => readJson<SitesFile>(sitesFile(), { sites: {} });

export async function siteInfo(folder: string): Promise<SiteRecord> {
  return (await loadSites()).sites[folder] ?? { services: [] };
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

/** Adds or replaces variables in the project's .env.local, and keeps it out of Git. */
export async function writeEnv(folder: string, vars: Record<string, string>) {
  const file = join(folder, ".env.local");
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

async function publishCloudflare(folder: string, say: (line: string) => void, previous?: SiteRecord["hosting"]) {
  const a = await account("cloudflare");
  const dir = await buildSite(folder, say);
  const files = await collectFiles(dir);
  if (!files.some((f) => f.rel === "index.html")) throw new ToolError("no_index_html");
  const base = `${CF}/accounts/${a.accountId}/workers`;
  // A first publication never replaces a Worker the person already has with the same name.
  const name =
    previous?.provider === "cloudflare"
      ? previous.name
      : await freeName(projectName(folder), async (n) => !!(await call(`${base}/scripts/${n}/settings`, { headers: bearer(a.token) }).catch(() => null)));
  const manifest: Record<string, { hash: string; size: number }> = {};
  const byHash = new Map<string, { abs: string; rel: string }>();
  for (const f of files) {
    const hash = cloudflareHash(await readFile(f.abs), f.rel);
    manifest[`/${f.rel}`] = { hash, size: f.size };
    byHash.set(hash, f);
  }
  say(`Cloudflare: ${files.length} files`);
  const session = (await call(`${base}/scripts/${name}/assets-upload-session`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ manifest }) })).result as { jwt: string; buckets: string[][] };
  let completion = session.jwt;
  for (const [i, bucket] of (session.buckets ?? []).entries()) {
    const form = new FormData();
    for (const hash of bucket) {
      const f = byHash.get(hash);
      if (!f) continue;
      form.append(hash, new Blob([(await readFile(f.abs)).toString("base64")], { type: MIME[extname(f.rel).toLowerCase()] ?? "application/octet-stream" }), hash);
    }
    say(`Cloudflare: uploading ${i + 1}/${session.buckets.length}`);
    const r = await call(`${base}/assets/upload?base64=true`, { method: "POST", headers: bearer(session.jwt), body: form, timeoutMs: 300_000 });
    if (r.result?.jwt) completion = r.result.jwt;
  }
  const spa = !files.some((f) => f.rel === "404.html");
  const metadata = {
    main_module: "worker.js",
    compatibility_date: "2026-10-01",
    assets: { jwt: completion, config: { not_found_handling: spa ? "single-page-application" : "404-page", html_handling: "auto-trailing-slash" } },
    bindings: [{ name: "ASSETS", type: "assets" }],
  };
  const form = new FormData();
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append("worker.js", new Blob([WORKER], { type: "application/javascript+module" }), "worker.js");
  await call(`${base}/scripts/${name}`, { method: "PUT", headers: bearer(a.token), body: form, timeoutMs: 120_000 });
  const sub = await call(`${base}/subdomain`, { headers: bearer(a.token) }).catch(() => null);
  const subdomain = sub?.result?.subdomain as string | undefined;
  if (!subdomain) throw new ToolError("cloudflare_no_subdomain");
  await call(`${base}/scripts/${name}/subdomain`, { method: "POST", headers: bearer(a.token, { "content-type": "application/json" }), body: JSON.stringify({ enabled: true }) });
  return { name, url: `https://${name}.${subdomain}.workers.dev` };
}

async function publishVercel(folder: string, say: (line: string) => void, previous?: SiteRecord["hosting"]) {
  const a = await account("vercel");
  const s = await shape(folder);
  const exists = async (n: string) => !!(await call(`${VERCEL}/v9/projects/${encodeURIComponent(n)}`, { headers: bearer(a.token) }).catch(() => null));
  // A first publication never goes into a project the person already has with the same name.
  const name = previous?.provider === "vercel" ? previous.name : await freeName(projectName(folder), exists);
  // Vercel builds the site itself: the sources go, never installed packages or earlier builds.
  const files = await collectFiles(folder, new Set(s.build ? ["dist", "build", "out"] : []));
  if (!files.length) throw new ToolError("no_files_to_publish");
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
    body: JSON.stringify({ name, project: project.id, files: list, target: "production", projectSettings: { framework: s.framework, buildCommand: null, outputDirectory: null, installCommand: null } }),
  });
  say("Vercel: building…");
  const end = Date.now() + 15 * 60_000;
  while (!["READY", "ERROR", "CANCELED"].includes(d.readyState) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, timing.pollMs));
    d = await call(`${VERCEL}/v13/deployments/${d.id}`, { headers: bearer(a.token) });
  }
  if (d.readyState !== "READY") throw new ToolError(`vercel_build_failed: ${d.readyState} ${d.errorMessage ?? ""} ${d.inspectorUrl ?? ""}`.trim());
  const aliases = [...(d.alias ?? []), ...(d.automaticAliases ?? [])] as string[];
  const best = aliases.find((x) => x === `${name}.vercel.app`) ?? aliases.filter((x) => x.endsWith(".vercel.app")).sort((x, y) => x.length - y.length)[0] ?? d.url;
  return { name, url: `https://${best}`, projectId: project.id as string };
}

// ---- services -------------------------------------------------------------------------------------------

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
const area = () => (/^(America|US|Canada|Brazil|Chile|Mexico)\//.test(zone()) ? "americas" : /^(Asia|Australia|Pacific|Indian)\//.test(zone()) ? "apac" : "emea");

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
  const vars: Record<string, string> = {
    VITE_SUPABASE_URL: url,
    VITE_SUPABASE_ANON_KEY: pub.api_key,
    SUPABASE_URL: url,
    ...(secret ? { SUPABASE_SERVICE_ROLE_KEY: secret.api_key } : {}),
    SUPABASE_DB_PASSWORD: password,
  };
  return { name, vars, mode: "account" as const };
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
}
const jobs = new Map<string, DeployJob>();
/** How often a provider is asked whether a build or a database is ready (tests shorten it). */
export const timing = { pollMs: 4000 };

export function deployJob(id: string): DeployJob {
  const j = jobs.get(id);
  if (!j) throw new ToolError("job_not_found");
  return j;
}

/** Starts publishing a folder; the job's lines say how it goes. */
export function startPublish(folder: string, provider: Provider): DeployJob {
  if (provider !== "cloudflare" && provider !== "vercel") throw new ToolError("not_a_hosting_provider");
  return track("publish", folder, provider, async (say) => {
    const previous = (await siteInfo(folder)).hosting;
    const r = provider === "cloudflare" ? await publishCloudflare(folder, say, previous) : await publishVercel(folder, say, previous);
    await saveSite(folder, (s) => {
      s.hosting = { provider, name: r.name, url: r.url, projectId: (r as { projectId?: string }).projectId, at: new Date().toISOString() };
    });
    say(`Published: ${r.url}`);
    return { url: r.url, name: r.name };
  });
}

/** Starts creating a database or Redis for a folder; its keys go to the folder's .env.local. */
export function startService(folder: string, provider: Provider, instant: boolean): DeployJob {
  if (PROVIDERS[provider].kind === "hosting") throw new ToolError("not_a_service");
  if (instant && !PROVIDERS[provider].instant) throw new ToolError("no_instant_service");
  return track("service", folder, provider, async (say) => {
    const r = provider === "supabase" ? await supabaseService(folder, say) : provider === "neon" ? await neonService(folder, instant, say) : await upstashService(folder, instant, say);
    await writeEnv(folder, r.vars);
    const names = Object.keys(r.vars);
    const extra = r as { claimUrl?: string; expiresAt?: string };
    await saveSite(folder, (s) => {
      s.services = s.services.filter((x) => x.service !== provider);
      s.services.push({ service: provider, mode: r.mode, name: r.name, vars: names, claimUrl: extra.claimUrl, expiresAt: extra.expiresAt, at: new Date().toISOString() });
    });
    say(`${PROVIDERS[provider].name}: ready. Written to .env.local: ${names.join(", ")}`);
    return { vars: names, claimUrl: extra.claimUrl, expiresAt: extra.expiresAt, name: r.name };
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
