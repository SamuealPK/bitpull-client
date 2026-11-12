import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { bitpullHome } from "./config.js";
import { assetType, safeAssetPath } from "./uiassets.js";

/**
 * The person's own file icon themes, in VS Code's format, in ~/.bitpull/icon-themes/<name>/: either a
 * VS Code extension's folder (its package.json lists them under contributes.iconThemes) or a folder with
 * a manifest (*.json with iconDefinitions). The page loads them from /ui/user-icon-themes/<name>/….
 */

export interface IconThemeEntry {
  id: string;
  label: string;
  manifest: string;
}

const MAX_MANIFEST = 5_000_000;
const MAX_FILE = 20_000_000;
const root = () => join(bitpullHome(), "icon-themes");
const urlOf = (dir: string, rel: string) => `/ui/user-icon-themes/${encodeURIComponent(dir)}/${rel.split(/[\\/]/).map(encodeURIComponent).join("/")}`;

async function isManifest(file: string): Promise<boolean> {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile() || st.size > MAX_MANIFEST) return false;
  try {
    return typeof (JSON.parse(await readFile(file, "utf8")) as { iconDefinitions?: unknown }).iconDefinitions === "object";
  } catch {
    return false;
  }
}

export async function listIconThemes(): Promise<IconThemeEntry[]> {
  const out: IconThemeEntry[] = [];
  const dirs = await readdir(root(), { withFileTypes: true }).catch(() => []);
  for (const d of dirs) {
    if (!d.isDirectory() || !/^[A-Za-z0-9._-]+$/.test(d.name)) continue;
    const base = join(root(), d.name);
    // A VS Code extension: its own list of themes.
    const pkg = await readFile(join(base, "package.json"), "utf8").then((t) => JSON.parse(t) as { displayName?: string; contributes?: { iconThemes?: { id?: string; label?: string; path?: string }[] } }, () => null);
    const listed = pkg?.contributes?.iconThemes ?? [];
    for (const t of listed) {
      if (!t.path) continue;
      const rel = t.path.replace(/^\.\//, "");
      if (!safeAssetPath(rel.split(sep).join("/")) || !(await isManifest(join(base, rel)))) continue;
      out.push({ id: `${d.name}/${t.id ?? rel}`, label: t.label ?? pkg?.displayName ?? d.name, manifest: urlOf(d.name, rel) });
    }
    if (listed.length) continue;
    // Otherwise a manifest at the top of the folder.
    for (const f of await readdir(base).catch(() => [] as string[])) {
      if (f.endsWith(".json") && f !== "package.json" && (await isManifest(join(base, f)))) out.push({ id: `${d.name}/${f}`, label: d.name, manifest: urlOf(d.name, f) });
    }
  }
  // File icon themes of installed extensions (Open VSX).
  const { extensionContributions } = await import("./extensions.js");
  for (const t of (await extensionContributions()).iconThemes) out.push(t);
  return out;
}

/** A file of the person's themes, only inside ~/.bitpull/icon-themes and only of the kinds a theme uses. */
export const userThemeFile = (rel: string) => userFile(root(), rel);

/** A data file under a folder of the person's (themes, extensions): never a page, never code. */
export async function userFile(base: string, rel: string): Promise<{ data: Buffer; type: string } | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  const safe = safeAssetPath(decoded.replace(/[^A-Za-z0-9._\-/]/g, "_") === decoded ? decoded : "");
  const type = safe && (/\.png$/i.test(safe) ? "image/png" : /\.(tmLanguage|plist)$/i.test(safe) ? "text/plain; charset=utf-8" : assetType(safe));
  if (!safe || !type || /^text\/(html|javascript)/.test(type)) return null;
  const file = join(base, safe);
  const real = await realpath(file).catch(() => null);
  const top = await realpath(base).catch(() => null);
  if (!real || !top || relative(top, real).startsWith("..")) return null;
  const st = await stat(real).catch(() => null);
  if (!st?.isFile() || st.size > MAX_FILE) return null;
  return { data: await readFile(real), type };
}
