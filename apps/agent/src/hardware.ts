import { execFile } from "node:child_process";
import { cpus, platform, totalmem } from "node:os";
import { promisify } from "node:util";
import { gpuClassOf as coreGpuClassOf, type GpuClass } from "@bitpull/core";
import { freeDiskBytes } from "./sandbox.js";

const run = promisify(execFile);

/** A graphics card found on this computer. Sizes in MB; what is not known is left out. */
/** The most of this computer's memory jobs may use (owner, 2026-12-08: up to 85%, before it was half). */
export const LENDABLE_MEMORY_SHARE = 0.85;

export interface GpuInfo {
  name: string;
  memoryMb?: number;
  /** Graphics cores, as Apple reports them. */
  cores?: number;
}

/** What this computer really has: shown next to the lending rules, so a person lends what exists. */
export interface MachineInfo {
  cpus: number;
  cpuModel: string;
  memoryMb: number;
  /** Most memory a job may get: half the computer's, so the person's own work always has room. */
  lendableMemoryMb: number;
  gpus: GpuInfo[];
  /** The closest of the rule's GPU classes, from what was found. */
  gpuClass: GpuClass;
  freeDiskBytes: number | null;
  /** False when the graphics cards could not be read: then the page says so instead of "none". */
  gpuKnown: boolean;
}

const quiet = async (file: string, args: string[]) => {
  try {
    return (await run(file, args, { timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })).stdout;
  } catch {
    return null;
  }
};

async function nvidia(): Promise<GpuInfo[] | null> {
  const out = await quiet("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  if (out === null) return null;
  return out
    .split("\n")
    .map((l) => l.split(",").map((x) => x.trim()))
    .filter(([name]) => !!name)
    .map(([name, mb]) => ({ name: name!, ...(Number(mb) > 0 ? { memoryMb: Number(mb) } : {}) }));
}

async function macGpus(): Promise<GpuInfo[] | null> {
  const out = await quiet("system_profiler", ["SPDisplaysDataType", "-json"]);
  if (out === null) return null;
  try {
    const list = (JSON.parse(out) as { SPDisplaysDataType?: Record<string, string>[] }).SPDisplaysDataType ?? [];
    return list.map((g) => {
      const vram = /(\d+)\s*(GB|MB)/i.exec(g.spdisplays_vram ?? g.spdisplays_vram_shared ?? "");
      const memoryMb = vram ? Number(vram[1]) * (vram[2]!.toUpperCase() === "GB" ? 1024 : 1) : undefined;
      const cores = Number(g.sppci_cores) || undefined;
      return { name: g.sppci_model ?? g._name ?? "GPU", ...(memoryMb ? { memoryMb } : {}), ...(cores ? { cores } : {}) };
    });
  } catch {
    return null;
  }
}

async function windowsGpus(): Promise<GpuInfo[] | null> {
  const out = await quiet("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress"]);
  if (out === null || !out.trim()) return null;
  try {
    const parsed = JSON.parse(out) as { Name?: string; AdapterRAM?: number } | { Name?: string; AdapterRAM?: number }[];
    return (Array.isArray(parsed) ? parsed : [parsed])
      .filter((g) => g.Name && !/basic display|remote display|virtual/i.test(g.Name))
      // Windows reports at most 4 GB here: a larger card is read better by nvidia-smi.
      .map((g) => ({ name: g.Name!, ...(g.AdapterRAM && g.AdapterRAM > 0 ? { memoryMb: Math.round(g.AdapterRAM / 1024 / 1024) } : {}) }));
  } catch {
    return null;
  }
}

async function linuxGpus(): Promise<GpuInfo[] | null> {
  const out = await quiet("lspci", []);
  if (out === null) return null;
  return out
    .split("\n")
    .filter((l) => /VGA compatible|3D controller|Display controller/i.test(l))
    .map((l) => ({ name: l.replace(/^.*?(VGA compatible controller|3D controller|Display controller):\s*/i, "").trim() }));
}

/** The rule's GPU class that matches a card: what jobs asking for a GPU may expect from it. */
export const gpuClassOf = (gpus: GpuInfo[]): GpuClass => coreGpuClassOf(gpus);

let cached: { at: number; value: Promise<MachineInfo> } | null = null;

async function read(): Promise<MachineInfo> {
  const os = platform();
  const found = (await nvidia()) ?? (os === "darwin" ? await macGpus() : os === "win32" ? await windowsGpus() : await linuxGpus());
  const memoryMb = Math.floor(totalmem() / 1024 / 1024);
  const gpus = found ?? [];
  return {
    cpus: cpus().length,
    cpuModel: (cpus()[0]?.model ?? "").replace(/\s+/g, " ").trim(),
    memoryMb,
    lendableMemoryMb: Math.floor(memoryMb * LENDABLE_MEMORY_SHARE),
    gpus,
    gpuClass: gpuClassOf(gpus),
    gpuKnown: found !== null,
    freeDiskBytes: null,
  };
}

/**
 * This computer's hardware. Cards and memory are read once every few minutes (they hardly change and
 * reading them takes time); free disk space is read every time.
 */
export async function machineInfo(): Promise<MachineInfo> {
  if (!cached || Date.now() - cached.at > 10 * 60_000) {
    const value = read();
    cached = { at: Date.now(), value };
    value.catch(() => (cached = null));
  }
  const [info, disk] = await Promise.all([cached.value, freeDiskBytes()]);
  return { ...info, freeDiskBytes: disk };
}

/**
 * How many questions to a model this computer answers at once when it lends (2026-12-06, owner: "each according to
 * what it can"). A graphics card answers several questions together for little more than one (Ollama's parallel
 * slots), but each slot needs room for its conversation: by the card's memory (on Apple silicon, the computer's
 * memory, shared with the card). A computer without a usable card answers one at a time. Kept low on purpose:
 * the person's own work always comes first.
 */
export function inferenceSlots(info: { gpus: GpuInfo[]; memoryMb: number }, platform = process.platform, arch = process.arch): number {
  if (platform === "darwin" && arch === "arm64") {
    const gb = info.memoryMb / 1024;
    return gb >= 64 ? 4 : gb >= 32 ? 2 : 1;
  }
  const vramGb = Math.max(0, ...info.gpus.map((g) => (g.memoryMb ?? 0) / 1024));
  return vramGb >= 24 ? 4 : vramGb >= 12 ? 2 : 1;
}
