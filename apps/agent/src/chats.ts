import type { ToolDef } from "./aitasks.js";
import { isStretchModel } from "@bitpull/core";
import { markPng } from "./aimark.js";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { bitpullHome } from "./config.js";
import { askOpenModel, ToolError, useOpenModel, type AgentContext } from "./tools.js";
import { isCompanyModel } from "./company.js";

/** Conversations stay on this computer: only what is sent to a model ever leaves it. */
const dir = () => join(bitpullHome(), "chats");
const fileOf = (id: string) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new ToolError("invalid chat");
  return join(dir(), `${id}.json`);
};

const Chat = z.object({
  id: z.string(),
  title: z.string().max(200),
  model: z.string().max(200).optional(),
  updatedAt: z.number(),
  system: z.string().max(20_000).optional(),
  /** Kept at the top of the list ("Pinned"), as in claude.ai. */
  pinned: z.boolean().optional(),
  /** The group it is in (see groups.json); null takes it out. */
  group: z.string().regex(/^[0-9a-f-]{36}$/).nullable().optional(),
  messages: z.array(z.record(z.string(), z.unknown())).max(2000),
  /** The older part of a long conversation, summarised by itself (automatic compaction), and where it ends. */
  summary: z.string().max(20_000).optional(),
  summaryUpto: z.number().int().min(0).optional(),
  summaryCost: z.number().min(0).optional(),
});

export async function listChats() {
  const names = await readdir(dir()).catch(() => [] as string[]);
  const chats = await Promise.all(
    // Only conversations: their files are named by their id (groups.json sits next to them).
    names.filter((n) => /^[0-9a-f-]{36}\.json$/.test(n)).map(async (n) => {
      const c = JSON.parse(await readFile(join(dir(), n), "utf8").catch(() => "null")) as z.infer<typeof Chat> | null;
      return c && { id: c.id, title: c.title, updatedAt: c.updatedAt, model: c.model, pinned: !!c.pinned, ...(c.group ? { group: c.group } : {}) };
    }),
  );
  return chats.filter((c) => !!c).sort((a, b) => b.updatedAt - a.updatedAt);
}

export const getChat = async (id: string) => JSON.parse(await readFile(fileOf(id), "utf8")) as z.infer<typeof Chat>;

export async function saveChat(body: unknown) {
  const chat = Chat.parse(body);
  // Whoever saves without saying (the terminal, a phone's answer) keeps where the person put it.
  if (chat.pinned === undefined || chat.group === undefined) {
    const before = await getChat(chat.id).catch(() => null);
    if (before && chat.pinned === undefined && before.pinned) chat.pinned = true;
    if (before && chat.group === undefined && before.group) chat.group = before.group;
  }
  if (chat.group === null) delete chat.group;
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  await writeFile(fileOf(chat.id), JSON.stringify(chat), { mode: 0o600 });
  return { ok: true };
}

/** What a phone sends with a question, so the answer is kept on this computer if the phone goes away. */
const KeepFor = z.object({
  chat: z.string().max(100),
  /** How many messages the conversation had, the question included, when it was sent. */
  after: z.number().int().min(1).max(2000),
  modelName: z.string().max(200).optional(),
  turn: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
});
/** Answers being prepared for a chat, by chat id: a page opened again shows them as awaited. */
export const answering = new Map<string, { since: number; turn?: string; modelName?: string }>();

export const keepTurn = (b: unknown) => {
  const k = KeepFor.safeParse((b as { keepFor?: unknown } | null)?.keepFor);
  return k.success ? k.data : null;
};

/**
 * Adds an answer to a saved conversation, only if nothing was added since the question: a phone
 * that stopped the answer, or that already saved it, has the last word.
 */
export async function keepReply(b: unknown, reply: Record<string, unknown>) {
  const k = keepTurn(b);
  if (!k) return false;
  let chat: z.infer<typeof Chat>;
  try {
    chat = await getChat(k.chat);
  } catch {
    return false;
  }
  if (chat.messages.length !== k.after) return false;
  chat.messages.push({ role: "assistant", ...reply, ...(k.modelName ? { modelName: k.modelName } : {}) });
  chat.updatedAt = Date.now();
  await saveChat(chat);
  return true;
}

// ---- groups of conversations: a title, folded open on a click, and pinned on top if wanted -------------
const ChatGroup = z.object({
  id: z.string().regex(/^[0-9a-f-]{36}$/),
  title: z.string().trim().min(1).max(120),
  pinned: z.boolean().default(false),
  createdAt: z.number(),
});
export type ChatGroup = z.infer<typeof ChatGroup>;
const groupsFile = () => join(dir(), "groups.json");

export async function listGroups(): Promise<ChatGroup[]> {
  const raw = JSON.parse(await readFile(groupsFile(), "utf8").catch(() => "[]")) as unknown;
  return (Array.isArray(raw) ? raw : []).flatMap((g) => {
    const r = ChatGroup.safeParse(g);
    return r.success ? [r.data] : [];
  });
}

async function writeGroups(groups: ChatGroup[]) {
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  await writeFile(groupsFile(), JSON.stringify(groups), { mode: 0o600 });
}

/** Creates a group (no id) or renames, pins or unpins one. */
export async function saveGroup(body: unknown) {
  const b = z.object({ id: z.string().optional(), title: z.string().max(120).optional(), pinned: z.boolean().optional() }).parse(body);
  const groups = await listGroups();
  if (!b.id) {
    if (groups.length >= 200) throw new ToolError("too_many_groups");
    const g = ChatGroup.parse({ id: randomUUID(), title: b.title ?? "", pinned: !!b.pinned, createdAt: Date.now() });
    await writeGroups([...groups, g]);
    return g;
  }
  const g = groups.find((x) => x.id === b.id);
  if (!g) throw new ToolError("group_not_found");
  if (b.title !== undefined) g.title = ChatGroup.shape.title.parse(b.title);
  if (b.pinned !== undefined) g.pinned = b.pinned;
  await writeGroups(groups);
  return g;
}

/** Deletes a group: its conversations stay, back among the recent ones. */
export async function deleteGroup(id: string) {
  const groups = await listGroups();
  await writeGroups(groups.filter((g) => g.id !== id));
  for (const c of await listChats()) {
    if (c.group !== id) continue;
    const full = await getChat(c.id).catch(() => null);
    if (full) await saveChat({ ...full, group: null });
  }
  return { ok: true };
}

/** Puts a conversation in a group, or takes it out (null). */
export async function moveChat(body: unknown) {
  const b = z.object({ id: z.string(), group: z.string().nullable() }).parse(body);
  if (b.group && !(await listGroups()).some((g) => g.id === b.group)) throw new ToolError("group_not_found");
  const full = await getChat(b.id);
  await saveChat({ ...full, group: b.group });
  return { ok: true };
}

export async function deleteChat(id: string) {
  await rm(fileOf(id), { force: true });
  return { ok: true };
}

const MAX_CHAT_FILES = 8;
/** A job travels encoded twice and the server takes 16 MB: this is what fits, with some margin. */
const MAX_CHAT_FILES_BYTES = 8_500_000;

const Turn = z.object({
  model: z.string().max(200),
  /** Paid models go through the platform; open ones through the network. */
  paid: z.boolean().optional(),
  /** An open model on a GPU BitPull rents, when no community computer offers it. */
  rented: z.boolean().optional(),
  /** chat, or what else the model does: image, vision, ocr, stt, tts, music, translate, upscale. */
  task: z.enum(["chat", "vision", "ocr", "translate", "image", "upscale", "stt", "tts", "music"]).default("chat"),
  system: z.string().max(20_000).nullish().transform((v) => v ?? undefined),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string() })).min(1).max(500),
  placement: z.enum(["auto", "mine"]).nullish().transform((v) => v ?? undefined),
  temperature: z.number().min(0).max(2).nullish().transform((v) => v ?? undefined),
  /** Attached images, or one audio file, in base64. */
  files: z.array(z.string()).max(MAX_CHAT_FILES).nullish().transform((v) => v ?? undefined),
});

const MIME: Record<string, string> = { png: "image/png", mp3: "audio/mpeg", wav: "audio/wav" };

/** Results that are files come back ready to show, so the page needs no access to the disk. */
async function media(files: string[] = []) {
  return Promise.all(files.map(async (f) => `data:${MIME[f.split(".").pop() ?? ""] ?? "application/octet-stream"};base64,${(await readFile(f)).toString("base64")}`));
}

/**
 * The answer of the person's own group, word by word, when this computer runs its engine. Anything else
 * goes through encrypted jobs, which carry a whole answer at once. Stopping the request stops the engine.
 */
export async function streamChat(ctx: AgentContext, body: unknown, signal: AbortSignal, write: (line: unknown) => void) {
  const t = Turn.parse(body);
  const messages = [...(t.system ? [{ role: "system" as const, content: t.system }] : []), ...t.messages];
  if (isCompanyModel(t.model)) {
    const r = await askOpenModel(ctx, { model: t.model, messages, temperature: t.temperature, signal, onText: (text) => write({ text }), onWait: (ahead) => write({ ahead }) });
    return write({ done: true, tokensPerSecond: r.usage?.tokensPerSecond, usage: r.usage, cost: r.cost, ...("instead" in r && r.instead ? { instead: r.instead } : {}) });
  }
  const r = await (isStretchModel(t.model) ? ctx.stretch! : ctx.groups!).stream({ model: t.model, messages, temperature: t.temperature }, signal, (text) => write({ text }));
  write({ done: true, tokensPerSecond: r.tokensPerSecond, usage: { promptTokens: r.promptTokens, completionTokens: r.completionTokens } });
}

/** One answer in a conversation, whichever kind of model gives it. */
export async function chatTurn(ctx: AgentContext, body: unknown) {
  const t = Turn.parse(body);
  // Only the app's own code gives tools (assistant.ts).
  const tools = (body as { tools?: ToolDef[] }).tools;
  const last = t.messages[t.messages.length - 1]!.content;
  if (t.paid) {
    if (t.task === "image") {
      const r = await ctx.client.aiImages({ model: t.model, prompt: last });
      return { model: t.model, content: "", cost: r.cost, media: r.images.map((b) => `data:image/png;base64,${markPng(Buffer.from(b, "base64")).toString("base64")}`) };
    }
    const r = await ctx.client.aiChat({ model: t.model, system: t.system, messages: t.messages });
    return { model: t.model, content: r.content, cost: r.cost };
  }
  if (t.task === "chat") {
    const messages = [...(t.system ? [{ role: "system" as const, content: t.system }] : []), ...t.messages];
    const r = await askOpenModel(ctx, { messages, ...(Array.isArray(tools) ? { tools } : {}), model: t.model, placement: t.rented ? "auto" : t.placement, temperature: t.temperature, ...(t.rented ? { rented: true } : {}) });
    return { ...r, tokensPerSecond: r.usage?.tokensPerSecond };
  }
  const files = (t.files ?? []).map((f) => Buffer.from(f, "base64"));
  if (files.reduce((n, f) => n + f.length, 0) > MAX_CHAT_FILES_BYTES) throw new ToolError("attachments_too_large");
  const r = await useOpenModel(ctx, {
    task: t.task,
    model: t.model,
    placement: t.placement,
    prompt: last,
    text: last,
    ...(files.length ? { fileBytes: files } : {}),
  });
  const { files: made, ...rest } = r as typeof r & { files?: string[]; content?: string; text?: string };
  return { model: t.model, cost: r.cost, content: rest.content ?? rest.text ?? "", media: await media(made) };
}
