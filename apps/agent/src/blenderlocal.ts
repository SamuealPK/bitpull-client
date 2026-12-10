import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { bitpullHome } from "./config.js";

const exec = promisify(execFile);

/** The Blender version BitPull renders with (its image, and the one it installs on a computer). */
export const BLENDER_FOR_RENDERS = "5.3.1";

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

// ---- the first use of the graphics card (2026-12-09) ----------------------------------------------------------------
// On a Mac, Cycles compiles its Metal programs the first time a Blender version uses the graphics card: more than 20
// minutes on an M2 before the first frame, which looks like a freeze. BitPull does it once, in the background, with a
// tiny render, as soon as it finds Blender; until then it says that the first render takes longer.

const WARM_SCRIPT = `
import bpy
s = bpy.context.scene
s.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
prefs.compute_device_type = "METAL"
prefs.get_devices()
for d in prefs.devices:
    d.use = True
s.cycles.device = "GPU"
s.cycles.samples = 1
s.render.resolution_x = s.render.resolution_y = 32
s.render.filepath = "/tmp/bitpull-warm"
bpy.ops.render.render(write_still=False)
`;

type WarmState = Record<string, string>;
const warmFile = () => join(bitpullHome(), "blender-warm.json");
let warming: Promise<void> | null = null;

/** "done" once this Blender version has used the graphics card here, "warming" while it does, "no" before. */
export async function gpuWarmState(): Promise<"done" | "warming" | "no" | "not_needed"> {
  if (process.platform !== "darwin") return "not_needed";
  const b = await installedBlender();
  if (!b) return "not_needed";
  const { readFile } = await import("node:fs/promises");
  const state = (await readFile(warmFile(), "utf8").then((t) => JSON.parse(t) as WarmState).catch(() => ({}) as WarmState))[b.version];
  return state ? "done" : warming ? "warming" : "no";
}

/** Starts the one-time graphics card preparation in the background (macOS, more than 8 GB, Blender found). */
export function warmBlenderGpu(): void {
  if (warming || process.platform !== "darwin" || process.env.BITPULL_BLENDER === "none") return;
  warming = (async () => {
    const { totalmem } = await import("node:os");
    // 8 GB or less: renders there use the processors, the graphics card is never prepared.
    if (totalmem() <= 8.5 * 1024 ** 3) return;
    if ((await gpuWarmState()) !== "no") return;
    const b = await installedBlender();
    if (!b) return;
    const { writeFile, readFile, mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    try {
      // Low priority: the person keeps using the computer meanwhile.
      await exec("nice", ["-n", "15", b.path, "-b", "--factory-startup", "--python-expr", WARM_SCRIPT], { timeout: 90 * 60_000, maxBuffer: 16 * 1024 * 1024 });
      const all = await readFile(warmFile(), "utf8").then((t) => JSON.parse(t) as WarmState).catch(() => ({}) as WarmState);
      all[b.version] = new Date().toISOString();
      await mkdir(dirname(warmFile()), { recursive: true });
      await writeFile(warmFile(), JSON.stringify(all, null, 2));
    } catch {
      /* tried again at the next start */
    }
  })().finally(() => (warming = null));
}
