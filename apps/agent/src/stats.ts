/**
 * The person's own statistics (as Cursor's): how much the AI wrote for them, in how many files, with which
 * models, for how many credits. Kept only on this computer (~/.bitpull/stats.json, 120 days), never sent:
 * the anonymous usage reports (usage.ts) are something else and stay off unless the person turns them on.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bitpullHome } from "./config.js";

interface Day {
  requests: number;
  steps: number;
  credits: number;
  added: number;
  removed: number;
  files: number;
  /** Requests per model name. */
  models: Record<string, number>;
  /** Selections rewritten with Cmd+K and kept. */
  inline: number;
}

const DAYS_KEPT = 120;
const file = () => join(bitpullHome(), "stats.json");
const today = () => new Date().toISOString().slice(0, 10);
const empty = (): Day => ({ requests: 0, steps: 0, credits: 0, added: 0, removed: 0, files: 0, models: {}, inline: 0 });

let cache: Record<string, Day> | null = null;
let writing: Promise<void> = Promise.resolve();

async function load(): Promise<Record<string, Day>> {
  if (cache) return cache;
  try {
    cache = JSON.parse(await readFile(file(), "utf8")) as Record<string, Day>;
  } catch {
    cache = {};
  }
  return cache;
}

async function change(fn: (d: Day) => void) {
  const all = await load();
  const key = today();
  const d = (all[key] = { ...empty(), ...all[key] });
  fn(d);
  for (const k of Object.keys(all).sort().slice(0, -DAYS_KEPT)) delete all[k];
  writing = writing.then(() => writeFile(file(), JSON.stringify(all), { mode: 0o600 })).catch(() => undefined);
  await writing;
}

/** Lines the AI added and removed in a file (from the diff of one change). */
export function countLines(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++") || l.startsWith("---")) continue;
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  return { added, removed };
}

export const stats = {
  /** One change of a file by the agent. */
  edit: (diff: string, newFile: boolean) => {
    const { added, removed } = countLines(diff);
    return change((d) => {
      d.added += added;
      d.removed += removed;
      if (newFile || added || removed) d.files++;
    });
  },
  /** One request to the agent, when it ends. */
  request: (model: string, steps: number, credits: number) =>
    change((d) => {
      d.requests++;
      d.steps += steps;
      d.credits += credits;
      d.models[model] = (d.models[model] ?? 0) + 1;
    }),
  inline: () => change((d) => void d.inline++),

  /** Totals of the last `days` days, and the days themselves (oldest first). */
  async summary(days = 30) {
    const all = await load();
    const from = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const list = Object.entries(all)
      .filter(([k]) => k >= from)
      .sort(([a], [b]) => a.localeCompare(b));
    const total = empty();
    for (const [, d] of list) {
      total.requests += d.requests;
      total.steps += d.steps;
      total.credits += d.credits;
      total.added += d.added;
      total.removed += d.removed;
      total.files += d.files;
      total.inline += d.inline ?? 0;
      for (const [m, n] of Object.entries(d.models)) total.models[m] = (total.models[m] ?? 0) + n;
    }
    total.credits = Math.round(total.credits * 100) / 100;
    const models = Object.entries(total.models)
      .sort((a, b) => b[1] - a[1])
      .map(([name, requests]) => ({ name, requests }));
    return { days, ...total, models, perDay: list.map(([day, d]) => ({ day, requests: d.requests, added: d.added, removed: d.removed })) };
  },
};

/** Tests start from nothing. */
export function resetStatsCache() {
  cache = null;
}
