/**
 * The project's index for the agent: "where is the login checked?" finds the right files by meaning, not
 * only by the exact words (owner's plan, 2026-11-30, like Cursor's codebase index).
 *
 * Everything stays on this computer: pieces of the project's files are turned into vectors by a small
 * embedding model in the computer's own Ollama, kept in ~/.bitpull/index, and brought up to date for the
 * files that changed whenever the agent searches. Files with credentials are never read.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listFiles, readTextFile } from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { isSecretPath } from "./projects.js";

/** Small (about 270 MB), fast, made for search, Apache 2.0. Downloaded with the Tab completion model. */
export const INDEX_MODEL = "nomic-embed-text";

const CHUNK_LINES = 80;
const STEP_LINES = 64;
const MAX_FILE_BYTES = 400_000;
const MAX_CHUNKS = 20_000;
const BATCH = 32;
const TEXT_EXT = /\.(c|cc|cpp|cs|css|dart|ex|exs|go|h|hpp|html?|java|jsx?|json|kt|kts|lua|md|mdx|mjs|cjs|php|py|rb|rs|sass|scala|scss|sh|sql|svelte|swift|toml|tsx?|txt|vue|xml|ya?ml|zig|astro|graphql|prisma|proto|tf|ini|cfg|gradle|r|jl|clj|elm|erl|hs|ml|nim|pl|ps1|bat)$/i;
const SKIP = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb|Cargo\.lock|poetry\.lock|composer\.lock|go\.sum)$|\.min\.(js|css)$|\.map$/;

interface Chunk {
  start: number;
  end: number;
  /** Float32 vector, base64. */
  v: string;
}
interface Saved {
  model: string;
  files: Record<string, { mtime: number; size: number; chunks: Chunk[] }>;
}

export type Embed = (texts: string[]) => Promise<number[][]>;

/** Ollama's /api/embed, with the prefixes nomic-embed-text expects. */
export function ollamaEmbed(ollamaUrl: string, model = INDEX_MODEL): Embed {
  return async (texts) => {
    const res = await fetch(new URL("/api/embed", ollamaUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, input: texts, keep_alive: "10m", truncate: true }),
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
    const files = (await listFiles(this.folder).catch(() => [])).filter((f) => TEXT_EXT.test(f.path) && !SKIP.test(f.path) && !isSecretPath(f.path) && f.size <= MAX_FILE_BYTES);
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
      const parts = text === null ? [] : chunksOf(text);
      if (total - (old?.chunks.length ?? 0) + parts.length > MAX_CHUNKS) continue;
      const entry = { mtime: st.mtimeMs, size: st.size, chunks: [] as Chunk[] };
      for (let i = 0; i < parts.length; i += BATCH) {
        const batch = parts.slice(i, i + BATCH);
        const vecs = await this.embed(batch.map((p) => `search_document: ${f.path}\n${p.text}`));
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

  /** The pieces closest in meaning to the question, best first. */
  async search(query: string, k = 8, waitMs = 20_000): Promise<{ path: string; start: number; end: number; score: number }[]> {
    // A long first build goes on in the background: the search uses what is ready after a short wait.
    const building = this.update();
    building.catch(() => undefined);
    await Promise.race([building, new Promise((r) => setTimeout(r, waitMs).unref())]);
    const saved = await this.load();
    const [q] = await this.embed([`search_query: ${query}`]);
    const hits: { path: string; start: number; end: number; score: number }[] = [];
    for (const [path, f] of Object.entries(saved.files)) for (const c of f.chunks) hits.push({ path, start: c.start, end: c.end, score: cosine(q!, unpack(c.v)) });
    hits.sort((a, b) => b.score - a.score);
    // One or two pieces per file at most: more files, not the same file five times.
    const perFile = new Map<string, number>();
    return hits.filter((h) => (perFile.set(h.path, (perFile.get(h.path) ?? 0) + 1).get(h.path)! <= 2)).slice(0, k);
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
