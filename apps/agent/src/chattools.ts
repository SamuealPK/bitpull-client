import { maskSecrets } from "@bitpull/core";
import type { ToolDef } from "./aitasks.js";
import { fetchPage, isWebAddress } from "./agentcontext.js";
import { addByAddress, availableTools, callTool, integrations, type ToolInfo } from "./mcpintegrations.js";
import { ToolError } from "./tools.js";

/**
 * The web and the connected apps in the chat, with any model (owner's request, 2026-12-29): two switches in the "+"
 * menu. The model asks, this code decides.
 *
 * - Search: Exa's public service (with the person's own free key when they gave one, otherwise its small free quota),
 *   then Wikipedia. No search page is read pretending to be a person's browser.
 * - Pages: only addresses the person wrote, search results, or links found in pages already read. A page (or a mail)
 *   that tells the model to open an address made up with the person's data in it gets nothing.
 * - Apps: tools that only read run on their own; the others wait for the person's click. Never for a model running on
 *   a stranger's computer.
 */
export interface Found { title: string; url: string; text: string }
export const EXA_URL = "https://mcp.exa.ai/mcp";
const EXA_HOST = "mcp.exa.ai";

/** The person's own Exa key, when they connected it. */
export async function exaKey(): Promise<string | null> {
  const i = (await integrations().catch(() => [])).find((x) => x.enabled && x.url && new URL(x.url).hostname === EXA_HOST && x.headers?.["x-api-key"]);
  return i?.headers?.["x-api-key"] ?? null;
}
export async function setExaKey(key: string) {
  const k = key.trim();
  if (!/^[\w-]{16,100}$/.test(k)) throw new ToolError("chat_bad_search_key");
  await addByAddress({ url: EXA_URL, title: "Exa Search", header: "x-api-key", key: k });
  return { connected: true };
}

/** What Exa answers in words: "Title: … URL: … " blocks. */
export function parseExa(text: string): Found[] {
  return text.split(/^(?=Title:)/m).flatMap((b) => {
    const url = /^URL:\s*(\S+)/m.exec(b)?.[1];
    if (!url || !isWebAddress(url)) return [];
    const body = b.replace(/^(Title|URL|Published(?: Date)?|Author|ID|Score):.*$/gm, "").replace(/^(Text|Highlights|Summary):\s*/m, "").replace(/\n{2,}/g, "\n").trim();
    return [{ title: (/^Title:\s*(.+)/m.exec(b)?.[1] ?? url).trim().slice(0, 200), url, text: body.slice(0, 900) }];
  });
}
async function exa(query: string, key: string | null, http: typeof fetch): Promise<Found[] | "limit"> {
  let session: string | null = null;
  const rpc = async (method: string, params: unknown) => {
    const r = await http(EXA_URL, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key ? { "x-api-key": key } : {}), ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
    session = r.headers.get("mcp-session-id") ?? session;
    if (r.status === 429) return "limit" as const;
    if (!r.ok) throw new Error(`search answered ${r.status}`);
    const raw = await r.text();
    const data = raw.trimStart().startsWith("{") ? raw : raw.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).pop() ?? "{}";
    return (JSON.parse(data) as { result?: { isError?: boolean; _meta?: Record<string, unknown>; content?: { type: string; text?: string }[] } }).result ?? {};
  };
  if ((await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bitpull", version: "1.0.0" } })) === "limit") return "limit";
  const r = await rpc("tools/call", { name: "web_search_exa", arguments: { query, objective: `Pages that answer: ${query}`, numResults: 6 } });
  if (r === "limit") return "limit";
  const text = (r.content ?? []).map((p) => p.text ?? "").join("\n");
  if (r.isError) {
    if (r._meta?.["ai.exa/rateLimited"] || /rate limit|api key/i.test(text)) return "limit";
    throw new Error("the search failed");
  }
  return parseExa(text);
}
async function wikipedia(query: string, lang: string, http: typeof fetch): Promise<Found[]> {
  const host = `https://${/^[a-z]{2}$/.test(lang) ? lang : "en"}.wikipedia.org`;
  const r = await http(`${host}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=5`, { headers: { "user-agent": "BitPull (a search asked by the person)" }, signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`Wikipedia answered ${r.status}`);
  const pages = ((await r.json()) as { pages?: { key: string; title: string; excerpt?: string; description?: string | null }[] }).pages ?? [];
  const plain = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&#0?39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
  return pages.map((p) => ({ title: p.title, url: `${host}/wiki/${encodeURIComponent(p.key)}`, text: [p.description, plain(p.excerpt ?? "")].filter(Boolean).join(". ") }));
}

/** limited: only Wikipedia answered, because the free quota is used up: the page says how to have the whole web. */
export async function searchWeb(query: string, lang: string, http: typeof fetch = fetch, key?: string | null): Promise<{ results: Found[]; limited: boolean }> {
  const q = maskSecrets(query.trim()).slice(0, 300);
  if (!q) throw new ToolError("chat_empty_search");
  const found = await exa(q, key === undefined ? await exaKey() : key, http).catch(() => "limit" as const);
  if (found !== "limit" && found.length) return { results: found, limited: false };
  // Wikipedia in the person's language and in English, one from each: the question may be in either.
  const langs = [...new Set([lang, "en"])];
  const lists = await Promise.all(langs.map((l) => wikipedia(q, l, http).catch(() => [] as Found[])));
  const results = lists[0]!.flatMap((f, i) => [f, ...lists.slice(1).flatMap((x) => (x[i] ? [x[i]!] : []))]);
  return { results: results.length ? results : lists.flat(), limited: found === "limit" };
}

/** Under 4 billion parameters, by its name ("llama3.2:1b"): such models do not manage tools (tried 2026-12-29). */
export function smallModel(name: string): boolean {
  const n = /(?:^|[:\-_ /])(\d+(?:\.\d+)?)\s*b\b/i.exec(name);
  return (!!n && Number(n[1]) < 4) || /(?:^|[:\-_ /])\d+m\b/i.test(name);
}
/** What to search for a question written to the chat: without "search the web for…". */
export const questionOf = (text: string) => text.replace(/^\s*(cerca|cercami|search|look up|busca|cherche|suche|pesquise|cari)\b[^:]{0,30}:\s*/i, "").replace(/\s+/g, " ").trim().slice(0, 300);

/** This computer and its home network: read only when the person wrote the address themselves. */
export function privateHost(url: string): boolean {
  const h = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || /\.(localhost|local|internal|lan|home)$/.test(h) || !h.includes(".") || /^(0|10|127)\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) || h.includes(":");
}
const same = (u: string) => {
  try {
    const x = new URL(u);
    x.hash = "";
    return x.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
};
export const addressesIn = (text: string) => (text.match(/https?:\/\/[^\s<>"'`)\]]+/g) ?? []).map((u) => u.replace(/[.,;:!?]+$/, ""));

/** What one message of the chat may use, and what it used. */
export class ChatTools {
  /** Pages the answer comes from, shown under it. */
  readonly sources: { title: string; url: string }[] = [];
  limited = false;
  private known = new Set<string>();
  private own = new Set<string>();
  private apps: ToolInfo[] = [];
  constructor(readonly web: boolean, readonly withApps: boolean, private lang: string, said: string[], private http: typeof fetch = fetch) {
    for (const u of said.flatMap(addressesIn)) this.own.add(same(u));
  }
  async load() {
    if (this.withApps) this.apps = await availableTools().catch(() => []);
  }
  /** Told to the model: short, because open models on people's computers read little at a time. */
  prompt(max = 6000): string {
    const out: string[] = [];
    if (this.web) out.push(`{"action":"web_search","args":{"query":"weather in Rome tomorrow"}} searches the web: use it for anything recent or that you are not sure of. {"action":"web_read","args":{"url":"https://…"}} reads one page of the results. Today is ${new Date().toISOString().slice(0, 10)}. Answer from what you read, and name the pages.`);
    if (this.withApps) {
      let left = max;
      const args = (t: ToolInfo) => {
        const x = t.inputSchema as { properties?: Record<string, unknown>; required?: string[] } | undefined;
        return Object.keys(x?.properties ?? {}).slice(0, 8).map((k) => (x?.required?.includes(k) ? k : `${k}?`)).join(", ");
      };
      const lines = [...this.apps].sort((x, y) => Number(!!y.readOnly) - Number(!!x.readOnly)).map((t) => `${t.server} ${t.name}(${args(t)})${t.readOnly ? "" : " [the person confirms]"}: ${t.description.replace(/\s+/g, " ").slice(0, 110)}`).filter((l) => (left -= l.length) > 0);
      out.push(lines.length ? `{"action":"use_app","args":{"server":"${this.apps[0]?.server}","tool":"${this.apps[0]?.name}","args":{}}} uses an app the person connected. Its tools, as server tool(arguments):\n${lines.join("\n")}` : "The person has not connected any app yet: if they ask for one, tell them to press + and then Connectors.");
    }
    return out.join("\n");
  }
  /** The same tools as open models were taught to call them (Ollama's and the engines' own way). */
  native(): ToolDef[] {
    const def = (name: string, description: string, properties: Record<string, unknown>) => ({ name, description, parameters: { type: "object", properties, required: Object.keys(properties) } });
    const str = (description: string) => ({ type: "string", description });
    return [
      ...(this.web ? [def("web_search", "Search the web and read the best pages. Use it for facts, numbers, news and anything recent.", { query: str("What to search") }), def("web_read", "Read one page of the search results.", { url: str("The page's address") })] : []),
      ...(this.withApps && this.apps.length ? [def("use_app", "Use a tool of an app the person connected.", { server: { ...str("The app"), enum: [...new Set(this.apps.map((t) => t.server))] }, tool: str("The tool's name"), args: { type: "object", description: "The tool's arguments" } })] : []),
    ];
  }
  has(name: string) {
    return name === "web_search" || name === "web_read" ? this.web : name === "use_app" && this.withApps;
  }
  tool(server: string, name: string) {
    return this.apps.find((t) => t.server === server && t.name === name);
  }
  /** readTop: the first pages are read at once, so that a small model answers without other steps. */
  async search(query: string, readTop = 0) {
    const r = await searchWeb(query, this.lang, this.http);
    this.limited ||= r.limited;
    for (const f of r.results) this.known.add(same(f.url));
    if (readTop && r.results.length) {
      const pages = await Promise.all(r.results.slice(0, readTop).map((f) => this.read(f.url, 2200).then((text) => `${f.url}\n${text}`, () => {
        // The page did not open: what the search says of it is still where the answer comes from.
        if (f.text) this.sources.push({ title: f.title, url: f.url });
        return `${f.title}\n${f.url}\n${f.text}`;
      })));
      const rank = (u: string) => r.results.findIndex((f) => same(f.url) === same(u)) >>> 0;
      this.sources.sort((x, y) => rank(x.url) - rank(y.url));
      const others = r.results.slice(readTop, 5).map((f) => `- ${f.title} ${f.url}`).join("\n");
      return `${pages.join("\n\n---\n\n")}${others ? `\n\nOther results:\n${others}` : ""}`;
    }
    return r.results.length ? r.results.map((f, i) => `${i + 1}. ${f.title}\n${f.url}\n${f.text}`).join("\n\n") : "Nothing found.";
  }
  async read(url: string, chars: number) {
    const u = same(url);
    if (!u || !isWebAddress(url)) throw new ToolError("not a web address");
    const mine = this.own.has(u);
    if (!mine && !this.known.has(u)) throw new ToolError("only pages from the search results, from pages already read, or written by the person can be opened");
    if (!mine && privateHost(url)) throw new ToolError("this address is on the person's own network");
    const p = await fetchPage(url, this.http);
    if (!mine && privateHost(p.url)) throw new ToolError("this address is on the person's own network");
    for (const l of p.links.slice(0, 400)) this.known.add(same(l));
    if (!this.sources.some((s) => s.url === p.url)) this.sources.push({ title: (p.title || new URL(p.url).hostname).slice(0, 200), url: p.url });
    const text = maskSecrets(p.text);
    return `${p.title}\n${text.length > chars ? `${text.slice(0, chars)}\n… (page cut)` : text}`;
  }
}
/** An app's tool, run after the chat decided it may. */
export const useApp = (a: { server: string; tool: string; args?: Record<string, unknown> }) => callTool(a.server, a.tool, a.args ?? {}).then((text) => ({ text: maskSecrets(text) }));
