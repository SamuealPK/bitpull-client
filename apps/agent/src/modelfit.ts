import { OPEN_MODELS } from "@bitpull/core";
import { machineInfo, type MachineInfo } from "./hardware.js";
import { ollamaModels } from "./worker.js";
import { currentPlatform, listTasks } from "./setup.js";

/**
 * The Models tab in plain words (owner's request, 2026-12-29: "simplicity of use is everything"): whether a model
 * runs well on this computer, slowly or not at all, and which of its files to download. The person never has to know
 * what "Q4_K_M" means.
 */
export type Fit = "good" | "slow" | "big";
/** Bytes of a model that run at full speed here, and bytes that still run, slowly. */
export interface Room { fast: number; slow: number }

const NVIDIA = /nvidia|geforce|rtx|quadro|tesla/i;
export function roomOf(m: Pick<MachineInfo, "memoryMb" | "gpus">, os: string = process.platform, arch: string = process.arch): Room {
  const ram = m.memoryMb * 1024 * 1024;
  // Apple silicon: the graphics chip uses the computer's own memory.
  if (os === "darwin" && arch === "arm64") return { fast: ram * 0.65, slow: ram * 0.75 };
  const card = Math.max(0, ...m.gpus.filter((g) => NVIDIA.test(g.name)).map((g) => (g.memoryMb ?? 0) * 1024 * 1024));
  // Without a card only small models answer at a comfortable speed, however much memory there is.
  const fast = card ? card * 0.92 : Math.min(ram * 0.5, 6e9);
  return { fast, slow: Math.max(fast, ram * 0.7) };
}
/** The model's file plus the room for a conversation. */
const needs = (bytes: number) => bytes * 1.12 + 0.6e9;
export const fitOf = (bytes: number, room: Room): Fit => (needs(bytes) <= room.fast ? "good" : needs(bytes) <= room.slow ? "slow" : "big");

/** Best first: 4-bit medium is the usual balance; larger ones gain little, smaller ones lose more and more. */
const ORDER = ["Q4_K_M", "Q4_K_XL", "Q4_K_L", "Q4_K_S", "Q4_0", "IQ4_XS", "IQ4_NL", "Q5_K_M", "Q5_K_S", "Q6_K", "Q8_0", "IQ4_XXS", "Q3_K_M", "Q3_K_L", "Q3_K_S", "IQ3_XXS", "IQ3_XS", "Q2_K"];
type ModelFile = { file: string; bytes: number; quant: string | null };
/** One of the parts a large model is split into: not a model by itself. */
const PART = /-\d{5}-of-\d{5}\.gguf$/i;
export function pickFile<T extends ModelFile>(files: T[], room: Room): (T & { fit: Fit }) | null {
  const rank = (f: T) => {
    const i = ORDER.indexOf(f.quant ?? "");
    return i < 0 ? ORDER.length : i;
  };
  const list = files.filter((f) => f.bytes > 0 && !PART.test(f.file)).map((f) => ({ ...f, fit: fitOf(f.bytes, room) }));
  for (const fit of ["good", "slow"] as const) {
    const best = list.filter((f) => f.fit === fit).sort((a, b) => rank(a) - rank(b) || a.bytes - b.bytes)[0];
    if (best) return best;
  }
  return null;
}

/** What "Discover" shows before any search: the models of the catalogue that talk or see, the ones for this computer first. */
export async function discover(ollamaUrl: string, http: typeof fetch = fetch) {
  const room = roomOf(await machineInfo());
  const platform = currentPlatform();
  const running = await http(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(2500) }).then((r) => r.ok, () => false);
  const here = new Set((running ? await ollamaModels(ollamaUrl) : []).map((n) => n.replace(/:latest$/, "")));
  const pulls = new Map(listTasks().filter((t) => t.id.startsWith("model-")).map((t) => [t.id.slice(6), t]));
  const order: Fit[] = ["good", "slow", "big"];
  const models = OPEN_MODELS
    .filter((m) => m.runtime === "ollama" && (m.tasks.includes("chat") || m.tasks.includes("vision")) && (!m.platforms || m.platforms.includes(platform)))
    .map((m) => {
      const t = pulls.get(m.id);
      return { id: m.id, name: m.name, sizeGb: m.sizeGb, license: m.license, chat: m.tasks.includes("chat"), vision: m.tasks.includes("vision"), recommended: !!m.recommended, fit: fitOf(m.sizeGb * 1e9, room), installed: here.has(m.id), ...(t ? { pull: { state: t.state, progress: t.progress ?? 0, ...(t.state === "failed" ? { error: t.detail ?? "" } : {}) } } : {}) };
    })
    // The most able of those that run well comes first.
    .sort((a, b) => order.indexOf(a.fit) - order.indexOf(b.fit) || (a.fit === "good" ? b.sizeGb - a.sizeGb : a.sizeGb - b.sizeGb));
  return { ollama: running, models };
}
