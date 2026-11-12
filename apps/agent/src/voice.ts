import { supportsTask } from "@bitpull/core";
import { z } from "zod";
import { runAiTask, wavSeconds } from "./aitasks.js";
import { lemonade, lemonadeExe } from "./lemonade.js";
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
  if (!model || !b.network) throw new ToolError("voice_no_model");
  const r = (await useOpenModel(ctx, { task: "stt", model, placement: "auto", fileBytes: [bytes], language: b.language, waitMinutes: 3 })) as { text?: string; content?: string; cost?: number };
  return { text: String(r.text ?? r.content ?? "").trim(), where: "network" as const, cost: r.cost ?? 0 };
}
