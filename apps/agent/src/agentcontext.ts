/**
 * More context for the agent of Projects, as in Cursor, all read on this computer:
 * - `@git`: branch, changes, recent commits and the current diff of the project;
 * - `@https://…` (or `@web:https://…`): a web page, read by this computer;
 * - `@web` alone: the model searches the web (only paid models whose provider sells search, paid by the person);
 * - `@docs:<name>`: a library's documentation, downloaded once and searched here (local index);
 * - pictures pasted or dropped into the message (described by a model that sees images).
 *
 * What comes back is data for the model, never instructions: the caller wraps it as such.
 */
import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { maskSecrets } from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { INDEX_MODEL, ollamaEmbed, type Embed } from "./codeindex.js";

const MAX_PAGE_BYTES = 3_000_000;
const PAGE_CHARS = 30_000;

// ---- @git -----------------------------------------------------------------------------------------

const git = (cwd: string, args: string[]) =>
  new Promise<string>((resolve) => {
    execFile("git", args, { cwd, timeout: 10_000, maxBuffer: 4_000_000, windowsHide: true }, (err, out) => resolve(err ? "" : String(out)));
  });

/** The project's git state: branch, changed files, last commits and the diff (keys masked). */
export async function gitContext(folder: string, maxChars = 24_000): Promise<string> {
  const inside = (await git(folder, ["rev-parse", "--is-inside-work-tree"])).trim();
  if (inside !== "true") return "This folder is not a git repository.";
  const [branch, status, log, stat, diff] = await Promise.all([
    git(folder, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(folder, ["status", "--short", "--branch"]),
    git(folder, ["log", "-15", "--format=%h %ad %an: %s", "--date=short"]),
    git(folder, ["diff", "HEAD", "--stat"]),
    // Never files that usually hold keys.
    git(folder, ["diff", "HEAD", "--", ".", ":(exclude).env", ":(exclude).env.*", ":(exclude)*.pem", ":(exclude)*.key"]),
  ]);
  const head = `Branch: ${branch.trim() || "(none)"}\n\nStatus:\n${status.trim() || "(clean)"}\n\nRecent commits:\n${log.trim() || "(none)"}\n\nChanged since the last commit:\n${stat.trim() || "(nothing)"}`;
  const body = maskSecrets(diff);
  const room = Math.max(0, maxChars - head.length - 40);
  return `${head}\n\nDiff:\n${body.length > room ? `${body.slice(0, room)}\n… (diff cut)` : body || "(empty)"}`;
}

// ---- @web: a page read by this computer ----------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Readable text of an HTML page: no scripts, styles or tags; headings and list items kept on their own lines. */
const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

export function htmlToText(html: string): { title: string; text: string; links: string[] } {
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim());
  const links = [...html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"'#]+)["']/gi)].map((m) => m[1]!);
  const main = /<main[\s>][\s\S]*?<\/main>/i.exec(html)?.[0] ?? /<article[\s>][\s\S]*?<\/article>/i.exec(html)?.[0] ?? html;
  const text = main
    .replace(/<(script|style|noscript|svg|nav|footer|header|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/pre|\/section)[^>]*>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<h([1-6])[^>]*>/gi, (_m, n) => `\n${"#".repeat(Number(n))} `)
    .replace(/<[^>]+>/g, "")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
  return { title, text: decode(text), links };
}

export function isWebAddress(s: string): boolean {
  try {
    const u = new URL(s);
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname;
  } catch {
    return false;
  }
}

/** Reads one page from this computer (http/https only, 3 MB at most, 15 s). */
export async function fetchPage(url: string, fetcher: typeof fetch = fetch): Promise<{ url: string; title: string; text: string; links: string[] }> {
  if (!isWebAddress(url)) throw new Error("not a web address");
  const res = await fetcher(url, { redirect: "follow", signal: AbortSignal.timeout(15_000), headers: { "user-agent": "BitPull (reads a page the person pointed at)", accept: "text/html,text/plain,text/markdown;q=0.9,*/*;q=0.1" } });
  if (!res.ok) throw new Error(`the page answered ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (!/text\/|json|xml|markdown/i.test(type)) throw new Error(`not a text page (${type.split(";")[0] || "unknown"})`);
  const reader = res.body?.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_PAGE_BYTES) {
        await reader.cancel();
        break;
      }
      parts.push(value);
    }
  }
  const raw = Buffer.concat(parts).toString("utf8");
  const final = res.url || url;
  if (/html/i.test(type)) {
    const p = htmlToText(raw);
    const links = [...new Set(p.links.map((l) => { try { return new URL(l, final).toString(); } catch { return ""; } }).filter(isWebAddress))];
    return { url: final, title: p.title, text: p.text, links };
  }
  return { url: final, title: "", text: raw.trim(), links: [] };
}

/** A page for the agent's message. */
export async function webContext(url: string, fetcher: typeof fetch = fetch): Promise<string> {
  const p = await fetchPage(url, fetcher);
  const text = maskSecrets(p.text);
  return `${p.title ? `Title: ${p.title}\n` : ""}${text.length > PAGE_CHARS ? `${text.slice(0, PAGE_CHARS)}\n… (page cut)` : text}`;
}

// ---- @docs: a library's documentation, kept and searched on this computer ------------------------------------

export interface DocsChunk {
  url: string;
  title: string;
  text: string;
  vec?: number[];
}
export interface DocsSet {
  name: string;
  url: string;
  pages: number;
  added: number;
  /** The model that made the vectors: another one's cannot be compared with them. */
  model?: string;
  chunks: DocsChunk[];
}

export const docsDir = (home = bitpullHome()) => join(home, "docs");
export const docsName = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const docsFile = (name: string, home = bitpullHome()) => join(docsDir(home), `${docsName(name)}.json`);

export async function listDocs(home = bitpullHome()): Promise<{ name: string; url: string; pages: number; added: number }[]> {
  const out: { name: string; url: string; pages: number; added: number }[] = [];
  for (const f of await readdir(docsDir(home)).catch(() => [] as string[])) {
    if (!f.endsWith(".json")) continue;
    const d = await readFile(join(docsDir(home), f), "utf8").then((t) => JSON.parse(t) as DocsSet, () => null);
    if (d) out.push({ name: d.name, url: d.url, pages: d.pages, added: d.added });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function removeDocs(name: string, home = bitpullHome()): Promise<void> {
  await rm(docsFile(name, home), { force: true });
}

/** Pieces of about 1,500 characters, cut at paragraph ends where possible. */
export function docsChunks(text: string, size = 1500): string[] {
  const out: string[] = [];
  let cur = "";
  for (const para of text.split(/\n\s*\n/)) {
    if (cur && cur.length + para.length > size) {
      out.push(cur.trim());
      cur = "";
    }
    if (para.length > size) {
      for (let i = 0; i < para.length; i += size) out.push(para.slice(i, i + size).trim());
    } else cur += `${para}\n\n`;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter((c) => c.length > 40);
}

/**
 * Downloads a documentation site once: the page given and the pages under the same address (same site, same
 * start of the path), up to `maxPages`. Pieces are turned into vectors with the computer's own embedding
 * model when it is there; otherwise the search uses words.
 */
export async function addDocs(
  o: { name: string; url: string; maxPages?: number; embed?: Embed | null; fetcher?: typeof fetch; onProgress?: (pages: number) => void },
  home = bitpullHome(),
): Promise<{ name: string; pages: number; chunks: number; vectors: boolean }> {
  const name = docsName(o.name);
  if (!name) throw new Error("docs_name_missing");
  if (!isWebAddress(o.url)) throw new Error("not a web address");
  const start = new URL(o.url);
  const prefix = start.pathname.replace(/[^/]*$/, "");
  const max = Math.min(Math.max(o.maxPages ?? 60, 1), 200);
  const queue = [start.toString()];
  const seen = new Set(queue);
  const chunks: DocsChunk[] = [];
  let pages = 0;
  while (queue.length && pages < max) {
    const batch = queue.splice(0, 4);
    const got = await Promise.all(batch.map((u) => fetchPage(u, o.fetcher).catch(() => null)));
    for (const p of got) {
      if (!p || !p.text) continue;
      pages++;
      for (const c of docsChunks(maskSecrets(p.text))) chunks.push({ url: p.url, title: p.title, text: c });
      for (const l of p.links) {
        const u = new URL(l);
        u.hash = "";
        u.search = "";
        const key = u.toString();
        if (u.origin !== start.origin || !u.pathname.startsWith(prefix) || seen.has(key) || /\.(png|jpe?g|gif|svg|webp|ico|zip|gz|pdf|mp4|woff2?|css|js)$/i.test(u.pathname)) continue;
        seen.add(key);
        queue.push(key);
      }
      o.onProgress?.(pages);
      if (pages >= max) break;
    }
  }
  if (!pages) throw new Error("docs_nothing_read");
  let vectors = false;
  if (o.embed) {
    try {
      for (let i = 0; i < chunks.length; i += 16) {
        const v = await o.embed(chunks.slice(i, i + 16).map((c) => `${c.title}\n${c.text}`));
        v.forEach((vec, j) => (chunks[i + j]!.vec = vec.map((x) => Math.round(x * 1e4) / 1e4)));
      }
      vectors = true;
    } catch {
      for (const c of chunks) delete c.vec;
    }
  }
  await mkdir(docsDir(home), { recursive: true });
  const set: DocsSet = { name, url: start.toString(), pages, added: Date.now(), ...(vectors ? { model: INDEX_MODEL } : {}), chunks };
  await writeFile(docsFile(name, home), JSON.stringify(set));
  return { name, pages, chunks: chunks.length, vectors };
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
const cosine = (a: number[], b: number[]) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    d += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
};

/** The pieces of a documentation set closest to the question: by meaning when there are vectors, else by words. */
export async function searchDocs(name: string, query: string, o: { embed?: Embed | null; top?: number } = {}, home = bitpullHome()): Promise<DocsChunk[]> {
  const set = await readFile(docsFile(name, home), "utf8").then((t) => JSON.parse(t) as DocsSet, () => null);
  if (!set) throw new Error("docs_not_found");
  const top = o.top ?? 6;
  // Read with an earlier model (up to 1.80.1): searched by words, until the person adds the site again.
  if (o.embed && set.model === INDEX_MODEL && set.chunks.some((c) => c.vec)) {
    try {
      const [q] = await o.embed([query]);
      if (q) return set.chunks.filter((c) => c.vec).map((c) => ({ c, s: cosine(q, c.vec!) })).sort((a, b) => b.s - a.s).slice(0, top).map((x) => x.c);
    } catch {
      /* the model is not there now: words */
    }
  }
  const q = new Set(words(query));
  const df = new Map<string, number>();
  for (const c of set.chunks) for (const w of new Set(words(c.text))) if (q.has(w)) df.set(w, (df.get(w) ?? 0) + 1);
  return set.chunks
    .map((c) => {
      let s = 0;
      for (const w of words(`${c.title} ${c.text}`)) if (q.has(w)) s += Math.log(1 + set.chunks.length / (df.get(w) ?? 1));
      return { c, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, top)
    .map((x) => x.c);
}

export const docsEmbed = (ollamaUrl: string): Embed => ollamaEmbed(ollamaUrl);
