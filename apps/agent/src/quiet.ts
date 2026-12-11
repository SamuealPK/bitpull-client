import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { platform } from "node:os";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Quiet lending (gap analysis, 2026-12-11): the computer lends only while it stays cool, so its fans stay quiet.
 * - Temperatures read without administrator rights: NVIDIA cards with nvidia-smi (every system), the processor on
 *   Linux from /sys/class/thermal, the Mac's thermal state from `pmset -g therm` (macOS gives no temperature without
 *   root; a thermal warning or a speed limit below 100 % counts as hot). Windows gives no processor temperature
 *   without administrator rights: there only the NVIDIA card is watched.
 * - Calibration (about a minute, once): the temperatures at rest; the advised limit is a little above them (rest
 *   + 20 °C for the processor, + 25 °C for the card, never above 80 and 75), shown in the panel.
 * - While quiet lending is on and a limit is passed, no new job for others arrives ("too warm"), and on NVIDIA cards
 *   BitPull asks for a lower power limit (nvidia-smi -pl, which needs administrator rights on most systems: when
 *   refused the panel says so and the temperature limit alone keeps it quiet).
 */
export interface QuietSettings {
  on: boolean;
  /** Limits in °C, from the calibration or the person. */
  cpuMaxC: number | null;
  gpuMaxC: number | null;
  /** Share of the card's default power limit asked for while lending (e.g. 0.7). */
  gpuPowerShare: number;
  calibratedAt?: string;
}
export const DEFAULT_QUIET: QuietSettings = { on: false, cpuMaxC: null, gpuMaxC: null, gpuPowerShare: 0.7 };

export interface Temps {
  cpuC: number | null;
  gpuC: number | null;
  /** macOS: the system says it is hot (thermal warning or speed limit). */
  macHot: boolean | null;
}

async function nvidiaTemp(): Promise<number | null> {
  try {
    const { stdout } = await run("nvidia-smi", ["--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"], { timeout: 5000, windowsHide: true });
    const t = String(stdout).split("\n").map(Number).filter((n) => Number.isFinite(n) && n > 0);
    return t.length ? Math.max(...t) : null;
  } catch {
    return null;
  }
}

async function linuxCpuTemp(): Promise<number | null> {
  try {
    const zones = (await readdir("/sys/class/thermal")).filter((z) => z.startsWith("thermal_zone"));
    const temps: number[] = [];
    for (const z of zones) {
      const type = (await readFile(`/sys/class/thermal/${z}/type`, "utf8").catch(() => "")).trim();
      if (!/x86_pkg_temp|cpu|soc|k10temp|coretemp|acpitz/i.test(type)) continue;
      const v = Number((await readFile(`/sys/class/thermal/${z}/temp`, "utf8").catch(() => "")).trim());
      if (v > 0) temps.push(v / 1000);
    }
    return temps.length ? Math.round(Math.max(...temps)) : null;
  } catch {
    return null;
  }
}

/** `pmset -g therm` text → hot or not. */
export function macThermHot(text: string): boolean {
  const limit = /CPU_Speed_Limit\s*=\s*(\d+)/.exec(text);
  if (limit && Number(limit[1]) < 100) return true;
  return /thermal warning level set to [1-9]|performance warning level set to [1-9]/i.test(text);
}

export async function readTemps(os = platform()): Promise<Temps> {
  const gpuC = os === "darwin" ? null : await nvidiaTemp();
  const cpuC = os === "linux" ? await linuxCpuTemp() : null;
  let macHot: boolean | null = null;
  if (os === "darwin") macHot = await run("pmset", ["-g", "therm"], { timeout: 5000 }).then((r) => macThermHot(String(r.stdout)), () => null);
  return { cpuC, gpuC, macHot };
}

/** Advised limits from the temperatures at rest. */
export function advisedLimits(rest: { cpuC: number | null; gpuC: number | null }): { cpuMaxC: number | null; gpuMaxC: number | null } {
  return {
    cpuMaxC: rest.cpuC === null ? null : Math.min(80, Math.round(rest.cpuC + 20)),
    gpuMaxC: rest.gpuC === null ? null : Math.min(75, Math.round(rest.gpuC + 25)),
  };
}

/** About a minute of readings at rest (the lowest of each), then the advised limits. */
export async function calibrate(o: { seconds?: number; read?: () => Promise<Temps>; wait?: (ms: number) => Promise<void> } = {}) {
  const read = o.read ?? (() => readTemps());
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const n = Math.max(1, Math.round((o.seconds ?? 60) / 5));
  let cpu: number | null = null;
  let gpu: number | null = null;
  for (let i = 0; i < n; i++) {
    const t = await read();
    if (t.cpuC !== null) cpu = cpu === null ? t.cpuC : Math.min(cpu, t.cpuC);
    if (t.gpuC !== null) gpu = gpu === null ? t.gpuC : Math.min(gpu, t.gpuC);
    if (i < n - 1) await wait(5000);
  }
  return { rest: { cpuC: cpu, gpuC: gpu }, ...advisedLimits({ cpuC: cpu, gpuC: gpu }), calibratedAt: new Date().toISOString() };
}

/** Why the computer is too warm to take a job for someone now, or null. */
export function tooWarm(t: Temps, q: QuietSettings): string | null {
  if (!q.on) return null;
  if (t.macHot) return "too_warm";
  if (q.cpuMaxC !== null && t.cpuC !== null && t.cpuC >= q.cpuMaxC) return "too_warm";
  if (q.gpuMaxC !== null && t.gpuC !== null && t.gpuC >= q.gpuMaxC) return "too_warm";
  return null;
}

/** Asks NVIDIA cards for a lower power limit while lending; false when the system refuses (no administrator rights). */
export async function setGpuPower(share: number | null): Promise<boolean> {
  if (platform() === "darwin") return false;
  try {
    const { stdout } = await run("nvidia-smi", ["--query-gpu=power.default_limit", "--format=csv,noheader,nounits"], { timeout: 5000, windowsHide: true });
    const watts = Number(String(stdout).split("\n")[0]);
    if (!(watts > 0)) return false;
    const want = share === null ? watts : Math.max(watts * 0.4, Math.round(watts * share));
    await run("nvidia-smi", ["-pl", String(Math.round(want))], { timeout: 10_000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}
