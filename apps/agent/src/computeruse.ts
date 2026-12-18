import { catalogModel, COMPANY_PREFIX, supportsTask } from "@bitpull/core";
import { totalmem } from "node:os";
import { z } from "zod";
import { streamAiTask } from "./aitasks.js";
import { companyModels } from "./company.js";
import { askOpenModel, ToolError, type AgentContext } from "./tools.js";
import { ollamaModels } from "./worker.js";

/**
 * BitPull using the computer (owner's decisions, 2026-12-17): the screen goes only where it may. A model that sees images
 * on this computer first (free, the screen never leaves it), then one of the company's computers, then a paid model with
 * the cost said. Never the community's computers nor rented GPUs: a screen holds whatever is open on it.
 * The person chooses in the panel, or leaves "Automatic".
 */
export type ScreenPlace = "here" | "company" | "paid";
export interface ScreenModel {
  id: string;
  name: string;
  place: ScreenPlace;
}

/** Models that see the screen well enough to act on it, best first, with the memory they need. */
const SEE = (m: string) => supportsTask(m, "vision");
/** This computer's memory (tests set it: a build machine has less than the Macs this runs on). */
export const machine = { memory: () => totalmem() };
const roomFor = (m: string) => (catalogModel(m)?.minRamGb ?? 8) * 1024 ** 3 <= machine.memory();
/** Paid models that answer quickly and cheaply, which a screen needs many times a minute. */
const FAST_PAID = /flash|haiku|mini|nano|lite/i;

export async function screenModels(ctx: AgentContext): Promise<ScreenModel[]> {
  const [here, company, paid] = await Promise.all([
    ollamaModels(ctx.config.ollamaUrl).catch(() => [] as string[]),
    companyModels(ctx, true),
    ctx.client.aiModels().then((r) => r.models, () => []),
  ]);
  const name = (id: string) => catalogModel(id)?.name ?? id;
  const size = (id: string) => catalogModel(id)?.sizeGb ?? 0;
  return [
    ...here.filter((m) => SEE(m) && roomFor(m)).sort((a, b) => size(b) - size(a)).map((m) => ({ id: m, name: name(m), place: "here" as const })),
    ...company.models.filter((m) => m.ready && SEE(m.id.slice(COMPANY_PREFIX.length))).map((m) => ({ id: m.id, name: `${m.name} · ${company.company ?? ""}`, place: "company" as const })),
    ...paid.filter((m) => m.modality === "chat").sort((a, b) => Number(FAST_PAID.test(b.name ?? b.id)) - Number(FAST_PAID.test(a.name ?? a.id))).map((m) => ({ id: m.id, name: m.name ?? m.id, place: "paid" as const })),
  ];
}

/** The model for the screen now: the one chosen, if it is still there; otherwise the first in order. */
export async function screenModel(ctx: AgentContext): Promise<ScreenModel> {
  const list = await screenModels(ctx);
  const chosen = ctx.config.computerUse?.model;
  const m = (chosen && chosen !== "auto" ? list.find((x) => x.id === chosen) : undefined) ?? list[0];
  if (!m) throw new ToolError("computer_no_model");
  return m;
}

const Part = z.union([z.object({ type: z.literal("text"), text: z.string() }), z.object({ type: z.literal("image_url"), image_url: z.object({ url: z.string().max(12_000_000) }) })]);
export const ScreenChat = z.object({
  model: z.string().max(200).optional(),
  messages: z.array(z.object({ role: z.enum(["system", "user", "assistant"]), content: z.union([z.string(), z.array(Part).max(16)]).nullable() })).min(1).max(200),
  max_tokens: z.number().int().min(1).max(16_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});

/** OpenAI's parts into BitPull's messages: the text, and the pictures as base64 (only data URLs: nothing is fetched). */
export function readParts(body: z.infer<typeof ScreenChat>) {
  return body.messages.map((m) => {
    const parts = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : (m.content ?? []);
    const images = parts.flatMap((p) => (p.type === "image_url" ? [/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/.exec(p.image_url.url)?.[2] ?? ""] : [])).filter(Boolean);
    if (parts.some((p) => p.type === "image_url") && images.length !== parts.filter((p) => p.type === "image_url").length) throw new ToolError("computer_image_not_inline");
    return { role: m.role, content: parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n"), ...(images.length ? { images } : {}) };
  });
}

/** One look at the screen and what to do: answered where the rules allow, never anywhere else. */
/** `onText`: the answer word by word where the model can (on this computer, the company's), whole otherwise. */
export async function screenChat(ctx: AgentContext, raw: unknown, signal?: AbortSignal, onText: (text: string) => void = () => undefined) {
  const body = ScreenChat.parse(raw);
  const messages = readParts(body);
  const m = await screenModel(ctx);
  const maxTokens = body.max_tokens ?? 1024;
  if (m.place === "here") {
    // Straight to this computer's engine: no job, no server, the screen stays here.
    const out = await streamAiTask({ model: m.id, task: "chat", messages, maxTokens, temperature: body.temperature }, 180, ctx.config.ollamaUrl, signal ?? AbortSignal.timeout(180_000), onText);
    if (!out.ok) throw new ToolError(out.error ?? "computer_model_failed");
    const r = out.result as { content: string; usage?: { promptTokens?: number; completionTokens?: number } };
    return { model: m, content: r.content, cost: 0, usage: r.usage ?? {} };
  }
  if (m.place === "company") {
    const r = await askOpenModel(ctx, { model: m.id, messages: messages as never, maxTokens, temperature: body.temperature, signal, onText });
    return { model: m, content: r.content, cost: 0, usage: r.usage ?? {} };
  }
  const system = messages.filter((x) => x.role === "system").map((x) => x.content).join("\n\n");
  const r = await ctx.client.aiChat({ model: m.id, ...(system ? { system } : {}), messages: messages.filter((x) => x.role !== "system") as { role: "user" | "assistant"; content: string; images?: string[] }[], maxTokens });
  onText(r.content);
  return { model: m, content: r.content, cost: r.cost, usage: { promptTokens: r.usage.inputTokens, completionTokens: r.usage.outputTokens } };
}
