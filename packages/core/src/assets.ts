import { z } from "zod";

/**
 * Resources for videos (owner's decision, 2026-12-09): a character, a place, an object, a material… written once as
 * Blender code by someone's AI, then reused by them or by others (free or for credits), instead of being written again.
 *
 * A resource is a folder:
 *   asset.json   what it is (AssetManifest below)
 *   build.py     the code that builds it in Blender (any other .py next to it may be imported by it)
 *   README.md    how to use it and what can be changed
 *   preview/     1–6 pictures made by BitPull from the code (front, side, back, a turn…)
 *   files/       models (glTF), textures, HDR skies, sounds: no other kind of file
 *
 * The code runs inside Blender on the computer of whoever uses it, and Blender's Python can do anything there. So
 * the code of a resource may use only Blender's modelling API and a few plain modules: `checkAssetCode` refuses
 * the rest (files, network, other programs, running code from text). The server checks it when it is published and
 * the app checks it again before using it. It is a filter, not a sandbox: reports take down what slips through.
 */

export const ASSET_CATEGORIES = ["character", "creature", "environment", "prop", "vehicle", "material", "animation", "lighting", "effect", "audio", "other"] as const;
export type AssetCategory = (typeof ASSET_CATEGORIES)[number];
/** CC0 and CC-BY may be shared again by whoever gets them; "use-only" may be used in one's own videos, never passed on. */
export const ASSET_LICENSES = ["CC0-1.0", "CC-BY-4.0", "use-only"] as const;

/** BitPull keeps this share of what a resource sells for; the author gets the rest as credits to spend. */
export const ASSET_FEE = 0.3;
/** Code of one resource: at most this many .py files and bytes. */
export const ASSET_MAX_CODE_FILES = 40;
export const ASSET_MAX_CODE_BYTES = 256 * 1024;
/** Everything else (models, textures, sounds, pictures), packed: at most this much. */
export const ASSET_MAX_FILES_BYTES = 60 * 1024 * 1024;
export const ASSET_MAX_PREVIEWS = 6;
export const ASSET_PREVIEW_MAX_BYTES = 600 * 1024;
/** The only kinds of files a resource may carry next to its code. */
export const ASSET_FILE_TYPES = ["glb", "gltf", "bin", "png", "jpg", "jpeg", "webp", "exr", "hdr", "wav", "mp3", "ogg", "flac"] as const;
export const ASSET_PREVIEW_TYPES = ["png", "jpg", "jpeg", "webp"] as const;

export const AssetManifest = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/),
  title: z.string().trim().min(2).max(80),
  description: z.string().trim().min(10).max(1000),
  category: z.enum(ASSET_CATEGORIES),
  tags: z.array(z.string().trim().toLowerCase().regex(/^[\p{L}\p{N} -]{1,30}$/u)).max(12).default([]),
  license: z.enum(ASSET_LICENSES).default("use-only"),
  /** Blender version the code was written and checked with, e.g. "5.3". */
  blender: z.string().regex(/^\d+\.\d+$/).default("5.3"),
  entry: z.string().regex(/^[a-z0-9_]+\.py$/).default("build.py"),
  /** Where it comes from, when it is not the author's own work (a free library). */
  source: z.object({ provider: z.string().max(40), id: z.string().max(120), url: z.string().url().max(300) }).optional(),
});
export type AssetManifest = z.infer<typeof AssetManifest>;

/** Facts BitPull measures from the code when it makes the previews: shown before anyone gets the resource. */
export const AssetStats = z.object({
  objects: z.number().int().min(0).max(1_000_000).optional(),
  polygons: z.number().int().min(0).max(1_000_000_000).optional(),
  materials: z.number().int().min(0).max(100_000).optional(),
  animations: z.number().int().min(0).max(100_000).optional(),
  frames: z.number().int().min(0).max(1_000_000).optional(),
  codeLines: z.number().int().min(0).max(1_000_000).optional(),
  seconds: z.number().min(0).max(36_000).optional(),
});
export type AssetStats = z.infer<typeof AssetStats>;

const extOf = (p: string) => (/\.([a-z0-9]+)$/i.exec(p)?.[1] ?? "").toLowerCase();
/** A plain relative path, no "..", no hidden files. */
export const assetPathOk = (p: string) => /^[A-Za-z0-9_][A-Za-z0-9_ .-]*(\/[A-Za-z0-9_][A-Za-z0-9_ .-]*)*$/.test(p) && !p.split("/").some((s) => s === ".." || s.startsWith(".")) && p.length <= 200;
export const assetFileAllowed = (p: string) => assetPathOk(p) && p.startsWith("files/") && (ASSET_FILE_TYPES as readonly string[]).includes(extOf(p));
export const assetPreviewAllowed = (p: string) => assetPathOk(p) && /^preview\/[^/]+$/.test(p) && (ASSET_PREVIEW_TYPES as readonly string[]).includes(extOf(p));

// ---- the code check ---------------------------------------------------------------------------------

/** Modules the code may import. Anything else (os, sys, subprocess, socket, urllib, ctypes, importlib…) is refused. */
const MODULES = new Set(["bpy", "bmesh", "mathutils", "math", "random", "colorsys", "itertools", "functools", "bitpull_film"]);
/** Namespaces of bpy.ops that only build things in the scene. The others (wm, script, text, file, render, image, export…) are refused. */
const OPS = new Set(["mesh", "object", "curve", "curves", "transform", "material", "uv", "armature", "pose", "anim", "node", "surface", "view3d", "collection", "constraint", "font", "particle", "rigidbody", "grease_pencil", "gpencil", "sculpt", "paint", "texture", "world", "scene", "geometry", "lattice", "mball", "camera", "light"]);
/**
 * Names refused anywhere, as a name or as an attribute: running code from text, files, the window manager, add-ons,
 * handlers and timers, paths Blender writes to, scripts in drivers and shader nodes.
 */
const BANNED = new Set([
  "exec", "eval", "compile", "open", "getattr", "setattr", "delattr", "globals", "locals", "vars", "breakpoint", "input", "help", "exit", "quit", "memoryview", "classmethod_descriptor",
  "os", "sys", "subprocess", "socket", "shutil", "pathlib", "importlib", "ctypes", "urllib", "requests", "http", "pickle", "marshal", "builtins", "threading", "multiprocessing", "asyncio", "signal", "tempfile", "glob", "io", "zipfile", "tarfile", "webbrowser", "inspect", "gc",
  "wm", "script", "texts", "utils", "app", "preferences", "addon_utils", "window_manager", "window_managers", "screens", "workspaces",
  "filepath", "filepath_raw", "filepath_from_user", "directory", "base_path", "cache_directory", "bake_directory", "file_slots", "file_output_items",
  "save", "save_render", "save_as", "save_as_mainfile", "save_mainfile", "unpack", "unpack_all", "pack_all", "as_module", "libraries", "library", "load_post", "handlers", "timers",
  "expression", "driver_namespace", "use_auto_exec", "use_scripts_auto_execute", "msgbus", "register_class", "unregister_class",
  "export_scene", "export_mesh", "export_anim", "export_curve", "import_scene", "import_mesh", "import_curve", "import_image", "import_anim",
]);
/** Refused inside text too: node types that run scripts or write files, and every "__" name. */
const BANNED_IN_TEXT = [/__/, /ShaderNodeScript/i, /OutputFile/i, /NodeBake/i, /GeometryNodeImport/i];

export interface CodeProblem {
  file: string;
  line: number;
  what: string;
}

/**
 * Checks the code of a resource. `files` maps path → text for every .py of the resource; a file may import the
 * others by name (build.py → `import parts`). Returns the problems; none means it may be used.
 */
export function checkAssetCode(files: Record<string, string>): CodeProblem[] {
  const problems: CodeProblem[] = [];
  const paths = Object.keys(files);
  const local = new Set(paths.filter((p) => /^[a-z0-9_]+\.py$/.test(p)).map((p) => p.slice(0, -3)));
  if (paths.length > ASSET_MAX_CODE_FILES) problems.push({ file: "", line: 0, what: "too_many_code_files" });
  const bytes = paths.reduce((n, p) => n + (files[p] ?? "").length, 0);
  if (bytes > ASSET_MAX_CODE_BYTES) return [...problems, { file: "", line: 0, what: "code_too_large" }];
  for (const file of paths) {
    const src = files[file] ?? "";
    if (!/^[a-z0-9_]+\.py$/.test(file)) problems.push({ file, line: 0, what: "code_file_name" });
    for (const p of checkOne(src, local)) problems.push({ file, ...p });
    if (problems.length > 50) break;
  }
  return problems;
}

/** Python split into code and text, well enough for the check: comments dropped, strings kept apart. */
function split(src: string): { code: string; texts: { text: string; line: number; f: boolean }[] } {
  let code = "";
  const texts: { text: string; line: number; f: boolean }[] = [];
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const c = src[i]!;
    if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    const m = /^([rRbBuUfF]{0,2})("""|'''|"|')/.exec(src.slice(i, i + 5));
    if (m && (m[1] === "" || !/[A-Za-z0-9_]/.test(src[i - 1] ?? ""))) {
      const quote = m[2]!;
      const start = line;
      let j = i + m[0].length;
      let text = "";
      while (j < src.length && !src.startsWith(quote, j)) {
        if (src[j] === "\\" && !/r/i.test(m[1]!)) {
          text += src[j]! + (src[j + 1] ?? "");
          j += 2;
          continue;
        }
        if (src[j] === "\n") {
          line++;
          if (quote.length === 1) break;
        }
        text += src[j];
        j++;
      }
      texts.push({ text, line: start, f: /f/i.test(m[1]!) });
      // What an f-string computes is code: it is checked as code too.
      code += /f/i.test(m[1]!) ? ` (${text.replace(/\{\{|\}\}/g, " ")}) ` : ' "" ';
      i = j + quote.length;
      continue;
    }
    if (c === "\n") line++;
    code += c;
    i++;
  }
  return { code, texts };
}

function checkOne(src: string, local: Set<string>): Omit<CodeProblem, "file">[] {
  const out: Omit<CodeProblem, "file">[] = [];
  const { code, texts } = split(src.replace(/\\\r?\n/g, " "));
  for (const t of texts) for (const re of BANNED_IN_TEXT) if (re.test(t.text)) out.push({ line: t.line, what: `text:${re.source.replace(/\\/g, "")}` });
  const lines = code.split("\n");
  // Line of an offset in `code`, by a binary search over where lines start.
  const starts = [0];
  for (let k = 0; k < code.length; k++) if (code[k] === "\n") starts.push(k + 1);
  const lineAt = (off: number) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  // Names Python would read differently once normalized (full-width letters…): only plain ASCII outside text.
  lines.forEach((l, n) => {
    if (/[^\x09\x0a\x0d\x20-\x7e]/.test(l)) out.push({ line: n + 1, what: "non_ascii_code" });
    if (/__/.test(l)) out.push({ line: n + 1, what: "dunder" });
  });
  // Imports.
  // One statement per line or ";" (an import in brackets may span lines: the brackets are joined first).
  const joined = code.replace(/\(([^()]*)\)/g, (m) => m.replace(/\n/g, " "));
  let off = 0;
  for (const piece of joined.split(/(?<=\n|;)/)) {
    const lineNo = lineAt(Math.min(off, code.length - 1));
    off += piece.length;
    const s = piece.replace(/[;\n]$/, "");
    const imp = /^\s*import\s+(.+)$/.exec(s);
    const from = /^\s*from\s+(\S+)\s+import\s+(.+)$/.exec(s);
    const mods: string[] = [];
    const names: string[] = [];
    if (imp) for (const part of imp[1]!.split(",")) mods.push(part.trim().split(/\s+as\s+/)[0]!.trim());
    if (from) {
      mods.push(from[1]!);
      for (const part of from[2]!.replace(/[()]/g, "").split(",")) names.push(part.trim().split(/\s+as\s+/)[0]!.trim());
    }
    for (const m of mods) {
      const root = m.split(".")[0]!;
      if (m.startsWith(".") || (!MODULES.has(root) && !local.has(root))) out.push({ line: lineNo, what: `import:${m}` });
      for (const part of m.split(".").slice(1)) if (BANNED.has(part)) out.push({ line: lineNo, what: `import:${m}` });
    }
    for (const n of names) if (n === "*" || BANNED.has(n)) out.push({ line: lineNo, what: `import:${n}` });
  }
  // Every name and attribute.
  const re = /(\.\s*)?\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
  let prev = "";
  let before = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const name = m[2]!;
    const isAttr = !!m[1];
    const lineNo = lineAt(m.index);
    if (BANNED.has(name)) out.push({ line: lineNo, what: `name:${name}` });
    // bpy.ops: only the namespaces that build things (bmesh.ops is all modelling).
    if (isAttr && prev === "ops" && before !== "bmesh" && !OPS.has(name)) out.push({ line: lineNo, what: `ops:${name}` });
    before = prev;
    prev = name;
    if (out.length > 50) break;
  }
  return out;
}

/** The first problems, said plainly (for the person, the AI and the server's error). */
export function codeProblemsText(p: CodeProblem[], max = 8): string {
  return p
    .slice(0, max)
    .map((x) => `${x.file ? `${x.file}${x.line ? `:${x.line}` : ""}: ` : ""}${x.what}`)
    .join("; ");
}
