/**
 * The project's index for the agent: "where is the login checked?" finds the right files by meaning, not
 * only by the exact words (owner's plan, 2026-11-30, like Cursor's codebase index).
 *
 * Everything stays on this computer: pieces of the project's files are turned into vectors by a small
 * embedding model in the computer's own Ollama, kept in ~/.bitpull/index, and brought up to date for the
 * files that changed whenever the agent searches. Files with credentials are never read.
 *
 * Meaning and words together (2026-12-27): the same search also looks for the question's words in the files, so it
 * finds names as well, answers while the index is being built, and works on a computer without the model. Code
 * comes before tests, documents and translations, unless the question is about those.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { listFiles, readTextFile } from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { isSecretPath } from "./projects.js";

/**
 * About 620 MB, made for search in 100 languages and in code (Google's Gemma terms). Until 1.80.1 it was
 * nomic-embed-text, which reads English only: of 18 questions about BitPull's code asked in Italian, the right file
 * was among the first three 0 times with that one and 17 with this, at the same speed (measured on an M2, 2026-12-27).
 */
export const INDEX_MODEL = "embeddinggemma:300m";

const CHUNK_LINES = 80;
const STEP_LINES = 64;
const MAX_FILE_BYTES = 1_000_000;
const MAX_CHUNKS = 20_000;
const BATCH = 32;
const TEXT_EXT = /\.(c|cc|cpp|cs|css|dart|ex|exs|go|h|hpp|html?|java|jsx?|json|kt|kts|lua|md|mdx|mjs|cjs|php|py|rb|rs|sass|scala|scss|sh|sql|svelte|swift|toml|tsx?|txt|vue|xml|ya?ml|zig|astro|graphql|prisma|proto|tf|ini|cfg|gradle|r|jl|clj|elm|erl|hs|ml|nim|pl|ps1|bat)$/i;
/** Texts in many languages and big data files: found by their words, not worth the minutes their vectors take. */
const WORDS_ONLY = /(^|\/)([\w-]*i18n|locales?|translations?|legal)\//i;
const DATA_EXT = /\.(json|xml)$/i;
const DATA_MAX_BYTES = 50_000;
const SKIP = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|Cargo\.lock|poetry\.lock|composer\.lock|go\.sum)$|\.min\.(js|css)$|\.map$/;

interface Chunk {
  start: number;
  end: number;
  /** Float32 vector, base64. */
  v: string;
}
interface Saved {
  model: string;
  files: Record<string, { mtime: number; size: number; hash?: string; chunks: Chunk[] }>;
}

export type Embed = (texts: string[]) => Promise<number[][]>;

/** The words the model expects around a piece of a file and around a question. */
export const pieceText = (path: string, text: string) => `title: ${path} | text: ${text}`;
export const questionText = (query: string) => `task: code retrieval | query: ${query}`;

/**
 * How long the model stays in memory after a search (about 0.7 GB): on a computer with 8 GB or less two minutes, so
 * that the room goes back to the person's apps; it is loaded again in a moment (owner, 2026-12-28).
 */
export const indexKeepAlive = (memory = totalmem()) => (memory < 9 * 1024 ** 3 ? "2m" : "10m");

/** Ollama's /api/embed. */
export function ollamaEmbed(ollamaUrl: string, model = INDEX_MODEL): Embed {
  return async (texts) => {
    const res = await fetch(new URL("/api/embed", ollamaUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, input: texts, keep_alive: indexKeepAlive(), truncate: true }),
      signal: AbortSignal.timeout(120_000),
    });
    if (res.status === 404) throw new Error("no_index_model");
    if (!res.ok) throw new Error(`index_model_failed_${res.status}`);
    const data = (await res.json()) as { embeddings?: number[][] };
    if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) throw new Error("index_model_failed");
    return data.embeddings;
  };
}

const pack = (v: number[]) => Buffer.from(new Float32Array(v).buffer).toString("base64");
const unpack = (s: string) => {
  const b = Buffer.from(s, "base64");
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
};
function cosine(a: Float32Array | number[], b: Float32Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < b.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Pieces of a file, overlapping a little so that a function cut in two is still found whole. */
export function chunksOf(text: string): { start: number; end: number; text: string }[] {
  const lines = text.split("\n");
  const out: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += STEP_LINES) {
    const part = lines.slice(i, i + CHUNK_LINES).join("\n");
    if (part.trim()) out.push({ start: i + 1, end: Math.min(lines.length, i + CHUNK_LINES), text: part.slice(0, 6000) });
    if (i + CHUNK_LINES >= lines.length) break;
  }
  return out;
}

// ---- which files, and which come first ------------------------------------------------------------------

export type Kind = "code" | "config" | "test" | "doc" | "data";

/** What a file is, from its path: where something is done is in the code, not in its translations. */
export function kindOf(path: string): Kind {
  if (WORDS_ONLY.test(path)) return "data";
  if (/(^|\/)(tests?|__tests__|specs?|e2e|fixtures|__mocks__)\//i.test(path) || /([._-](test|spec)|_test)\.\w+$/i.test(path) || /(^|\/)test_[^/]+\.py$/i.test(path)) return "test";
  if (/\.(md|mdx|txt)$/i.test(path)) return "doc";
  if (/\.(json|xml|ya?ml|toml|ini|cfg|tf)$/i.test(path)) return "config";
  return "code";
}
const ORDER: Kind[] = ["code", "config", "test", "doc", "data"];
const WEIGHT: Record<Kind, number> = { code: 1, config: 0.7, test: 0.6, doc: 0.55, data: 0.35 };
/** The question itself is about tests, documents or translations: those are not put after the code. */
const ABOUT: Partial<Record<Kind, RegExp>> = {
  test: /\b(tests?|specs?|testing)\b/i,
  doc: /\b(docs?|documentation|documentazione|readme|changelog|guides?|guida)\b/i,
  data: /\b(translations?|translated|traduzion[ei]|tradott[oi]|i18n|locales?|legal|privacy policy)\b/i,
  config: /\b(config(uration)?|configurazione|package\.json|ya?ml|settings file)\b/i,
};

/** Tells the files of a git project from the ignored ones (build output, copies); null when it is not one. */
function gitFiles(folder: string): Promise<((path: string) => boolean) | null> {
  return new Promise((resolve) => {
    execFile("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: folder, timeout: 10_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, out) => {
      // A project inside this one (a submodule, another git folder) is named as a folder: its files are all kept.
      const list = new Set(err ? [] : String(out).split("\0").filter(Boolean).map((p) => p.replace(/\/$/, "").normalize("NFC")));
      if (!list.size) return resolve(null);
      resolve((path) => {
        for (let p = path.normalize("NFC"); p; p = p.slice(0, Math.max(0, p.lastIndexOf("/")))) if (list.has(p)) return true;
        return false;
      });
    });
  });
}

/** The text files a search reads, the code first: a first build is useful after its first minutes. */
export async function searchableFiles(folder: string): Promise<{ path: string; size: number; kind: Kind }[]> {
  const [all, git] = await Promise.all([listFiles(folder).catch(() => []), gitFiles(folder)]);
  return all
    .filter((f) => TEXT_EXT.test(f.path) && !SKIP.test(f.path) && !isSecretPath(f.path) && f.size <= MAX_FILE_BYTES && (!git || git(f.path)))
    .map((f) => ({ path: f.path, size: f.size, kind: kindOf(f.path) }))
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

// ---- words ----------------------------------------------------------------------------------------------

const STOP = new Set("the and for are was were with from that this then than into onto what when where which who whom how why does did done has have had can could should would will its his her their our your you they them there here not but any all some one two use used using make made makes get gets set about after before file files code project function del della dello delle degli dei nel nella nelle negli sul sulla con per che chi cosa dove quando come quale quali sono viene vengono una uno gli dal dalla alla allo alle agli non più tra fra anche questo questa".split(" "));

/** The words to look for: a name as it is written, and the parts it is made of; endings cut, so "hashed" finds "hash". */
export function queryTerms(query: string): string[] {
  const out = new Set<string>();
  for (const raw of query.match(/[\p{L}\p{N}_$]+/gu) ?? []) {
    if (/[a-z][A-Z]|_/.test(raw)) out.add(raw.toLowerCase());
    for (const w of raw.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[\s_$]+/)) {
      if (w.length < 3 || STOP.has(w)) continue;
      const stem = /^[a-z]+$/.test(w) ? w.replace(/(ing|ed|es|s)$/, "") : w;
      out.add(stem.length >= 4 ? stem : w);
    }
  }
  return [...out].slice(0, 24);
}

export interface Piece {
  path: string;
  start: number;
  end: number;
}

/** The pieces with the question's words, best first: rare words count more, and words in the file's name too. */
export function byWords(files: { path: string; text: string }[], query: string): Piece[] {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const found: { p: Piece; n: number[]; inPath: boolean[] }[] = [];
  const df = terms.map(() => 0);
  let total = 0;
  for (const f of files) {
    const path = f.path.toLowerCase();
    const inPath = terms.map((t) => path.includes(t));
    const whole = f.text.toLowerCase();
    const inFile = terms.map((t) => whole.includes(t));
    total += Math.ceil(f.text.split("\n").length / STEP_LINES);
    if (!inFile.some(Boolean) && !inPath.some(Boolean)) continue;
    for (const c of chunksOf(f.text)) {
      const low = c.text.toLowerCase();
      const n = terms.map((t, i) => (inFile[i] ? low.split(t).length - 1 : 0));
      n.forEach((x, i) => x && df[i]!++);
      if (n.some(Boolean) || inPath.some(Boolean)) found.push({ p: { path: f.path, start: c.start, end: c.end }, n, inPath });
    }
  }
  const rare = df.map((d) => Math.log(1 + total / (d + 1)));
  return found
    .map((x) => ({ p: x.p, s: x.n.reduce((s, n, i) => s + rare[i]! * (n / (n + 1.2) + (x.inPath[i] ? 0.5 : 0)), 0) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, POOL)
    .map((x) => x.p);
}

const POOL = 200;
/** How fast the places after the first lose weight when the two lists are joined. */
const RANK_K = 20;
const WORDS_WEIGHT = 0.6;

/** The two lists as one: a piece high in both comes first. One or two pieces of a file at most: more files, not the same one. */
export function joined(meaning: Piece[], words: Piece[], query: string, k: number): (Piece & { score: number })[] {
  const score = new Map<string, Piece & { score: number }>();
  const add = (list: Piece[], weight: number) =>
    list.slice(0, POOL).forEach((p, i) => {
      const kind = kindOf(p.path);
      const id = `${p.path}\0${p.start}`;
      const was = score.get(id) ?? { ...p, score: 0 };
      was.score += (weight * (ABOUT[kind]?.test(query) ? 1 : WEIGHT[kind])) / (RANK_K + i);
      score.set(id, was);
    });
  add(meaning, 1);
  add(words, WORDS_WEIGHT);
  const perFile = new Map<string, number>();
  return [...score.values()]
    .sort((a, b) => b.score - a.score)
    .filter((h) => (perFile.set(h.path, (perFile.get(h.path) ?? 0) + 1).get(h.path)! <= 2))
    .slice(0, k);
}

export interface Found {
  hits: (Piece & { score: number })[];
  /** ready: the whole project by meaning; building: a part, and the rest by words; words: no model on this computer. */
  index: "ready" | "building" | "words";
}

export const indexFile = (folder: string, home = bitpullHome()) => join(home, "index", `${createHash("sha256").update(folder).digest("hex").slice(0, 24)}.json`);

export class CodeIndex {
  private saved: Saved | null = null;
  private building: Promise<void> | null = null;

  constructor(
    readonly folder: string,
    private embed: Embed,
    private model = INDEX_MODEL,
    private file = indexFile(folder),
  ) {}

  private async load(): Promise<Saved> {
    if (this.saved) return this.saved;
    const raw = await readFile(this.file, "utf8").then((t) => JSON.parse(t) as Saved, () => null);
    this.saved = raw && raw.model === this.model && raw.files ? raw : { model: this.model, files: {} };
    return this.saved;
  }

  private async save() {
    await mkdir(join(this.file, ".."), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(this.saved));
    await rename(tmp, this.file);
  }

  /** The files that changed since last time, read again; the removed ones dropped. One update at a time. */
  update(): Promise<void> {
    this.building ??= this.doUpdate().finally(() => (this.building = null));
    return this.building;
  }

  private async doUpdate() {
    const saved = await this.load();
    const files = (await searchableFiles(this.folder)).filter((f) => f.kind !== "data" && !(DATA_EXT.test(f.path) && f.size > DATA_MAX_BYTES));
    const present = new Set(files.map((f) => f.path));
    let changed = false;
    for (const p of Object.keys(saved.files)) {
      if (!present.has(p)) {
        delete saved.files[p];
        changed = true;
      }
    }
    let total = Object.values(saved.files).reduce((n, f) => n + f.chunks.length, 0);
    let lastSave = Date.now();
    for (const f of files) {
      const st = await stat(join(this.folder, f.path)).catch(() => null);
      if (!st) continue;
      const old = saved.files[f.path];
      if (old && old.mtime === st.mtimeMs && old.size === st.size) continue;
      const text = await readTextFile(join(this.folder, f.path), st.size).catch(() => null);
      const hash = createHash("sha256").update(text ?? "").digest("base64").slice(0, 22);
      // Same words with another date (a branch opened and closed): nothing to read again.
      if (old && old.hash === hash) {
        Object.assign(old, { mtime: st.mtimeMs, size: st.size });
        changed = true;
        continue;
      }
      const parts = text === null ? [] : chunksOf(text);
      if (total - (old?.chunks.length ?? 0) + parts.length > MAX_CHUNKS) continue;
      const entry = { mtime: st.mtimeMs, size: st.size, hash, chunks: [] as Chunk[] };
      for (let i = 0; i < parts.length; i += BATCH) {
        const batch = parts.slice(i, i + BATCH);
        const vecs = await this.embed(batch.map((p) => pieceText(f.path, p.text)));
        batch.forEach((p, j) => entry.chunks.push({ start: p.start, end: p.end, v: pack(vecs[j]!) }));
      }
      // File by file: a search during a long first build already finds what is done.
      total += entry.chunks.length - (old?.chunks.length ?? 0);
      saved.files[f.path] = entry;
      changed = true;
      if (Date.now() - lastSave > 15_000) {
        await this.save();
        lastSave = Date.now();
      }
    }
    if (changed) await this.save();
  }

  /** The pieces closest in meaning, best first, from what is ready after a short wait: a long first build goes on in the background. */
  private async byMeaning(query: string, waitMs: number): Promise<{ list: Piece[]; done: boolean }> {
    let done = false;
    let problem: Error | null = null;
    const building = this.update().then(() => void (done = true), (err: Error) => void (problem = err));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([building, new Promise((r) => (timer = setTimeout(r, waitMs)))]);
    clearTimeout(timer);
    const saved = await this.load();
    if (!Object.keys(saved.files).length) {
      if (problem) throw problem;
      return { list: [], done };
    }
    const [q] = await this.embed([questionText(query)]);
    const hits: (Piece & { s: number })[] = [];
    for (const [path, f] of Object.entries(saved.files)) for (const c of f.chunks) hits.push({ path, start: c.start, end: c.end, s: cosine(q!, unpack(c.v)) });
    return { list: hits.sort((a, b) => b.s - a.s).slice(0, POOL), done };
  }

  /**
   * Where the project does what the question says, by meaning and by words, best first. `work`: the agent's own copy
   * of the project (a git worktree). Its words are read there; the meaning comes from the project's one index, so
   * that six agents at work do not build it six times.
   */
  async find(query: string, k = 10, o: { waitMs?: number; work?: string } = {}): Promise<Found> {
    const root = o.work ?? this.folder;
    const read = async () => {
      const files: { path: string; text: string }[] = [];
      for (const f of await searchableFiles(root)) {
        const text = await readTextFile(join(root, f.path), f.size).catch(() => null);
        if (text) files.push({ path: f.path, text });
      }
      return files;
    };
    const [files, meaning] = await Promise.all([read(), this.byMeaning(query, o.waitMs ?? 10_000).catch(() => null)]);
    const here = new Set(files.map((f) => f.path));
    const hits = joined((meaning?.list ?? []).filter((p) => here.has(p.path)), byWords(files, query), query, k);
    return { hits, index: !meaning ? "words" : meaning.done ? "ready" : "building" };
  }
}

const indexes = new Map<string, CodeIndex>();
export function codeIndex(folder: string, ollamaUrl: string): CodeIndex {
  let ix = indexes.get(folder);
  if (!ix) {
    ix = new CodeIndex(folder, ollamaEmbed(ollamaUrl));
    indexes.set(folder, ix);
  }
  return ix;
}
