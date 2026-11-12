import { execFile } from "node:child_process";
import { cpus, platform, totalmem } from "node:os";
import { promisify } from "node:util";
import { freeDiskBytes } from "./sandbox.js";

const run = promisify(execFile);

/** A graphics card found on this computer. Sizes in MB; what is not known is left out. */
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
  gpuClass: "none" | "consumer" | "high" | "datacenter";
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
export function gpuClassOf(gpus: GpuInfo[]): MachineInfo["gpuClass"] {
  let best = 0;
  for (const g of gpus) {
    const n = g.name.toLowerCase();
    const mem = g.memoryMb ?? 0;
    let c = 0;
    if (/\b(h100|h200|b100|b200|a100|a800|h800|l40|l4\b|a40|a30|a10\b|v100|mi\d{3}|tesla)/.test(n)) c = 3;
    else if (/(rtx\s?(3090|4080|4090|5080|5090)|titan|rx\s?7900|m\d (max|ultra)|radeon pro w)/.test(n) || mem >= 16 * 1024) c = 2;
    else if (/(nvidia|geforce|rtx|gtx|radeon|arc\b|apple m\d|apple)/.test(n) || mem >= 2048 || (g.cores ?? 0) > 0) c = 1;
    best = Math.max(best, c);
  }
  return (["none", "consumer", "high", "datacenter"] as const)[best]!;
}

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
    lendableMemoryMb: Math.floor(memoryMb / 2),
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
