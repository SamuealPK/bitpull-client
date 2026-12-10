/**
 * How much memory the computer has left, and what is running beside BitPull (second video test, 2026-12-09: a Mac with
 * 8 GB froze with a kernel panic while Blender rendered on its graphics card next to Docker, Ollama and Chrome, and
 * later swapped 6 GB). BitPull watches the pressure while it works and stops a job before the computer stalls.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { freemem, platform, totalmem } from "node:os";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type Pressure = "ok" | "warn" | "critical";

/** Swap used on a Mac, in MB (null elsewhere or when unknown). */
export async function swapUsedMb(): Promise<number | null> {
  if (platform() !== "darwin") return null;
  try {
    const { stdout } = await exec("sysctl", ["-n", "vm.swapusage"], { timeout: 3000 });
    const m = /used\s*=\s*([\d.]+)([MG])/i.exec(stdout);
    return m ? Number(m[1]) * (m[2]!.toUpperCase() === "G" ? 1024 : 1) : null;
  } catch {
    return null;
  }
}

/** Memory still available to programs, in MB: MemAvailable on Linux (free counts no cache there). */
export async function availableMb(): Promise<number> {
  if (platform() === "linux") {
    try {
      const m = /MemAvailable:\s+(\d+)\s+kB/.exec(await readFile("/proc/meminfo", "utf8"));
      if (m) return Number(m[1]) / 1024;
    } catch {}
  }
  return freemem() / 1024 / 1024;
}

/**
 * The computer's memory pressure now. On a Mac the system's own level (normal, warning, critical); elsewhere the share
 * of memory still available (under 12%: warn, under 6%: critical). `swapBaseMb`: swap when the job began; 1.5 GB more
 * since then counts as critical on a Mac (it was swapping 6 GB before anyone noticed).
 */
export async function memoryPressure(swapBaseMb?: number | null): Promise<Pressure> {
  if (platform() === "darwin") {
    let level = 1;
    try {
      level = Number((await exec("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], { timeout: 3000 })).stdout.trim()) || 1;
    } catch {}
    if (level >= 4) return "critical";
    if (swapBaseMb != null) {
      const now = await swapUsedMb();
      if (now != null && now - swapBaseMb > 1536) return "critical";
    }
    return level >= 2 ? "warn" : "ok";
  }
  const share = (await availableMb()) / (totalmem() / 1024 / 1024);
  return share < 0.06 ? "critical" : share < 0.12 ? "warn" : "ok";
}

/** A small computer: 8 GB or less. There Blender renders on the processors, never on the graphics card. */
export const smallComputer = () => totalmem() <= 8.5 * 1024 ** 3;

export interface BlenderProcess {
  pid: number;
  /** How long it has run, as `ps` says it ([[dd-]hh:]mm:ss). */
  elapsed: string;
  /** The .blend file it opened, if it can be seen. */
  file?: string;
}

/**
 * Blender processes on this computer that BitPull did not start (`ours`: pids of its own), even ones a person or an
 * AI launched by hand: a render left running for 11 hours went unseen on 2026-12-09.
 */
export async function otherBlenders(ours: Set<number> = new Set()): Promise<BlenderProcess[]> {
  try {
    if (platform() === "win32") {
      const { stdout } = await exec("tasklist", ["/FI", "IMAGENAME eq blender.exe", "/FO", "CSV", "/NH"], { timeout: 5000, windowsHide: true });
      return stdout
        .split(/\r?\n/)
        .map((l) => /^"blender\.exe","(\d+)"/i.exec(l))
        .filter((m): m is RegExpExecArray => !!m)
        .map((m) => ({ pid: Number(m[1]), elapsed: "?" }))
        .filter((p) => !ours.has(p.pid));
    }
    const { stdout } = await exec("ps", ["-axo", "pid=,etime=,command="], { timeout: 5000, maxBuffer: 8 * 1024 * 1024 });
    const out: BlenderProcess[] = [];
    for (const line of stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const cmd = m[3]!;
      // The Blender program itself (Blender.app or a blender binary), not a helper that only mentions it.
      if (!/(^|\/)(Blender|blender)(\.exe)?(\s|$)/.test(cmd)) continue;
      const pid = Number(m[1]);
      if (ours.has(pid) || pid === process.pid) continue;
      out.push({ pid, elapsed: m[2]!, file: /\s(\S+\.blend)\b/.exec(cmd)?.[1] });
    }
    return out;
  } catch {
    return [];
  }
}

/** Pids of the Blender processes BitPull itself started (native renders), so they are never counted as "other". */
export const ownBlenderPids = new Set<number>();
