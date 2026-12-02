import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { ToolError } from "./tools.js";

/**
 * The security check before publishing (as Lovable's "security scan"): what would put the person's site,
 * keys or users at risk once it is online. Everything runs on this computer; only `npm audit` asks npm's
 * registry about the project's packages (names and versions), as `npm install` already does.
 *
 * "block" stops the publication until fixed or until the person chooses "publish anyway";
 * "warn" is said and the publication goes on.
 */
export interface Finding {
  level: "block" | "warn";
  code: string;
  file?: string;
  line?: number;
  /** A hint that never contains the secret itself: at most its first characters. */
  detail?: string;
}

export class SecurityCheckError extends ToolError {
  constructor(readonly findings: Finding[]) {
    super(`security_check_failed: ${findings.filter((f) => f.level === "block").map(describe).join("; ")}`);
  }
}

export const describe = (f: Finding) => `${f.code}${f.file ? ` in ${f.file}${f.line ? `:${f.line}` : ""}` : ""}${f.detail ? ` (${f.detail})` : ""}`;

const SECRETS: { code: string; re: RegExp }[] = [
  { code: "stripe_secret_key", re: /\b(?:sk|rk)_live_[0-9a-zA-Z]{16,}/ },
  { code: "aws_access_key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { code: "private_key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/ },
  { code: "github_token", re: /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{50,}/ },
  { code: "anthropic_key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { code: "openai_key", re: /\bsk-(?:proj-|svcacct-)?(?!ant-)[A-Za-z0-9_-]{32,}/ },
  { code: "slack_token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { code: "database_password", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s:@"'`/]+:[^\s@"'`/]{3,}@[^\s"'`]+/ },
];
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;
const TEXT_FILE = /\.(?:html?|js|mjs|cjs|jsx|ts|tsx|json|css|txt|xml|svg|map|md|vue|svelte|astro|php|py|rb|env|ya?ml|toml|ini|cfg|conf)$/i;
const MAX_SCAN = 3 * 1024 * 1024;
const MAX_FINDINGS = 40;

/** The first characters of a secret, enough to find it, never enough to use it. */
const hint = (s: string) => `${s.slice(0, 6)}…`;

/** Secrets that must never be in what visitors download. */
export function scanText(rel: string, text: string): Finding[] {
  const out: Finding[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && out.length < 10; i++) {
    const l = lines[i]!;
    if (l.length > 200_000) continue;
    for (const s of SECRETS) {
      const m = s.re.exec(l);
      if (m) out.push({ level: "block", code: s.code, file: rel, line: i + 1, detail: hint(m[0]) });
    }
    for (const m of l.matchAll(JWT)) {
      try {
        const payload = JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8")) as { role?: string };
        if (payload.role === "service_role") out.push({ level: "block", code: "supabase_service_role_key", file: rel, line: i + 1, detail: hint(m[0]) });
      } catch {}
    }
  }
  return out;
}

const PUBLIC_PREFIX = /^(?:VITE_|NEXT_PUBLIC_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_)/;
const SECRET_NAME = /SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|PASSWD|_SK\b|STRIPE_SK|ADMIN_KEY|DATABASE_URL/;

/** Variables that the build puts in the browser's code, with names of secrets. */
export function scanEnv(rel: string, text: string): Finding[] {
  const out: Finding[] = [];
  text.split("\n").forEach((l, i) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(l);
    if (m && PUBLIC_PREFIX.test(m[1]!) && SECRET_NAME.test(m[1]!)) out.push({ level: "block", code: "secret_in_public_variable", file: rel, line: i + 1, detail: m[1] });
  });
  return out;
}

/** Supabase tables that anyone with the public key could read or change. */
export function scanMigrations(files: { rel: string; text: string }[]): Finding[] {
  const sql = files.map((f) => f.text.replace(/--[^\n]*/g, "")).join("\n");
  const out: Finding[] = [];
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

async function walk(dir: string, rel = "", out: { rel: string; abs: string; size: number }[] = []) {
  for (const e of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!["node_modules", ".git", ".next", ".svelte-kit", ".turbo", ".cache", ".bitpull", ".wrangler", ".vercel"].includes(e.name)) await walk(dir, r, out);
    } else if (e.isFile()) out.push({ rel: r, abs: join(dir, r), size: (await stat(join(dir, r))).size });
    if (out.length > 20_000) break;
  }
  return out;
}

/** `npm audit`: packages with known high or critical vulnerabilities. Skipped when npm is not there. */
async function audit(folder: string): Promise<Finding[]> {
  if (!(await stat(join(folder, "package-lock.json")).then(() => true, () => false))) return [];
  const json = await new Promise<string>((resolve) => {
    execFile(process.platform === "win32" ? "npm.cmd" : "npm", ["audit", "--json", "--omit=dev"], { cwd: folder, timeout: 90_000, maxBuffer: 20 * 1024 * 1024, shell: process.platform === "win32" }, (_err, stdout) => resolve(String(stdout ?? "")));
  });
  try {
    const r = JSON.parse(json) as { metadata?: { vulnerabilities?: Record<string, number> }; vulnerabilities?: Record<string, { severity?: string }> };
    const v = r.metadata?.vulnerabilities ?? {};
    const bad = (v.high ?? 0) + (v.critical ?? 0);
    if (!bad) return [];
    const names = Object.entries(r.vulnerabilities ?? {}).filter(([, x]) => x.severity === "high" || x.severity === "critical").map(([n]) => n).slice(0, 8);
    return [{ level: "warn", code: "vulnerable_packages", detail: `${bad}: ${names.join(", ")}` }];
  } catch {
    return [];
  }
}

/**
 * Checks a project before it goes online: the files visitors will download (`published`: the built folder,
 * or the sources for a host that builds them), `.env` files, Supabase migrations and, with `audit`, packages.
 */
export async function securityCheck(folder: string, o: { published?: { rel: string; abs: string; size: number }[]; audit?: boolean } = {}): Promise<{ findings: Finding[]; files: number }> {
  const findings: Finding[] = [];
  const published = o.published ?? (await walk(folder)).filter((f) => !/(^|\/)\.env/.test(f.rel));
  for (const f of published) {
    if (findings.length >= MAX_FINDINGS) break;
    if (/\.map$/i.test(f.rel)) findings.push({ level: "warn", code: "source_maps_published", file: f.rel });
    if (/(^|\/)\.git\//.test(f.rel)) findings.push({ level: "block", code: "git_folder_published", file: f.rel });
    if (!TEXT_FILE.test(f.rel) || f.size > MAX_SCAN) continue;
    findings.push(...scanText(f.rel, await readFile(f.abs, "utf8").catch(() => "")));
  }
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    const text = await readFile(join(folder, name), "utf8").catch(() => null);
    if (text) findings.push(...scanEnv(name, text));
  }
  const migDir = join(folder, "supabase", "migrations");
  const migs = (await readdir(migDir).catch(() => [] as string[])).filter((n) => n.endsWith(".sql")).sort();
  if (migs.length) findings.push(...scanMigrations(await Promise.all(migs.map(async (n) => ({ rel: `supabase/migrations/${n}`, text: await readFile(join(migDir, n), "utf8").catch(() => "") })))));
  if (o.audit) findings.push(...(await audit(folder)));
  // One line per problem and place; source maps once.
  const seen = new Set<string>();
  const unique = findings.filter((f) => {
    const k = f.code === "source_maps_published" ? f.code : describe(f);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  unique.sort((a, b) => (a.level === b.level ? 0 : a.level === "block" ? -1 : 1));
  return { findings: unique.slice(0, MAX_FINDINGS), files: published.length };
}
