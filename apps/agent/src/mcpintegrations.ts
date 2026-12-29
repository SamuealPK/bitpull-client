import { readSecretJson, writeSecretJson } from "./vault.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth, UnauthorizedError, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { randomBytes } from "node:crypto";
import { googleClient } from "./googleapps.js";
import { CONNECTORS, type Connector } from "./connectorcatalog.js";
import { bitpullHome } from "./config.js";
import { cleanEnv } from "./projects.js";
import { ToolError } from "./tools.js";

/**
 * Integrations for Projects' agent: MCP servers from the official registry (GitHub, Atlassian, Linear,
 * databases…). The person adds them and gives their keys here; the agent may use their tools, each use
 * shown and, unless the person said otherwise for that integration, approved first.
 * Keys stay in ~/.bitpull/integrations.json on this computer; they never reach a model.
 */

const REGISTRY = "https://registry.modelcontextprotocol.io";
const file = () => join(bitpullHome(), "integrations.json");
const RESULT_CHARS = 12_000;
const IDLE_MS = 10 * 60_000;

export interface RegistryServer {
  name: string;
  title: string;
  description: string;
  version: string;
  repository: string | null;
  packages: { registryType: string; identifier: string; version?: string; runtimeHint?: string; env: { name: string; description: string; secret: boolean; required: boolean }[] }[];
  remotes: { type: string; url: string; headers: { name: string; description: string; secret: boolean; required: boolean }[] }[];
}

export interface Integration {
  name: string;
  title: string;
  kind: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** The person's own login at the service (OAuth): kept only here, never sent to BitPull or a model. */
  oauth?: { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string; redirect?: string };
  /** From the connectors' catalog. */
  connector?: string;
  enabled: boolean;
  /** Each use waits for the person's yes (default). */
  ask: boolean;
  addedAt: number;
}

export interface ToolInfo {
  server: string;
  name: string;
  description: string;
  inputSchema: unknown;
  /** The server says it only reads. */
  readOnly?: boolean;
}

const vars = (list: unknown) =>
  (Array.isArray(list) ? list : []).map((v: any) => ({ name: String(v.name ?? ""), description: String(v.description ?? ""), secret: !!v.isSecret, required: !!v.isRequired })).filter((v) => /^[A-Za-z_][\w-]*$/.test(v.name));

export async function searchRegistry(query: string): Promise<RegistryServer[]> {
  const q = new URLSearchParams({ search: query.slice(0, 100), limit: "50" });
  const r = await fetch(`${REGISTRY}/v0/servers?${q}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new ToolError(`integrations_registry_${r.status}`);
  const d = (await r.json()) as { servers?: { server?: any; _meta?: any }[] };
  const latest = new Map<string, RegistryServer>();
  for (const item of d.servers ?? []) {
    const s = item.server ?? item;
    const meta = item._meta?.["io.modelcontextprotocol.registry/official"];
    if (meta && meta.isLatest === false) continue;
    if (meta?.status && meta.status !== "active") continue;
    latest.set(s.name, {
      name: String(s.name),
      title: String(s.title ?? s.name.split("/").pop()),
      description: String(s.description ?? "").slice(0, 400),
      version: String(s.version ?? ""),
      repository: typeof s.repository?.url === "string" ? s.repository.url : null,
      packages: (s.packages ?? []).filter((p: any) => ["npm", "pypi", "oci"].includes(p.registryType) && (p.transport?.type ?? "stdio") === "stdio").map((p: any) => ({ registryType: p.registryType, identifier: String(p.identifier), version: p.version ? String(p.version) : undefined, runtimeHint: p.runtimeHint, env: vars(p.environmentVariables) })),
      remotes: (s.remotes ?? []).filter((x: any) => x.type === "streamable-http" && /^https:\/\//.test(x.url ?? "")).map((x: any) => ({ type: x.type, url: String(x.url), headers: vars(x.headers) })),
    });
  }
  return [...latest.values()].filter((s) => s.packages.length || s.remotes.length).slice(0, 40);
}

export async function integrations(): Promise<Integration[]> {
  try {
    // Their logins (keys, headers, OAuth tokens) are sealed with the system's key store when there is one.
    const list = await readSecretJson<Integration[]>(file(), [], bitpullHome());
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
async function save(list: Integration[]) {
  await mkdir(bitpullHome(), { recursive: true });
  await writeSecretJson(file(), list, bitpullHome(), 1);
}

/** What the page shows: never the values of keys, only which ones are set. */
export const publicView = (i: Integration) => ({
  name: i.name,
  title: i.title,
  kind: i.kind,
  command: i.command ? [i.command, ...(i.args ?? [])].join(" ") : undefined,
  url: i.url,
  keys: Object.keys({ ...(i.env ?? {}), ...(i.headers ?? {}) }),
  connector: i.connector,
  loggedIn: i.kind === "http" ? !!i.oauth?.tokens : undefined,
  enabled: i.enabled,
  ask: i.ask,
});

const short = (name: string) => name.split("/").pop()!.replace(/[^a-z0-9-]/gi, "-").toLowerCase().slice(0, 40) || "server";

/** Adds a server of the registry, as a local program (package) or a remote address, with the person's keys. */
export async function addIntegration(b: { server?: unknown; use?: unknown; values?: unknown }) {
  const s = b.server as RegistryServer;
  if (!s || typeof s.name !== "string") throw new ToolError("integration_not_found");
  const values = (b.values && typeof b.values === "object" ? b.values : {}) as Record<string, string>;
  const pick = (names: { name: string }[]) => Object.fromEntries(names.map((v) => [v.name, String(values[v.name] ?? "")]).filter(([, v]) => v));
  let entry: Integration;
  const use = String(b.use ?? "");
  if (use.startsWith("remote:")) {
    const r = s.remotes[Number(use.slice(7))];
    if (!r) throw new ToolError("integration_not_found");
    entry = { name: short(s.name), title: s.title, kind: "http", url: r.url, headers: pick(r.headers), enabled: true, ask: true, addedAt: Date.now() };
  } else {
    const p = s.packages[Number(use.replace("package:", "")) || 0];
    if (!p) throw new ToolError("integration_not_found");
    if (!/^[@\w./:-]+$/.test(p.identifier) || (p.version && !/^[\w.+-]+$/.test(p.version))) throw new ToolError("integration_not_found");
    const at = p.version ? (p.registryType === "pypi" ? `==${p.version}` : `@${p.version}`) : "";
    const [command, args] =
      p.registryType === "npm" ? ["npx", ["-y", `${p.identifier}${at}`]] : p.registryType === "pypi" ? ["uvx", [`${p.identifier}${at}`]] : ["docker", ["run", "-i", "--rm", ...Object.keys(pick(p.env)).flatMap((k) => ["-e", k]), `${p.identifier}${p.version ? `:${p.version}` : ""}`]];
    entry = { name: short(s.name), title: s.title, kind: "stdio", command, args: args as string[], env: pick(p.env), enabled: true, ask: true, addedAt: Date.now() };
  }
  const list = (await integrations()).filter((x) => x.name !== entry.name);
  list.push(entry);
  await save(list);
  await closeClient(entry.name);
  return publicView(entry);
}

export async function updateIntegration(b: { name?: unknown; enabled?: unknown; ask?: unknown; remove?: unknown }) {
  const list = await integrations();
  const i = list.find((x) => x.name === b.name);
  if (!i) throw new ToolError("integration_not_found");
  if (b.remove === true) {
    await save(list.filter((x) => x !== i));
    await closeClient(i.name);
    return { ok: true };
  }
  if (typeof b.enabled === "boolean") i.enabled = b.enabled;
  if (typeof b.ask === "boolean") i.ask = b.ask;
  await save(list);
  if (!i.enabled) await closeClient(i.name);
  return publicView(i);
}

// ---- talking to the servers ----------------------------------------------------------------------
const clients = new Map<string, { client: Client; used: number }>();
async function closeClient(name: string) {
  const c = clients.get(name);
  clients.delete(name);
  await c?.client.close().catch(() => {});
}
setInterval(() => {
  for (const [name, c] of clients) if (Date.now() - c.used > IDLE_MS) void closeClient(name);
}, 60_000).unref();

async function client(i: Integration): Promise<Client> {
  const have = clients.get(i.name);
  if (have) {
    have.used = Date.now();
    return have.client;
  }
  const c = new Client({ name: "bitpull-projects", version: "1.0.0" });
  const transport =
    i.kind === "http"
      ? new StreamableHTTPClientTransport(new URL(i.url!), { requestInit: { headers: i.headers ?? {} }, authProvider: Object.keys(i.headers ?? {}).length ? undefined : new StoredLogin(i.name, false) })
      : new StdioClientTransport({ command: i.command!, args: i.args ?? [], env: { ...(cleanEnv() as Record<string, string>), ...(i.env ?? {}) }, stderr: "ignore" });
  try {
    await Promise.race([c.connect(transport), new Promise((_, ko) => setTimeout(() => ko(new ToolError("integration_unreachable")), 60_000))]);
  } catch (err) {
    await c.close().catch(() => {});
    if (err instanceof UnauthorizedError || /unauthori[sz]ed|401/i.test(String((err as Error).message))) throw new ToolError("integration_needs_login");
    throw err;
  }
  clients.set(i.name, { client: c, used: Date.now() });
  return c;
}

/** The tools of the enabled integrations, for the agent. A server that fails is left out, not the others. */
export async function availableTools(): Promise<ToolInfo[]> {
  const out: ToolInfo[] = [];
  for (const i of (await integrations()).filter((x) => x.enabled)) {
    try {
      const c = await client(i);
      const r = await c.listTools();
      for (const t of r.tools.slice(0, 60)) out.push({ server: i.name, name: t.name, description: (t.description ?? "").slice(0, 400), inputSchema: t.inputSchema, readOnly: t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint !== true });
    } catch {
      await closeClient(i.name);
    }
  }
  return out;
}

export async function integrationAsks(server: string): Promise<boolean> {
  return (await integrations()).find((x) => x.name === server)?.ask !== false;
}

export async function callTool(server: string, tool: string, args: Record<string, unknown>): Promise<string> {
  const i = (await integrations()).find((x) => x.name === server && x.enabled);
  if (!i) throw new ToolError("integration_not_found");
  const c = await client(i);
  const r = (await c.callTool({ name: tool, arguments: args })) as { content?: { type: string; text?: string }[]; isError?: boolean };
  const text = (r.content ?? []).map((p) => (p.type === "text" ? (p.text ?? "") : `[${p.type}]`)).join("\n");
  return `${r.isError ? "error: " : ""}${text}`.slice(0, RESULT_CHARS);
}

/** Tests a server once: connects and lists its tools. */
export async function testIntegration(name: string) {
  const i = (await integrations()).find((x) => x.name === name);
  if (!i) throw new ToolError("integration_not_found");
  await closeClient(name);
  const c = await client(i);
  const r = await c.listTools();
  return { tools: r.tools.map((t) => ({ name: t.name, description: (t.description ?? "").slice(0, 200) })) };
}

// ---- connectors: the person's own login at the service (OAuth 2.1 with PKCE) ----------------------------
//
// BitPull registers itself with the service on its own (dynamic client registration) with this computer's
// address as the return address, opens the service's login page in the browser, and keeps the tokens in
// ~/.bitpull/integrations.json (only readable by the person). Nothing passes through BitPull's server.

let returnBase = "";
/** The panel's own address on this computer, for the services to send the browser back to. */
export function setLoginReturn(base: string) {
  returnBase = base.replace(/\/$/, "");
}
const RETURN_PATH = "/oauth/mcp/callback";
const pending = new Map<string, { name: string; at: number }>();
const PENDING_MS = 15 * 60_000;

/** What a Google connector asks for, or undefined for any other server. */
const googleScope = (i: Integration | undefined) => CONNECTORS.find((c) => c.auth === "google" && c.id === i?.connector)?.scope;

class StoredLogin implements OAuthClientProvider {
  /** The page the service asked to open, when a login is needed. */
  loginUrl?: URL;
  private stateValue?: string;
  constructor(
    private readonly name: string,
    private readonly interactive: boolean,
  ) {}
  get redirectUrl() {
    return `${returnBase}${RETURN_PATH}`;
  }
  get clientMetadata(): OAuthClientMetadata {
    return { client_name: "BitPull", client_uri: "https://bitpull.cloud", redirect_uris: [this.redirectUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }
  state() {
    this.stateValue = randomBytes(24).toString("base64url");
    pending.set(this.stateValue, { name: this.name, at: Date.now() });
    return this.stateValue;
  }
  private async entry() {
    return (await integrations()).find((x) => x.name === this.name);
  }
  private async change(f: (o: NonNullable<Integration["oauth"]>) => void) {
    const list = await integrations();
    const i = list.find((x) => x.name === this.name);
    if (!i) return;
    i.oauth = i.oauth ?? {};
    f(i.oauth);
    await save(list);
  }
  async clientInformation() {
    const i = await this.entry();
    const o = i?.oauth;
    // Google knows apps by the client made in its console, for any port of this computer.
    if (googleScope(i)) return (await googleClient()) ?? undefined;
    // Registered for another return address (the panel moved to another port): registered again.
    if (!o?.client || o.redirect !== this.redirectUrl) return undefined;
    return o.client;
  }
  async saveClientInformation(c: OAuthClientInformationMixed) {
    await this.change((o) => {
      o.client = c;
      o.redirect = this.redirectUrl;
    });
  }
  async tokens() {
    return (await this.entry())?.oauth?.tokens;
  }
  async saveTokens(t: OAuthTokens) {
    await this.change((o) => {
      o.tokens = t;
    });
  }
  async redirectToAuthorization(url: URL) {
    if (!this.interactive) throw new ToolError("integration_needs_login");
    if (googleScope(await this.entry())) {
      // Without these Google asks to log in again every hour.
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "consent");
    }
    this.loginUrl = url;
  }
  async saveCodeVerifier(v: string) {
    await this.change((o) => {
      o.verifier = v;
    });
  }
  async codeVerifier() {
    const v = (await this.entry())?.oauth?.verifier;
    if (!v) throw new ToolError("integration_needs_login");
    return v;
  }
  async invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery") {
    await this.change((o) => {
      if (scope === "all" || scope === "client") delete o.client;
      if (scope === "all" || scope === "tokens") delete o.tokens;
      if (scope === "all" || scope === "verifier") delete o.verifier;
    });
  }
}

/** The catalog, with what is already connected. */
export async function connectorList() {
  const have = new Map((await integrations()).map((i) => [i.connector ?? "", i]));
  return CONNECTORS.map((c) => ({ ...c, added: have.has(c.id), loggedIn: have.get(c.id)?.oauth?.tokens ? true : c.auth === "oauth" || c.auth === "google" ? false : undefined }));
}

/**
 * Starts the login at the service: the address of its login page, to open in the browser. The connection is
 * finished by `finishLogin` when the browser comes back to this computer.
 */
export async function login(name: string): Promise<{ name: string; title: string; loginUrl?: string; connected?: boolean }> {
  if (!returnBase) throw new ToolError("integration_unreachable");
  const i = (await integrations()).find((x) => x.name === name);
  if (!i || i.kind !== "http" || !i.url) throw new ToolError("integration_not_found");
  for (const [k, v] of pending) if (Date.now() - v.at > PENDING_MS) pending.delete(k);
  const scope = googleScope(i);
  if (scope && !(await googleClient())) throw new ToolError("integration_google_setup");
  const p = new StoredLogin(name, true);
  let r: string;
  try {
    r = await auth(p, { serverUrl: i.url, ...(scope ? { scope } : {}) });
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(`integration_login_failed: ${String((err as Error).message).slice(0, 200)}`);
  }
  await closeClient(name);
  if (r === "AUTHORIZED") return { name, title: i.title, connected: true };
  if (!p.loginUrl) throw new ToolError("integration_login_failed");
  return { name, title: i.title, loginUrl: p.loginUrl.toString() };
}

/** The browser came back from the service's login: the code is exchanged for the person's tokens. */
export async function finishLogin(state: string, code: string): Promise<string> {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || Date.now() - p.at > PENDING_MS || !code) throw new ToolError("integration_login_failed");
  const i = (await integrations()).find((x) => x.name === p.name);
  if (!i?.url) throw new ToolError("integration_not_found");
  try {
    const r = await auth(new StoredLogin(p.name, false), { serverUrl: i.url, authorizationCode: code });
    if (r !== "AUTHORIZED") throw new Error("not authorised");
  } catch (err) {
    if (err instanceof ToolError) throw err;
    throw new ToolError(`integration_login_failed: ${String((err as Error).message).slice(0, 200)}`);
  }
  await closeClient(p.name);
  return i.title;
}

/** Adds a connector of the catalog (with its key, for the few that use one) and, if it needs it, starts its login. */
export async function addConnector(b: { id?: unknown; key?: unknown }) {
  const c = CONNECTORS.find((x) => x.id === b.id);
  if (!c) throw new ToolError("integration_not_found");
  const key = typeof b.key === "string" ? b.key.trim() : "";
  if (c.auth === "key" && (!key || key.length > 4000 || /[\r\n]/.test(key))) throw new ToolError("integration_needs_key");
  if (c.auth === "google" && !(await googleClient())) throw new ToolError("integration_google_setup");
  return addRemote(c, c.auth === "key" ? { [c.header!]: `${c.prefix ?? ""}${key}` } : {});
}

/** Any MCP server by its address (https), as Claude's "custom connector": login, key or nothing. */
export async function addByAddress(b: { url?: unknown; title?: unknown; header?: unknown; key?: unknown }) {
  let url: URL;
  try {
    url = new URL(String(b.url ?? "").trim());
  } catch {
    throw new ToolError("integration_bad_address");
  }
  if (url.protocol !== "https:" || url.username || url.password || String(b.url).length > 500) throw new ToolError("integration_bad_address");
  const title = (typeof b.title === "string" && b.title.trim() ? b.title.trim() : url.hostname).slice(0, 60);
  const header = typeof b.header === "string" && /^[A-Za-z][\w-]{0,60}$/.test(b.header) ? b.header : "Authorization";
  const key = typeof b.key === "string" ? b.key.trim() : "";
  if (key.length > 4000 || /[\r\n]/.test(key)) throw new ToolError("integration_needs_key");
  const value = key && header === "Authorization" && !/^\w+ /.test(key) ? `Bearer ${key}` : key;
  return addRemote({ id: "", name: title, category: "", url: url.toString(), auth: key ? "key" : "oauth" }, key ? { [header]: value } : {});
}

async function addRemote(c: Connector, headers: Record<string, string>) {
  const name = c.id ? short(c.id) : `${short(new URL(c.url).hostname.replace(/^(mcp|api)\./, ""))}`;
  const entry: Integration = { name, title: c.name, kind: "http", url: c.url, headers, connector: c.id || undefined, enabled: true, ask: true, addedAt: Date.now() };
  const list = (await integrations()).filter((x) => x.name !== name);
  list.push(entry);
  await save(list);
  await closeClient(name);
  // A key or an open server: ready. Otherwise the login, if the service asks for one.
  if (Object.keys(headers).length || c.auth === "open") return { ...publicView(entry), connected: true };
  try {
    return { ...publicView(entry), ...(await login(name)) };
  } catch (err) {
    // A server that wants no login answers "no authorization server": it is ready as it is.
    if (/integration_login_failed: .*(authorization server|metadata|404|not found)/i.test(String((err as Error).message))) return { ...publicView(entry), connected: true };
    throw err;
  }
}
