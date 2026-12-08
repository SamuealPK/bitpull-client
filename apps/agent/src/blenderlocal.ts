import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** This computer's Blender, if it has one. */
export async function findBlender(): Promise<string | null> {
  // "none": behave as if Blender were not installed (the tests, which must not use the Blender of the computer running them).
  if (process.env.BITPULL_BLENDER === "none") return null;
  const candidates = [
    process.env.BITPULL_BLENDER,
    "/Applications/Blender.app/Contents/MacOS/Blender",
    join(homedir(), "Applications/Blender.app/Contents/MacOS/Blender"),
    // Homebrew on Apple silicon: the app started from the Dock does not have it in its PATH (2026-12-08).
    "/opt/homebrew/bin/blender",
    "/usr/bin/blender",
    "/usr/local/bin/blender",
    "/snap/bin/blender",
  ].filter((p): p is string => !!p);
  if (process.platform === "win32") {
    const base = "C:\\Program Files\\Blender Foundation";
    for (const d of await readdir(base).catch(() => [] as string[])) candidates.push(join(base, d, "blender.exe"));
  }
  for (const c of candidates) if (existsSync(c)) return c;
  try {
    const { stdout } = await exec(process.platform === "win32" ? "where" : "which", ["blender"], { timeout: 5000 });
    const p = stdout.split(/\r?\n/)[0]?.trim();
    return p || null;
  } catch {
    return null;
  }
}


/** The installed Blender and its version ("5.3.0"), checked at most once an hour; null when there is none. */
let versionCache: { at: number; value: { path: string; version: string } | null } | null = null;
export async function installedBlender(): Promise<{ path: string; version: string } | null> {
  if (versionCache && Date.now() - versionCache.at < 3600_000) return versionCache.value;
  let value: { path: string; version: string } | null = null;
  const path = await findBlender();
  if (path) {
    try {
      const { stdout } = await exec(path, ["--version"], { timeout: 60_000, windowsHide: true });
      const m = /Blender (\d+\.\d+(?:\.\d+)?)/.exec(stdout);
      if (m) value = { path, version: m[1]! };
    } catch {
      /* not usable */
    }
  }
  versionCache = { at: Date.now(), value };
  return value;
}
