import type { Config } from "./config.js";
import { deleteTask, saveTask, scheduleOverview, type ScheduledTask, type When } from "./schedule.js";

/**
 * "bitpull schedule": the scheduled tasks of the app, from a terminal. Any AI working in a terminal
 * (Claude Code, Codex, "bitpull code"…) can use it as a person would. With the app open the change goes
 * through it, so the list on screen updates at once; with the app closed it is written for the next opening.
 */
export const SCHEDULE_HELP = `bitpull schedule                               the scheduled tasks (--json for machine-readable output)
bitpull schedule add "<title>" <when> [what]   a new task
    <when>   --at "2026-11-24 09:00" | --hourly <minute> | --daily HH:MM | --weekdays HH:MM | --weekly <mon…sun> HH:MM
    [what]   --text "<reminder text>"               a reminder (default): a notification, free
             --run "<prompt>" [--model <id>]        a model answers at that time; the answer becomes a chat
bitpull schedule edit <id> [<when>] [--title …] [--text …|--run …] [--model <id>]
bitpull schedule on|off <id>                   turn a task on or off
bitpull schedule run <id>                      run it now, once (needs the app open)
bitpull schedule rm <id>                       delete it
Tasks run while the BitPull app is open; one missed while it was closed runs when it opens.`;

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** The value after a flag, or undefined. */
const opt = (args: string[], name: string) => ((i) => (i >= 0 ? args[i + 1] : undefined))(args.indexOf(name));

/** "2026-11-24 09:00", "2026-11-24T09:00", "09:00" (today or tomorrow), in this computer's time zone. */
export function parseAt(text: string, now = new Date()): number {
  const t = text.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(t);
  if (m) return new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!).getTime();
  const h = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (h) {
    const d = new Date(now);
    d.setHours(+h[1]!, +h[2]!, 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  throw new Error(`Cannot read the time "${text}": write it as 2026-11-24 09:00`);
}

const hhmm = (s: string | undefined, flag: string) => {
  if (!s || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(s)) throw new Error(`${flag} needs a time as HH:MM`);
  return s.padStart(5, "0");
};

/** The schedule given with flags, if any. */
export function parseWhen(args: string[], now = new Date()): When | undefined {
  if (args.includes("--at")) return { type: "once", at: parseAt(opt(args, "--at") ?? "", now) };
  if (args.includes("--hourly")) {
    const minute = Number(opt(args, "--hourly"));
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) throw new Error("--hourly needs the minute, 0-59");
    return { type: "hourly", minute };
  }
  if (args.includes("--daily")) return { type: "daily", time: hhmm(opt(args, "--daily"), "--daily") };
  if (args.includes("--weekdays")) return { type: "weekdays", time: hhmm(opt(args, "--weekdays"), "--weekdays") };
  if (args.includes("--weekly")) {
    const i = args.indexOf("--weekly");
    const day = DAYS.indexOf(String(args[i + 1] ?? "").slice(0, 3).toLowerCase());
    if (day < 0) throw new Error("--weekly needs a day (mon, tue, wed, thu, fri, sat, sun) and a time");
    return { type: "weekly", day, time: hhmm(args[i + 2], "--weekly") };
  }
  return undefined;
}

export function describeWhen(w: When): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  if (w.type === "once") {
    const d = new Date(w.at);
    return `once, ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (w.type === "hourly") return `every hour at :${pad(w.minute)}`;
  if (w.type === "daily") return `every day at ${w.time}`;
  if (w.type === "weekdays") return `Monday to Friday at ${w.time}`;
  return `every ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][w.day]} at ${w.time}`;
}

function line(t: ScheduledTask): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const next = t.nextAt ? (() => { const d = new Date(t.nextAt!); return `next ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; })() : t.enabled ? "done" : "off";
  const last = t.last ? ` · last ${t.last.status}${t.last.late ? " (late)" : ""}${t.last.error ? `: ${t.last.error}` : ""}` : "";
  return `${t.id.slice(0, 8)}  ${t.kind === "run" ? "run     " : "reminder"}  ${t.title}\n          ${describeWhen(t.when)} · ${next}${last}${t.kind === "run" && t.model ? ` · model ${t.model.name ?? t.model.id}` : ""}`;
}

const PLAIN: Record<string, string> = {
  task_time_past: "That time has already passed: give a time in the future.",
  task_needs_prompt: "A task that runs a model needs a prompt: --run \"<prompt>\".",
  task_not_found: "That task does not exist (any more): bitpull schedule lists them.",
  task_running: "That task is running right now.",
  too_many_tasks: "There are already 200 scheduled tasks: delete some first.",
};

export async function scheduleCommand(cfg: Config, args: string[]): Promise<void> {
  try {
    await command(cfg, args);
  } catch (err) {
    const m = String((err as Error).message ?? err);
    throw new Error(PLAIN[m] ?? m);
  }
}

async function command(cfg: Config, args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  /** Through the app when it is open, so the change shows at once; else straight to the file. */
  const viaApp = async (path: string, body?: unknown) => {
    try {
      const res = await fetch(`http://127.0.0.1:${cfg.controlPort}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", "x-bitpull-token": cfg.controlToken },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(sub === "run" ? 15 * 60_000 : 10_000),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw Object.assign(new Error(String(data.error ?? res.status)), { fromApp: true });
      return data;
    } catch (err) {
      if ((err as { fromApp?: boolean }).fromApp) throw err;
      return null;
    }
  };
  const list = async () => ((await viaApp("/api/schedule")) as Awaited<ReturnType<typeof scheduleOverview>> | null) ?? (await scheduleOverview());
  /** A task by the start of its id, as the list shows it. */
  const find = async (prefix: string | undefined) => {
    if (!prefix) throw new Error("Give the task's id (the first characters are enough): bitpull schedule");
    const hits = (await list()).tasks.filter((t) => t.id.startsWith(prefix));
    if (hits.length !== 1) throw new Error(hits.length ? `More than one task starts with "${prefix}": give more characters.` : `No task with id "${prefix}".`);
    return hits[0]!;
  };
  const save = async (body: Record<string, unknown>) => (await viaApp("/api/schedule/save", { ...body, by: "terminal" })) ?? (await saveTask(body, "terminal"));
  const what = (r: string[]) => {
    const run = opt(r, "--run");
    const text = opt(r, "--text");
    const model = opt(r, "--model");
    return {
      ...(run !== undefined ? { kind: "run", prompt: run } : text !== undefined ? { kind: "reminder", prompt: text } : {}),
      ...(model ? { model: { id: model } } : {}),
    };
  };

  switch (sub) {
    case undefined:
    case "list": {
      const { tasks } = await list();
      if (rest.includes("--json") || args.includes("--json")) return console.log(JSON.stringify(tasks, null, 2));
      console.log(tasks.length ? tasks.map(line).join("\n") : "No scheduled tasks. Add one: bitpull schedule add \"Stand-up\" --weekdays 09:00");
      return;
    }
    case "add": {
      const title = rest[0];
      if (!title || title.startsWith("--")) throw new Error(`Give a title.\n${SCHEDULE_HELP}`);
      const when = parseWhen(rest);
      if (!when) throw new Error(`Say when: --at, --hourly, --daily, --weekdays or --weekly.\n${SCHEDULE_HELP}`);
      const t = (await save({ title, kind: "reminder", prompt: "", ...what(rest), when })) as ScheduledTask;
      console.log(`Scheduled:\n${line(t)}`);
      return;
    }
    case "edit": {
      const t = await find(rest[0]);
      const title = opt(rest, "--title");
      const when = parseWhen(rest);
      const out = (await save({ id: t.id, ...(title ? { title } : {}), ...(when ? { when } : {}), ...what(rest) })) as ScheduledTask;
      console.log(`Changed:\n${line(out)}`);
      return;
    }
    case "on":
    case "off": {
      const t = await find(rest[0]);
      const out = (await save({ id: t.id, enabled: sub === "on" })) as ScheduledTask;
      console.log(line(out));
      return;
    }
    case "rm":
    case "delete": {
      const t = await find(rest[0]);
      (await viaApp("/api/schedule/delete", { id: t.id })) ?? (await deleteTask(t.id));
      console.log(`Deleted "${t.title}".`);
      return;
    }
    case "run": {
      const t = await find(rest[0]);
      const r = (await viaApp("/api/schedule/run", { id: t.id })) as { ok: boolean; last: ScheduledTask["last"] } | null;
      if (!r) throw new Error("Running a task now needs the BitPull app open (or \"bitpull start\").");
      console.log(r.ok ? `Done.${r.last?.chatId ? " The answer is in the app's Chat." : ""}` : `Failed: ${r.last?.error ?? "unknown error"}`);
      return;
    }
    default:
      throw new Error(SCHEDULE_HELP);
  }
}
