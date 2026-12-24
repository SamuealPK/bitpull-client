import { uiAsset } from "./uiassets.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { saveChat } from "./chats.js";
import { bitpullHome } from "./config.js";
import { askOpenModel, ToolError, type AgentContext } from "./tools.js";

/**
 * Scheduled tasks, as in claude.ai: at a time, or again and again, BitPull either reminds the person
 * (a notification, nothing spent) or has a model answer a prompt (the answer becomes a new chat).
 *
 * They live on this computer (~/.bitpull/schedule.json) and run while the app is open; one missed while
 * it was closed runs at the next opening, marked late. Every AI on this computer can read and change
 * them: the app's chat (through its actions), MCP clients, the terminal ("bitpull schedule") and the
 * agents that use those.
 */

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time as HH:MM");
export const When = z.discriminatedUnion("type", [
  z.object({ type: z.literal("once"), at: z.number().int().positive().describe("When, in milliseconds since 1970 (UTC)") }),
  z.object({ type: z.literal("hourly"), minute: z.number().int().min(0).max(59) }),
  z.object({ type: z.literal("daily"), time: HHMM }),
  z.object({ type: z.literal("weekdays"), time: HHMM.describe("Monday to Friday, at this time") }),
  z.object({ type: z.literal("weekly"), day: z.number().int().min(0).max(6).describe("0 = Sunday … 6 = Saturday"), time: HHMM }),
]);
export type When = z.infer<typeof When>;

/** Who made or last changed it: shown on its card. */
export const By = z.enum(["you", "chat", "terminal", "mcp", "agent"]);

const Model = z.object({ id: z.string().min(1).max(200), paid: z.boolean().optional(), name: z.string().max(200).optional(), key: z.string().max(220).optional().describe("The chat page's own name for it (source:id)") });

const Task = z.object({
  id: z.string().uuid(),
  title: z.string().trim().min(1).max(120),
  /** reminder: a notification only; run: a model answers the prompt. */
  kind: z.enum(["reminder", "run"]),
  /** The prompt (run) or the reminder's text. */
  prompt: z.string().max(20_000).default(""),
  /** run: which model; none = the network's choice, as "bitpull ask" does. */
  model: Model.nullable().optional(),
  when: When,
  enabled: z.boolean(),
  by: By,
  createdAt: z.number(),
  updatedAt: z.number(),
  /** The next time it runs; null when done (once) or off. */
  nextAt: z.number().nullable(),
  runs: z.number().int().default(0),
  last: z
    .object({
      at: z.number(),
      status: z.enum(["done", "failed"]),
      late: z.boolean().optional(),
      chatId: z.string().optional(),
      error: z.string().max(500).optional(),
      cost: z.number().optional(),
    })
    .nullable()
    .optional(),
});
export type ScheduledTask = z.infer<typeof Task>;

const Notice = z.object({ id: z.string(), taskId: z.string(), title: z.string(), body: z.string(), at: z.number(), chatId: z.string().optional(), failed: z.boolean().optional(), seen: z.boolean() });
export type Notice = z.infer<typeof Notice>;

interface Store {
  tasks: ScheduledTask[];
  notices: Notice[];
}

const MAX_TASKS = 200;
const MAX_NOTICES = 50;
/** Later than this, a run says it was late (the app was closed, or the computer asleep). */
const LATE_MS = 2 * 60_000;

const file = () => join(bitpullHome(), "schedule.json");

export async function loadSchedule(): Promise<Store> {
  const raw = JSON.parse(await readFile(file(), "utf8").catch(() => "{}")) as { tasks?: unknown[]; notices?: unknown[] };
  const tasks = (raw.tasks ?? []).flatMap((t) => {
    const r = Task.safeParse(t);
    return r.success ? [r.data] : [];
  });
  const notices = (raw.notices ?? []).flatMap((n) => {
    const r = Notice.safeParse(n);
    return r.success ? [r.data] : [];
  });
  return { tasks, notices };
}

async function saveStore(s: Store) {
  await mkdir(bitpullHome(), { recursive: true, mode: 0o700 });
  // Written whole and then renamed: a reader never sees half a file.
  const tmp = `${file()}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ tasks: s.tasks, notices: s.notices.slice(-MAX_NOTICES) }), { mode: 0o600 });
  await rename(tmp, file());
}

/** One change at a time in this process: two AIs saving together must not lose one of the two. */
let queue: Promise<unknown> = Promise.resolve();
function edit<T>(fn: (s: Store) => T | Promise<T>): Promise<T> {
  const next = queue.then(async () => {
    const s = await loadSchedule();
    const out = await fn(s);
    await saveStore(s);
    return out;
  });
  queue = next.catch(() => {});
  return next;
}

const at = (d: Date, hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  const x = new Date(d);
  x.setHours(h!, m!, 0, 0);
  return x;
};

/** The first time after `after` that this schedule names, in this computer's own time zone. */
export function nextTime(when: When, after: Date): number | null {
  if (when.type === "once") return when.at > after.getTime() ? when.at : null;
  if (when.type === "hourly") {
    const x = new Date(after);
    x.setMinutes(when.minute, 0, 0);
    if (x <= after) x.setHours(x.getHours() + 1);
    return x.getTime();
  }
  for (let i = 0; i <= 8; i++) {
    const day = new Date(after);
    day.setDate(day.getDate() + i);
    const x = at(day, when.time);
    if (x <= after) continue;
    const wd = x.getDay();
    if (when.type === "weekdays" && (wd === 0 || wd === 6)) continue;
    if (when.type === "weekly" && wd !== when.day) continue;
    return x.getTime();
  }
  return null;
}

export const TaskInput = z
  .object({
    title: z.string().trim().min(1).max(120).describe("Short name shown on the card"),
    kind: z.enum(["reminder", "run"]).describe("reminder: only a notification, free. run: a model answers the prompt at that time and the answer becomes a new chat (paid models cost credits)"),
    prompt: z.string().max(20_000).optional().describe("run: the prompt for the model. reminder: the text of the notification"),
    model: Model.nullable().optional().describe("run: the model (id from chat_models, paid: true for paid models); omit for the network's choice"),
    when: When,
    enabled: z.boolean().optional(),
  })
  .strict();

/** Creates a task, or changes one (with its id). */
export async function saveTask(body: unknown, by: z.infer<typeof By> = "you") {
  const b = TaskInput.partial().extend({ id: z.string().uuid().optional() }).strict().parse(body);
  return edit((s) => {
    const now = Date.now();
    let t = b.id ? s.tasks.find((x) => x.id === b.id) : undefined;
    if (b.id && !t) throw new ToolError("task_not_found");
    if (!t) {
      const full = TaskInput.parse(b);
      if (s.tasks.length >= MAX_TASKS) throw new ToolError("too_many_tasks");
      t = Task.parse({ id: randomUUID(), title: full.title, kind: full.kind, prompt: full.prompt ?? "", model: full.model ?? null, when: full.when, enabled: full.enabled ?? true, by, createdAt: now, updatedAt: now, nextAt: null, runs: 0, last: null });
      s.tasks.push(t);
    } else {
      if (b.title !== undefined) t.title = b.title;
      if (b.kind !== undefined) t.kind = b.kind;
      if (b.prompt !== undefined) t.prompt = b.prompt;
      if (b.model !== undefined) t.model = b.model;
      if (b.when !== undefined) t.when = b.when;
      if (b.enabled !== undefined) t.enabled = b.enabled;
      t.by = by;
      t.updatedAt = now;
    }
    if (t.kind === "run" && !t.prompt.trim()) throw new ToolError("task_needs_prompt");
    t.nextAt = t.enabled ? nextTime(t.when, new Date(now)) : null;
    // A single time already gone: nothing would ever run it.
    if (t.enabled && t.when.type === "once" && t.nextAt === null && !t.last) throw new ToolError("task_time_past");
    return t;
  });
}

export const deleteTask = (id: string) =>
  edit((s) => {
    const before = s.tasks.length;
    s.tasks = s.tasks.filter((t) => t.id !== id);
    if (s.tasks.length === before) throw new ToolError("task_not_found");
    return { ok: true };
  });

export const markSeen = (ids: string[] | "all") =>
  edit((s) => {
    for (const n of s.notices) if (ids === "all" || ids.includes(n.id)) n.seen = true;
    return { ok: true };
  });

/** The list as people and AIs read it: soonest first, then the finished ones. */
export async function scheduleOverview() {
  const s = await loadSchedule();
  const tasks = [...s.tasks].sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity) || b.updatedAt - a.updatedAt);
  return { tasks, notices: s.notices.filter((n) => !n.seen).slice(-10) };
}

// ---- running them --------------------------------------------------------------------------------

/** A notification of the system, where there is a way to show one; nothing breaks without it. */
/** A text of the app in the person's language, for what is said outside its window. */
export async function uiText(ctx: { config: { language?: string } }, key: string, vars: Record<string, string> = {}): Promise<string> {
  const lang = /^[a-z]{2}$/.test(ctx.config.language ?? "") ? ctx.config.language! : "en";
  const words = async (l: string) => JSON.parse(((await uiAsset(`i18n/${l}.json`).catch(() => null)) ?? Buffer.from("{}")).toString()) as Record<string, string>;
  const dict = { ...(await words("en").catch(() => ({}))), ...(await words(lang).catch(() => ({}))) } as Record<string, string>;
  return Object.entries(vars).reduce((s, [k, v]) => s.split(`{${k}}`).join(v), dict[key] ?? key);
}

export function systemNotify(title: string, body: string) {
  // Tests and trials on a developer's computer: no real notifications.
  if (process.env.BITPULL_NO_NOTIFY === "1") return;
  const env = { ...process.env, BP_TITLE: title.slice(0, 200), BP_BODY: body.slice(0, 400) };
  const quiet = () => {};
  try {
    if (process.platform === "darwin") {
      execFile("osascript", ["-e", 'display notification (system attribute "BP_BODY") with title (system attribute "BP_TITLE")'], { env, timeout: 10_000 }, quiet);
    } else if (process.platform === "win32") {
      // The text arrives in variables, never inside the script: nothing in it can run.
      const ps =
        "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null;" +
        "$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);" +
        "$n=$x.GetElementsByTagName('text');$n.Item(0).AppendChild($x.CreateTextNode($env:BP_TITLE))>$null;$n.Item(1).AppendChild($x.CreateTextNode($env:BP_BODY))>$null;" +
        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($x))";
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { env, timeout: 15_000, windowsHide: true }, quiet);
    } else {
      execFile("notify-send", ["--app-name=BitPull", title.slice(0, 200), body.slice(0, 400)], { timeout: 10_000 }, quiet);
    }
  } catch {
    /* no notifications on this system */
  }
}

export interface SchedulerOptions {
  /** How a model answers a prompt (tests give their own). */
  answer?: (task: ScheduledTask) => Promise<{ content: string; cost?: number; modelName?: string }>;
  notify?: (title: string, body: string) => void;
  /** How often the list is looked at. */
  everyMs?: number;
  now?: () => number;
}

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = new Map<string, { title: string; since: number }>();

  constructor(
    private ctx: AgentContext,
    private o: SchedulerOptions = {},
  ) {}

  start() {
    if (this.timer) return;
    // A moment after the app opens: what was missed while it was closed runs now.
    setTimeout(() => void this.tick(), 5_000).unref?.();
    this.timer = setInterval(() => void this.tick(), this.o.everyMs ?? 20_000);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private now() {
    return this.o.now?.() ?? Date.now();
  }

  /** Runs what is due. Returns the ids it ran (for tests). */
  async tick(): Promise<string[]> {
    const { tasks } = await loadSchedule();
    const now = this.now();
    const due = tasks.filter((t) => t.enabled && t.nextAt !== null && t.nextAt <= now && !this.running.has(t.id));
    await Promise.all(due.map((t) => this.run(t.id, false)));
    return due.map((t) => t.id);
  }

  /** The tasks at work now, for the list of every agent (allagents.ts). */
  working() {
    return [...this.running].map(([id, r]) => ({ id, ...r }));
  }

  /** Runs one task now: when it is due, or when someone asks ("Run now"). */
  async run(id: string, manual = true) {
    if (this.running.has(id)) throw new ToolError("task_running");
    const task = (await loadSchedule()).tasks.find((t) => t.id === id);
    if (!task) throw new ToolError("task_not_found");
    const started = this.now();
    this.running.set(id, { title: task.title, since: started });
    const late = !manual && task.nextAt !== null && started - task.nextAt > LATE_MS;
    let last: NonNullable<ScheduledTask["last"]>;
    let notice: { title: string; body: string; chatId?: string; failed?: boolean };
    try {
      if (task.kind === "reminder") {
        last = { at: started, status: "done", ...(late ? { late } : {}) };
        notice = { title: task.title, body: task.prompt };
      } else {
        const r = await (this.o.answer ?? ((t) => this.answer(t)))(task);
        const chatId = randomUUID();
        await saveChat({
          id: chatId,
          title: `⏰ ${task.title}`.slice(0, 200),
          ...(task.model ? { model: task.model.key ?? `${task.model.paid ? "paid" : "network"}:${task.model.id}` } : {}),
          updatedAt: Date.now(),
          messages: [
            { role: "user", content: task.prompt },
            { role: "assistant", content: r.content, ...(r.modelName ? { modelName: r.modelName } : {}), ...(r.cost ? { cost: r.cost } : { free: true }) },
          ],
        });
        last = { at: started, status: "done", chatId, ...(late ? { late } : {}), ...(r.cost ? { cost: r.cost } : {}) };
        notice = { title: task.title, body: r.content.replace(/\s+/g, " ").slice(0, 200), chatId };
      }
    } catch (err) {
      last = { at: started, status: "failed", error: String((err as Error).message ?? err).slice(0, 500), ...(late ? { late } : {}) };
      notice = { title: task.title, body: last.error!, failed: true };
    } finally {
      this.running.delete(id);
    }
    await edit((s) => {
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return;
      t.last = last;
      t.runs += 1;
      // A single time is over once it ran by itself; one run by hand keeps its time.
      if (!manual) t.nextAt = t.enabled ? nextTime(t.when, new Date(Math.max(this.now(), started))) : null;
      if (t.when.type === "once" && !manual) t.enabled = false;
      s.notices.push({ id: randomUUID(), taskId: id, title: notice.title, body: notice.body, at: this.now(), ...(notice.chatId ? { chatId: notice.chatId } : {}), ...(notice.failed ? { failed: true } : {}), seen: false });
    });
    (this.o.notify ?? systemNotify)(notice.title, notice.body || "BitPull");
    return { ok: last.status === "done", last };
  }

  /** The answer of the model chosen, or of the network's choice. */
  private async answer(task: ScheduledTask) {
    const messages = [{ role: "user" as const, content: task.prompt }];
    if (task.model?.paid) {
      const r = await this.ctx.client.aiChat({ model: task.model.id, messages });
      return { content: r.content, cost: r.cost, modelName: task.model.name ?? task.model.id };
    }
    const r = (await askOpenModel(this.ctx, { messages, model: task.model?.id, placement: "auto" })) as { content?: string; cost?: number; model?: string };
    return { content: String(r.content ?? ""), cost: r.cost, modelName: task.model?.name ?? r.model };
  }
}
