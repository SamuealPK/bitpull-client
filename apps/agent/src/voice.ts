import { supportsTask } from "@bitpull/core";
import { z } from "zod";
import { runAiTask, wavSeconds } from "./aitasks.js";
import { totalmem } from "node:os";
import { lemonade, lemonadeAsset, lemonadeExe } from "./lemonade.js";
import { freeDiskBytes } from "./sandbox.js";
import { installLemonadeTask, pullLemonadeModel, type Task } from "./setup.js";
import { openModelsFor, ToolError, useOpenModel, type AgentContext } from "./tools.js";

/**
 * Speech to text for the chat's microphone and its voice conversation. In order:
 *   1. a Whisper model installed on this computer: free, and the voice never leaves the computer;
 *   2. a speech model on the network, paid in credits like any other job.
 * The page uses the system's own recognizer between the two, where the browser has one (not in the app).
 */
export interface VoiceRoute {
  local: string | null;
  network: string | null;
}

/** Whisper first, the largest one installed. */
const PREFER = ["Whisper-Large-v3-Turbo", "Whisper-Base"];
const rank = (m: string) => {
  const i = PREFER.indexOf(m);
  return i < 0 ? PREFER.length : i;
};

let cached: { at: number; route: VoiceRoute } | null = null;

export async function voiceRoute(ctx: AgentContext, fresh = false): Promise<VoiceRoute> {
  if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.route;
  let local: string | null = null;
  if (await lemonadeExe().catch(() => null)) {
    // The engine starts only when a speech model may be there: it costs nothing when it is not installed.
    const models = (await lemonade.start().catch(() => false)) ? await lemonade.models().catch(() => [] as string[]) : [];
    local = models.filter((m) => supportsTask(m, "stt")).sort((a, b) => rank(a) - rank(b))[0] ?? null;
  }
  const network = local ? null : ((await openModelsFor(ctx, "stt").catch(() => []))[0]?.model ?? null);
  const route = { local, network };
  cached = { at: Date.now(), route };
  return route;
}

/** About four minutes of 16 kHz mono WAV, in base64. */
const MAX_AUDIO_B64 = 11_000_000;

const Input = z.object({
  audio: z.string().min(60).max(MAX_AUDIO_B64),
  language: z.string().regex(/^[a-z]{2}$/).optional(),
  /** false: only this computer may hear it (no credits, no network). */
  network: z.boolean().default(true),
});

export async function transcribe(ctx: AgentContext, body: unknown, signal?: AbortSignal) {
  const b = Input.parse(body);
  const bytes = Buffer.from(b.audio, "base64");
  const secs = wavSeconds(bytes);
  if (secs === null) throw new ToolError("voice_bad_audio");
  // A tap on the microphone with nothing said: nothing to pay for.
  if (secs < 0.3) return { text: "", where: "none" as const, cost: 0 };
  const route = await voiceRoute(ctx);
  if (route.local) {
    const out = await runAiTask({ model: route.local, task: "stt", audio: b.audio, language: b.language }, 180, ctx.config.ollamaUrl, signal ?? AbortSignal.timeout(180_000));
    if (out.ok) return { text: String((out.result as { text?: string })?.text ?? "").trim(), where: "local" as const, cost: 0 };
    // The engine stopped meanwhile: try the network, as if there were no local model.
    cached = null;
    if (!b.network) throw new ToolError(out.error ?? "voice_local_failed");
  }
  const model = route.network ?? (b.network ? ((await openModelsFor(ctx, "stt").catch(() => []))[0]?.model ?? null) : null);
  // Being prepared on this computer right now (see setUpVoice): said so, instead of "install Whisper".
  if ((!model || !b.network) && voiceSetup.state === "preparing") throw new ToolError("voice_preparing");
  if (!model || !b.network) throw new ToolError("voice_no_model");
  const r = (await useOpenModel(ctx, { task: "stt", model, placement: "auto", fileBytes: [bytes], language: b.language, waitMinutes: 3 })) as { text?: string; content?: string; cost?: number };
  return { text: String(r.text ?? r.content ?? "").trim(), where: "network" as const, cost: r.cost ?? 0 };
}

// ---- voice ready by itself (owner's request, 2026-11-28) ------------------------------------------------

/** What the app is doing about this computer's own speech-to-text. */
export const voiceSetup: { state: "idle" | "preparing" | "ready" | "unsupported" | "failed"; model?: string; detail?: string } = { state: "idle" };

/** Room the engine and the model need, with margin. */
const MIN_FREE_FOR_VOICE = 6e9;

/**
 * The Whisper that suits this computer: the large, more accurate one where memory allows it, the small one
 * otherwise. null where the speech engine does not run (an Intel Mac): the network's models are used there.
 */
export function voiceModelFor(os: string, cpu: string, ramBytes: number): string | null {
  if (!lemonadeAsset(os as NodeJS.Platform, cpu)) return null;
  // 8 GB is enough for the large one (catalogue: minRamGb 8), which understands Italian and the other languages far
  // better than Base: on 8 GB Macs Base got many words wrong (owner's test, 2026-12-18).
  return ramBytes >= 7.5 * 1024 ** 3 ? "Whisper-Large-v3-Turbo" : "Whisper-Base";
}

const waitTask = async (t: Task) => {
  while (t.state === "running") await new Promise((r) => setTimeout(r, 1000));
  if (t.state === "failed") throw new Error(t.detail ?? "failed");
};

/**
 * Installs the speech engine and the right Whisper model by itself, in the background, the first times the
 * app runs without one: the microphone then works with nothing to do, and the voice stays on the computer.
 * Skipped when the person turned it off, the disk is short, or it failed three times already.
 */
export async function setUpVoice(ctx: AgentContext, o: { os?: string; cpu?: string; ram?: number } = {}) {
  const cfg = ctx.config;
  if (cfg.voiceAuto === false || voiceSetup.state === "preparing") return voiceSetup;
  const model = voiceModelFor(o.os ?? process.platform, o.cpu ?? process.arch, o.ram ?? totalmem());
  if (!model) return Object.assign(voiceSetup, { state: "unsupported" as const });
  // Ready when the right model (or a better one) is here; a smaller one already installed is replaced by the better.
  const here = (await voiceRoute(ctx, true)).local;
  if (here && rank(here) <= rank(model)) return Object.assign(voiceSetup, { state: "ready" as const, model });
  const tries = cfg.voiceSetupTries ?? 0;
  if (tries >= 3) return Object.assign(voiceSetup, { state: "failed" as const, detail: "gave up after three tries" });
  const free = await freeDiskBytes(ctx.home);
  if (free !== null && free < MIN_FREE_FOR_VOICE) return Object.assign(voiceSetup, { state: "failed" as const, detail: "not enough free disk" });
  Object.assign(voiceSetup, { state: "preparing" as const, model, detail: undefined });
  cfg.voiceSetupTries = tries + 1;
  await ctx.save().catch(() => undefined);
  try {
    if (!(await lemonadeExe())) await waitTask(installLemonadeTask());
    await waitTask(pullLemonadeModel(model));
    cached = null;
    Object.assign(voiceSetup, { state: "ready" as const });
    cfg.voiceSetupTries = 0;
    await ctx.save().catch(() => undefined);
  } catch (err) {
    Object.assign(voiceSetup, { state: "failed" as const, detail: (err as Error).message.slice(0, 200) });
  }
  return voiceSetup;
}

// ---- natural voices for the spoken conversation (owner's request, 2026-11-29) ------------------------------
// The system's voices sound dated next to today's assistants. Kokoro (Apache-2.0, 82M parameters, ~350 MB)
// reads the answers on this computer, free, in English, Spanish, French, Italian, Portuguese, Hindi and Chinese;
// the other languages keep the system's voices.

export const NATURAL_MODEL = "kokoro-v1";

/** Kokoro's voices for each language: id, and whether it is a woman's or a man's. */
export const NATURAL_VOICES: Record<string, { id: string; name: string; kind: "f" | "m" }[]> = {
  en: [{ id: "af_heart", name: "Heart", kind: "f" }, { id: "af_bella", name: "Bella", kind: "f" }, { id: "am_michael", name: "Michael", kind: "m" }, { id: "bf_emma", name: "Emma (UK)", kind: "f" }, { id: "bm_george", name: "George (UK)", kind: "m" }],
  it: [{ id: "if_sara", name: "Sara", kind: "f" }, { id: "im_nicola", name: "Nicola", kind: "m" }],
  es: [{ id: "ef_dora", name: "Dora", kind: "f" }, { id: "em_alex", name: "Alex", kind: "m" }],
  fr: [{ id: "ff_siwis", name: "Siwis", kind: "f" }],
  pt: [{ id: "pf_dora", name: "Dora", kind: "f" }, { id: "pm_alex", name: "Alex", kind: "m" }],
  hi: [{ id: "hf_alpha", name: "Alpha", kind: "f" }, { id: "hm_omega", name: "Omega", kind: "m" }],
  zh: [{ id: "zf_xiaobei", name: "Xiaobei", kind: "f" }, { id: "zm_yunxi", name: "Yunxi", kind: "m" }],
};

const naturalTasks: { install: Task | null } = { install: null };

/** Whether the natural voices are here, can be installed, or are being installed. */
export async function naturalVoices(language: string) {
  const voices = NATURAL_VOICES[language.slice(0, 2)] ?? [];
  const supported = !!lemonadeAsset(process.platform, process.arch);
  let installed = false;
  if (supported && (await lemonadeExe().catch(() => null)) && (await lemonade.start().catch(() => false))) {
    installed = (await lemonade.models().catch(() => [] as string[])).includes(NATURAL_MODEL);
  }
  const t = naturalTasks.install;
  return { voices, supported, installed, installing: t?.state === "running" ? { progress: t.progress ?? 0 } : null, failed: t?.state === "failed" ? t.detail ?? "failed" : null };
}

/** Installs the engine if needed, then Kokoro: in the background, the page asks how it goes. */
export function installNaturalVoices() {
  if (naturalTasks.install?.state === "running") return { started: false };
  const task: Task = { id: "natural-voices", label: "Installing natural voices", state: "running", progress: 0 };
  naturalTasks.install = task;
  void (async () => {
    try {
      if (!(await lemonadeExe())) await waitTask(installLemonadeTask());
      const pull = pullLemonadeModel(NATURAL_MODEL);
      while (pull.state === "running") { task.progress = pull.progress; await new Promise((r) => setTimeout(r, 800)); }
      if (pull.state === "failed") throw new Error(pull.detail ?? "failed");
      Object.assign(task, { state: "done", progress: 100 });
    } catch (err) {
      Object.assign(task, { state: "failed", detail: (err as Error).message.slice(0, 200) });
    }
  })();
  return { started: true };
}

const SpeakInput = z.object({ text: z.string().min(1).max(2000), voice: z.string().regex(/^[a-z]{2}_[a-z]+$/) });

/** One piece of an answer, read by Kokoro on this computer: MP3 in base64. */
export async function speakNatural(ctx: AgentContext, body: unknown, signal?: AbortSignal) {
  const b = SpeakInput.parse(body);
  const out = await runAiTask({ model: NATURAL_MODEL, task: "tts", text: b.text, voice: b.voice }, 60, ctx.config.ollamaUrl, signal ?? AbortSignal.timeout(60_000));
  if (!out.ok) throw new ToolError(out.error ?? "voice_natural_failed");
  return out.result as { audio: string; format: string };
}
