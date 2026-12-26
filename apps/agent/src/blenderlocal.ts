import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { bitpullHome } from "./config.js";
import { memoryPressure, otherBlenders, ownBlenderPids } from "./memguard.js";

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
    const programs = process.env.ProgramFiles ?? "C:\\Program Files";
    const base = join(programs, "Blender Foundation");
    // The newest first: with two of them the oldest was used.
    for (const d of (await readdir(base).catch(() => [] as string[])).sort((x, y) => y.localeCompare(x, "en", { numeric: true }))) candidates.push(join(base, d, "blender.exe"));
    candidates.push(join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Steam", "steamapps", "common", "Blender", "blender.exe"));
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


/** The installed Blender and its version ("5.3.0"), checked at most once an hour (every five minutes while there is none). */
let versionCache: { at: number; value: { path: string; version: string } | null } | null = null;
export async function installedBlender(): Promise<{ path: string; version: string } | null> {
  if (versionCache && Date.now() - versionCache.at < (versionCache.value ? 3600_000 : 300_000)) return versionCache.value;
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
// (no card inside Docker), so each computer tries it with a tiny picture for each Blender version, and says it can only
// when the picture came out. A try that fails is made again later: one slow start marked a good Mac as unable for ever
// (2026-12-26).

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
/** One way of starting Blender so that it reaches the graphics card. */
export interface EeveeWay {
  name: string;
  /** Put before Blender's own arguments. */
  args: string[];
  env: Record<string, string>;
  /** A program that starts Blender (a virtual screen on Linux). */
  wrapper?: string[];
}

/**
 * The ways to try, in order (2026-12-26). A Mac has one. On Linux Eevee needs a screen, and BitPull started by the
 * system does not know the one the person is using: it is looked for, then a virtual one. On Windows and Linux the
 * other graphics backend often works where the usual one does not.
 */
export function eeveeWays(o: { platform?: string; env?: NodeJS.ProcessEnv; screens?: Record<string, string>[]; xvfb?: string | null } = {}): EeveeWay[] {
  const os = o.platform ?? process.platform;
  const plain: EeveeWay = { name: "default", args: [], env: {} };
  if (os === "darwin") return [plain];
  const backends = (w: EeveeWay): EeveeWay[] => ["vulkan", "opengl"].map((b) => ({ ...w, name: `${w.name}+${b}`, args: ["--gpu-backend", b] }));
  if (os === "win32") return [plain, ...backends(plain)];
  const env = o.env ?? process.env;
  const starts: EeveeWay[] = [plain];
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) (o.screens ?? linuxScreens()).forEach((e) => starts.push({ name: `screen ${e.WAYLAND_DISPLAY ?? e.DISPLAY}`, args: [], env: e }));
  const xvfb = o.xvfb === undefined ? ["/usr/bin/xvfb-run", "/usr/local/bin/xvfb-run"].find((p) => existsSync(p)) : o.xvfb;
  if (xvfb) starts.push({ name: "virtual screen", args: [], env: {}, wrapper: [xvfb, "-a"] });
  return [...starts, ...starts.flatMap(backends)];
}

/** The screens open on this Linux computer, found by their sockets. */
function linuxScreens(): Record<string, string>[] {
  const list = (dir: string) => { try { return readdirSync(dir); } catch { return [] as string[]; } };
  const run = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`;
  const auth = [join(homedir(), ".Xauthority"), join(run, "gdm/Xauthority")].find((p) => existsSync(p));
  return [
    ...list(run).filter((f) => /^wayland-\d+$/.test(f)).map((f) => ({ WAYLAND_DISPLAY: f, XDG_RUNTIME_DIR: run })),
    ...list("/tmp/.X11-unix").filter((f) => /^X\d+$/.test(f)).map((f) => ({ DISPLAY: `:${f.slice(1)}`, XDG_RUNTIME_DIR: run, ...(auth ? { XAUTHORITY: auth } : {}) })),
  ];
}

/** Starts Blender in one of those ways. With a wrapper it gets its own process group, so that stopping it stops both. */
export function startBlender(path: string, args: string[], way?: EeveeWay | null, cwd?: string): { child: ChildProcess; kill: () => void } {
  const [cmd, ...rest] = [...(way?.wrapper ?? []), path, ...(way?.args ?? []), ...args];
  const group = !!way?.wrapper;
  const child = spawn(cmd!, rest, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, cwd, detached: group, env: { ...process.env, ...way?.env } });
  if (child.pid) ownBlenderPids.add(child.pid);
  child.on("close", () => child.pid && ownBlenderPids.delete(child.pid));
  const kill = () => {
    try {
      if (group && child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      /* already ended */
    }
  };
  return { child, kill };
}

/** What a computer remembers of its last try. Up to 1.80.0 it was only true or false, and a false was never tried again. */
interface EeveeTried { ok: boolean; at: number; tries: number; way?: string; why?: string }
const eeveeFile = () => join(bitpullHome(), "blender-eevee.json");
let eeveeTry: Promise<void> | null = null;
let triedSinceStart = false;

async function eeveeState(): Promise<Record<string, unknown>> {
  const all = await readFile(eeveeFile(), "utf8").then((t) => JSON.parse(t) as unknown).catch(() => null);
  return all && typeof all === "object" ? (all as Record<string, unknown>) : {};
}

async function lastTry(version: string): Promise<EeveeTried | null> {
  const v = (await eeveeState())[version];
  if (v === true) return { ok: true, at: 0, tries: 1, way: "default" };
  // An old "false" may only have been a slow first start: it does not count.
  return v && typeof v === "object" && typeof (v as EeveeTried).ok === "boolean" ? (v as EeveeTried) : null;
}

/** The way that worked here, to start the real renders in; null when there is none (or its screen is gone). */
export async function eeveeWay(): Promise<EeveeWay | null> {
  const b = await installedBlender();
  const t = b && (await lastTry(b.version));
  return t?.ok ? (eeveeWays().find((w) => w.name === (t.way ?? "default")) ?? null) : null;
}

/** Whether this computer renders with Eevee: true or false once tried with this Blender, null before. */
export async function eeveeWorks(): Promise<boolean | null> {
  const b = await installedBlender();
  if (!b) return false;
  const t = await lastTry(b.version);
  if (!t) return null;
  return t.ok ? ((await eeveeWay()) ? true : null) : false;
}

const MINUTE = 60_000;
/** How long after a failed try the next one comes: a failure is never for ever (2026-12-26). */
export const eeveeRetryMs = (tries: number) => [10, 60, 360, 1440][Math.min(Math.max(tries, 1), 4) - 1]! * MINUTE;

/**
 * Tries it, until it works: a minute after BitPull starts, then every ten minutes when a try is due, and when someone
 * chooses Eevee (`now`). In the background it waits for a calm moment: a computer short of memory or already rendering
 * would fail for reasons that have nothing to do with Eevee.
 */
export function tryEevee(o: { now?: boolean } = {}): Promise<void> {
  if (process.env.BITPULL_BLENDER === "none") return Promise.resolve();
  return (eeveeTry ??= (async () => {
    if ((await eeveeWorks()) === true) return;
    const b = await installedBlender();
    if (!b) return;
    const last = await lastTry(b.version);
    const failed = last && !last.ok ? last : null;
    const wait = o.now ? eeveeRetryMs(1) : triedSinceStart ? eeveeRetryMs(failed?.tries ?? 1) : 0;
    const since = failed ? Date.now() - failed.at : Infinity;
    if (since >= 0 && since < wait) return;
    if (!o.now && !process.env.VITEST) {
      if (ownBlenderPids.size || (await memoryPressure()) !== "ok" || (totalmem() <= 16.5 * 1024 ** 3 && (await otherBlenders(ownBlenderPids)).length)) return;
    }
    triedSinceStart = true;
    const result = await checkEevee(b.path);
    await mkdir(bitpullHome(), { recursive: true });
    const tried: EeveeTried = { ...result, at: Date.now(), tries: result.ok ? 1 : (failed?.tries ?? 0) + 1 };
    await writeFile(eeveeFile(), JSON.stringify({ ...(await eeveeState()), [b.version]: tried }, null, 2));
  })().finally(() => (eeveeTry = null)));
}

/** A tiny picture in each way, until one comes out. The first use of a graphics card prepares it: it may take minutes. */
export async function checkEevee(blender: string, ways = eeveeWays(), firstMs = 15 * MINUTE, otherMs = 3 * MINUTE): Promise<{ ok: boolean; way?: string; why?: string }> {
  const why: string[] = [];
  for (const [i, way] of ways.entries()) {
    const dir = await mkdtemp(join(tmpdir(), "bitpull-eevee-"));
    const out = join(dir, "try.png");
    try {
      const said = await new Promise<string>((resolve) => {
        const { child, kill } = startBlender(blender, ["-b", "--factory-startup", "--python-expr", EEVEE_CHECK], { ...way, env: { ...way.env, BITPULL_EEVEE_OUT: out } });
        let text = "";
        let late = false;
        const add = (c: Buffer) => (text = (text + c.toString("utf8")).slice(-4000));
        child.stdout?.on("data", add);
        child.stderr?.on("data", add);
        const timer = setTimeout(() => ((late = true), kill()), i ? otherMs : firstMs);
        child.on("error", (e) => (clearTimeout(timer), resolve(e.message)));
        child.on("close", (code, signal) => {
          clearTimeout(timer);
          const line = text.split(/\r?\n/).filter((l) => /error|unable|fail|not supported|cannot/i.test(l)).pop();
          resolve(late ? "too slow" : (line?.trim() ?? `ended with ${signal ?? code}`));
        });
      });
      if (await stat(out).then((x) => x.size > 100, () => false)) return { ok: true, way: way.name };
      why.push(`${way.name}: ${said.slice(0, 200)}`);
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  return { ok: false, why: why.join(" | ").slice(0, 1500) };
}
