/**
 * Graphics card classes, from the smallest to the most powerful. Lenders say which class they lend, jobs say
 * which class they need, and a job runs on a card of its class or a higher one. Each class has its own price,
 * set against the comparable cards on GPU clouds (services/coordinator/src/pricing.ts).
 *
 * "consumer", "high" and "datacenter" are the classes of apps up to 0.1.45; the others came in 0.1.46
 * (owner, 2026-11-13: about half of Runpod's price for every kind of card, not only the cheapest of a size).
 */
export const GPU_CLASSES = ["none", "consumer", "high", "power", "ultra", "datacenter", "a100", "h100", "h200", "b200"] as const;
export type GpuClass = (typeof GPU_CLASSES)[number];

/** The classes apps up to 0.1.45 know: an older app would run a job of another class without its card. */
export const LEGACY_GPU_CLASSES: readonly GpuClass[] = ["none", "consumer", "high", "datacenter"];

/** Sent by apps that know every class in GPU_CLASSES (capacity.gpuClasses). */
export const GPU_CLASSES_VERSION = 2;

export const gpuRank = (c: string) => GPU_CLASSES.indexOf(c as GpuClass);
export const isGpuClass = (c: unknown): c is GpuClass => typeof c === "string" && gpuRank(c) >= 0;

/** A card of class `have` can run a job that needs `need`. */
export const gpuCovers = (have: string, need: string) => gpuRank(need) >= 0 && gpuRank(have) >= gpuRank(need);

/** A card found on a computer: its name as the system reports it, and its video memory in MB when known. */
export interface GpuCard {
  name: string;
  memoryMb?: number;
  /** Graphics cores, as Apple reports them. */
  cores?: number;
}

/** The class of the best card found: what jobs asking for a GPU may expect from this computer. */
export function gpuClassOf(cards: GpuCard[]): GpuClass {
  let best = 0;
  const GB = 1024;
  for (const g of cards) {
    const n = g.name.toLowerCase();
    const mem = g.memoryMb ?? 0;
    // Apple's graphics share the computer's memory: a large number there is not video memory.
    const apple = /apple|\bm\d\b/.test(n);
    let c: GpuClass = "none";
    if (/\b(b100|b200|b300|gb200|gb300)\b/.test(n)) c = "b200";
    else if (/\b(h200|mi3\d\dx?)\b/.test(n)) c = "h200";
    else if (/\b(h100|h800|gh200)\b/.test(n)) c = "h100";
    else if (/\b(a100|a800|mi2\d\dx?)\b|rtx\s?pro\s?6000/.test(n) || (!apple && mem >= 64 * GB)) c = "a100";
    else if (/\b(l40s?|l4|a40|a30|a10|a16|v100|a6000|rtx\s?6000|tesla|mi\d{2,3})\b/.test(n) || (!apple && mem >= 40 * GB)) c = "datacenter";
    else if (/rtx\s?(4090|5090)/.test(n)) c = "ultra";
    // 24 GB cards that draw much more power than their class: priced so their electricity is covered.
    else if (/rtx\s?3090|titan rtx|rx\s?7900\s?xtx/.test(n)) c = "power";
    else if (/(rtx\s?(4080|5080)|titan|rx\s?7900|m\d (max|ultra)|radeon pro w)/.test(n) || mem >= 16 * GB) c = "high";
    else if (/(nvidia|geforce|rtx|gtx|radeon|arc\b|apple m\d|apple)/.test(n) || mem >= 2048 || (g.cores ?? 0) > 0) c = "consumer";
    best = Math.max(best, gpuRank(c));
  }
  return GPU_CLASSES[best]!;
}
