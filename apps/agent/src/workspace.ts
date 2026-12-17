import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants as fsc } from "node:fs";
import { appendFile, copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { isBinary, listFiles, readTextFile } from "@bitpull/core";
import { z } from "zod";
import { authorisedFolder, bitpullHome } from "./config.js";
import { isSecretPath, resolveInside } from "./projects.js";
import { MAX_READ, PcFiles } from "./pcfiles.js";
import { openInBrowser } from "./setup.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * The editor's side of a project: what the person does by hand on files of an authorised folder. Only the
 * app's own page reaches these, with its token; a model never does. The same folder rules as the agent
 * apply (inside the folder, links included, never .git), except that the person may open their own
 * secret files: those are shown to them, and never sent to a model.
 */

const MAX_EDIT_BYTES = 5_000_000;
/** Files put into a project by hand ("Add files"): at most this many at once, each at most MAX_READ. */
const MAX_ADD = 50;
/** A piece of a file sent from a page (the phone's link carries 2 MB a message at most). */
const MAX_PIECE_B64 = 1_500_000;
/** Files whose text can be what a page shows: markup, components, templates, content. */
const SOURCE_TEXT = /\.(html?|jsx|tsx|js|mjs|ts|vue|svelte|astro|mdx?|php|py|erb|hbs|njk|liquid|twig|ejs|pug|json|ya?ml|txt)$/i;
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
/** The path of a picture as the page names it, without address, query and framework wrapping (Next's image service). */
function imagePath(src: string): string | null {
  if (/^(data|blob):/i.test(src)) return null;
  try {
    let u = new URL(src, "http://page.invalid/");
    const inner = u.pathname.endsWith("/_next/image") ? u.searchParams.get("url") : null;
    if (inner) u = new URL(inner, "http://page.invalid/");
    return decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
}
const imageName = (src: string) => imagePath(src)?.split("/").pop() || null;
/** The project's own file behind a picture of the page, when there is only one it can be. */
function imageFile(paths: string[], src: string): string | null {
  const name = imageName(src);
  if (!name) return null;
  const same = paths.filter((f) => f.split("/").pop() === name);
  if (same.length < 2) return same[0] ?? null;
  const path = imagePath(src)!.replace(/^\/+/, "");
  const exact = same.filter((f) => f === path || f === `public/${path}`);
  return exact.length === 1 ? exact[0]! : null;
}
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

  /**
   * A name not taken yet in a folder of the project: "photo.png", then "photo-2.png"... (as when one copies
   * a file into a folder on the computer, without spaces so that the agent's @mention reads it).
   */
  private async freeName(root: string, dir: string, name: string): Promise<string> {
    const clean = basename(String(name).replace(/\\/g, "/")).replace(/[\0-\x1f<>:"|?*]/g, "_").slice(0, 200) || "file";
    const ext = extname(clean);
    const stem = clean.slice(0, clean.length - ext.length) || "file";
    const base = dir === "." || dir === "" ? "" : `${dir.replace(/\/+$/, "")}/`;
    for (let n = 1; n <= 200; n++) {
      const rel = `${base}${n === 1 ? clean : `${stem}-${n}${ext}`}`;
      const { abs, rel: norm } = await resolveInside(root, rel, { write: true, secretsOk: true });
      if (!(await stat(abs).catch(() => null))) return norm;
    }
    throw new ToolError("already_exists");
  }

  /**
   * Files of this computer added to the project (Projects' "Add files", the attach button of the agent): the
   * person picks them on the computer, or from the phone among the computer's files (pcfiles.ts). Copied,
   * never moved; a file already in the project is only named. Never an AI's (actions.ts NOT_FOR_AI).
   */
  async addFiles(b: unknown) {
    const p = Folder.extend({ dir: z.string().max(2000).default("."), paths: z.array(z.string().min(1).max(4096)).min(1).max(MAX_ADD) }).parse(b);
    const root = await this.root(p.folder);
    const pc = new PcFiles(this.ctx);
    const out: string[] = [];
    for (const from of p.paths) {
      const real = await pc.allowed(from);
      const s = await stat(real);
      if (!s.isFile()) throw new ToolError("pcfiles_not_a_file");
      const inProject = relative(root, real);
      if (inProject && inProject !== ".." && !inProject.startsWith(`..${sep}`) && !isAbsolute(inProject)) {
        out.push(inProject.split(sep).join("/"));
        continue;
      }
      if (s.size > MAX_READ) throw new ToolError("pcfiles_too_big");
      const rel = await this.freeName(root, p.dir, basename(real));
      const { abs } = await resolveInside(root, rel, { write: true, secretsOk: true });
      await mkdir(dirname(abs), { recursive: true });
      await copyFile(real, abs, fsc.COPYFILE_EXCL);
      out.push(rel);
    }
    return { paths: out };
  }

  /**
   * A file sent by the page itself (the phone's own photos and files, or a file picked in the computer's
   * browser), in pieces: the first piece (offset 0) chooses a free name next to `path` and says which; the
   * others go on at the end of that file, at the size it has.
   */
  async upload(b: unknown) {
    const p = Path.extend({ data: z.string().max(MAX_PIECE_B64), offset: z.number().int().min(0).default(0) }).parse(b);
    const root = await this.root(p.folder);
    const bytes = Buffer.from(p.data, "base64");
    if (p.offset === 0) {
      const rel = await this.freeName(root, dirname(p.path.replace(/\\/g, "/")), basename(p.path.replace(/\\/g, "/")));
      const { abs } = await resolveInside(root, rel, { write: true, secretsOk: true });
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, bytes, { flag: "wx" });
      return { path: rel, size: bytes.length };
    }
    const { abs, rel } = await resolveInside(root, p.path, { write: true, secretsOk: true });
    const s = await stat(abs).catch(() => null);
    if (!s || !s.isFile() || s.size !== p.offset) throw new ToolError("upload_out_of_order");
    if (s.size + bytes.length > MAX_READ) {
      await rm(abs, { force: true });
      throw new ToolError("pcfiles_too_big");
    }
    await appendFile(abs, bytes);
    return { path: rel, size: s.size + bytes.length };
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

  /**
   * Where a new picture goes ("Change the picture" on the preview): beside the one it takes the place of, when that
   * is a file of the project, or else the site's pictures folder.
   */
  async imagePlace(b: unknown) {
    const p = Folder.extend({ src: z.string().max(4000) }).parse(b);
    const root = await this.root(p.folder);
    const files = await listFiles(root);
    const old = imageFile(files.map((f) => f.path), p.src);
    if (old) return { dir: dirname(old).replace(/\\/g, "/") };
    return { dir: files.some((f) => f.path.startsWith("public/")) ? "public/images" : "images" };
  }

  /**
   * The picture the person chose takes the place of the one on the preview: when the old one is named exactly once
   * in the site's source, the name is changed there at once, with the old file kept in the local history. Used in
   * several places, or built by code: left to the AI, as for a text (the new file is in the project already).
   */
  async replaceImage(b: unknown) {
    const p = Path.extend({ src: z.string().max(4000) }).parse(b);
    const root = await this.root(p.folder);
    const fresh = (await resolveInside(root, p.path, {})).rel.replace(/\\/g, "/");
    if (!IMAGE_FILE.test(fresh)) throw new ToolError("not_an_image");
    const no = (matches: number) => ({ applied: false, matches, path: fresh });
    const name = imageName(p.src);
    if (!name) return no(0);
    const files = await listFiles(root);
    const external = /^(https?:)?\/\//i.test(p.src) && !imageFile(files.map((f) => f.path), p.src);
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // A path in the source that ends with that name; for a picture of another site, its whole address.
    const forms = [...new Set([name, encodeURIComponent(name), encodeURI(name)])].map(esc).join("|");
    const re = external
      ? new RegExp(`(?<=["'\\x60(\\s=])(?:${[...new Set([p.src, p.src.replace(/&/g, "&amp;")])].map(esc).join("|")})(?=["'\\x60)\\s>]|$)`, "g")
      : new RegExp(`(?<=["'\\x60(\\s=/])(?:${forms})(?=["'\\x60)\\s>?#]|$)`, "g");
    let hit: { path: string; text: string } | null = null;
    let total = 0;
    for (const f of files) {
      if (!SOURCE_TEXT.test(f.path) && !/\.(css|scss|sass|less)$/i.test(f.path)) continue;
      if (isSecretPath(f.path) || f.size > MAX_EDIT_BYTES || /(^|\/)(package-lock\.json|pnpm-lock\.yaml|composer\.lock)$/.test(f.path)) continue;
      const text = await readTextFile(join(root, f.path), f.size).catch(() => null);
      const n = text?.match(re)?.length ?? 0;
      if (!n) continue;
      total += n;
      hit = { path: f.path, text: text! };
      if (total > 1) return no(total);
    }
    if (!hit) return no(0);
    const old = imageFile(files.map((f) => f.path), p.src);
    let neu: string;
    if (external) {
      // Only where the address to write is certain: the public folder, or a plain HTML page.
      if (fresh.startsWith("public/")) neu = `/${fresh.slice("public/".length)}`;
      else if (/\.html?$/i.test(hit.path)) neu = relative(dirname(hit.path), fresh).split(sep).join("/");
      else return no(total);
      neu = encodeURI(neu);
    } else {
      // The same folder: only the name changes, whatever way the path is written.
      if (!old || dirname(old) !== dirname(fresh)) return no(total);
      neu = encodeURIComponent(basename(fresh));
    }
    const { abs, rel } = await this.place({ folder: p.folder, path: hit.path }, true);
    await this.remember(root, rel, hit.text, "preview");
    await writeFile(abs, hit.text.replace(re, () => neu));
    return { applied: true, path: fresh, file: rel };
  }

  /**
   * A text changed by hand on the preview ("double-click a text"): when that text appears exactly once in the
   * site's source files, it is replaced there at once, with the old file kept in the local history. Spaces
   * may differ (the page shows one space where the source breaks the line), and the source may write
   * characters as HTML entities. Anything else (no match, several, text built by code) is left to the AI.
   */
  async replaceText(b: unknown) {
    const p = Folder.extend({ old: z.string().max(2000), new: z.string().max(5000) }).parse(b);
    const root = await this.root(p.folder);
    const old = p.old.replace(/\s+/g, " ").trim();
    const neu = p.new.replace(/\s+/g, " ").trim();
    if (old.length < 2 || old === neu) return { applied: false, matches: 0 };
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const pattern = (t: string) => new RegExp(t.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "g");
    const forms = [...new Set([old, esc(old)])].map((form) => ({ form, re: pattern(form), escaped: form !== old }));
    const files = (await listFiles(root)).filter((f) => SOURCE_TEXT.test(f.path) && !/(^|\/)(package-lock\.json|pnpm-lock\.yaml|composer\.lock)$/.test(f.path) && !isSecretPath(f.path) && f.size <= MAX_EDIT_BYTES);
    const found: { path: string; text: string; re: RegExp; escaped: boolean }[] = [];
    let total = 0;
    for (const f of files) {
      const text = await readTextFile(join(root, f.path), f.size).catch(() => null);
      if (text === null) continue;
      for (const v of forms) {
        const n = text.match(v.re)?.length ?? 0;
        if (n) {
          total += n;
          found.push({ path: f.path, text, re: v.re, escaped: v.escaped });
          break;
        }
      }
      if (total > 1) return { applied: false, matches: total };
    }
    const hit = found[0];
    if (total !== 1 || !hit) return { applied: false, matches: total };
    const { abs, rel } = await this.place({ folder: p.folder, path: hit.path }, true);
    await this.remember(root, rel, hit.text, "preview");
    await writeFile(abs, hit.text.replace(hit.re, () => (hit.escaped ? esc(neu) : neu)));
    return { applied: true, path: rel };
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
