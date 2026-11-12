import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, normalize, relative } from "node:path";
import { inflateRawSync } from "node:zlib";
import { bitpullHome } from "./config.js";
import { parseJsonc } from "./debug.js";
import { ToolError } from "./tools.js";

/**
 * Extensions for Projects' editor from Open VSX (open-vsx.org, the open registry Cursor and VSCodium use).
 * Only what declares, never what runs: colour themes, file icon themes, snippets, grammars and languages.
 * Code in an extension (.js, native modules, wasm, scripts) is never extracted nor run.
 */

const REGISTRY = "https://open-vsx.org";
const MAX_VSIX = 80_000_000;
const MAX_FILES = 5000;
const CODE = /\.(js|mjs|cjs|ts|node|exe|dll|so|dylib|wasm|sh|bash|ps1|bat|cmd|py|jar|class)$/i;

export interface OvsxResult {
  id: string;
  namespace: string;
  name: string;
  displayName: string;
  description: string;
  version: string;
  downloads: number;
  rating: number | null;
  icon: string | null;
}

export interface InstalledExtension {
  id: string;
  version: string;
  displayName: string;
  publisher: string;
  description: string;
  hasCode: boolean;
  icon: string | null;
  contributes: Contributions;
  installedAt: number;
}

export interface Contributions {
  themes: { label: string; uiTheme: string; path: string }[];
  iconThemes: { id: string; label: string; path: string }[];
  snippets: { language: string; path: string }[];
  grammars: { language?: string; scopeName: string; path: string; embeddedLanguages?: Record<string, string> }[];
  languages: { id: string; extensions?: string[]; filenames?: string[]; aliases?: string[]; configuration?: string }[];
}

const root = () => join(bitpullHome(), "extensions");
const listFile = () => join(root(), "installed.json");
const validId = (id: string) => /^[A-Za-z0-9][\w-]*\.[A-Za-z0-9][\w.-]*$/.test(id) && !id.includes("..");

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new ToolError(`extensions_registry_${r.status}`);
  return r.json();
}

export async function searchExtensions(query: string, offset = 0): Promise<{ results: OvsxResult[]; total: number }> {
  const q = new URLSearchParams({ query: query.slice(0, 200), size: "30", offset: String(Math.max(0, offset)), sortBy: query ? "relevance" : "downloadCount", sortOrder: "desc" });
  const d = await getJson(`${REGISTRY}/api/-/search?${q}`);
  const results = (d.extensions ?? []).map((e: any) => ({
    id: `${e.namespace}.${e.name}`,
    namespace: String(e.namespace),
    name: String(e.name),
    displayName: String(e.displayName || e.name),
    description: String(e.description ?? "").slice(0, 300),
    version: String(e.version ?? ""),
    downloads: Number(e.downloadCount ?? 0),
    rating: typeof e.averageRating === "number" ? e.averageRating : null,
    icon: typeof e.files?.icon === "string" ? e.files.icon : null,
  }));
  return { results, total: Number(d.totalSize ?? results.length) };
}

// ---- reading a .vsix (a zip) --------------------------------------------------------------------------
/** The files of a zip, read from its central directory; stored and deflated entries. */
export function readZip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 70_000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ToolError("extension_bad_package");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  if (count > MAX_FILES) throw new ToolError("extension_too_big");
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new ToolError("extension_bad_package");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    p += 46 + nlen + elen + clen;
    if (name.endsWith("/")) continue;
    total += usize;
    if (total > 300_000_000) throw new ToolError("extension_too_big");
    const lnlen = buf.readUInt16LE(local + 26);
    const lelen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lnlen + lelen;
    const data = buf.subarray(start, start + csize);
    out.set(name, method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : Buffer.alloc(0));
  }
  return out;
}

const clean = (p: string) => normalize(p.replace(/^\.\//, "")).replace(/\\/g, "/");

/** What an extension declares, from its package.json. */
export function contributionsOf(pkg: any): Contributions {
  const c = pkg?.contributes ?? {};
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    themes: arr(c.themes).filter((t: any) => typeof t.path === "string").map((t: any) => ({ label: String(t.label ?? t.id ?? t.path), uiTheme: String(t.uiTheme ?? "vs-dark"), path: clean(t.path) })),
    iconThemes: arr(c.iconThemes).filter((t: any) => typeof t.path === "string").map((t: any) => ({ id: String(t.id ?? t.path), label: String(t.label ?? t.id ?? t.path), path: clean(t.path) })),
    snippets: arr(c.snippets).filter((t: any) => typeof t.path === "string").map((t: any) => ({ language: String(t.language ?? ""), path: clean(t.path) })),
    grammars: arr(c.grammars).filter((t: any) => typeof t.path === "string" && typeof t.scopeName === "string").map((t: any) => ({ language: t.language ? String(t.language) : undefined, scopeName: String(t.scopeName), path: clean(t.path), ...(t.embeddedLanguages ? { embeddedLanguages: t.embeddedLanguages } : {}) })),
    languages: arr(c.languages).filter((l: any) => typeof l.id === "string").map((l: any) => ({ id: String(l.id), extensions: arr(l.extensions).map(String), filenames: arr(l.filenames).map(String), aliases: arr(l.aliases).map(String), ...(typeof l.configuration === "string" ? { configuration: clean(l.configuration) } : {}) })),
  };
}

const nothing = (c: Contributions) => !c.themes.length && !c.iconThemes.length && !c.snippets.length && !c.grammars.length && !c.languages.length;

export async function installedExtensions(): Promise<InstalledExtension[]> {
  try {
    const list = JSON.parse(await readFile(listFile(), "utf8")) as InstalledExtension[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Installs from Open VSX: the declarative files only, in ~/.bitpull/extensions/<id>/. */
export async function installExtension(id: string, vsix?: Buffer): Promise<InstalledExtension> {
  if (!validId(id)) throw new ToolError("extension_not_found");
  const [ns, ...rest] = id.split(".");
  const name = rest.join(".");
  let meta: any = {};
  if (!vsix) {
    meta = await getJson(`${REGISTRY}/api/${encodeURIComponent(ns!)}/${encodeURIComponent(name)}`);
    const url = meta.files?.download;
    if (typeof url !== "string" || !url.startsWith("https://")) throw new ToolError("extension_not_found");
    const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new ToolError(`extensions_registry_${r.status}`);
    const len = Number(r.headers.get("content-length") ?? 0);
    if (len > MAX_VSIX) throw new ToolError("extension_too_big");
    vsix = Buffer.from(await r.arrayBuffer());
    if (vsix.length > MAX_VSIX) throw new ToolError("extension_too_big");
  }
  const files = readZip(vsix);
  const pkgBuf = files.get("extension/package.json");
  if (!pkgBuf) throw new ToolError("extension_bad_package");
  const pkg = JSON.parse(pkgBuf.toString("utf8"));
  const contributes = contributionsOf(pkg);
  if (nothing(contributes)) throw new ToolError("extension_has_only_code");
  const dir = join(root(), id);
  await rm(dir, { recursive: true, force: true });
  for (const [path, data] of files) {
    if (!path.startsWith("extension/") || CODE.test(path) || path.includes("node_modules/")) continue;
    const rel = clean(path.slice("extension/".length));
    if (!rel || rel.startsWith("..")) continue;
    const target = join(dir, rel);
    if (relative(dir, target).startsWith("..")) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  const iconRel = typeof pkg.icon === "string" ? clean(pkg.icon) : null;
  const entry: InstalledExtension = {
    id,
    version: String(pkg.version ?? meta.version ?? ""),
    displayName: String(meta.displayName || pkg.displayName || pkg.name || id),
    publisher: String(pkg.publisher ?? ns),
    description: String(meta.description ?? pkg.description ?? "").slice(0, 300),
    hasCode: typeof pkg.main === "string" || typeof pkg.browser === "string",
    icon: iconRel && (await stat(join(dir, iconRel)).catch(() => null)) ? iconRel : null,
    contributes,
    installedAt: Date.now(),
  };
  const list = (await installedExtensions()).filter((e) => e.id !== id);
  list.push(entry);
  await mkdir(root(), { recursive: true });
  await writeFile(listFile(), JSON.stringify(list, null, 1));
  return entry;
}

export async function uninstallExtension(id: string) {
  if (!validId(id)) throw new ToolError("extension_not_found");
  await rm(join(root(), id), { recursive: true, force: true });
  await writeFile(listFile(), JSON.stringify((await installedExtensions()).filter((e) => e.id !== id), null, 1));
  return { ok: true };
}

/** A colour theme ready for the page: JSON with comments read, "include" followed, colours merged. */
export async function resolveColorTheme(id: string, path: string, depth = 0): Promise<{ type: string; colors: Record<string, string>; tokenColors: unknown[] }> {
  if (!validId(id) || depth > 5) throw new ToolError("extension_not_found");
  const dir = join(root(), id);
  const file = join(dir, clean(path));
  if (relative(dir, file).startsWith("..")) throw new ToolError("extension_not_found");
  const d = parseJsonc(await readFile(file, "utf8")) as { type?: string; include?: string; colors?: Record<string, string>; tokenColors?: unknown };
  const base = d.include ? await resolveColorTheme(id, join(dirname(clean(path)), d.include), depth + 1).catch(() => null) : null;
  return {
    type: d.type ?? base?.type ?? "dark",
    colors: { ...(base?.colors ?? {}), ...(d.colors ?? {}) },
    tokenColors: [...(base?.tokenColors ?? []), ...(Array.isArray(d.tokenColors) ? d.tokenColors : [])],
  };
}

/** Everything the installed extensions declare, with the addresses the page loads them from. */
export async function extensionContributions() {
  const url = (id: string, p: string) => `/ui/user-extensions/${encodeURIComponent(id)}/${p.split("/").map(encodeURIComponent).join("/")}`;
  const out = { themes: [] as any[], iconThemes: [] as any[], snippets: [] as any[], grammars: [] as any[], languages: [] as any[] };
  for (const e of await installedExtensions()) {
    const c = e.contributes;
    for (const t of c.themes) out.themes.push({ id: `${e.id}/${t.path}`, extension: e.id, label: t.label, uiTheme: t.uiTheme, path: t.path });
    for (const t of c.iconThemes) out.iconThemes.push({ id: `${e.id}/${t.id}`, label: t.label, manifest: url(e.id, t.path) });
    for (const s of c.snippets) out.snippets.push({ language: s.language, url: url(e.id, s.path) });
    for (const g of c.grammars) out.grammars.push({ ...g, url: url(e.id, g.path) });
    for (const l of c.languages) out.languages.push({ ...l, ...(l.configuration ? { configuration: url(e.id, l.configuration) } : {}) });
  }
  return out;
}

/** An Open VSX icon, kept here once fetched, so the page shows it from this computer. */
export async function cachedIcon(remote: string): Promise<{ data: Buffer; type: string } | null> {
  let u: URL;
  try {
    u = new URL(remote);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "open-vsx.org") return null;
  const key = createHash("sha256").update(u.href).digest("hex").slice(0, 32);
  const file = join(root(), ".icons", key);
  const type = /\.svg$/i.test(u.pathname) ? "image/svg+xml" : /\.jpe?g$/i.test(u.pathname) ? "image/jpeg" : "image/png";
  const have = await readFile(file).catch(() => null);
  if (have) return { data: have, type };
  const r = await fetch(u, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!r?.ok) return null;
  const data = Buffer.from(await r.arrayBuffer());
  if (data.length > 2_000_000) return null;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
  return { data, type };
}
