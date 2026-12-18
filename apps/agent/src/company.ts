import { randomUUID } from "node:crypto";
import { totalmem } from "node:os";
import { COMPANY_PREFIX, decryptJson, encryptJson, newJobKey, sealJobKey } from "@bitpull/core";
import { streamAiTask, type AiJob, type TaskOutcome } from "./aitasks.js";
import { ApiError, type AgentClientCompany } from "./client.js";
import { saveConfig, type Config } from "./config.js";
import { freeDiskBytes, MIN_FREE_DISK_BYTES } from "./sandbox.js";
import { pullModel, type Task } from "./setup.js";
import { answerKeyRequests, openJob, submitEncrypted, ToolError, type AgentContext, type AskInput } from "./tools.js";
import { offerLink, reachLink, type QuestionLink } from "./tunnel.js";

/**
 * The company's AI (BitPull Business, owner's decision, 2026-12-17), on both sides:
 * - a computer of the company, of any system: it joins with the one-time code its IT people made, gets the models they
 *   chose, and answers the company's people, nobody else;
 * - a person of the company: asks its models with their own account. On the company's network the question goes straight
 *   to the computer, encrypted, and the answer comes back word by word; elsewhere it goes encrypted through BitPull's
 *   server, if the IT people allow it.
 */
export const isCompanyModel = (model: string | undefined): model is string => !!model?.startsWith(COMPANY_PREFIX);

// ---- a computer of the company -----------------------------------------------------------------------------------

/** Joins the company with the code from its dashboard. The computer gets an identity of its own, not the person's. */
export async function joinCompany(cfg: Config, code: string): Promise<{ company: string }> {
  const res = await fetch(`${cfg.coordinatorUrl.replace(/\/+$/, "")}/public/business/computer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }), signal: AbortSignal.timeout(20_000) });
  const r = (await res.json().catch(() => ({}))) as { token?: string; company?: string; error?: string };
  if (!res.ok || !r.token) throw new Error(r.error ?? `http_${res.status}`);
  cfg.companyComputer = { name: r.company ?? "", personNodeId: cfg.companyComputer?.personNodeId ?? cfg.nodeId };
  cfg.nodeId = randomUUID();
  cfg.token = r.token;
  await saveConfig(cfg);
  return { company: r.company ?? "" };
}

/** The computer goes back to being a person's: its old identity returns. */
export function leaveCompany(cfg: Config) {
  if (!cfg.companyComputer) return;
  cfg.nodeId = cfg.companyComputer.personNodeId;
  delete cfg.companyComputer;
}

type Orders = { name: string; models: string[]; start?: { model: string; workers: { id: string; boxKey: string }[] } };
const pulls = new Map<string, Task | { state: "failed"; detail: string }>();
const retryAt = new Map<string, number>();
let starting = false;

/** How the models the IT people asked for are coming along: sent with each sign of life. */
export function companyState(): Record<string, { state: "downloading" | "failed"; percent?: number; detail?: string }> {
  const out: ReturnType<typeof companyState> = {};
  for (const [model, t] of pulls) {
    if (t.state === "running") out[model] = { state: "downloading", percent: Math.round((t as Task).progress ?? 0) };
    else if (t.state === "failed") out[model] = { state: "failed", detail: String(t.detail ?? "").slice(0, 300) };
  }
  return out;
}

/** Does what the IT people asked: downloads the missing models, one at a time; starts a model on several computers. */
export async function followCompany(ctx: AgentContext, orders: Orders, installed: string[], pull: (url: string, model: string) => Task = pullModel) {
  if (ctx.config.companyComputer && orders.name && ctx.config.companyComputer.name !== orders.name) {
    ctx.config.companyComputer.name = orders.name;
    await ctx.save();
  }
  for (const model of [...pulls.keys()]) if (!orders.models.includes(model) || installed.includes(model)) pulls.delete(model);
  const busy = [...pulls.values()].some((t) => t.state === "running");
  const next = busy ? undefined : orders.models.find((m) => !installed.includes(m) && pulls.get(m)?.state !== "running" && (retryAt.get(m) ?? 0) <= Date.now());
  if (next) {
    // Tried again after a while: the disk may have been emptied, the engine installed, the network be back.
    retryAt.set(next, Date.now() + 10 * 60_000);
    const { catalogModel } = await import("@bitpull/core");
    const need = (catalogModel(next)?.sizeGb ?? 0) * 1e9;
    const free = await freeDiskBytes(ctx.home).catch(() => null);
    if (free !== null && free - need < MIN_FREE_DISK_BYTES) pulls.set(next, { state: "failed", detail: "disk" });
    else pulls.set(next, pull(ctx.config.ollamaUrl, next));
  }
  if (orders.start && !starting) {
    starting = true;
    const key = newJobKey();
    const { start } = orders;
    const keys = Object.fromEntries([...start.workers, { id: ctx.config.nodeId, boxKey: ctx.config.boxKeys.publicKey }].map((n) => [n.id, sealJobKey(key, n.boxKey)]));
    await ctx.client
      .createGroup({ model: start.model, hostNodeId: ctx.config.nodeId, workers: start.workers.map((w) => w.id), keys })
      .catch((err: Error) => console.error(`Company's model ${start.model}: ${err.message}`))
      .finally(() => (starting = false));
  }
}

/** Questions a computer of the company answers at once: it works for them only, so it takes more than a lender would. */
export function companySlots(lendingSlots: number): number {
  return Math.max(lendingSlots, totalmem() >= 128 * 1024 ** 3 ? 4 : lendingSlots);
}

/**
 * Answers one question over the local network. The question arrives on the direct link, never through the server, which
 * only hears that it was answered and how long it was.
 */
export async function answerDirect(ctx: AgentContext, key: Buffer, spec: Omit<AiJob, "messages">, timeoutSec: number, signal: AbortSignal, announce: (progress: string | null) => Promise<void>): Promise<TaskOutcome> {
  const door = await offerLink(key, { signal, addresses: ctx.directAddresses?.() });
  let link: QuestionLink | null = null;
  try {
    await announce(encryptJson(key, { offers: door.offers }));
    link = await door.link;
    if (!link) return { ok: false, usage: {}, error: "company_no_direct" };
    await announce(null);
    const asked = (await Promise.race([link.next(), new Promise((r) => setTimeout(r, 30_000, null))])) as Partial<AiJob> | null;
    if (!asked) return { ok: false, usage: {}, error: "company_no_direct" };
    // The person closed the page or pressed Stop: the model stops too, and the place goes to the next question.
    const stop = new AbortController();
    const open = link;
    void open.next().then(() => stop.abort());
    // What the server checked always wins over what arrives here.
    const out = await streamAiTask({ ...asked, ...spec } as AiJob, timeoutSec, ctx.config.ollamaUrl, AbortSignal.any([signal, stop.signal]), (text) => open.send({ text }));
    if (stop.signal.aborted) return { ok: false, usage: out.usage, error: "bad_job: canceled_by_requester" };
    open.send(out.ok ? { done: out.result } : { error: out.error ?? "failed" });
    // The other side closes when it has everything.
    await Promise.race([new Promise<void>((r) => stop.signal.addEventListener("abort", () => r(), { once: true })), new Promise((r) => setTimeout(r, 10_000))]);
    return out.ok ? { ok: true, usage: out.usage, result: { direct: true } } : out;
  } finally {
    door.stop();
    link?.close();
  }
}

// ---- a person of the company ---------------------------------------------------------------------------------------

let known: { at: number; ctx: AgentContext["client"]; value: AgentClientCompany } | null = null;
/** The company's models for this person; empty for who is in no company, or with a server that does not know them. */
export async function companyModels(ctx: AgentContext, fresh = false): Promise<AgentClientCompany> {
  if (!fresh && known && known.ctx === ctx.client && Date.now() - known.at < 15_000) return known.value;
  const value = await Promise.resolve().then(() => ctx.client.companyModels()).catch(() => ({ company: null, outside: true, models: [] }));
  known = { at: Date.now(), ctx: ctx.client, value };
  return value;
}

/** Away from the company's network a direct try only wastes time: not tried again for a few minutes. */
let directFailedAt = 0;
const DIRECT_AGAIN_MS = 5 * 60_000;
export const forgetDirect = () => (directFailedAt = 0);

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function askCompany(ctx: AgentContext, input: AskInput, waitMs: number) {
  const model = input.model!;
  const stopped = () => {
    if (input.signal?.aborted) throw new ToolError("stopped");
  };
  const secret = { messages: input.messages, ...(input.temperature !== undefined ? { temperature: input.temperature } : {}), ...(input.tools?.length ? { tools: input.tools } : {}) };
  const spec = { model, maxTokens: input.maxTokens ?? 1024, promptChars: Math.min(1_000_000, input.messages.reduce((n, m) => n + m.content.length, 0)) };
  type Answer = { content: string; toolCalls?: { name: string; arguments: Record<string, unknown> }[]; usage?: { promptTokens?: number; completionTokens?: number; tokensPerSecond?: number } };
  const give = (r: Answer, jobId: string) => ({ model, content: r.content, ...(r.toolCalls?.length ? { toolCalls: r.toolCalls } : {}), cost: 0, jobId, usage: r.usage });

  const submit = async (direct: boolean) => {
    const key = newJobKey();
    const job = await submitEncrypted(ctx, "inference", { ...spec, ...(direct ? { direct: true } : {}) }, direct ? { direct: true } : secret, undefined, key);
    input.onJob?.(job.id);
    return { key, job };
  };
  /** Follows a question until it is answered; `link` is used as soon as the computer says where it can be reached. */
  const follow = async (direct: boolean): Promise<ReturnType<typeof give> | "no_direct"> => {
    const { key, job } = await submit(direct);
    const end = Date.now() + waitMs;
    let over = false;
    try {
      for (;;) {
        stopped();
        const j = await ctx.client.getJob(job.id).catch((err) => {
          if (err instanceof ApiError && err.status < 500 && err.status !== 408 && err.status !== 429) throw err;
          return null;
        });
        if (j) {
          await answerKeyRequests(ctx, j, key);
          if (j.status === "queued" && j.ahead !== undefined) input.onWait?.(j.ahead);
          if (j.status === "failed" || j.status === "canceled") {
            over = true;
            if (j.error === "company_no_direct") return "no_direct";
            throw new ToolError(`Model job ${j.status}${j.error ? `: ${j.error}` : ""} (id ${j.id})`);
          }
          if (!direct && j.status === "done") {
            over = true;
            const r = (await openJob(ctx, j)).result as Answer;
            input.onText?.(r.content);
            return give(r, j.id);
          }
          const progress = direct ? j.runs?.find((r) => r.progress)?.progress : undefined;
          if (progress) {
            const { offers } = decryptJson<{ offers?: unknown }>(key, progress);
            const link = await reachLink(key, offers, { anyAddress: !!ctx.directAddresses });
            if (!link) return "no_direct";
            const stop = () => link.close();
            input.signal?.addEventListener("abort", stop, { once: true });
            try {
              link.send(secret);
              for (;;) {
                const left = end - Date.now();
                const m = (await Promise.race([link.next(), pause(Math.max(0, left)).then(() => null)])) as { text?: string; done?: Answer; error?: string } | null;
                stopped();
                if (!m) throw new ToolError("company_ai_interrupted");
                if (m.text) input.onText?.(m.text);
                if (m.error) throw new ToolError(m.error);
                if (m.done) {
                  over = true;
                  return give(m.done, job.id);
                }
              }
            } finally {
              input.signal?.removeEventListener("abort", stop);
              link.close();
            }
          }
        }
        if (Date.now() > end) throw new ToolError("company_ai_slow");
        await pause(j?.status === "queued" ? 700 : 300);
      }
    } finally {
      if (!over) await ctx.client.cancelJob(job.id).catch(() => undefined);
    }
  };

  try {
    const { outside } = await companyModels(ctx);
    if (!outside || Date.now() - directFailedAt > DIRECT_AGAIN_MS) {
      const r = await follow(true);
      if (r !== "no_direct") return r;
      directFailedAt = Date.now();
      if (!outside) throw new ToolError("company_ai_office_only");
    }
    return (await follow(false)) as ReturnType<typeof give>;
  } catch (err) {
    // Every computer is busy and the IT people chose a paid model for that moment.
    const paid = err instanceof ApiError && err.code === "company_ai_full" ? /paid:(.+)$/.exec(err.message)?.[1] : undefined;
    if (!paid) throw err;
    stopped();
    const system = input.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const r = await ctx.client.aiChat({ model: paid, ...(system ? { system } : {}), messages: input.messages.filter((m) => m.role !== "system") as { role: "user" | "assistant"; content: string }[], maxTokens: input.maxTokens, ...(input.tools?.length ? { tools: input.tools } : {}) });
    input.onText?.(r.content);
    return { model: paid, content: r.content, ...(r.toolCalls?.length ? { toolCalls: r.toolCalls } : {}), cost: r.cost, jobId: "", usage: { promptTokens: r.usage.inputTokens, completionTokens: r.usage.outputTokens } as Answer["usage"], instead: paid };
  }
}

