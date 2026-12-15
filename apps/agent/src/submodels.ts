import { catalogModel, groupModel } from "@bitpull/core";

/**
 * Which model each sub-agent works with. The agent says how hard each part is; this picks, among the models
 * the person already has, a free or cheaper one for the easy parts and leaves the hard ones to the person's
 * own choice. Two rules hold whatever the person set, because nobody may be there to look:
 *  - the project never reaches somebody new: the pick runs on the person's computers, or at the same provider
 *    (and maker) they already agreed to for this agent;
 *  - the pick never costs more than the model the person chose.
 * In the proposal the person sees, they may pick any model of the list themselves.
 */

export type PartLevel = "light" | "normal" | "hard";
export const PART_LEVELS: PartLevel[] = ["light", "normal", "hard"];

/** auto: BitPull picks (in Auto mode without asking); same: always the person's model; ask: always propose, also in Auto mode. */
export type SubagentChoice = "auto" | "same" | "ask";
export interface SubagentSettings {
  choice?: SubagentChoice;
  /** The person's own pick for a kind of part ("remember my choices"), by option key. */
  models?: Partial<Record<PartLevel, string>>;
}

export interface SubModel {
  key: string;
  model: string;
  name: string;
  paid: boolean;
  rented: boolean;
  placement: "auto" | "mine";
  /** Runs on the person's own computers: free, nothing leaves them. */
  own: boolean;
  provider?: string;
  /** Average of input and output, in credits. */
  creditsPerMillion: number;
  /** Credits it may spend before it stops and asks; 0 when free. */
  upTo: number;
}

/** The key of the model the person chose for the agent itself. */
export const MAIN_KEY = "main";

/** Billions of parameters, from the name ("Qwen 3.6 27B"): 0 when it does not say. */
const billions = (text: string) => Math.max(0, ...[...text.matchAll(/(\d+(?:\.\d+)?)\s*b\b/gi)].map((m) => Number(m[1])));

/**
 * Weights in GB: from the catalogue, else about 0.65 GB per billion (the usual 4-bit files). 0 = unknown, and
 * an unknown model is never picked by itself.
 */
export function modelGb(model: string, name: string): number {
  const group = groupModel(model);
  if (group) return group.bytes / 1e9;
  const c = catalogModel(model);
  if (c) return c.sizeGb;
  return billions(`${name} ${model}`) * 0.65;
}

/** Smaller models lose their way with tools: the least each kind of part needs. */
const OWN_MIN_GB: Record<Exclude<PartLevel, "hard">, number> = { light: 7.5, normal: 16 };
/** A cheaper paid model is worth the change only when it really is cheaper. */
const CHEAPER = 0.6;

/** "Claude Sonnet 5.5" → "claude": the same provider may resell models of many makers. */
const maker = (name: string) => /[a-z]+/i.exec(name)?.[0].toLowerCase() ?? "";
const sameHands = (a: SubModel, b: SubModel) => a.paid && b.paid && !!a.provider && a.provider === b.provider && maker(a.name) !== "" && maker(a.name) === maker(b.name);

/** The two rules above, for a pick nobody looks at. A model the person remembered themselves may have another maker. */
export function allowedAlone(o: SubModel, main: SubModel, remembered = false): boolean {
  if (o.key === main.key || o.own) return true;
  if (!o.paid || !main.paid) return false;
  return o.creditsPerMillion <= main.creditsPerMillion && (remembered || sameHands(o, main));
}

/** The model for one part. `options` holds the person's own model too, with the key "main". */
export function pickSubModel(level: PartLevel, options: SubModel[], settings: SubagentSettings = {}): SubModel {
  const main = options.find((o) => o.key === MAIN_KEY)!;
  if (settings.choice === "same") return main;
  const kept = options.find((o) => o.key === settings.models?.[level]);
  if (kept && allowedAlone(kept, main, true)) return kept;
  // Free already, or a part that needs the model the person trusts.
  if (level === "hard" || main.own) return main;
  const own = options
    .filter((o) => o.own && modelGb(o.model, o.name) >= OWN_MIN_GB[level])
    .sort((a, b) => modelGb(b.model, b.name) - modelGb(a.model, a.name))[0];
  if (own) return own;
  const cheaper = options
    .filter((o) => sameHands(o, main) && o.creditsPerMillion > 0 && o.creditsPerMillion <= main.creditsPerMillion * CHEAPER)
    .sort((a, b) => a.creditsPerMillion - b.creditsPerMillion);
  // The easiest parts to the cheapest one, the normal ones to the best of the cheaper ones.
  return (level === "light" ? cheaper[0] : cheaper.at(-1)) ?? main;
}
