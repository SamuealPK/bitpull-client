import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  ASSET_CATEGORIES,
  ASSET_MAX_FILES_BYTES,
  ASSET_MAX_PREVIEWS,
  ASSET_PREVIEW_MAX_BYTES,
  AssetManifest,
  assetFileAllowed,
  assetPathOk,
  checkAssetCode,
  codeProblemsText,
} from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { findBlender } from "./blenderlocal.js";
import { ToolError, type AgentContext } from "./tools.js";
import type { RemoteAsset } from "./client.js";

/**
 * Resources for videos on this computer (owner's decision, 2026-12-09; the folder and the code check are in
 * @bitpull/core assets.ts). "My resources" is ~/.bitpull/assets/<name>/: the ones the person made (saved from a
 * video's assets/ folder), got from BitPull's list, or took from a free library (Poly Haven, ambientCG). Using one
 * copies it into a video's assets/ folder, where bitpull_film's `assets.use("name")` builds it.
 *
 * Code from someone else is checked before it is written anywhere, and again before it is copied into a video.
 */

export const ASSETS_DIR = () => join(bitpullHome(), "assets");
const META = ".bitpull-asset.json";
const UA = () => `BitPull/${typeof __BITPULL_VERSION__ === "string" ? __BITPULL_VERSION__ : "dev"} (+https://bitpull.cloud)`;
declare const __BITPULL_VERSION__: string | undefined;

interface Meta {
  /** Where it came from: made here, got from BitPull's list, or a free library. */
  from: "mine" | "bitpull" | "library";
  remoteId?: string;
  version?: number;
  by?: string;
  stats?: Record<string, number>;
  published?: { id: string; version: number; price: number };
}

export interface LocalAsset {
  name: string;
  folder: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  license: string;
  source?: { provider: string; id: string; url: string };
  from: Meta["from"];
  by?: string;
  previews: string[];
  files: number;
  bytes: number;
  stats?: Record<string, number>;
  published?: Meta["published"];
}

const safeName = (n: string) => /^[a-z0-9][a-z0-9-]{1,63}$/.test(n);

/** A resource folder read and checked: manifest, code, readme, pictures and files. */
export async function readAsset(folder: string) {
  const manifest = AssetManifest.safeParse(JSON.parse(await readFile(join(folder, "asset.json"), "utf8").catch(() => "null")));
  if (!manifest.success) throw new ToolError(`asset_invalid: asset.json — ${manifest.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const code: Record<string, string> = {};
  for (const f of await readdir(folder)) if (f.endsWith(".py")) code[f] = await readFile(join(folder, f), "utf8");
  if (!code[manifest.data.entry]) throw new ToolError(`asset_needs_entry: ${manifest.data.entry}`);
  const problems = checkAssetCode(code);
  if (problems.length) throw new ToolError(`asset_code_refused: ${codeProblemsText(problems)}`);
  const readme = await readFile(join(folder, "README.md"), "utf8").catch(() => "");
  const previews = (await readdir(join(folder, "preview")).catch(() => [] as string[])).filter((f) => /^[^.].*\.(png|jpe?g|webp)$/i.test(f)).sort().slice(0, ASSET_MAX_PREVIEWS).map((f) => join(folder, "preview", f));
  const files: { path: string; size: number }[] = [];
  const walk = async (dir: string) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      const rel = relative(folder, p).split("\\").join("/");
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && assetFileAllowed(rel)) files.push({ path: rel, size: (await stat(p)).size });
    }
  };
  await walk(join(folder, "files"));
  const meta = JSON.parse(await readFile(join(folder, META), "utf8").catch(() => "{}")) as Meta;
  return { manifest: manifest.data, code, readme, previews, files, meta };
}

export async function listAssets(): Promise<LocalAsset[]> {
  const out: LocalAsset[] = [];
  for (const name of await readdir(ASSETS_DIR()).catch(() => [] as string[])) {
    const folder = join(ASSETS_DIR(), name);
    try {
      const a = await readAsset(folder);
      out.push({
        name, folder, title: a.manifest.title, description: a.manifest.description, category: a.manifest.category, tags: a.manifest.tags, license: a.manifest.license,
        ...(a.manifest.source ? { source: a.manifest.source } : {}), from: a.meta.from ?? "mine", by: a.meta.by, previews: a.previews, files: a.files.length,
        bytes: a.files.reduce((n, f) => n + f.size, 0), stats: a.meta.stats, published: a.meta.published,
      });
    } catch {
      // A folder that is not (or no longer) a valid resource is left alone, and not listed.
    }
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

const libraryFolder = (name: string) => {
  if (!safeName(name)) throw new ToolError("asset_name_invalid");
  return join(ASSETS_DIR(), name);
};

/** Copies a checked resource folder: its code, asset.json, README, pictures and allowed files only. */
async function copyAsset(from: string, to: string, meta?: Meta) {
  const a = await readAsset(from);
  const scratch = `${to}.part-${Date.now()}`;
  await mkdir(join(scratch, "files"), { recursive: true });
  await writeFile(join(scratch, "asset.json"), JSON.stringify(a.manifest, null, 2));
  for (const [f, text] of Object.entries(a.code)) await writeFile(join(scratch, f), text);
  if (a.readme) await writeFile(join(scratch, "README.md"), a.readme);
  if (a.previews.length) {
    await mkdir(join(scratch, "preview"), { recursive: true });
    for (const p of a.previews) await cp(p, join(scratch, "preview", basename(p)));
  }
  for (const f of a.files) {
    await mkdir(dirname(join(scratch, f.path)), { recursive: true });
    await cp(join(from, f.path), join(scratch, f.path));
  }
  const m = meta ?? a.meta;
  if (m && Object.keys(m).length) await writeFile(join(scratch, META), JSON.stringify(m, null, 2));
  await rm(to, { recursive: true, force: true });
  await mkdir(dirname(to), { recursive: true });
  await cp(scratch, to, { recursive: true });
  await rm(scratch, { recursive: true, force: true });
  return a;
}

/** A resource the AI made in a video (<video>/assets/<name>/), kept in "My resources" for other videos. */
export async function saveAssetFromVideo(videoFolder: string, name: string) {
  const from = join(videoFolder, "assets", name);
  if (!safeName(name) || !existsSync(join(from, "asset.json"))) throw new ToolError("asset_not_found");
  const to = libraryFolder(name);
  const old = JSON.parse(await readFile(join(to, META), "utf8").catch(() => "{}")) as Meta;
  if (old.from && old.from !== "mine") throw new ToolError("asset_name_taken");
  const a = await copyAsset(from, to, { ...old, from: "mine" });
  return { name, folder: to, title: a.manifest.title };
}

/** Copies a resource of "My resources" into a video, checked again; returns the line of code that uses it. */
export async function useAssetInVideo(videoFolder: string, name: string) {
  const from = libraryFolder(name);
  if (!existsSync(join(videoFolder, "film.json"))) throw new ToolError("video_not_found");
  const to = join(videoFolder, "assets", name);
  const a = await copyAsset(from, to);
  const { refreshFilmFolder } = await import("./films.js");
  await refreshFilmFolder(videoFolder).catch(() => undefined);
  return { name, folder: to, title: a.manifest.title, code: `from bitpull_film import assets\nmade = assets.use("${name}")  # then assets.place(made, location=(0, 0, 0), height=…)`, readme: a.readme.slice(0, 2000) };
}

export async function removeAsset(name: string) {
  await rm(libraryFolder(name), { recursive: true, force: true });
  return { removed: true };
}

// ---- pictures and facts, made by Blender from the code --------------------------------------------------

/** Writes bitpull_film (from the app) to a folder of its own, for Blender to import. */
async function filmLib(): Promise<string> {
  const { uiAsset } = await import("./uiassets.js");
  const dir = join(bitpullHome(), "film-lib");
  for (const f of ["__init__.py", "compat.py", "geo.py", "anim.py", "audit.py", "render.py", "assets.py"]) {
    const data = await uiAsset(`film-lib/bitpull_film/${f}`);
    if (!data) continue;
    await mkdir(join(dir, "bitpull_film"), { recursive: true });
    await writeFile(join(dir, "bitpull_film", f), data);
  }
  return dir;
}

/** Up to 4 pictures of the resource (front, side, back, three-quarter) and its facts, made by building it in Blender. */
export async function makeAssetPreviews(folder: string, o: { size?: number; samples?: number } = {}) {
  const a = await readAsset(folder);
  const blender = await findBlender();
  if (!blender) throw new ToolError("blender_missing");
  const lib = await filmLib();
  const work = await mkdtemp(join(tmpdir(), "bitpull-asset-"));
  try {
    const runner = join(work, "run.py");
    await writeFile(runner, `import sys\nsys.path.insert(0, ${JSON.stringify(lib)})\nfrom bitpull_film import assets\nassets.main(sys.argv)\n`);
    const out = join(work, "out");
    await new Promise<void>((ok, ko) =>
      execFile(blender, ["-b", "--factory-startup", "-t", "4", "-P", runner, "--", JSON.stringify({ asset: folder, out, size: o.size ?? 512, samples: o.samples ?? 16 })], { timeout: 10 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        if (!err) return ok();
        const tail = `${stdout}\n${stderr}`.split("\n").filter((l) => /Error|Traceback|line \d+/.test(l)).slice(-6).join("\n");
        ko(new ToolError(`asset_preview_failed: ${tail || err.message}`.slice(0, 1500)));
      }),
    );
    const pics = (await readdir(out)).filter((f) => f.endsWith(".png")).sort();
    if (!pics.length) throw new ToolError("asset_preview_failed: no picture");
    await rm(join(folder, "preview"), { recursive: true, force: true });
    await mkdir(join(folder, "preview"), { recursive: true });
    for (const p of pics) await cp(join(out, p), join(folder, "preview", p));
    const stats = JSON.parse(await readFile(join(out, "stats.json"), "utf8").catch(() => "{}")) as Record<string, number>;
    await writeFile(join(folder, META), JSON.stringify({ ...a.meta, from: a.meta.from ?? "mine", stats }, null, 2));
    return { previews: pics.map((p) => join(folder, "preview", p)), stats };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

// ---- the files of a resource, packed: a small format of BitPull's own (no links, no paths outside files/) ----

const MAGIC = Buffer.from("BPA1");

export async function packFiles(folder: string, files: { path: string; size: number }[]): Promise<Buffer> {
  const index = Buffer.from(JSON.stringify(files.map((f) => ({ path: f.path, size: f.size }))));
  const head = Buffer.alloc(8);
  MAGIC.copy(head, 0);
  head.writeUInt32LE(index.length, 4);
  return Buffer.concat([head, index, ...(await Promise.all(files.map((f) => readFile(join(folder, f.path)))))]);
}

export function unpackFiles(buf: Buffer): { path: string; data: Buffer }[] {
  if (buf.length < 8 || !buf.subarray(0, 4).equals(MAGIC)) throw new ToolError("asset_files_invalid");
  const n = buf.readUInt32LE(4);
  if (n > 1_000_000 || 8 + n > buf.length) throw new ToolError("asset_files_invalid");
  const index = JSON.parse(buf.subarray(8, 8 + n).toString("utf8")) as { path: string; size: number }[];
  if (!Array.isArray(index) || index.length > 2000) throw new ToolError("asset_files_invalid");
  let off = 8 + n;
  const out: { path: string; data: Buffer }[] = [];
  for (const f of index) {
    if (typeof f?.path !== "string" || !assetFileAllowed(f.path) || !Number.isInteger(f.size) || f.size < 0 || off + f.size > buf.length) throw new ToolError("asset_files_invalid");
    out.push({ path: f.path, data: buf.subarray(off, off + f.size) });
    off += f.size;
  }
  return out;
}

/** Downloads at most `max` bytes. */
async function download(url: string, max: number, headers: Record<string, string> = {}): Promise<Buffer> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok || !res.body) throw new ToolError(`asset_download_failed: HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > max) throw new ToolError("asset_too_large");
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    n += chunk.byteLength;
    if (n > max) throw new ToolError("asset_too_large");
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

// ---- BitPull's shared list ---------------------------------------------------------------------------

/** Publishes a resource of "My resources" (new, or a new version), free or for credits. */
export async function publishAsset(ctx: AgentContext, name: string, o: { price?: number; author?: string } = {}) {
  const folder = libraryFolder(name);
  let a = await readAsset(folder);
  if (a.meta.from && a.meta.from !== "mine") throw new ToolError("asset_not_yours");
  // Pictures are made by BitPull from the code, so what people see is what the code builds.
  if (!a.previews.length || !a.meta.stats) {
    await makeAssetPreviews(folder);
    a = await readAsset(folder);
  }
  const previews = await Promise.all(a.previews.map((p) => readFile(p)));
  if (previews.some((p) => p.length > ASSET_PREVIEW_MAX_BYTES)) await makeAssetPreviews(folder, { size: 384 }).then(async () => (a = await readAsset(folder)));
  const pics = await Promise.all(a.previews.map((p) => readFile(p)));
  const packed = a.files.length ? await packFiles(folder, a.files) : null;
  if (packed && packed.length > ASSET_MAX_FILES_BYTES) throw new ToolError("asset_too_large");
  const price = Math.max(0, Math.floor(Number(o.price ?? a.meta.published?.price ?? 0)));
  const r = await ctx.client.assetPublish({
    manifest: a.manifest, code: a.code, readme: a.readme, stats: a.meta.stats ?? {}, price, ...(o.author ? { author: o.author } : {}),
    previews: pics.map((p) => ({ bytes: p.length })), filesBytes: packed?.length ?? 0,
  });
  const put = async (url: string, body: Buffer) => {
    const res = await fetch(url, { method: "PUT", body: new Uint8Array(body), headers: { "content-length": String(body.length) }, signal: AbortSignal.timeout(15 * 60_000) });
    if (!res.ok) throw new ToolError(`asset_upload_failed: HTTP ${res.status}`);
  };
  for (const [i, url] of r.uploads.previews.entries()) await put(url, pics[i]!);
  if (packed && r.uploads.files) await put(r.uploads.files, packed);
  const done = await ctx.client.assetReady(r.id);
  await writeFile(join(folder, META), JSON.stringify({ ...a.meta, from: "mine", published: { id: r.id, version: done.version, price } }, null, 2));
  return { id: r.id, version: done.version, price };
}

/** Gets a resource from BitPull's list (paying it once, when it has a price) into "My resources". */
export async function getAsset(ctx: AgentContext, id: string) {
  const r = await ctx.client.assetGet(id);
  const codeBuf = await download(r.download.code, 1024 * 1024);
  if (createHash("sha256").update(codeBuf).digest("hex") !== r.download.codeHash) throw new ToolError("asset_code_changed");
  const body = JSON.parse(codeBuf.toString("utf8")) as { manifest: unknown; code: Record<string, string>; readme?: string };
  const manifest = AssetManifest.parse(body.manifest);
  const problems = checkAssetCode(body.code ?? {});
  if (problems.length) throw new ToolError(`asset_code_refused: ${codeProblemsText(problems)}`);
  // A name already used by another resource gets the id's first letters.
  let name = manifest.name;
  const existing = JSON.parse(await readFile(join(ASSETS_DIR(), name, META), "utf8").catch(() => "null")) as Meta | null;
  if (existsSync(join(ASSETS_DIR(), name)) && existing?.remoteId !== id) name = `${name.slice(0, 54)}-${id.slice(0, 8)}`;
  const scratch = await mkdtemp(join(tmpdir(), "bitpull-asset-get-"));
  try {
    await writeFile(join(scratch, "asset.json"), JSON.stringify({ ...manifest, name }, null, 2));
    for (const [f, text] of Object.entries(body.code)) if (/^[a-z0-9_]+\.py$/.test(f)) await writeFile(join(scratch, f), text);
    if (body.readme) await writeFile(join(scratch, "README.md"), String(body.readme).slice(0, 40_000));
    if (r.download.files) {
      for (const f of unpackFiles(await download(r.download.files, ASSET_MAX_FILES_BYTES + 1024 * 1024))) {
        await mkdir(dirname(join(scratch, f.path)), { recursive: true });
        await writeFile(join(scratch, f.path), f.data);
      }
    }
    await mkdir(join(scratch, "preview"), { recursive: true });
    for (const [i, url] of r.previews.slice(0, ASSET_MAX_PREVIEWS).entries()) {
      const pic = await download(url, ASSET_PREVIEW_MAX_BYTES + 1024).catch(() => null);
      if (pic) await writeFile(join(scratch, "preview", `${i + 1}.${pic[0] === 0x89 ? "png" : pic[0] === 0xff ? "jpg" : "webp"}`), pic);
    }
    await writeFile(join(scratch, META), JSON.stringify({ from: "bitpull", remoteId: id, version: r.version, by: r.by, stats: r.stats } satisfies Meta, null, 2));
    await copyAsset(scratch, libraryFolder(name));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return { name, title: r.title, price: r.price, by: r.by };
}

// ---- free libraries: Poly Haven (models, skies, textures) and ambientCG (materials) --------------------

export interface LibraryItem {
  provider: "polyhaven" | "ambientcg";
  id: string;
  title: string;
  kind: "model" | "hdri" | "texture" | "material";
  category: string;
  tags: string[];
  thumb: string;
  url: string;
  license: "CC0-1.0";
}

let phCache: { at: number; items: LibraryItem[] } | null = null;
let soldByBitpull: { at: number; ids: Set<string> } | null = null;

async function polyhaven(): Promise<LibraryItem[]> {
  if (phCache && Date.now() - phCache.at < 6 * 3600_000) return phCache.items;
  const items: LibraryItem[] = [];
  for (const [t, kind] of [["models", "model"], ["hdris", "hdri"], ["textures", "texture"]] as const) {
    const res = await fetch(`https://api.polyhaven.com/assets?t=${t}`, { headers: { "user-agent": UA() }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new ToolError(`library_unreachable: Poly Haven HTTP ${res.status}`);
    const data = (await res.json()) as Record<string, { name: string; categories?: string[]; tags?: string[] }>;
    for (const [id, a] of Object.entries(data)) {
      items.push({
        provider: "polyhaven", id, title: a.name, kind, tags: [...(a.categories ?? []), ...(a.tags ?? [])].slice(0, 20),
        category: kind === "hdri" ? "lighting" : kind === "texture" ? "material" : /plant|tree|rock|terrain|nature/.test((a.categories ?? []).join(" ")) ? "environment" : "prop",
        thumb: `https://cdn.polyhaven.com/asset_img/thumbs/${encodeURIComponent(id)}.png?width=256&height=256`, url: `https://polyhaven.com/a/${encodeURIComponent(id)}`, license: "CC0-1.0",
      });
    }
  }
  phCache = { at: Date.now(), items };
  return items;
}

async function ambientcg(q: string): Promise<LibraryItem[]> {
  const res = await fetch(`https://ambientcg.com/api/v2/full_json?type=Material&limit=40&sort=Popular&include=previewData&q=${encodeURIComponent(q)}`, { headers: { "user-agent": UA() }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new ToolError(`library_unreachable: ambientCG HTTP ${res.status}`);
  const data = (await res.json()) as { foundAssets?: { assetId: string; displayName?: string; tags?: string[]; previewImage?: Record<string, string> }[] };
  return (data.foundAssets ?? []).map((a) => ({
    provider: "ambientcg", id: a.assetId, title: a.displayName ?? a.assetId, kind: "material", category: "material", tags: (a.tags ?? []).slice(0, 20),
    thumb: a.previewImage?.["256-PNG"] ?? "", url: `https://ambientcg.com/view?id=${encodeURIComponent(a.assetId)}`, license: "CC0-1.0",
  }));
}

/** Free resources of the libraries, by words and kind; the ones BitPull sells are in BitPull's list instead. */
export async function searchLibraries(ctx: AgentContext, o: { q?: string; kind?: string; provider?: string } = {}) {
  const words = (o.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!soldByBitpull || Date.now() - soldByBitpull.at > 600_000) {
    const r = await ctx.client.assetBitpullSources().catch(() => ({ sources: [] as string[] }));
    soldByBitpull = { at: Date.now(), ids: new Set(r.sources.map((s) => s.toLowerCase())) };
  }
  const out: LibraryItem[] = [];
  if (!o.provider || o.provider === "polyhaven") {
    out.push(...(await polyhaven()).filter((i) => (!o.kind || i.kind === o.kind) && words.every((w) => `${i.id} ${i.title} ${i.tags.join(" ")}`.toLowerCase().includes(w))).slice(0, 60));
  }
  if ((!o.provider || o.provider === "ambientcg") && (!o.kind || o.kind === "material")) out.push(...(await ambientcg(o.q ?? "")).slice(0, 40));
  return { items: out.filter((i) => !soldByBitpull!.ids.has(`${i.provider}:${i.id}`.toLowerCase())).slice(0, 80), note: "Poly Haven and ambientCG: CC0, free for any use. Shown with their source." };
}

/** Reads a zip's files (stored or deflated), each at most `max` bytes: enough for ambientCG's texture packs. */
export function readZip(buf: Buffer, max = 64 * 1024 * 1024): { name: string; data: Buffer }[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new ToolError("library_bad_archive");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: { name: string; data: Buffer }[] = [];
  for (let k = 0; k < count && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new ToolError("library_bad_archive");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    p += 46 + nlen + xlen + clen;
    if (name.endsWith("/") || usize > max || buf.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: max }) : null;
    if (data) out.push({ name: basename(name), data });
  }
  return out;
}

const pyStr = (s: string) => JSON.stringify(s);

/** A free library's resource made into a resource of "My resources": its files, a build.py that loads them, its picture. */
export async function takeFromLibrary(provider: string, id: string) {
  if (!/^[A-Za-z0-9_.-]{1,120}$/.test(id)) throw new ToolError("library_item_not_found");
  const name = `${provider === "ambientcg" ? "acg" : "ph"}-${id.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 64).replace(/-+$/, "");
  const scratch = await mkdtemp(join(tmpdir(), "bitpull-lib-"));
  try {
    await mkdir(join(scratch, "files"), { recursive: true });
    let build = "";
    let manifest: Record<string, unknown>;
    let thumb = "";
    if (provider === "polyhaven") {
      const item = (await polyhaven()).find((i) => i.id === id);
      if (!item) throw new ToolError("library_item_not_found");
      const files = (await (await fetch(`https://api.polyhaven.com/files/${encodeURIComponent(id)}`, { headers: { "user-agent": UA() }, signal: AbortSignal.timeout(30_000) })).json()) as Record<string, any>;
      const get = async (url: string, rel: string) => {
        if (!/^https:\/\/dl\.polyhaven\.org\//.test(url) || !assetFileAllowed(`files/${rel}`)) throw new ToolError("library_bad_file");
        await mkdir(dirname(join(scratch, "files", rel)), { recursive: true });
        await writeFile(join(scratch, "files", rel), await download(url, ASSET_MAX_FILES_BYTES, { "user-agent": UA() }));
      };
      if (item.kind === "model") {
        const g = files.gltf?.["1k"]?.gltf;
        if (!g?.url) throw new ToolError("library_item_not_found");
        const main = basename(new URL(g.url).pathname);
        await get(g.url, main);
        for (const [rel, f] of Object.entries((g.include ?? {}) as Record<string, { url: string }>)) if (assetPathOk(rel)) await get(f.url, rel);
        build = `from bitpull_film import assets\n\n\ndef build():\n    """${item.title} from Poly Haven (CC0)."""\n    return assets.import_gltf(${pyStr(`files/${main}`)})\n`;
      } else if (item.kind === "hdri") {
        const h = files.hdri?.["1k"]?.hdr;
        if (!h?.url) throw new ToolError("library_item_not_found");
        await get(h.url, `${id}.hdr`);
        build = `from bitpull_film import assets\n\n\ndef build(strength=1.0, rotation_deg=0.0):\n    """${item.title} sky from Poly Haven (CC0): lights the scene."""\n    assets.world_hdri(${pyStr(`files/${id}.hdr`)}, strength=strength, rotation_deg=rotation_deg)\n    return None\n`;
      } else {
        const maps: Record<string, string> = {};
        for (const [key, as] of [["Diffuse", "color"], ["Rough", "roughness"], ["nor_gl", "normal"], ["AO", "ao"], ["Metal", "metallic"]] as const) {
          const f = files[key]?.["1k"]?.jpg ?? files[key]?.["1k"]?.png;
          if (!f?.url) continue;
          const rel = basename(new URL(f.url).pathname);
          await get(f.url, rel);
          maps[as] = `files/${rel}`;
        }
        if (!maps.color) throw new ToolError("library_item_not_found");
        build = `from bitpull_film import assets\n\n\ndef build(scale=1.0):\n    """${item.title} material from Poly Haven (CC0)."""\n    return assets.pbr_material(${pyStr(item.title)}, ${JSON.stringify(maps)}, scale=scale)\n`;
      }
      manifest = { name, title: item.title.slice(0, 80), description: `${item.title} from Poly Haven, free (CC0). ${item.kind === "hdri" ? "A sky that lights the scene." : item.kind === "texture" ? "A material made from photos." : "A 3D model."}`.slice(0, 1000), category: item.category, tags: item.tags.map((t) => t.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, "").slice(0, 30)).filter(Boolean).slice(0, 12), license: "CC0-1.0", source: { provider: "polyhaven", id, url: item.url } };
      thumb = item.thumb;
    } else if (provider === "ambientcg") {
      const zip = readZip(await download(`https://ambientcg.com/get?file=${encodeURIComponent(id)}_1K-JPG.zip`, 120 * 1024 * 1024, { "user-agent": UA() }));
      const maps: Record<string, string> = {};
      for (const f of zip) {
        const as = /_Color\.jpg$/i.test(f.name) ? "color" : /_Roughness\.jpg$/i.test(f.name) ? "roughness" : /_NormalGL\.jpg$/i.test(f.name) ? "normal" : /_AmbientOcclusion\.jpg$/i.test(f.name) ? "ao" : /_Metalness\.jpg$/i.test(f.name) ? "metallic" : null;
        if (!as || !assetFileAllowed(`files/${f.name}`)) continue;
        await writeFile(join(scratch, "files", f.name), f.data);
        maps[as] = `files/${f.name}`;
      }
      if (!maps.color) throw new ToolError("library_item_not_found");
      const item = (await ambientcg(id)).find((i) => i.id === id);
      const title = item?.title ?? id;
      build = `from bitpull_film import assets\n\n\ndef build(scale=1.0):\n    """${title} material from ambientCG (CC0)."""\n    return assets.pbr_material(${pyStr(title)}, ${JSON.stringify(maps)}, scale=scale)\n`;
      manifest = { name, title: title.slice(0, 80), description: `${title} from ambientCG, free (CC0). A material made from photos.`, category: "material", tags: (item?.tags ?? []).map((t) => t.toLowerCase()).slice(0, 12), license: "CC0-1.0", source: { provider: "ambientcg", id, url: `https://ambientcg.com/view?id=${encodeURIComponent(id)}` } };
      thumb = item?.thumb ?? "";
    } else throw new ToolError("library_unknown");
    await writeFile(join(scratch, "asset.json"), JSON.stringify(manifest, null, 2));
    await writeFile(join(scratch, "build.py"), build);
    await writeFile(join(scratch, "README.md"), `# ${String(manifest.title)}\n\nFrom ${provider === "polyhaven" ? "Poly Haven" : "ambientCG"} (${(manifest.source as { url: string }).url}), licence CC0: free for any use, no credit needed.\n\nIn a video: \`assets.use("${name}")\`.\n`);
    if (thumb) {
      const pic = await download(thumb, ASSET_PREVIEW_MAX_BYTES, { "user-agent": UA() }).catch(() => null);
      if (pic) {
        await mkdir(join(scratch, "preview"), { recursive: true });
        await writeFile(join(scratch, "preview", "1.png"), pic);
      }
    }
    // Published again by BitPull only (the server refuses a person's price on a free library's resource).
    await writeFile(join(scratch, META), JSON.stringify({ from: "library", by: provider === "polyhaven" ? "Poly Haven" : "ambientCG" } satisfies Meta, null, 2));
    await copyAsset(scratch, libraryFolder(name));
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return { name, provider, id };
}

/** BitPull's list, as the person's app shows and the AI reads it. */
export async function searchShared(ctx: AgentContext, o: { q?: string; category?: string; sort?: string; free?: boolean; offset?: number } = {}) {
  if (o.category && !(ASSET_CATEGORIES as readonly string[]).includes(o.category)) throw new ToolError("asset_category_invalid");
  return ctx.client.assetsList(o);
}

/** One line per resource, for an AI that should not read the whole list. */
export const assetLine = (a: RemoteAsset) =>
  `${a.id} · ${a.title} (${a.category}) by ${a.by} · ${a.price ? `${a.price} credits` : "free"} · ${a.rating == null ? "no stars yet" : `★ ${a.rating} (${a.ratings})`} · ${a.gets} gets · ${a.license}${a.stats?.polygons ? ` · ${a.stats.polygons} polygons` : ""}`;

/**
 * A 3D model made from a picture (gap analysis, 2026-12-11): Hyper3D's Rodin, a paid model of BitPull, makes a GLB
 * with materials from one to five pictures; it becomes one of the person's own resources (category prop), used in a
 * video with assets.use(name) like any other.
 */
export async function modelFromPictures(ctx: AgentContext, o: { name: string; title?: string; images: string[]; prompt?: string; model?: string; minutes?: number }) {
  if (!safeName(o.name)) throw new ToolError("asset_name_invalid");
  const models = (await ctx.client.aiModels()).models.filter((m) => m.modality === "model3d");
  const model = o.model ? models.find((m) => m.id === o.model) : models[0];
  if (!model) throw new ToolError("model3d_no_model");
  const pics: string[] = [];
  for (const id of o.images.slice(0, 5)) {
    const { mediaById, mediaPath } = await import("./films.js");
    const m = await mediaById(id);
    if (!m || m.kind !== "image") throw new ToolError("media_not_found");
    const type = /\.png$/i.test(m.file) ? "image/png" : /\.webp$/i.test(m.file) ? "image/webp" : "image/jpeg";
    pics.push(`data:${type};base64,${(await readFile(mediaPath(m))).toString("base64")}`);
  }
  const started = await ctx.client.aiModel3d({ model: model.id, images: pics, ...(o.prompt ? { prompt: o.prompt } : {}) });
  const until = Date.now() + (o.minutes ?? 20) * 60_000;
  for (;;) {
    const r = await ctx.client.aiModel3dStatus(started.id);
    if (r.status === "failed") throw new ToolError("model3d_failed");
    if (r.status === "done" && r.glb) {
      const scratch = await mkdtemp(join(tmpdir(), "bitpull-model3d-"));
      try {
        const title = (o.title ?? o.name).slice(0, 80);
        await mkdir(join(scratch, "files"), { recursive: true });
        await writeFile(join(scratch, "files", "model.glb"), Buffer.from(r.glb, "base64"));
        await writeFile(join(scratch, "asset.json"), JSON.stringify({ name: o.name, title: title.length >= 2 ? title : `${title} model`, description: `${title}: a 3D model made from pictures with Hyper3D Rodin.`, category: "prop", tags: ["3d model"], license: "use-only" }, null, 2));
        await writeFile(join(scratch, "build.py"), `from bitpull_film import assets\n\n\ndef build():\n    """${title.replace(/"/g, "'")}: made from pictures (Rodin)."""\n    return assets.import_gltf("files/model.glb")\n`);
        await writeFile(join(scratch, "README.md"), `# ${title}\n\nA 3D model made from pictures with Hyper3D Rodin (BitPull's paid models).\n\nIn a video: \`assets.use("${o.name}")\`.\n`);
        await writeFile(join(scratch, META), JSON.stringify({ from: "mine" } satisfies Meta, null, 2));
        await copyAsset(scratch, libraryFolder(o.name));
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
      return { name: o.name, cost: r.cost ?? 0, use: `assets.use("${o.name}")` };
    }
    if (r.status === "done") throw new ToolError("model3d_already_taken");
    if (Date.now() > until) return { pending: started.id, name: o.name };
    await new Promise((res) => setTimeout(res, 10_000));
  }
}
