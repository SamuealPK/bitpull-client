import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MIN_LEND_SPEED, modelTasks } from "@bitpull/core";
import { bitpullHome } from "./config.js";

/**
 * How fast this computer writes with each model (owner's decision, 2026-12-22): a model that writes too slowly is
 * never lent to other people, who would wait too long; its owner keeps using it. Measured with a short answer before
 * lending it the first time, then again on every real answer. It stops after three slow answers in a row, not one,
 * and comes back by itself when it is fast again.
 */
export interface ModelSpeed {
  /** The last answers' speeds, in tokens a second, newest last. */
  last: number[];
  /** Too slow to be lent. */
  slow: boolean;
  /** Last answer, whoever asked. */
  usedAt: string;
  measuredAt?: string;
}

const file = () => join(bitpullHome(), "model-speeds.json");
let known: { home: string; map: Record<string, ModelSpeed> } | null = null;
let writing: Promise<unknown> = Promise.resolve();

export async function modelSpeeds(): Promise<Record<string, ModelSpeed>> {
  if (known?.home !== bitpullHome()) known = { home: bitpullHome(), map: await readFile(file(), "utf8").then((t) => JSON.parse(t) as Record<string, ModelSpeed>, () => ({})) };
  return known.map;
}

async function save() {
  const text = JSON.stringify(known?.map ?? {});
  writing = writing.then(async () => {
    await mkdir(bitpullHome(), { recursive: true });
    await writeFile(`${file()}.part`, text);
    await rename(`${file()}.part`, file());
  }).catch(() => undefined);
  await writing;
}

const KEEP = 5;
/** Short answers say little about the speed. */
const MIN_TOKENS = 12;

/** One answer: `test` is the measurement before lending, whose word is enough. */
export async function noteSpeed(model: string, tokens: number, tokensPerSecond: number | null | undefined, test = false, now = new Date()) {
  const map = await modelSpeeds();
  const m = (map[model] ??= { last: [], slow: false, usedAt: now.toISOString() });
  m.usedAt = now.toISOString();
  if (tokensPerSecond && tokensPerSecond > 0 && (tokens >= MIN_TOKENS || test)) {
    const first = !m.last.length;
    m.last = [...(test ? [] : m.last), Math.round(tokensPerSecond * 10) / 10].slice(-KEEP);
    if (test || first) m.measuredAt = now.toISOString();
    const three = m.last.slice(-3);
    if (test) m.slow = tokensPerSecond < MIN_LEND_SPEED;
    else if (three.length === 3 && three.every((s) => s < MIN_LEND_SPEED)) m.slow = true;
    else if (three.length === 3 && three.every((s) => s >= MIN_LEND_SPEED)) m.slow = false;
  }
  await save();
}

export async function forgetSpeed(model: string) {
  const map = await modelSpeeds();
  if (!map[model]) return;
  delete map[model];
  await save();
}

/** The usual speed: the middle of the last answers. */
export const usualSpeed = (s: ModelSpeed | undefined): number | null => (s?.last.length ? [...s.last].sort((a, b) => a - b)[Math.floor((s.last.length - 1) / 2)]! : null);

/** Slow models are measured again after a day: a computer that was busy, or a model updated since. */
const AGAIN_MS = 24 * 3600_000;
const TEST_TIMEOUT_MS = 180_000;
/** Tests that could not run (the engine did not answer): tried again later, and the model is lent meanwhile. */
const failed = new Map<string, number>();
const waiting = new Set<string>();
let testing: string | null = null;
export const speedTest = () => testing;

/** Asks the model for a short answer and notes how fast it writes. Null when the engine cannot say. */
export async function measureOllama(ollamaUrl: string, model: string, http: typeof fetch = fetch): Promise<number | null> {
  const started = Date.now();
  try {
    const res = await http(new URL("/api/chat", ollamaUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Count from one to thirty in words." }], stream: false, options: { num_predict: 64, temperature: 0 } }),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
    const d = (await res.json()) as { eval_count?: number; eval_duration?: number };
    if (!res.ok || !d.eval_count || !d.eval_duration) return null;
    const speed = d.eval_count / (d.eval_duration / 1e9);
    await noteSpeed(model, d.eval_count, speed, true);
    return speed;
  } catch {
    // Not even 64 words in three minutes: slower than any speed worth lending. Anything else says nothing about it.
    if (Date.now() - started < TEST_TIMEOUT_MS - 5_000) return null;
    await noteSpeed(model, 64, 0.3, true);
    return 0.3;
  }
}

async function runTests(ollamaUrl: string) {
  if (testing) return;
  for (const model of waiting) {
    testing = model;
    if ((await measureOllama(ollamaUrl, model).catch(() => null)) === null) failed.set(model, Date.now());
    waiting.delete(model);
  }
  testing = null;
}

const writes = (model: string) => modelTasks(model).some((t) => t === "chat" || t === "translate");

/**
 * Of the models this computer would lend, the ones fast enough. One never measured waits for its measurement, which
 * starts here, one model at a time. Models that write no text (pictures, voices, vectors) are not concerned.
 */
export async function fastEnough(models: string[], ollamaUrl: string, test = !process.env.VITEST): Promise<string[]> {
  const map = await modelSpeeds();
  const out: string[] = [];
  for (const m of models) {
    const s = map[m];
    const old = s?.slow && Date.now() - Date.parse(s.measuredAt ?? s.usedAt) > AGAIN_MS;
    if (!writes(m)) out.push(m);
    else if (s?.last.length && !s.slow) out.push(m);
    else if (Date.now() - (failed.get(m) ?? 0) < 3600_000) { if (!s?.slow) out.push(m); }
    else if (!test) { if (!s?.slow) out.push(m); }
    else if (!s?.last.length || old) waiting.add(m);
  }
  if (waiting.size) void runTests(ollamaUrl);
  return out;
}
