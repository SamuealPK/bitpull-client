/**
 * "Import from Cursor / VS Code": the editor settings, shortcuts, colour and icon themes and the
 * declarative extensions (themes, icons, snippets, languages) of an editor already on this computer.
 *
 * Read from the person's own files, on this computer only. Only a list of known editor settings is
 * taken: everything else in settings.json (where extensions sometimes keep tokens) is ignored.
 */
import { readdir, readFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { contributionsOf } from "./extensions.js";

export type EditorId = "cursor" | "vscode" | "windsurf" | "vscodium";
const EDITORS: { id: EditorId; name: string; folder: string; extDir: string }[] = [
  { id: "cursor", name: "Cursor", folder: "Cursor", extDir: ".cursor" },
  { id: "vscode", name: "Visual Studio Code", folder: "Code", extDir: ".vscode" },
  { id: "windsurf", name: "Windsurf", folder: "Windsurf", extDir: ".windsurf" },
  { id: "vscodium", name: "VSCodium", folder: "VSCodium", extDir: ".vscode-oss" },
];

export function editorPaths(id: EditorId, os = platform(), home = homedir(), env = process.env) {
  const e = EDITORS.find((x) => x.id === id)!;
  const base =
    os === "darwin" ? join(home, "Library", "Application Support") : os === "win32" ? (env.APPDATA ?? join(home, "AppData", "Roaming")) : (env.XDG_CONFIG_HOME ?? join(home, ".config"));
  return { user: join(base, e.folder, "User"), extensions: join(home, e.extDir, "extensions") };
}

/** settings.json and keybindings.json allow comments and trailing commas. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"') {
      const start = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      out += text.slice(start, i + 1);
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2);
      if (i < 0) break;
      i++;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const num = (min: number, max: number) => (v: unknown) => (typeof v === "number" && v >= min && v <= max ? v : undefined);
const bool = (v: unknown) => (typeof v === "boolean" ? v : undefined);
const oneOf = (...ok: string[]) => (v: unknown) => (typeof v === "string" && ok.includes(v) ? v : undefined);

/** VS Code setting → the editor's option (Monaco uses the same names). */
const SETTINGS: Record<string, [string, (v: unknown) => unknown]> = {
  "editor.fontSize": ["fontSize", num(6, 40)],
  "editor.fontFamily": ["fontFamily", (v) => (typeof v === "string" && v.length < 300 && !/[<>{};]/.test(v) ? v : undefined)],
  "editor.lineHeight": ["lineHeight", num(0, 80)],
  "editor.fontLigatures": ["fontLigatures", bool],
  "editor.tabSize": ["tabSize", num(1, 16)],
  "editor.insertSpaces": ["insertSpaces", bool],
  "editor.wordWrap": ["wordWrap", oneOf("off", "on", "wordWrapColumn", "bounded")],
  "editor.wordWrapColumn": ["wordWrapColumn", num(10, 400)],
  "editor.lineNumbers": ["lineNumbers", oneOf("on", "off", "relative", "interval")],
  "editor.renderWhitespace": ["renderWhitespace", oneOf("none", "boundary", "selection", "trailing", "all")],
  "editor.cursorStyle": ["cursorStyle", oneOf("line", "block", "underline", "line-thin", "block-outline", "underline-thin")],
  "editor.cursorBlinking": ["cursorBlinking", oneOf("blink", "smooth", "phase", "expand", "solid")],
  "editor.cursorSmoothCaretAnimation": ["cursorSmoothCaretAnimation", oneOf("off", "explicit", "on")],
  "editor.rulers": ["rulers", (v) => (Array.isArray(v) && v.length <= 10 && v.every((x) => typeof x === "number" && x > 0 && x < 1000) ? v : undefined)],
  "editor.minimap.enabled": ["minimap.enabled", bool],
  "editor.stickyScroll.enabled": ["stickyScroll.enabled", bool],
  "editor.bracketPairColorization.enabled": ["bracketPairColorization.enabled", bool],
  "editor.smoothScrolling": ["smoothScrolling", bool],
  "editor.renderLineHighlight": ["renderLineHighlight", oneOf("none", "gutter", "line", "all")],
  "editor.folding": ["folding", bool],
  "editor.glyphMargin": ["glyphMargin", bool],
  "editor.scrollBeyondLastLine": ["scrollBeyondLastLine", bool],
  "editor.mouseWheelZoom": ["mouseWheelZoom", bool],
  "editor.multiCursorModifier": ["multiCursorModifier", oneOf("ctrlCmd", "alt")],
  "editor.autoClosingBrackets": ["autoClosingBrackets", oneOf("always", "languageDefined", "beforeWhitespace", "never")],
  "editor.formatOnPaste": ["formatOnPaste", bool],
  "editor.linkedEditing": ["linkedEditing", bool],
  "editor.guides.bracketPairs": ["guides.bracketPairs", (v) => (typeof v === "boolean" || v === "active" ? v : undefined)],
  "editor.guides.indentation": ["guides.indentation", bool],
};

/** The editor's options, nested as Monaco wants them ("minimap.enabled" → { minimap: { enabled } }). */
export function editorOptions(settings: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, any> = {};
  for (const [key, [option, check]] of Object.entries(SETTINGS)) {
    if (!(key in settings)) continue;
    const v = check(settings[key]);
    if (v === undefined) continue;
    const [a, b] = option.split(".");
    if (b) out[a!] = { ...out[a!], [b]: v };
    else out[a!] = v;
  }
  return out;
}

export interface Keybinding {
  key: string;
  command: string;
  when?: string;
}

/** Shortcuts the editor understands: its own commands ("editor.action.…", "cursor…"), added or removed. */
export function editorKeybindings(list: unknown): Keybinding[] {
  if (!Array.isArray(list)) return [];
  const out: Keybinding[] = [];
  for (const k of list) {
    if (!k || typeof k !== "object") continue;
    const { key, command, when } = k as Record<string, unknown>;
    if (typeof key !== "string" || typeof command !== "string" || key.length > 60 || command.length > 120) continue;
    if (!/^-?(editor\.|cursor[A-Z]|deleteLines|undo|redo|actions\.find|tab$|outdent$)/.test(command)) continue;
    out.push({ key: key.toLowerCase(), command, ...(typeof when === "string" && when.length < 300 ? { when } : {}) });
    if (out.length >= 300) break;
  }
  return out;
}

export interface UserSnippet {
  /** The languages it is offered in; empty: every one. */
  languages: string[];
  name: string;
  prefix: string;
  body: string;
  description?: string;
}

/**
 * The person's own snippets (User/snippets): one file per language ("python.json") and the ones for several languages
 * (".code-snippets", each with its "scope"). A broken file is left out, the others still come.
 */
export async function userSnippets(dir: string): Promise<UserSnippet[]> {
  const out: UserSnippet[] = [];
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => /\.(json|code-snippets)$/.test(f)).sort();
  for (const f of files.slice(0, 100)) {
    const text = await readFile(join(dir, f), "utf8").catch(() => "");
    if (!text || text.length > 1_000_000) continue;
    let data: unknown;
    try {
      data = parseJsonc(text);
    } catch {
      continue;
    }
    if (!data || typeof data !== "object") continue;
    const file = f.endsWith(".json") ? [f.slice(0, -5).toLowerCase()] : null;
    for (const [name, v] of Object.entries(data as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const { prefix, body, description, scope } = v as Record<string, unknown>;
      const lines = (x: unknown) => [x].flat().filter((y): y is string => typeof y === "string").join("\n");
      const languages = file ?? (typeof scope === "string" ? scope.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean) : []);
      for (const p of [prefix].flat()) {
        if (typeof p !== "string" || !p.trim() || p.length > 100 || !lines(body) || lines(body).length > 20_000) continue;
        out.push({ languages, name: name.slice(0, 120), prefix: p, body: lines(body), ...(lines(description) ? { description: lines(description).slice(0, 500) } : {}) });
        if (out.length >= 500) return out;
      }
    }
  }
  return out;
}

export interface ImportPreview {
  editor: EditorId;
  name: string;
  options: Record<string, unknown>;
  colorTheme: string | null;
  iconTheme: string | null;
  keybindings: Keybinding[];
  snippets: UserSnippet[];
  /** Extensions that bring themes, icons, snippets or languages (code is never installed). */
  extensions: { id: string; name: string; what: string[] }[];
  /** Extensions that are only code: listed, not installed. */
  skipped: number;
}

async function readJsonc(path: string): Promise<unknown> {
  return parseJsonc(await readFile(path, "utf8"));
}

/** The extensions in the editor's folder ("publisher.name-1.2.3[-platform]"), newest of each. */
async function localExtensions(dir: string) {
  const byId = new Map<string, { id: string; name: string; what: string[] }>();
  let skipped = 0;
  for (const d of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory()) continue;
    const m = /^([A-Za-z0-9][\w-]*\.[A-Za-z0-9][\w.-]*?)-\d+\.\d+\.\d+/.exec(d.name);
    if (!m) continue;
    const id = m[1]!.toLowerCase();
    // Cursor's and Microsoft's own pieces live elsewhere or are code only.
    if (/^(anysphere|ms-vscode-remote|github\.copilot)/.test(id)) continue;
    const pkg = await readFile(join(dir, d.name, "package.json"), "utf8").then((t) => JSON.parse(t), () => null);
    if (!pkg) continue;
    const c = contributionsOf(pkg);
    const what = [c.themes.length && "themes", c.iconThemes.length && "icons", c.snippets.length && "snippets", (c.grammars.length || c.languages.length) && "languages"].filter(Boolean) as string[];
    if (!what.length) {
      if (!byId.has(id)) skipped++;
      continue;
    }
    byId.set(id, { id, name: String(pkg.displayName ?? pkg.name ?? id).slice(0, 80), what });
  }
  return { extensions: [...byId.values()], skipped };
}

export async function findEditors(home = homedir(), env: NodeJS.ProcessEnv = process.env): Promise<{ id: EditorId; name: string }[]> {
  const found: { id: EditorId; name: string }[] = [];
  for (const e of EDITORS) {
    const p = editorPaths(e.id, platform(), home, env);
    const has = await Promise.all([readFile(join(p.user, "settings.json")).then(() => true, () => false), readdir(p.extensions).then((l) => l.length > 0, () => false)]);
    if (has.some(Boolean)) found.push({ id: e.id, name: e.name });
  }
  return found;
}

export async function importPreview(id: EditorId, home = homedir()): Promise<ImportPreview> {
  const e = EDITORS.find((x) => x.id === id);
  if (!e) throw new Error("unknown editor");
  const p = editorPaths(id, platform(), home);
  const settings = ((await readJsonc(join(p.user, "settings.json")).catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const keys = await readJsonc(join(p.user, "keybindings.json")).catch(() => []);
  const ext = await localExtensions(p.extensions);
  const str = (v: unknown) => (typeof v === "string" && v.length < 200 ? v : null);
  return {
    editor: id,
    name: e.name,
    options: editorOptions(settings),
    colorTheme: str(settings["workbench.colorTheme"]),
    iconTheme: str(settings["workbench.iconTheme"]),
    keybindings: editorKeybindings(keys),
    snippets: await userSnippets(join(p.user, "snippets")),
    extensions: ext.extensions,
    skipped: ext.skipped,
  };
}

// ---- into the real VS Code (VSCodium) of Projects --------------------------------------------------
// There the editor is VS Code itself: almost every setting, the shortcuts and the extensions come along.
// Extensions run their own code there, as in Cursor (the person is told before installing).

/** Settings never brought over: anything that may hold a key or a token, and what only Cursor or the old editor uses. */
const NOT_BROUGHT = /(token|secret|password|passwd|apikey|api[_-]?key|credential|auth|cookie|license)/i;
const NOT_BROUGHT_PREFIX = ["cursor", "anysphere", "github.copilot", "chat.", "remote.", "terminal.integrated.env", "http.proxy", "update.", "telemetry.", "security.", "workbench.startupEditor", "window.", "sync."];
/** Extensions that are Cursor's own or Microsoft's closed ones (not on Open VSX). */
const NOT_BROUGHT_EXT = /^(anysphere\.|github\.copilot|ms-vscode-remote\.|ms-vscode\.remote|ms-vsliveshare\.|visualstudioexptteam\.|ms-toolsai\.vscode-ai)/;

export function vscodeSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (NOT_BROUGHT.test(k) || NOT_BROUGHT_PREFIX.some((p) => k.toLowerCase().startsWith(p))) continue;
    const text = JSON.stringify(v);
    if (text === undefined || text.length > 4000) continue;
    out[k] = v;
    if (Object.keys(out).length >= 500) break;
  }
  return out;
}

/** The person's own shortcuts, as VS Code keeps them (Cursor's own commands left out). */
export function vscodeKeybindings(list: unknown): { key: string; command: string; when?: string; args?: unknown }[] {
  if (!Array.isArray(list)) return [];
  const out: { key: string; command: string; when?: string; args?: unknown }[] = [];
  for (const k of list) {
    if (!k || typeof k !== "object") continue;
    const { key, command, when, args } = k as Record<string, unknown>;
    if (typeof key !== "string" || typeof command !== "string" || key.length > 80 || command.length > 200) continue;
    if (/^(-)?(cursor|aipopup|composer|aichat|anysphere)/i.test(command)) continue;
    out.push({ key, command, ...(typeof when === "string" && when.length < 400 ? { when } : {}), ...(args !== undefined && JSON.stringify(args).length < 2000 ? { args } : {}) });
    if (out.length >= 500) break;
  }
  return out;
}

export interface VscodeImport {
  editor: EditorId;
  name: string;
  settings: Record<string, unknown>;
  keybindings: { key: string; command: string; when?: string; args?: unknown }[];
  extensions: { id: string; name: string }[];
}

export async function vscodeImport(id: EditorId, home = homedir()): Promise<VscodeImport> {
  const e = EDITORS.find((x) => x.id === id);
  if (!e) throw new Error("unknown editor");
  const p = editorPaths(id, platform(), home);
  const settings = ((await readJsonc(join(p.user, "settings.json")).catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const keys = await readJsonc(join(p.user, "keybindings.json")).catch(() => []);
  const byId = new Map<string, { id: string; name: string }>();
  for (const d of await readdir(p.extensions, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory()) continue;
    const m = /^([A-Za-z0-9][\w-]*\.[A-Za-z0-9][\w.-]*?)-\d+\.\d+\.\d+/.exec(d.name);
    if (!m) continue;
    const extId = m[1]!.toLowerCase();
    if (NOT_BROUGHT_EXT.test(extId) || byId.has(extId)) continue;
    const pkg = await readFile(join(p.extensions, d.name, "package.json"), "utf8").then((t) => JSON.parse(t), () => null);
    if (!pkg) continue;
    const shown = String(pkg.displayName ?? pkg.name ?? extId);
    byId.set(extId, { id: extId, name: (shown.startsWith("%") ? extId : shown).slice(0, 80) });
    if (byId.size >= 200) break;
  }
  return { editor: id, name: e.name, settings: typeof settings === "object" && settings && !Array.isArray(settings) ? vscodeSettings(settings) : {}, keybindings: vscodeKeybindings(keys), extensions: [...byId.values()] };
}
