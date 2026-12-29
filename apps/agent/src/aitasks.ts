import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { catalogModel, supportsTask, type AiTask, GROUP_PREFIX, isStretchModel } from "@bitpull/core";
import { noteSpeed } from "./modelspeed.js";
import { bitpullHome, type AiLimits } from "./config.js";
import { lemonade, lemonadeError } from "./lemonade.js";

/** What a requester sends (encrypted) for each task; merged with the public job spec. */
/** A tool the model may call (the Projects agent, as Cursor's), and a call it made. */
export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
}
const asOpenAiTools = (tools: ToolDef[]) => tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
/** Calls as engines send them: arguments as an object (Ollama) or as JSON text (OpenAI-style). */
export function readToolCalls(list: unknown): ToolCall[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((c: { function?: { name?: string; arguments?: unknown } }) => {
    const name = c?.function?.name;
    if (!name) return [];
    let args = c.function!.arguments;
    if (typeof args === "string") {
      try {
        args = JSON.parse(args || "{}");
      } catch {
        args = {};
      }
    }
    return [{ name, arguments: (args && typeof args === "object" ? args : {}) as Record<string, unknown> }];
  });
}

export interface AiJob {
  /** Tools the model may call; an engine or model without tools answers in words instead. */
  tools?: ToolDef[];
  model: string;
  task?: AiTask;
  units?: number;
  maxTokens?: number;
  temperature?: number;
  /** Let reasoning models think before answering (slower, more tokens). Default: answer directly. */
  think?: boolean;
  /** chat, vision, ocr, translate (Ollama chat messages; images as base64 in `images`). */
  messages?: unknown[];
  /** embed */
  input?: string[];
  /** decide (CLM, 2026-12-12): the state and the typed questions */
  state?: unknown;
  questions?: Record<string, unknown>;
  /** rerank */
  query?: string;
  documents?: string[];
  /** image, music */
  prompt?: string;
  size?: string;
  steps?: number;
  seed?: number;
  /** music */
  lyrics?: string;
  /** upscale (PNG) / stt (WAV), base64 */
  image?: string;
  audio?: string;
  language?: string;
  /** tts */
  text?: string;
  voice?: string;
}

export interface TaskOutcome {
  ok: boolean;
  result?: unknown;
  usage: { seconds?: number; promptTokens?: number; completionTokens?: number; units?: number };
  error?: string;
}

/**
 * Duration of a PCM WAV file in seconds; null if it is not a WAV this computer accepts. The duration
 * (which is billed) comes from the audio data really sent and from a byte rate that matches the
 * format, so a header that lies (a huge byte rate, a tiny data size) cannot make a long recording
 * cost one second.
 */
export function wavSeconds(buf: Buffer): number | null {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let off = 12;
  let byteRate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") {
      if (size < 16 || off + 24 > buf.length) return null;
      const format = buf.readUInt16LE(off + 8);
      const channels = buf.readUInt16LE(off + 10);
      const sampleRate = buf.readUInt32LE(off + 12);
      const declared = buf.readUInt32LE(off + 16);
      const bits = buf.readUInt16LE(off + 22);
      // PCM, IEEE float or "extensible"; speech-sized rates and channels only.
      if (![1, 3, 0xfffe].includes(format) || channels < 1 || channels > 8 || sampleRate < 4000 || sampleRate > 192_000 || ![8, 16, 24, 32, 64].includes(bits)) return null;
      byteRate = (sampleRate * channels * bits) / 8;
      if (declared !== byteRate) return null;
    }
    // Everything after the data header is audio to transcribe, whatever size the header claims.
    if (id === "data") return byteRate ? (buf.length - off - 8) / byteRate : null;
    off += 8 + size + (size % 2);
  }
  return null;
}

/** Image size the engine supports: "WxH", each side 64–2048 in steps of 8, at most about 2.4 megapixels. */
export function imageSize(size: unknown): string | undefined {
  const m = typeof size === "string" ? /^(\d{2,4})x(\d{2,4})$/.exec(size) : null;
  if (!m) return undefined;
  let w = Math.min(2048, Math.max(64, Number(m[1])));
  let h = Math.min(2048, Math.max(64, Number(m[2])));
  const scale = Math.min(1, Math.sqrt((1536 * 1536) / (w * h)));
  w = Math.max(64, Math.floor((w * scale) / 8) * 8);
  h = Math.max(64, Math.floor((h * scale) / 8) * 8);
  return `${w}x${h}`;
}

/** Diffusion steps: a whole number from 1 to 50 (more only costs the lender time); undefined for the engine's default. */
export function imageSteps(steps: unknown): number | undefined {
  const n = Number(steps);
  if (steps === undefined || steps === null || !Number.isFinite(n) || n <= 0) return undefined;
  return Math.min(50, Math.max(1, Math.round(n)));
}

async function ollama(url: string, path: string, body: unknown, signal: AbortSignal) {
  const res = await fetch(new URL(path, url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok || data.error) throw new Error(`ollama: ${data.error ?? res.status}`);
  return data;
}

async function lemon(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
  if (!(await lemonade.start())) throw new Error("this computer's image/speech engine is not running");
  const res = await lemonade.post(path, body, signal);
  if (!res.ok) throw new Error(`lemonade: ${await lemonadeError(res)}`);
  return res;
}

/**
 * How much Ollama must keep in mind for this conversation. Its own default is about 4,000 tokens on graphics cards with
 * less than 24 GB, and what is beyond is cut without a word (found 2026-12-29: the chat's instructions alone were more).
 * Said only when more is needed, so that short questions load the model as before; never more than the memory allows.
 */
export function contextFor(messages: { content?: unknown }[], maxTokens: number, tools: unknown = undefined, memory = totalmem()): number | undefined {
  const chars = messages.reduce((n, m) => n + String(m.content ?? "").length, 0) + (tools ? JSON.stringify(tools).length : 0);
  const need = Math.ceil(chars / 3) + maxTokens;
  if (need <= 4096) return undefined;
  const most = memory < 12e9 ? 8192 : memory < 24e9 ? 16_384 : 32_768;
  return Math.min(most, [8192, 16_384, 32_768].find((n) => n >= need) ?? most);
}
const withContext = (spec: AiJob) => {
  const n = contextFor((spec.messages ?? []) as { content?: unknown }[], spec.maxTokens ?? 1024, spec.tools);
  return n ? { num_ctx: n } : {};
};

/** Runs one AI job on this computer's runtimes (Ollama or Lemonade). */
/** Set while the app runs: answers jobs for a group of the owner's computers. */
export const groupEngine: { stream?: (spec: AiJob, signal: AbortSignal, onText: (text: string) => void) => Promise<{ content: string; promptTokens: number; completionTokens: number; tokensPerSecond: number | null }>; chat?: (spec: AiJob, signal: AbortSignal) => Promise<{ content: string; promptTokens: number; completionTokens: number; tokensPerSecond?: number; toolCalls?: ToolCall[] }> } = {};

export async function runAiTask(spec: AiJob, timeoutSec: number, ollamaUrl: string, signal: AbortSignal): Promise<TaskOutcome> {
  const started = Date.now();
  const seconds = () => (Date.now() - started) / 1000;
  const task: AiTask = spec.task ?? "chat";
  const sig = AbortSignal.any([signal, AbortSignal.timeout(timeoutSec * 1000)]);
  if (spec.model.startsWith(GROUP_PREFIX) || isStretchModel(spec.model)) {
    if (!groupEngine.chat) return { ok: false, usage: {}, error: "group_not_ready: stopped" };
    try {
      const r = await groupEngine.chat(spec, sig);
      return { ok: true, result: { content: r.content, ...(r.toolCalls?.length ? { toolCalls: r.toolCalls } : {}), usage: { promptTokens: r.promptTokens, completionTokens: r.completionTokens, tokensPerSecond: r.tokensPerSecond } }, usage: { seconds: seconds(), promptTokens: r.promptTokens, completionTokens: r.completionTokens } };
    } catch (err) {
      return { ok: false, usage: { seconds: seconds() }, error: (err as Error).message };
    }
  }
  if (!supportsTask(spec.model, task)) return { ok: false, usage: {}, error: `model_task_mismatch: ${spec.model} cannot do ${task}` };
  const runtime = catalogModel(spec.model)?.runtime ?? "ollama";
  // CLM decisions (2026-12-12): llama.cpp's encoder and the decision head, on this computer.
  if (runtime === "clm") {
    try {
      const { answerHere } = await import("./clm.js");
      const r = await answerHere(spec.state ?? "", (spec.questions ?? {}) as never);
      return { ok: true, result: { answers: r.answers, usage: { promptTokens: r.tokens, completionTokens: 0 } }, usage: { seconds: seconds(), promptTokens: r.tokens } };
    } catch (err) {
      return { ok: false, usage: { seconds: seconds() }, error: (err as Error).message.slice(0, 300) };
    }
  }
  try {
    if (runtime === "ollama") {
      if (task === "embed") {
        const d = await ollama(ollamaUrl, "/api/embed", { model: spec.model, input: (spec.input ?? []).slice(0, 256) }, sig);
        return { ok: true, result: { embeddings: d.embeddings }, usage: { seconds: seconds(), promptTokens: d.prompt_eval_count ?? 0 } };
      }
      const body = {
        model: spec.model,
        messages: spec.messages ?? [],
        stream: false,
        // Reasoning models (Qwen 3.5, gpt-oss…) can spend every token "thinking" and return an empty
        // answer: answer directly unless the requester asks for reasoning.
        think: spec.think ?? false,
        options: { num_predict: spec.maxTokens ?? 1024, ...withContext(spec), ...(spec.temperature !== undefined ? { temperature: spec.temperature } : {}) },
        ...(spec.tools?.length ? { tools: asOpenAiTools(spec.tools) } : {}),
      };
      let d: Record<string, any>;
      let tools = !!spec.tools?.length;
      for (let tries = 0; ; tries++) {
        try {
          d = await ollama(ollamaUrl, "/api/chat", body, sig);
          break;
        } catch (err) {
          const m = (err as Error).message;
          // A model without tools ("does not support tools"): it answers in words, and the agent reads them.
          if (tools && /tool/i.test(m) && tries < 2) {
            delete (body as { tools?: unknown }).tools;
            tools = false;
            continue;
          }
          // Models without a reasoning mode (or older Ollama) may reject the "think" option.
          if (/think/i.test(m) && "think" in body && tries < 2) {
            delete (body as { think?: unknown }).think;
            continue;
          }
          throw err;
        }
      }
      const usage = { seconds: seconds(), promptTokens: d.prompt_eval_count ?? 0, completionTokens: d.eval_count ?? 0 };
      await noteSpeed(spec.model, usage.completionTokens, d.eval_duration ? d.eval_count / (d.eval_duration / 1e9) : null).catch(() => undefined);
      const content = d.message?.content ?? "";
      const reasoning = d.message?.thinking ?? "";
      return {
        ok: true,
        result: {
          // Out of tokens while reasoning: give the reasoning rather than nothing, and say so.
          content: content || (reasoning ? `[The model used all ${usage.completionTokens} tokens reasoning before answering; raise maxTokens. Its reasoning so far:]\n${reasoning}` : ""),
          ...(reasoning && spec.think ? { reasoning } : {}),
          truncated: d.done_reason === "length",
          ...(readToolCalls(d.message?.tool_calls).length ? { toolCalls: readToolCalls(d.message?.tool_calls) } : {}),
          usage: { promptTokens: usage.promptTokens, completionTokens: usage.completionTokens },
        },
        usage,
      };
    }

    // Lemonade tasks
    const declared = spec.units ?? 0;
    if (task === "image") {
      const n = Math.max(1, Math.min(declared || 1, 4));
      const size = imageSize(spec.size);
      const steps = imageSteps(spec.steps);
      const r = (await (await lemon("/v1/images/generations", { model: spec.model, prompt: spec.prompt ?? "", n, ...(size ? { size } : {}), ...(steps ? { steps } : {}), ...(spec.seed !== undefined ? { seed: spec.seed } : {}) }, sig)).json()) as { data?: { b64_json?: string }[] };
      const images = (r.data ?? []).map((x) => x.b64_json).filter(Boolean) as string[];
      if (!images.length) throw new Error("no image produced");
      return { ok: true, result: { images, format: "png" }, usage: { seconds: seconds(), units: images.length } };
    }
    if (task === "upscale") {
      const r = (await (await lemon("/v1/images/upscale", { model: spec.model, image: spec.image ?? "" }, sig)).json()) as { data?: { b64_json?: string }[] };
      const image = r.data?.[0]?.b64_json;
      if (!image) throw new Error("no image produced");
      return { ok: true, result: { images: [image], format: "png" }, usage: { seconds: seconds(), units: 1 } };
    }
    if (task === "stt") {
      const audio = Buffer.from(spec.audio ?? "", "base64");
      const secs = wavSeconds(audio);
      if (secs === null) throw new Error("audio must be a WAV file");
      if (!(await lemonade.start())) throw new Error("this computer's speech engine is not running");
      const form = new FormData();
      form.append("file", new Blob([audio], { type: "audio/wav" }), "audio.wav");
      form.append("model", spec.model);
      if (spec.language) form.append("language", spec.language);
      const res = await fetch(`${lemonade.url}/v1/audio/transcriptions`, { method: "POST", headers: lemonade.auth(), body: form, signal: sig });
      if (!res.ok) throw new Error(`lemonade: ${await lemonadeError(res)}`);
      const r = (await res.json()) as { text?: string };
      return { ok: true, result: { text: r.text ?? "" }, usage: { seconds: seconds(), units: Math.ceil(secs) } };
    }
    if (task === "tts") {
      const text = (spec.text ?? "").slice(0, 20_000);
      const res = await lemon("/v1/audio/speech", { model: spec.model, input: text, response_format: "mp3", ...(spec.voice ? { voice: spec.voice } : {}) }, sig);
      return { ok: true, result: { audio: Buffer.from(await res.arrayBuffer()).toString("base64"), format: "mp3" }, usage: { seconds: seconds(), units: text.length } };
    }
    if (task === "music") {
      const duration = Math.max(5, Math.min(declared || 30, 600));
      const res = await lemon("/v1/audio/generations", { model: spec.model, prompt: spec.prompt ?? "", ...(spec.lyrics ? { lyrics: spec.lyrics } : {}), duration, ...(spec.seed !== undefined ? { seed: spec.seed } : {}) }, sig);
      return { ok: true, result: { audio: Buffer.from(await res.arrayBuffer()).toString("base64"), format: "wav" }, usage: { seconds: seconds(), units: duration } };
    }
    if (task === "rerank") {
      const r = (await (await lemon("/v1/rerank", { model: spec.model, query: spec.query ?? "", documents: (spec.documents ?? []).slice(0, 500) }, sig)).json()) as Record<string, unknown>;
      const chars = (spec.query ?? "").length + (spec.documents ?? []).reduce((n, d) => n + d.length, 0);
      return { ok: true, result: { results: r.results ?? r.data ?? r }, usage: { seconds: seconds(), promptTokens: Math.ceil(chars / 4) } };
    }
    if (task === "embed") {
      const r = (await (await lemon("/v1/embeddings", { model: spec.model, input: spec.input ?? [] }, sig)).json()) as { data?: { embedding: number[] }[]; usage?: { prompt_tokens?: number } };
      return { ok: true, result: { embeddings: (r.data ?? []).map((x) => x.embedding) }, usage: { seconds: seconds(), promptTokens: r.usage?.prompt_tokens ?? 0 } };
    }
    return { ok: false, usage: {}, error: `unsupported_task: ${task}` };
  } catch (err) {
    return { ok: false, usage: { seconds: seconds() }, error: signal.aborted ? "stopped_by_owner" : (err as Error).message };
  }
}

// ---- lender limits: how much AI work this computer does for others, per day, week and month ----

interface UsageEntry {
  t: number;
  tokens: number;
}

const usageFile = () => join(bitpullHome(), "ai-usage.json");
const MONTH_MS = 31 * 24 * 3600_000;

async function readUsage(): Promise<UsageEntry[]> {
  if (!existsSync(usageFile())) return [];
  try {
    return JSON.parse(await readFile(usageFile(), "utf8")) as UsageEntry[];
  } catch {
    return [];
  }
}

export async function recordAiUsage(tokens: number, now = Date.now()) {
  const entries = (await readUsage()).filter((e) => now - e.t < MONTH_MS);
  entries.push({ t: now, tokens });
  await writeFile(usageFile(), JSON.stringify(entries));
}

export async function aiUsageTotals(now = Date.now()) {
  const entries = await readUsage();
  const sum = (ms: number) => {
    const xs = entries.filter((e) => now - e.t < ms);
    return { requests: xs.length, tokens: xs.reduce((n, e) => n + e.tokens, 0) };
  };
  return { day: sum(24 * 3600_000), week: sum(7 * 24 * 3600_000), month: sum(30 * 24 * 3600_000) };
}

/** The first limit reached, e.g. "day_requests", or null when the computer can take more AI jobs. */
export async function aiLimitReached(limits: AiLimits | undefined, now = Date.now()): Promise<string | null> {
  if (!limits) return null;
  const totals = await aiUsageTotals(now);
  for (const period of ["day", "week", "month"] as const) {
    const l = limits[period];
    if (l?.requests != null && totals[period].requests >= l.requests) return `${period}_requests`;
    if (l?.tokens != null && totals[period].tokens >= l.tokens) return `${period}_tokens`;
  }
  return null;
}

/**
 * The same, word by word where the engine can: Ollama's models and a group's, for plain conversations. Anything else
 * (tools, other tasks) arrives whole, through the same `onText`.
 */
export async function streamAiTask(spec: AiJob, timeoutSec: number, ollamaUrl: string, signal: AbortSignal, onText: (text: string) => void): Promise<TaskOutcome> {
  const whole = async () => {
    const r = await runAiTask(spec, timeoutSec, ollamaUrl, signal);
    const text = (r.result as { content?: string } | undefined)?.content;
    if (r.ok && text) onText(text);
    return r;
  };
  const group = spec.model.startsWith(GROUP_PREFIX) || isStretchModel(spec.model);
  const live = (spec.task ?? "chat") === "chat" && !spec.tools?.length && !spec.think && (group ? !!groupEngine.stream : (catalogModel(spec.model)?.runtime ?? "ollama") === "ollama");
  if (!live) return whole();
  const started = Date.now();
  const sig = AbortSignal.any([signal, AbortSignal.timeout(timeoutSec * 1000)]);
  const done = (content: string, promptTokens: number, completionTokens: number, tokensPerSecond?: number | null): TaskOutcome => ({
    ok: true,
    result: { content, usage: { promptTokens, completionTokens, ...(tokensPerSecond ? { tokensPerSecond } : {}) } },
    usage: { seconds: (Date.now() - started) / 1000, promptTokens, completionTokens },
  });
  let content = "";
  const say = (text: string) => {
    content += text;
    onText(text);
  };
  try {
    if (group) {
      const r = await groupEngine.stream!(spec, sig, say);
      return done(r.content, r.promptTokens, r.completionTokens, r.tokensPerSecond);
    }
    const body = { model: spec.model, messages: spec.messages ?? [], stream: true, think: false, options: { num_predict: spec.maxTokens ?? 1024, ...withContext(spec), ...(spec.temperature !== undefined ? { temperature: spec.temperature } : {}) } };
    const res = await fetch(new URL("/api/chat", ollamaUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: sig });
    // Models without a reasoning mode may refuse "think": the whole answer knows how to ask them.
    if (!res.ok || !res.body) return whole();
    let buf = "";
    const decoder = new TextDecoder();
    let last: Record<string, any> = {};
    const take = (line: string) => {
      if (!line.trim()) return;
      const d = JSON.parse(line) as Record<string, any>;
      if (d.error) throw new Error(`ollama: ${d.error}`);
      if (d.message?.content) say(d.message.content);
      if (d.done) last = d;
    };
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += decoder.decode(chunk, { stream: true });
      for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
        take(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    }
    // The last line may come without its line break.
    take(buf + decoder.decode());
    await noteSpeed(spec.model, last.eval_count ?? 0, last.eval_duration ? last.eval_count / (last.eval_duration / 1e9) : null).catch(() => undefined);
    return done(content, last.prompt_eval_count ?? 0, last.eval_count ?? 0, last.eval_duration ? Math.round((last.eval_count / (last.eval_duration / 1e9)) * 10) / 10 : null);
  } catch (err) {
    return { ok: false, usage: { seconds: (Date.now() - started) / 1000 }, error: (err as Error).message.slice(0, 300) };
  }
}
