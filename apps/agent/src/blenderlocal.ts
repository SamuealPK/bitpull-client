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
const SMALL_MAC = 8.5 * 1024 ** 3;

/** "done" once this Blender version has used the graphics card here, "warming" while it does, "no" before. */
export async function gpuWarmState(): Promise<"done" | "warming" | "no" | "not_needed"> {
  // With 8 GB or less it is never prepared (see warmBlenderGpu): the notice stayed for ever, also on finished videos.
  if (process.platform !== "darwin" || (await import("node:os")).totalmem() <= SMALL_MAC) return "not_needed";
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
    if (totalmem() <= SMALL_MAC) return;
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

// ---- Eevee (2026-12-24, owner: Eevee or Cycles, by choice) -------------------------------------------------------------
// Eevee draws with the graphics card, like a game: seconds a frame instead of minutes. It needs the installed Blender
// (no card inside Docker), so each computer tries it once per Blender version with a tiny picture, and says it can only
// when the picture came out.

/** Sets the scene to one engine. Eevee changed its name between versions. Shared by the check and by the render's copy. */
export const SET_ENGINE = `
def bitpull_engine(s, wanted):
    if wanted == "cycles":
        s.render.engine = "CYCLES"
        return
    if wanted != "eevee":
        return
    for name in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
        try:
            s.render.engine = name
            break
        except TypeError:
            continue
    e = s.eevee
    for key, value in (("taa_render_samples", 48), ("use_raytracing", True), ("use_shadows", True)):
        try:
            setattr(e, key, value)
        except (AttributeError, TypeError):
            pass
    bitpull_free_lights(s)


def bitpull_free_lights(s):
    # A lamp is often a light inside its globe or on top of its pole. Cycles lets it out, because the light is wider than
    # them; Eevee shuts it in and the street is black (seen on 2026-12-24). Those pieces stop making shadows, nothing else.
    from mathutils import Vector
    meshes = []
    for o in s.objects:
        if o.type == "MESH" and not o.hide_render:
            c = [o.matrix_world @ Vector(b) for b in o.bound_box]
            meshes.append((o, [min(v[i] for v in c) for i in range(3)], [max(v[i] for v in c) for i in range(3)]))
    for l in s.objects:
        if l.type != "LIGHT" or l.data.type not in {"POINT", "SPOT"}:
            continue
        at, wide = l.matrix_world.translation, 2 * l.data.shadow_soft_size
        for o, lo, hi in meshes:
            if all(lo[i] <= at[i] <= hi[i] for i in range(3)) and sorted(hi[i] - lo[i] for i in range(3))[1] <= wide:
                o.visible_shadow = False
`;
const EEVEE_CHECK = `
import bpy, os
${SET_ENGINE}
s = bpy.context.scene
bitpull_engine(s, "eevee")
s.render.resolution_x = s.render.resolution_y = 64
s.render.image_settings.file_format = "PNG"
s.render.filepath = os.environ["BITPULL_EEVEE_OUT"]
bpy.ops.render.render(write_still=True)
`;
const eeveeFile = () => join(bitpullHome(), "blender-eevee.json");
let eeveeTry: Promise<void> | null = null;

/** Whether this computer renders with Eevee: true or false once tried with this Blender, null before. */
export async function eeveeWorks(): Promise<boolean | null> {
  const b = await installedBlender();
  if (!b) return false;
  const { readFile } = await import("node:fs/promises");
  const all = await readFile(eeveeFile(), "utf8").then((t) => JSON.parse(t) as Record<string, boolean>).catch(() => ({}) as Record<string, boolean>);
  return typeof all[b.version] === "boolean" ? all[b.version]! : null;
}

/** Tries it, once per Blender version (at the start of BitPull, or when someone chooses Eevee before that). */
export function tryEevee(): Promise<void> {
  if (process.env.BITPULL_BLENDER === "none") return Promise.resolve();
  return (eeveeTry ??= (async () => {
    if ((await eeveeWorks()) !== null) return;
    const b = await installedBlender();
    if (!b) return;
    const { mkdir, mkdtemp, readFile, rm, stat, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "bitpull-eevee-"));
    const out = join(dir, "try.png");
    try {
      await exec(b.path, ["-b", "--factory-startup", "--python-expr", EEVEE_CHECK], { timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, BITPULL_EEVEE_OUT: out } }).catch(() => undefined);
      const ok = await stat(out).then((x) => x.size > 100, () => false);
      const all = await readFile(eeveeFile(), "utf8").then((t) => JSON.parse(t) as Record<string, boolean>).catch(() => ({}) as Record<string, boolean>);
      await mkdir(bitpullHome(), { recursive: true });
      await writeFile(eeveeFile(), JSON.stringify({ ...all, [b.version]: ok }));
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  })().finally(() => (eeveeTry = null)));
}
