import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { isInside } from "./config.js";

/**
 * Files of the dashboard that are not the main page: the editor's page and the Monaco editor. They are
 * served from this computer only, never from the internet: inside the desktop app's executable, next to
 * the npm package's script, or from the repository while developing.
 */

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

/** Only plain relative names: no "..", no absolute path, no odd characters. */
export function safeAssetPath(rel: string): string | null {
  if (!/^[A-Za-z0-9._\-/]+$/.test(rel) || rel.startsWith("/") || rel.split("/").some((p) => p === ".." || p === "." || p === "")) return null;
  return rel;
}

export const assetType = (rel: string) => TYPES[extname(rel).toLowerCase()] ?? null;

type Sea = { isSea(): boolean; getAsset(key: string): ArrayBuffer };
let sea: Sea | null | undefined;
export function seaModule(): Sea | null {
  if (sea !== undefined) return sea;
  try {
    const m = createRequire(import.meta.url)("node:sea") as Sea;
    sea = m.isSea() ? m : null;
  } catch {
    sea = null;
  }
  return sea;
}

const here = () => dirname(fileURLToPath(import.meta.url));

function monacoDir(): string | null {
  try {
    // Its package exports only modules: "monaco-editor" resolves to min/vs/index.js.
    return dirname(dirname(createRequire(import.meta.url).resolve("monaco-editor")));
  } catch {
    return null;
  }
}

const VENDOR: Record<string, string> = {
  "vendor/xterm.mjs": "@xterm/xterm/lib/xterm.mjs",
  "vendor/xterm.css": "@xterm/xterm/css/xterm.css",
  "vendor/addon-fit.mjs": "@xterm/addon-fit/lib/addon-fit.mjs",
  "vendor/addon-webgl.mjs": "@xterm/addon-webgl/lib/addon-webgl.mjs",
  // VS Code's own grammar engine, for the grammars of extensions (MIT).
  "vendor/vscode-textmate.js": "vscode-textmate/release/main.js",
  "vendor/vscode-oniguruma.js": "vscode-oniguruma/release/main.js",
  "vendor/onig.wasm": "vscode-oniguruma/release/onig.wasm",
  // Pictures of the preview's page for the AI (MIT).
  "vendor/html-to-image.js": "html-to-image/dist/html-to-image.js",
};

/** The dashboard's translations, built into the packaged app (build.mjs), not among its files. Named only here, so
 * the build writes them once. */
declare const __BITPULL_UI_I18N__: Record<string, unknown> | undefined;
export function builtInTranslations(lang: string): unknown {
  return typeof __BITPULL_UI_I18N__ === "object" && __BITPULL_UI_I18N__ ? (__BITPULL_UI_I18N__[lang] ?? null) : undefined;
}

/** The bytes of a dashboard file, or null. `rel` is like "ide.js" or "monaco/vs/loader.js". */
export async function uiAsset(rel: string): Promise<Buffer | null> {
  const safe = safeAssetPath(rel);
  if (!safe || !assetType(safe)) return null;
  // In the packaged app the translations are in the program: read from files they were never found, so the Mac app
  // for using the computer, the system notifications and the browser extension spoke English (1.69.1).
  const lang = /^i18n\/([a-z]{2})\.json$/.exec(safe)?.[1];
  if (lang) {
    const built = builtInTranslations(lang);
    if (built !== undefined) return built ? Buffer.from(JSON.stringify(built)) : null;
  }
  const s = seaModule();
  if (s) {
    try {
      return Buffer.from(s.getAsset(`ui/${safe}`));
    } catch {
      return null;
    }
  }
  // The npm package keeps them in ui/ next to its script; the repository in apps/agent/ui, and Monaco
  // in node_modules while developing.
  const places: [string, string][] = [
    [join(here(), "ui"), safe],
    [join(here(), "..", "ui"), safe],
  ];
  const monaco = safe.startsWith("monaco/") ? monacoDir() : null;
  if (monaco) places.push([monaco, safe.slice("monaco/".length)]);
  // The terminal's component, from node_modules while developing.
  const vendor = VENDOR[safe];
  if (vendor) {
    try {
      const file = createRequire(import.meta.url).resolve(vendor);
      places.push([dirname(file), file.slice(dirname(file).length + 1)]);
    } catch {
      /* not installed */
    }
  }
  for (const [base, sub] of places) {
    const file = normalize(join(base, sub));
    if (!isInside(base, file)) continue;
    const data = await readFile(file).catch(() => null);
    if (data) return data;
  }
  return null;
}

/** Sessions of the editor's page: a cookie given only to a page that showed the app's token. */
export class UiSessions {
  private ids = new Set<string>();

  create(): string {
    const id = randomBytes(24).toString("hex");
    this.ids.add(id);
    if (this.ids.size > 50) this.ids.delete(this.ids.values().next().value!);
    return id;
  }

  valid(cookie: string | undefined): boolean {
    const m = /(?:^|;\s*)bp_ui=([0-9a-f]{48})/.exec(cookie ?? "");
    return !!m && this.ids.has(m[1]!);
  }
}

/** A fresh value for each page, so that only the page's own scripts run. */
export const nonce = () => randomBytes(16).toString("base64");

/**
 * What the dashboard's pages may load and run. Scripts come only from the app itself or carry the page's
 * nonce, so text from a model or a file can never become code: that matters even more with a terminal.
 */
/** The page's rules. `ide`: the Projects page, which compiles grammars and shows the preview. */
export function contentPolicy(n: string, opts: { ide?: boolean; vscodePort?: number } = {}): string {
  return [
    "default-src 'none'",
    // Projects compiles VS Code's grammar engine (WebAssembly); JavaScript is never made from text.
    `script-src 'self' 'nonce-${n}'${opts.ide ? " 'wasm-unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
    "worker-src 'self' blob:",
    // The chat and Projects show previews of sites and pages on this computer: the preview's proxy and its
    // pages, on "localhost" (another host than the dashboard's 127.0.0.1, so they share nothing with it).
    // Nothing on the internet is ever framed.
    // Projects also shows the real VS Code, through BitPull's door on its own fixed port (and that port only).
    `frame-src http://localhost:*${opts.ide && opts.vscodePort ? ` http://127.0.0.1:${opts.vscodePort}` : ""}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Gives each inline script of a page the nonce. */
export const withNonce = (html: string, n: string) => html.replace(/<script>/g, `<script nonce="${n}">`);

/**
 * Caching. The page's files are asked for under /ui/~<build>/…, where <build> changes whenever any of them
 * changes: the webview keeps them for a year and never asks again, so opening the editor costs no network
 * time after the first visit. Without the prefix they are checked each time (ETag, 304 when unchanged).
 */
const PAGE_FILES = ["ide.html", "ide.js", "ide.css", "terminal.js", "ide-terminal.js", "ide-lsp.js", "monaco/vs/loader.js", "monaco/vs/editor/editor.main.js"];
const tags = new Map<string, string>();
let build: string | null = null;
const fixed = () => !!seaModule() || process.env.NODE_ENV === "production";

/** A short name for this set of the page's files. */
export async function uiBuild(appVersion: string): Promise<string> {
  if (build && fixed()) return build;
  const h = createHash("sha256").update(appVersion);
  for (const f of PAGE_FILES) h.update(f).update((await uiAsset(f)) ?? "");
  build = h.digest("base64url").slice(0, 12);
  return build;
}

/** Splits "~build/rel" into the file's name and whether it came with the build's name. */
export function versionedPath(rel: string): { rel: string; versioned: boolean } {
  const m = /^~[A-Za-z0-9_-]{1,40}\//.exec(rel);
  return m ? { rel: rel.slice(m[0].length), versioned: true } : { rel, versioned: false };
}

/** The file and its ETag. In the app the files never change, so the tag is computed once. */
export async function uiAssetTagged(rel: string): Promise<{ data: Buffer; etag: string } | null> {
  const data = await uiAsset(rel);
  if (!data) return null;
  let etag = fixed() ? tags.get(rel) : undefined;
  if (!etag) {
    etag = `"${createHash("sha1").update(data).digest("base64url")}"`;
    if (fixed()) tags.set(rel, etag);
  }
  return { data, etag };
}

/** The page asks for its files under the build's name. */
export const withBuild = (html: string, b: string) => html.replace(/(["'])\/ui\//g, `$1/ui/~${b}/`);
