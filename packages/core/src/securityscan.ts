/**
 * The full security check of a web project (as Lovable's "Security scan", 2026-12-05): static rules on the project's
 * files, shared by Crea con BitPull (services/coordinator/src/securityscan.ts) and the desktop app's check before
 * publishing (apps/agent/src/securitycheck.ts: scanEnv, scanMigrations).
 *
 * Everything here reads text only: nothing runs, nothing is sent anywhere. Each finding has a severity, a stable code
 * (the page explains it in the person's language), the file and line, and a short hint that never contains a secret.
 * The rules are heuristics: they say "check this", and a few may be false alarms.
 */
import { APP_CONNECTORS } from "./appconnectors.js";
import { scanPublished, type PublishFinding } from "./secretscan.js";

export type ScanSeverity = "high" | "medium" | "low";

export interface ScanFinding {
  severity: ScanSeverity;
  code: string;
  file?: string;
  line?: number;
  /** A hint (a variable's name, a route): never a secret's value. */
  detail?: string;
}

export interface ScanFile {
  path: string;
  text: string;
}

const PUBLIC_PREFIX = /^(?:VITE_|NEXT_PUBLIC_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_)/;
const SECRET_NAME = /SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|PASSWD|_SK\b|STRIPE_SK|ADMIN_KEY|DATABASE_URL/;

/** Variables that the build puts in the browser's code, with names of secrets (.env files). */
export function scanEnv(rel: string, text: string): PublishFinding[] {
  const out: PublishFinding[] = [];
  text.split("\n").forEach((l, i) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
    if (m && PUBLIC_PREFIX.test(m[1]!) && SECRET_NAME.test(m[1]!)) out.push({ level: "block", code: "secret_in_public_variable", file: rel, line: i + 1, detail: m[1] });
  });
  return out;
}

/** Supabase tables that anyone with the public key could read or change. */
export function scanMigrations(files: { rel: string; text: string }[]): PublishFinding[] {
  const sql = files.map((f) => f.text.replace(/--[^\n]*/g, "")).join("\n");
  const out: PublishFinding[] = [];
  const created = new Map<string, string>();
  for (const f of files)
    for (const m of f.text.replace(/--[^\n]*/g, "").matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?(\w+)"?\.)?"?(\w+)"?/gi)) {
      // Only the public schema is reachable with the site's public key.
      if (!m[1] || m[1].toLowerCase() === "public") created.set(m[2]!.toLowerCase(), f.rel);
    }
  for (const [table, rel] of created) {
    const rls = new RegExp(`alter\\s+table\\s+(?:only\\s+)?(?:"?public"?\\.)?"?${table}"?\\s+enable\\s+row\\s+level\\s+security`, "i");
    if (!rls.test(sql)) out.push({ level: "block", code: "table_without_row_level_security", file: rel, detail: table });
  }
  for (const f of files)
    for (const m of f.text.matchAll(/create\s+policy\s+"?([^"\n]+?)"?\s+on\s+(?:"?public"?\.)?"?(\w+)"?[^;]*?for\s+(update|delete|all)[^;]*?using\s*\(\s*true\s*\)/gi))
      out.push({ level: "warn", code: "policy_open_to_everyone", file: f.rel, detail: `${m[2]} ${m[3]!.toLowerCase()}` });
  return out;
}

/** Names of connector keys that must stay on the server (appconnectors.ts: every key not marked public). */
let secretNames: Set<string> | null = null;
function connectorSecretNames() {
  if (!secretNames) {
    secretNames = new Set();
    for (const c of APP_CONNECTORS) for (const s of c.secrets) if (!s.public && s.name.length >= 8) secretNames.add(s.name);
  }
  return secretNames;
}

const TEXT = /\.(?:html?|js|mjs|cjs|jsx|ts|tsx|json|css|txt|xml|svg|vue|svelte|astro|py|php|env|toml|ya?ml)$/i;
/** Files that run on the server of an app with BitPull's backend (never sent to visitors). */
const isServer = (p: string) => /^(?:server|functions|api|worker|db|supabase)\//.test(p) || /(^|\/)wrangler\.toml$/.test(p);
const isPage = (p: string) => !isServer(p) && !p.startsWith(".bitpull/") && !/(^|\/)(?:node_modules|\.git)\//.test(p);
const isCode = (p: string) => /\.(?:js|mjs|cjs|jsx|ts|tsx|vue|svelte|astro)$/i.test(p);
const isMarkup = (p: string) => /\.(?:html?|vue|svelte|astro|jsx|tsx)$/i.test(p);
/** The shared library of BitPull apps: checked by BitPull itself, never reported. */
const isLibrary = (p: string) => /^server\/bitpull\.(?:js|py)$/.test(p) || p === "server/entry.py";

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;
const PUBLISH_SEVERITY: Record<string, ScanSeverity> = { block: "high", warn: "medium" };

/** At most this many findings with the same code (one per file and line). */
const PER_CODE = 8;
export const SCAN_MAX_FINDINGS = 60;
const MAX_TEXT = 1024 * 1024;

/**
 * Checks a project's files. `kind` "app": server/ runs on BitPull's backend, everything else is sent to visitors;
 * "site": every file is sent to visitors.
 */
export function scanProject(files: ScanFile[], opts: { kind?: "site" | "app" } = {}): ScanFinding[] {
  const out: ScanFinding[] = [];
  const add = (f: ScanFinding) => out.push(f);
  const names = connectorSecretNames();
  const text = files.filter((f) => TEXT.test(f.path) && f.text.length <= MAX_TEXT);
  const server = text.filter((f) => (opts.kind === "app" ? isServer(f.path) : false) && !isLibrary(f.path) && !/^db\/|^supabase\//.test(f.path));
  const pages = text.filter((f) => (opts.kind === "app" ? isPage(f.path) : !f.path.startsWith(".bitpull/")));

  for (const f of files) {
    if (/(^|\/)\.env(\.|$)/.test(f.path) && (opts.kind !== "app" || isPage(f.path))) add({ severity: "high", code: "env_file_published", file: f.path });
    if (/(^|\/)\.git\//.test(f.path)) add({ severity: "high", code: "git_folder_published", file: f.path });
    if (/\.map$/i.test(f.path) && isPage(f.path)) add({ severity: "low", code: "source_maps_published", file: f.path });
  }

  // 1. Secrets in what visitors download (the check before publishing), and secrets written in the server's code.
  for (const f of pages) for (const p of scanPublished(f.path, f.text)) add({ severity: PUBLISH_SEVERITY[p.level] ?? "high", code: `secret_${p.code}`, file: p.file, line: p.line, detail: p.detail });
  for (const f of server) for (const p of scanPublished(f.path, f.text)) add({ severity: "medium", code: "secret_in_server_code", file: p.file, line: p.line, detail: p.detail });
  for (const f of text.filter((x) => /(^|\/)\.env/.test(x.path))) for (const p of scanEnv(f.path, f.text)) add({ severity: "high", code: p.code, file: p.file, line: p.line, detail: p.detail });

  // 2. Names of server-only connector keys in the pages (env.STRIPE_SECRET_KEY can never be read there; a value pasted
  //    next to its name is a leak).
  for (const f of pages.filter((x) => isCode(x.path) || /\.html?$/i.test(x.path))) {
    const lines = f.text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.length > 20_000) continue;
      for (const m of lines[i]!.matchAll(/\b[A-Z][A-Z0-9_]{7,63}\b/g))
        if (names.has(m[0]) || (PUBLIC_PREFIX.test(m[0]) && SECRET_NAME.test(m[0]))) {
          add({ severity: "high", code: "secret_name_in_frontend", file: f.path, line: i + 1, detail: m[0] });
          break;
        }
    }
  }

  // 3. The server's code (apps with BitPull's backend, or any functions/ folder).
  for (const f of server.filter((x) => /\.(?:js|mjs|ts|py)$/.test(x.path))) {
    const t = f.text;
    const py = f.path.endsWith(".py");
    const writes = py ? /\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(t) : /\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b|\.(?:put|delete)\(/i.test(t);
    const authed = /\b(?:currentUser|current_user|requireUser|require_user|getUser|verifyToken|verify_token|authorization|isAdmin|is_admin)\b/.test(t);
    if (writes && !authed) add({ severity: "high", code: "write_without_auth", file: f.path, line: lineOf(t, t.search(/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|\.put\(|\.delete\(/i)) });
    // SQL put together from pieces of text: injection.
    const sqlConcat = py
      ? /\b(?:run|first|all_rows|execute|prepare)\(\s*(?:env\s*,\s*)?(?:f["']{1,3}[^"'\n]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^"'\n]*\{|["'][^"'\n]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^"'\n]*["']\s*(?:%|\+|\.format\())/gi
      : /\.prepare\(\s*(?:`[^`]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{(?![^}]*["']\?["'])[^`]*`|["'][^"'\n]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^"'\n]*["']\s*\+)/gi;
    for (const m of t.matchAll(sqlConcat)) add({ severity: "high", code: "sql_concatenation", file: f.path, line: lineOf(t, m.index ?? 0) });
    // Open CORS.
    for (const m of t.matchAll(/access-control-allow-origin["']?\s*[:,]\s*(?:["']\*["']|request\.headers\.get\(\s*["']origin["']\s*\))/gi))
      add({ severity: /allow-credentials/i.test(t) ? "high" : "medium", code: "cors_open", file: f.path, line: lineOf(t, m.index ?? 0) });
    // Cookies set by hand, and changes that any other site could ask for.
    const setsCookie = /set-cookie/i.test(t) && !/sessionCookie|session_cookie|start_session|startSession/.test(t);
    if (setsCookie) {
      for (const m of t.matchAll(/["'`][^"'`\n]*=[^"'`\n]*;\s*(?:Path|Max-Age|Expires)[^"'`\n]*["'`]/gi))
        if (!/httponly/i.test(m[0]) || !/secure/i.test(m[0])) add({ severity: "medium", code: "cookie_flags_missing", file: f.path, line: lineOf(t, m.index ?? 0) });
    }
    const handlesWrites = py ? /request\.method\s*==\s*["'](?:POST|PUT|PATCH|DELETE)/.test(t) : /request\.method\s*===?\s*["'](?:POST|PUT|PATCH|DELETE)/.test(t);
    const usesCookies = /cookie|currentUser|current_user/i.test(t);
    const csrf = /sameOrigin|same_origin|csrf|x-csrf|["']origin["']/i.test(t);
    if (handlesWrites && usesCookies && !csrf) add({ severity: "high", code: "csrf_missing", file: f.path });
    // A sign-in of its own without a limit on tries.
    const login = /["'`]\/(?:api|auth)\/(?:login|signin|sign-in|log-in|session)["'`]/i.exec(t);
    if (login && /password/i.test(t) && !/tooMany|too_many|rate|limit|attempt|throttle/i.test(t)) add({ severity: "medium", code: "login_without_rate_limit", file: f.path, line: lineOf(t, login.index), detail: login[0].replace(/["'`]/g, "") });
    // Admin routes anyone signed in (or anyone) can reach.
    const admin = /["'`]\/api\/admin[\w/-]*["'`]/i.exec(t);
    if (admin && !/\b(?:isAdmin|is_admin|admin_emails|ADMIN_EMAILS|ADMIN_EMAIL|role\s*[!=]==?\s*["']admin|["']admin["']\s*[!=]==?\s*\w*\.?role|ADMIN_TOKEN)\b/.test(t)) add({ severity: "high", code: "admin_route_exposed", file: f.path, line: lineOf(t, admin.index), detail: admin[0].replace(/["'`]/g, "") });
    for (const m of t.matchAll(py ? /\b(?:eval|exec)\(/g : /\beval\(|new Function\(/g)) add({ severity: "medium", code: "eval_used", file: f.path, line: lineOf(t, m.index ?? 0) });
  }

  // 4. The pages: HTML put in from data, scripts and forms over http, frames without a sandbox.
  for (const f of pages) {
    const t = f.text;
    if (isCode(f.path) || /\.html?$/i.test(f.path)) {
      for (const m of t.matchAll(/\.(?:innerHTML|outerHTML)\s*\+?=\s*([^;\n]{0,300})/g)) {
        const rhs = m[1]!.trim();
        // A plain text written in the code is fine; anything with a variable in it is not.
        if (/^(["'])[^"'`$+]*\1\s*$/.test(rhs) || /^``$|^`[^$`]*`\s*$/.test(rhs)) continue;
        if (/DOMPurify\.sanitize|escapeHtml|escape\(|sanitize/i.test(rhs)) continue;
        add({ severity: "medium", code: "innerhtml_with_data", file: f.path, line: lineOf(t, m.index ?? 0) });
      }
      for (const m of t.matchAll(/insertAdjacentHTML\(\s*["'][\w-]+["']\s*,\s*(?!["'][^"'$]*["']\s*\))/g)) add({ severity: "medium", code: "innerhtml_with_data", file: f.path, line: lineOf(t, m.index ?? 0) });
      for (const m of t.matchAll(/dangerouslySetInnerHTML\s*=\s*\{\{\s*__html\s*:\s*(?!DOMPurify)/g)) add({ severity: "medium", code: "innerhtml_with_data", file: f.path, line: lineOf(t, m.index ?? 0) });
      for (const m of t.matchAll(/\bdocument\.write\(/g)) add({ severity: "low", code: "document_write", file: f.path, line: lineOf(t, m.index ?? 0) });
      for (const m of t.matchAll(/localStorage\.setItem\(\s*["'`][^"'`]*(?:token|jwt|session|password|secret)[^"'`]*["'`]/gi)) add({ severity: "low", code: "token_in_local_storage", file: f.path, line: lineOf(t, m.index ?? 0) });
      for (const m of t.matchAll(/\beval\(|new Function\(/g)) add({ severity: "low", code: "eval_used", file: f.path, line: lineOf(t, m.index ?? 0) });
    }
    if (isMarkup(f.path)) {
      for (const m of t.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']http:\/\/(?!localhost|127\.0\.0\.1)[^"']+["']/gi)) add({ severity: "high", code: "script_over_http", file: f.path, line: lineOf(t, m.index ?? 0) });
      for (const m of t.matchAll(/<link\b[^>]*\bhref\s*=\s*["']http:\/\/(?!localhost|127\.0\.0\.1)[^"']+["'][^>]*>/gi)) if (/stylesheet|preload|modulepreload/i.test(m[0])) add({ severity: "medium", code: "style_over_http", file: f.path, line: lineOf(t, m.index ?? 0) });
      for (const m of t.matchAll(/<form\b[^>]*\baction\s*=\s*["']http:\/\/(?!localhost|127\.0\.0\.1)[^"']+["']/gi)) add({ severity: "high", code: "form_over_http", file: f.path, line: lineOf(t, m.index ?? 0) });
      for (const m of t.matchAll(/<iframe\b[^>]*>/gi)) {
        const tag = m[0];
        const src = /\bsrc\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? "";
        if (!/\bsandbox\b/i.test(tag) && /^(?:https?:)?\/\//i.test(src) && !/youtube(?:-nocookie)?\.com|player\.vimeo\.com|google\.com\/maps|open\.spotify\.com/i.test(src)) add({ severity: "low", code: "iframe_without_sandbox", file: f.path, line: lineOf(t, m.index ?? 0) });
      }
    }
  }

  // 5. Supabase tables without row level security (projects that use Supabase).
  const migs = text.filter((f) => /^supabase\/migrations\/[^/]+\.sql$/.test(f.path)).sort((a, b) => a.path.localeCompare(b.path));
  if (migs.length) for (const p of scanMigrations(migs.map((f) => ({ rel: f.path, text: f.text })))) add({ severity: p.level === "block" ? "high" : "medium", code: p.code, file: p.file, detail: p.detail });

  // One per code, file and line; at most a few of each code; the most serious first.
  const seen = new Set<string>();
  const perCode = new Map<string, number>();
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return out
    .filter((f) => {
      const k = f.code === "source_maps_published" ? f.code : `${f.code}|${f.file ?? ""}|${f.line ?? ""}`;
      if (seen.has(k)) return false;
      seen.add(k);
      const n = (perCode.get(f.code) ?? 0) + 1;
      perCode.set(f.code, n);
      return n <= PER_CODE;
    })
    .sort((a, b) => rank[a.severity] - rank[b.severity])
    .slice(0, SCAN_MAX_FINDINGS);
}

/** What a published site's answer says about it (headers of the home page), as findings. */
export function scanHeaders(h: Record<string, string>, o: { https: boolean }): ScanFinding[] {
  const out: ScanFinding[] = [];
  const get = (k: string) => h[k.toLowerCase()] ?? "";
  const csp = get("content-security-policy");
  if (!o.https) out.push({ severity: "high", code: "hdr_not_https" });
  if (!csp) out.push({ severity: "medium", code: "hdr_no_csp" });
  else if (/script-src[^;]*'unsafe-eval'/.test(csp)) out.push({ severity: "low", code: "hdr_csp_unsafe_eval" });
  if (!get("x-frame-options") && !/frame-ancestors/.test(csp)) out.push({ severity: "medium", code: "hdr_no_frame_protection" });
  if (!/nosniff/i.test(get("x-content-type-options"))) out.push({ severity: "low", code: "hdr_no_nosniff" });
  if (!get("referrer-policy")) out.push({ severity: "low", code: "hdr_no_referrer_policy" });
  if (o.https && !get("strict-transport-security")) out.push({ severity: "low", code: "hdr_no_hsts" });
  if (get("access-control-allow-origin") === "*") out.push({ severity: "medium", code: "cors_open", detail: "/" });
  const powered = get("x-powered-by");
  if (powered) out.push({ severity: "low", code: "hdr_powered_by", detail: powered.slice(0, 40) });
  for (const c of get("set-cookie").split(/,(?=\s*[\w-]+=)/).filter(Boolean)) {
    const name = c.split("=")[0]!.trim().slice(0, 40);
    if (!/;\s*secure/i.test(c) || !/;\s*httponly/i.test(c)) out.push({ severity: "medium", code: "cookie_flags_missing", detail: name });
  }
  return out;
}
