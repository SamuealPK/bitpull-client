import { z } from "zod";
import { askOpenModel, chatModels, type AgentContext } from "./tools.js";

/**
 * The same local models through the APIs tools already speak: Claude Messages, OpenAI Responses and
 * Ollama, beside OpenAI Chat. Text only, and with the same local key as the rest of this server.
 */

type Message = { role: "system" | "user" | "assistant"; content: string };

/** Text of a message, whether it is a string or a list of blocks. */
const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((b: { text?: unknown }) => (typeof b?.text === "string" ? b.text : "")).filter(Boolean).join("\n")
      : "";

const Content = z.union([z.string(), z.array(z.record(z.string(), z.unknown()))]);
const Claude = z.object({
  model: z.string().max(200),
  system: Content.optional(),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: Content })).min(1),
  max_tokens: z.number().int().min(1).max(32_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  stream: z.boolean().optional(),
});
const Responses = z.object({
  model: z.string().max(200),
  input: z.union([z.string(), z.array(z.object({ role: z.enum(["system", "developer", "user", "assistant"]), content: Content }))]),
  instructions: z.string().optional(),
  max_output_tokens: z.number().int().min(1).max(32_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
});
const Ollama = z.object({
  model: z.string().max(200),
  messages: z.array(z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string() })).min(1),
  options: z.object({ temperature: z.number().min(0).max(2).optional(), num_predict: z.number().int().min(1).max(32_000).optional() }).optional(),
});

const chosen = (model: string) => (model === "auto" ? undefined : model);

export function claudeMessages(body: z.infer<typeof Claude>): Message[] {
  const system = textOf(body.system);
  return [...(system ? [{ role: "system" as const, content: system }] : []), ...body.messages.map((m) => ({ role: m.role, content: textOf(m.content) }))];
}

export function responsesMessages(body: z.infer<typeof Responses>): Message[] {
  const items = typeof body.input === "string" ? [{ role: "user" as const, content: body.input }] : body.input;
  return [
    ...(body.instructions ? [{ role: "system" as const, content: body.instructions }] : []),
    ...items.map((m) => ({ role: m.role === "developer" ? ("system" as const) : m.role, content: textOf(m.content) })),
  ];
}

/** The events of a streamed Claude answer, for tools that always ask for one; the text comes in one piece. */
export function claudeEvents(message: { id: string; model: string; text: string; input: number; output: number }): string {
  const event = (type: string, data: Record<string, unknown>) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  return [
    event("message_start", { message: { id: message.id, type: "message", role: "assistant", model: message.model, content: [], stop_reason: null, usage: { input_tokens: message.input, output_tokens: 0 } } }),
    event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
    event("content_block_delta", { index: 0, delta: { type: "text_delta", text: message.text } }),
    event("content_block_stop", { index: 0 }),
    event("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: message.output } }),
    event("message_stop", {}),
  ].join("");
}

export type LocalAnswer = { json: unknown } | { text: string; type: string };

/** Answers a request of these APIs; null when the path is not one of them. */
export async function localApi(ctx: AgentContext, method: string, path: string, read: () => Promise<unknown>): Promise<LocalAnswer | null> {
  if (method === "POST" && path === "/v1/messages") {
    const body = Claude.parse(await read());
    const r = await askOpenModel(ctx, { messages: claudeMessages(body), model: chosen(body.model), maxTokens: body.max_tokens, temperature: body.temperature });
    const input = r.usage?.promptTokens ?? 0;
    const output = r.usage?.completionTokens ?? 0;
    if (body.stream) return { text: claudeEvents({ id: `msg_${r.jobId}`, model: r.model, text: r.content, input, output }), type: "text/event-stream" };
    return { json: { id: `msg_${r.jobId}`, type: "message", role: "assistant", model: r.model, content: [{ type: "text", text: r.content }], stop_reason: "end_turn", usage: { input_tokens: input, output_tokens: output } } };
  }
  if (method === "POST" && path === "/v1/responses") {
    const body = Responses.parse(await read());
    const r = await askOpenModel(ctx, { messages: responsesMessages(body), model: chosen(body.model), maxTokens: body.max_output_tokens, temperature: body.temperature });
    const input = r.usage?.promptTokens ?? 0;
    const output = r.usage?.completionTokens ?? 0;
    return {
      json: {
        id: `resp_${r.jobId}`, object: "response", status: "completed", model: r.model, output_text: r.content,
        output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: r.content }] }],
        usage: { input_tokens: input, output_tokens: output, total_tokens: input + output },
      },
    };
  }
  if (method === "POST" && path === "/ollama/api/chat") {
    const body = Ollama.parse(await read());
    const r = await askOpenModel(ctx, { messages: body.messages, model: chosen(body.model), maxTokens: body.options?.num_predict, temperature: body.options?.temperature });
    return {
      json: { model: r.model, created_at: new Date().toISOString(), message: { role: "assistant", content: r.content }, done: true, done_reason: "stop", prompt_eval_count: r.usage?.promptTokens ?? 0, eval_count: r.usage?.completionTokens ?? 0 },
    };
  }
  if (method === "GET" && path === "/ollama/api/tags") {
    const { own, network } = await chatModels(ctx);
    return { json: { models: [...own, ...network].map((m) => ({ name: m.model, model: m.model })) } };
  }
  return null;
}
