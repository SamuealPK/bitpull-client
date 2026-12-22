import { GROUP_MODELS, GROUP_PREFIX, groupModel, type GroupModel } from "./groups.js";

/**
 * BitPull Stretch (owner's decision, 2026-12-22): one computer runs an open model larger than its graphics card's
 * memory, by keeping part of it in the computer's memory (RAM) or, when that is not enough, reading it from the disk.
 * Built on llama.cpp. It works best with mixture-of-experts models, which use only a few of their experts for each
 * word: the rest can wait in slower memory.
 */
export const STRETCH_PREFIX = "stretch:";

/** Experts used for each word, of how many (llama.cpp's own data in each file's header, read on 2026-12-22). */
export const MODEL_EXPERTS: Record<string, [used: number, of: number]> = {
  "group:mellum-2.1-12b": [8, 64],
  "group:gpt-oss-20b": [4, 32],
  "group:ernie-4.5-21b-a3b": [6, 64],
  "group:gemma-4-26b-a4b": [8, 128],
  "group:glm-4.7-flash": [4, 64],
  "group:qwen3-coder-30b-a3b": [8, 128],
  "group:north-mini-code-1.0": [8, 128],
  "group:laguna-xs-2.1": [8, 256],
  "group:qwen3.6-35b-a3b": [8, 256],
  "group:flint": [6, 256],
  "group:nemotron-3.5-lightning-30b": [6, 128],
  "group:kimi-linear-48b": [8, 256],
  "group:qwen3-coder-next": [10, 512],
  "group:nemotron-3.5-bolt-74b": [24, 496], // it varies by layer: counted high
  "group:gpt-oss-120b": [4, 128],
  "group:laguna-s-2.1": [10, 256],
  "group:glm-4.5-air": [8, 128],
  "group:mistral-small-4-119b": [4, 128],
  "group:qwen3.5-122b-a10b": [8, 256],
  "group:ling-3.0-flash": [8, 512],
  "group:ornith-1.5-122b": [8, 256],
  "group:nemotron-3.5-super-120b": [22, 512],
  "group:step-3.7-flash": [8, 288],
  "group:qwen3-235b-a22b-2507": [8, 128],
  "group:deepseek-v4-flash-0731": [6, 256],
  "group:mimo-v2.6-flash": [8, 256],
  "group:glm-5.3-flash": [8, 288],
  "group:glm-4.7": [8, 160],
  "group:qwen3.5-397b-a17b": [10, 512],
  "group:qwen3-coder-480b": [8, 160],
  "group:ling-3.1-flash": [8, 512],
  "group:deepseek-v3.2": [8, 256],
  "group:glm-5.2": [8, 256],
  "group:glm-5.3": [8, 256],
  "group:deepseek-v4.1-flash": [6, 384],
  "group:mimo-v2.6-pro": [8, 384],
  "group:deepseek-v4-pro": [6, 384],
  "group:kimi-k3": [16, 896],
};

export const isStretchModel = (model: string) => model.startsWith(STRETCH_PREFIX);
/** "stretch:gpt-oss-120b" is the catalogue's "group:gpt-oss-120b": same files, already checked, downloaded once. */
export const stretchModel = (id: string): GroupModel | undefined => (isStretchModel(id) ? groupModel(GROUP_PREFIX + id.slice(STRETCH_PREFIX.length)) : undefined);
/** Smaller models run on almost any computer without this. */
const MIN_BYTES = 8e9;
export const STRETCH_MODELS: { id: string; model: GroupModel }[] = GROUP_MODELS.filter((m) => m.bytes >= MIN_BYTES)
  .map((model) => ({ id: STRETCH_PREFIX + model.id.slice(GROUP_PREFIX.length), model }))
  .sort((a, b) => a.model.bytes - b.model.bytes);

export interface StretchMachine {
  ramGb: number;
  /** Memory of the largest graphics card; 0 without one. */
  vramGb: number;
  /** Apple silicon: card and processor share the same memory. */
  unified: boolean;
  /** Apple's graphics cores, which tell the chips with faster memory apart. */
  gpuCores?: number;
}

export interface StretchPlan {
  /** Where it would stay: "card" (it fits, no stretching needed), "ram" (card and memory) or "disk" (part is read each time). */
  mode: "card" | "ram" | "disk";
  ok: boolean;
  why?: "memory" | "too_slow";
  /** Memory the model wants, and what this computer can give, in GB. */
  needGb: number;
  haveGb: number;
  /** Expected tokens a second, from and to: an estimate before the download; the real speed is measured after. */
  speed: [number, number];
}

const round = (n: number) => (n >= 10 ? Math.round(n) : n >= 1 ? Math.round(n * 2) / 2 : Math.max(0.1, Math.round(n * 10) / 10));

/**
 * What to expect on a computer. Writing a word means reading the parts of the model it uses: how fast depends on
 * where they are. The figures are ordinary ones (memory 30–80 GB/s, disk 0.8–4 GB/s), so the answer is a range.
 */
export function stretchPlan(m: GroupModel, c: StretchMachine): StretchPlan {
  const size = m.bytes / 1e9;
  const need = m.memoryGb;
  const ram = Math.max(0, c.ramGb - Math.max(4, c.ramGb * 0.15));
  const card = c.unified ? ram * 0.8 : Math.max(0, c.vramGb - 1);
  const have = c.unified ? ram : ram + card;
  const [used, of] = MODEL_EXPERTS[m.id] ?? [1, 1];
  const moe = of > 1;
  // What every word needs, and the experts, of which it needs a few.
  const always = moe ? size * 0.08 : size;
  const experts = size - always;
  const perWord = (experts * used) / of;
  const missing = Math.max(0, 1 - have / need);
  const mode = card >= need ? "card" : missing === 0 ? "ram" : "disk";
  const apple = (c.gpuCores ?? 0) >= 24 ? 400 : (c.gpuCores ?? 0) >= 14 ? 200 : 100;
  const time = (cardBw: number, ramBw: number, diskBw: number) => {
    const onCard = Math.min(1, card / need);
    if (moe) {
      const alwaysOnCard = Math.min(1, card / (always + 1));
      const expertsOnCard = Math.max(0, Math.min(1, (card - always - 1) / Math.max(experts, 0.1)));
      return (always * alwaysOnCard + perWord * expertsOnCard) / cardBw + (always * (1 - alwaysOnCard) + perWord * Math.max(0, 1 - expertsOnCard - missing)) / ramBw + (perWord * missing) / diskBw;
    }
    return (size * onCard) / cardBw + (size * Math.max(0, 1 - onCard - missing)) / ramBw + (size * missing) / diskBw;
  };
  const fast = c.unified ? time(apple, apple, 4) : time(400, 80, 4);
  const slow = c.unified ? time(apple, apple, 0.8) : time(200, 30, 0.8);
  const speed: [number, number] = [round(Math.min(60, 0.35 / slow)), round(Math.min(100, 0.8 / fast))];
  const base = { mode, needGb: need, haveGb: Math.round(have), speed } as const;
  // What every word needs must stay in memory, or each word would read it all from the disk.
  if (moe && always + 2 > have * 0.85) return { ...base, ok: false, why: "memory" };
  if (0.8 / fast < 0.3) return { ...base, ok: false, why: "too_slow" };
  return { ...base, ok: true };
}

/** The largest model that stays in card and memory here and still answers at a usable speed: what to suggest. */
export const stretchSuggestion = (c: StretchMachine) => {
  const here = [...STRETCH_MODELS].reverse().map((x) => ({ id: x.id, p: stretchPlan(x.model, c) })).filter((x) => x.p.ok && x.p.mode !== "disk");
  return (here.find((x) => x.p.speed[0] >= 5) ?? here.find((x) => x.p.speed[1] >= 5))?.id ?? null;
};

/** Slower than this, a model is not lent to other people: they would wait too long (owner's decision, 2026-12-22). */
export const MIN_LEND_SPEED = 8;
