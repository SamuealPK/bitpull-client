import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isBinary, listFiles, readTextFile } from "@bitpull/core";
import { z } from "zod";
import { authorisedFolder, bitpullHome } from "./config.js";
import { isSecretPath, resolveInside } from "./projects.js";
import { openInBrowser } from "./setup.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * The editor's side of a project: what the person does by hand on files of an authorised folder. Only the
 * app's own page reaches these, with its token; a model never does. The same folder rules as the agent
 * apply (inside the folder, links included, never .git), except that the person may open their own
 * secret files: those are shown to them, and never sent to a model.
 */

const MAX_EDIT_BYTES = 5_000_000;
const MAX_RESULTS = 500;
const HISTORY_PER_FILE = 30;
const HISTORY_MAX_BYTES = 2_000_000;
const GIT_SECONDS = 60;
const CHECK_SECONDS = 180;
const OUTPUT_LIMIT = 4_000_000;

const Folder = z.object({ folder: z.string().min(1).max(4000) });
const Path = Folder.extend({ path: z.string().max(2000).default(".") });

export interface Problem {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  message: string;
  source: string;
}

/** Errors of `tsc --pretty false`: "src/a.ts(3,7): error TS2322: ...". */
export function parseTsc(output: string): Problem[] {
  const out: Problem[] = [];
  for (const line of output.split("\n")) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(line.trim());
    if (m) out.push({ file: m[1]!.replace(/\\/g, "/"), line: Number(m[2]), column: Number(m[3]), severity: m[4] as Problem["severity"], message: `${m[5]}: ${m[6]}`, source: "tsc" });
  }
  return out;
}

/** `eslint -f json`: an array of files with their messages. */
export function parseEslint(output: string, root: string): Problem[] {
  const start = output.indexOf("[");
  if (start < 0) return [];
  try {
    const files = JSON.parse(output.slice(start)) as { filePath: string; messages: { line?: number; column?: number; severity: number; message: string; ruleId?: string }[] }[];
    return files.flatMap((f) =>
      f.messages.map((m) => ({
        file: f.filePath.startsWith(root) ? f.filePath.slice(root.length + 1).replace(/\\/g, "/") : f.filePath,
        line: m.line ?? 1,
        column: m.column ?? 1,
        severity: m.severity === 2 ? ("error" as const) : ("warning" as const),
        message: m.ruleId ? `${m.message} (${m.ruleId})` : m.message,
        source: "eslint",
      })),
    );
  } catch {
    return [];
  }
}

/** Only web pages: never a file, a script or another kind of link. */
export function previewUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ToolError("preview_bad_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ToolError("preview_bad_url");
  return url.href;
}

function run(cmd: string, args: string[], cwd: string, seconds: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: seconds * 1000, maxBuffer: OUTPUT_LIMIT, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1", FORCE_COLOR: "0" } }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });
}

export class Workspace {
  constructor(private ctx: AgentContext) {}

  private async root(folder: unknown): Promise<string> {
    const real = await authorisedFolder(this.ctx.config, String(folder ?? ""));
    if (!real) throw new ToolError("project_folder_not_authorised");
    return real;
  }

  private async place(b: unknown, write = false) {
    const p = Path.parse(b);
    const root = await this.root(p.folder);
    const r = await resolveInside(root, p.path, { write, secretsOk: true });
    return { root, ...r };
  }

  /** Where earlier versions of a file are kept: outside the project, on this computer only. */
  private historyDir(root: string, rel: string) {
    const h = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
    return join(bitpullHome(), "projects", "history", h(root), h(rel));
  }

  /** Keeps the version a file had before it changes, so that the person can go back to it. */
  async remember(root: string, rel: string, text: string, why: string) {
    if (Buffer.byteLength(text) > HISTORY_MAX_BYTES) return;
    const dir = this.historyDir(root, rel);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    await writeFile(join(dir, `${id}.txt`), text, { mode: 0o600 });
    await writeFile(join(dir, `${id}.json`), JSON.stringify({ path: rel, why }), { mode: 0o600 });
    const all = (await readdir(dir)).filter((f) => f.endsWith(".txt")).sort();
    for (const old of all.slice(0, Math.max(0, all.length - HISTORY_PER_FILE))) {
      await rm(join(dir, old), { force: true });
      await rm(join(dir, old.replace(/\.txt$/, ".json")), { force: true });
    }
  }

  async tree(b: unknown) {
    const { abs, rel } = await this.place(b);
    const entries = await readdir(abs, { withFileTypes: true });
    const out = [];
    for (const e of entries) {
      if (e.name === ".git") continue;
      const childRel = rel === "." || rel === "" ? e.name : `${rel}/${e.name}`;
      const isDir = e.isDirectory();
      const size = isDir ? 0 : await stat(join(abs, e.name)).then((s) => s.size, () => 0);
      out.push({ name: e.name, path: childRel, dir: isDir, size, secret: !isDir && isSecretPath(childRel) });
    }
    out.sort((a, b2) => (a.dir === b2.dir ? a.name.localeCompare(b2.name) : a.dir ? -1 : 1));
    return { path: rel || ".", entries: out };
  }

  async read(b: unknown) {
    const { abs, rel } = await this.place(b);
    const s = await stat(abs);
    if (s.isDirectory()) throw new ToolError("is_folder");
    if (s.size > MAX_EDIT_BYTES || (await isBinary(abs))) return { path: rel, text: null, binary: true, size: s.size, mtime: s.mtimeMs, secret: isSecretPath(rel) };
    return { path: rel, text: await readFile(abs, "utf8"), binary: false, size: s.size, mtime: s.mtimeMs, secret: isSecretPath(rel) };
  }

  async write(b: unknown) {
    const p = Path.extend({ content: z.string(), mtime: z.number().optional(), force: z.boolean().optional() }).parse(b);
    if (Buffer.byteLength(p.content) > MAX_EDIT_BYTES) throw new ToolError("file_too_large");
    const { root, abs, rel } = await this.place(p, true);
    const before = await stat(abs).catch(() => null);
    // Someone else (the agent, another program) changed the file since the person opened it.
    if (before && p.mtime !== undefined && Math.abs(before.mtimeMs - p.mtime) > 1 && !p.force) throw new ToolError("file_changed_on_disk");
    if (before) {
      const old = await readTextFile(abs, before.size).catch(() => null);
      if (old !== null && old !== p.content) await this.remember(root, rel, old, "save");
    }
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, p.content);
    return { path: rel, mtime: (await stat(abs)).mtimeMs };
  }

  async create(b: unknown) {
    const p = Path.extend({ dir: z.boolean().default(false) }).parse(b);
    const { abs, rel } = await this.place(p, true);
    if (await stat(abs).catch(() => null)) throw new ToolError("already_exists");
    if (p.dir) await mkdir(abs, { recursive: true });
    else {
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, "", { flag: "wx" });
    }
    return { path: rel };
  }

  async rename(b: unknown) {
    const p = Folder.extend({ from: z.string().max(2000), to: z.string().max(2000) }).parse(b);
    const root = await this.root(p.folder);
    const from = await resolveInside(root, p.from, { write: true, secretsOk: true });
    const to = await resolveInside(root, p.to, { write: true, secretsOk: true });
    if (await stat(to.abs).catch(() => null)) throw new ToolError("already_exists");
    await mkdir(dirname(to.abs), { recursive: true });
    await rename(from.abs, to.abs);
    return { from: from.rel, to: to.rel };
  }

  /** Deleting keeps a copy of a text file in the local history first. */
  async remove(b: unknown) {
    const { root, abs, rel } = await this.place(b, true);
    const s = await stat(abs);
    if (!s.isDirectory()) {
      const old = await readTextFile(abs, s.size).catch(() => null);
      if (old !== null) await this.remember(root, rel, old, "delete");
    }
    await rm(abs, { recursive: true, force: true });
    return { path: rel };
  }

  async search(b: unknown) {
    const p = Folder.extend({ query: z.string().min(1).max(500), names: z.boolean().default(false), caseSensitive: z.boolean().default(false), regex: z.boolean().default(false) }).parse(b);
    const root = await this.root(p.folder);
    let re: RegExp;
    try {
      re = new RegExp(p.regex ? p.query : p.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), p.caseSensitive ? "" : "i");
    } catch {
      throw new ToolError("search_bad_pattern");
    }
    const files = (await listFiles(root)).filter((f) => !f.path.split("/").includes(".git"));
    if (p.names) return { results: files.filter((f) => re.test(f.path)).slice(0, MAX_RESULTS).map((f) => ({ path: f.path })) };
    const results: { path: string; line: number; text: string }[] = [];
    for (const f of files) {
      if (results.length >= MAX_RESULTS) break;
      if (isSecretPath(f.path)) continue;
      const text = await readTextFile(join(root, f.path), f.size).catch(() => null);
      if (text === null) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && results.length < MAX_RESULTS; i++) if (re.test(lines[i]!)) results.push({ path: f.path, line: i + 1, text: lines[i]!.slice(0, 300) });
    }
    return { results, truncated: results.length >= MAX_RESULTS };
  }

  // ---- git: the person's actions, never the model's ----------------------------------------

  private async git(root: string, args: string[]) {
    const r = await run("git", args, root, GIT_SECONDS);
    if (r.code !== 0 && /not a git repository/i.test(r.out)) throw new ToolError("not_a_git_repository");
    if (r.code !== 0 && /ENOENT|not found|command not found/i.test(r.out) && !r.out.includes("fatal")) throw new ToolError("git_not_installed");
    return r;
  }

  async gitStatus(b: unknown) {
    const root = await this.root(Folder.parse(b).folder);
    const r = await this.git(root, ["status", "--porcelain=v1", "-b", "-z"]);
    if (r.code !== 0) throw new ToolError(r.out.trim().slice(0, 300) || "git_failed");
    const parts = r.out.split("\0").filter(Boolean);
    const branch = parts[0]?.startsWith("## ") ? parts.shift()!.slice(3) : "";
    // git names files from the repository's top: a folder inside a repository sees them from itself.
    const prefix = (await this.git(root, ["rev-parse", "--show-prefix"])).out.trim();
    const inside = (p: string) => (!prefix ? p : p.startsWith(prefix) ? p.slice(prefix.length) : null);
    const files = [];
    for (let i = 0; i < parts.length; i++) {
      const x = parts[i]!;
      const staged = x[0]!;
      const unstaged = x[1]!;
      const path = inside(x.slice(3));
      if (staged === "R" || staged === "C") i++;
      if (path === null || path === "") continue;
      files.push({ path, staged: staged !== " " && staged !== "?" ? staged : null, unstaged: unstaged !== " " ? unstaged : null });
    }
    // What .gitignore leaves out, to show it dimmed: folders end with "/".
    const ign = await this.git(root, ["status", "--porcelain=v1", "--ignored=matching", "-z"]);
    const ignored = ign.code === 0 ? ign.out.split("\0").filter((x) => x.startsWith("!! ")).map((x) => inside(x.slice(3))).filter((x): x is string => !!x).slice(0, 2000) : [];
    return { branch, files, ignored };
  }

  async gitDiff(b: unknown) {
    const p = Path.extend({ staged: z.boolean().default(false) }).parse(b);
    const root = await this.root(p.folder);
    const { rel } = await resolveInside(root, p.path, { secretsOk: true });
    const r = await this.git(root, ["diff", "--no-color", "--no-ext-diff", ...(p.staged ? ["--cached"] : []), "--", rel]);
    const head = await this.git(root, ["show", `HEAD:${rel}`]);
    return { diff: r.out.slice(0, 1_000_000), base: head.code === 0 ? head.out : "" };
  }

  async gitStage(b: unknown, stage: boolean) {
    const p = Folder.extend({ paths: z.array(z.string().max(2000)).min(1).max(1000) }).parse(b);
    const root = await this.root(p.folder);
    const rels = [];
    for (const path of p.paths) rels.push((await resolveInside(root, path, { secretsOk: true })).rel);
    const r = await this.git(root, stage ? ["add", "--", ...rels] : ["reset", "-q", "HEAD", "--", ...rels]);
    if (r.code !== 0) throw new ToolError(r.out.trim().slice(0, 300) || "git_failed");
    return this.gitStatus(b);
  }

  async gitCommit(b: unknown) {
    const p = Folder.extend({ message: z.string().trim().min(1).max(5000) }).parse(b);
    const root = await this.root(p.folder);
    const r = await this.git(root, ["commit", "-m", p.message]);
    if (r.code !== 0) throw new ToolError(r.out.trim().slice(0, 500) || "git_failed");
    return { output: r.out.slice(0, 5000), ...(await this.gitStatus(b)) };
  }

  /** Sends commits to the remote: only with the person's explicit click, which the page says in `confirmed`. */
  async gitPush(b: unknown) {
    const p = Folder.extend({ confirmed: z.literal(true) }).parse(b);
    const root = await this.root(p.folder);
    const r = await this.git(root, ["push"]);
    if (r.code !== 0) throw new ToolError(r.out.trim().slice(0, 500) || "git_failed");
    return { output: r.out.slice(0, 5000) };
  }

  // ---- problems, history, preview ----------------------------------------------------------

  /** Runs the project's own checks, if it has them: TypeScript and ESLint. Started only by the person. */
  async problems(b: unknown) {
    const root = await this.root(Folder.parse(b).folder);
    const has = async (name: string) => !!(await stat(join(root, name)).catch(() => null));
    const npx = process.platform === "win32" ? "npx.cmd" : "npx";
    const out: Problem[] = [];
    const ran: string[] = [];
    if (await has("tsconfig.json")) {
      const r = await run(npx, ["--no-install", "tsc", "--noEmit", "--pretty", "false", "-p", "."], root, CHECK_SECONDS);
      out.push(...parseTsc(r.out));
      ran.push("tsc");
    }
    const eslint = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json"];
    for (const c of eslint) {
      if (!(await has(c))) continue;
      const r = await run(npx, ["--no-install", "eslint", "-f", "json", "."], root, CHECK_SECONDS);
      out.push(...parseEslint(r.out, root));
      ran.push("eslint");
      break;
    }
    return { problems: out.slice(0, 2000), ran };
  }

  async history(b: unknown) {
    const { root, rel } = await this.place(b);
    const dir = this.historyDir(root, rel);
    const names = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).sort().reverse();
    const versions = [];
    for (const n of names) {
      const meta = JSON.parse(await readFile(join(dir, n), "utf8").catch(() => "{}")) as { why?: string };
      versions.push({ id: n.replace(/\.json$/, ""), at: Number(n.split("-")[0]), why: meta.why ?? "" });
    }
    return { path: rel, versions };
  }

  async version(b: unknown) {
    const p = Path.extend({ id: z.string().regex(/^\d+-[0-9a-f]{8}$/) }).parse(b);
    const { root, rel } = await this.place(p);
    return { path: rel, text: await readFile(join(this.historyDir(root, rel), `${p.id}.txt`), "utf8") };
  }

  preview(b: unknown) {
    const url = previewUrl(String((b as { url?: unknown })?.url ?? ""));
    openInBrowser(url);
    return { ok: true, url };
  }

  /** The folder's name, for titles. */
  static label(folder: string) {
    return basename(folder);
  }
}
