import { appVersion, updateLine } from "./updatenote.js";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { platform } from "node:os";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { bitpullHome } from "./config.js";
import { chatTurn, saveChat } from "./chats.js";
import { chatModels, type AgentContext } from "./tools.js";
import { box, bullet, c, renderMarkdown, TIPS, took, userBlock } from "./termrender.js";
import { Tui, type TuiCommand } from "./tui.js";
import { termLogin, termLogout } from "./termlogin.js";

/**
 * The network's models in the terminal, as "claude" or "kimi" would be: "bitpull chat [model]".
 * Conversations are saved with the app's own, so they appear in its Chat too.
 */

export interface TermModel {
  /** What is sent: the model's id. */
  model: string;
  name: string;
  /** Through the platform (proprietary models, paid in credits). */
  paid: boolean;
  /** Runs on the person's own computers: free, and nothing leaves them. */
  own: boolean;
  /** On a GPU BitPull rents, paid in credits by the minute (owner's request, 2026-11-29: also in the terminal). */
  rented?: boolean;
  /** Answers without the usual refusals: 18+, turned on by the person; adultOff until they do. */
  unrestricted?: boolean;
  adultOff?: boolean;
  /** Price and GPU, for the list. */
  rate?: string;
}

// ---- small terminal helpers ------------------------------------------------------------------------
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
export const dim = (s: string) => (tty ? `\x1b[2m${s}\x1b[0m` : s);
export const bold = (s: string) => (tty ? `\x1b[1m${s}\x1b[0m` : s);
export const red = (s: string) => (tty ? `\x1b[31m${s}\x1b[0m` : s);
export const cyan = (s: string) => (tty ? `\x1b[36m${s}\x1b[0m` : s);
export const yellow = (s: string) => (tty ? `\x1b[33m${s}\x1b[0m` : s);

/** "…thinking 4s" on the line, until the answer comes. */
export function spinner(label: string) {
  if (!process.stderr.isTTY) return () => {};
  const start = Date.now();
  const draw = () => process.stderr.write(`\r${dim(`${label} ${Math.round((Date.now() - start) / 1000)}s`)}\x1b[K`);
  draw();
  const timer = setInterval(draw, 1000);
  return () => {
    clearInterval(timer);
    process.stderr.write("\r\x1b[K");
  };
}

/** Ctrl+C on an empty line leaves only when pressed twice: one press by mistake never ends the session. */
let lastCtrlC = 0;
export function leaveOnSecond(rl: Interface) {
  const now = Date.now();
  if (now - lastCtrlC < 2000) return rl.close();
  lastCtrlC = now;
  process.stdout.write(`\n${dim("Press Ctrl+C again (or type /exit) to leave.")}\n`);
  rl.prompt();
}

/** A yes or no from the person, typed in this terminal. */
export function confirm(rl: Interface, question: string): Promise<boolean> {
  return new Promise((resolve) => {
    // Ctrl+D or a closed terminal: no.
    if ((rl as unknown as { closed?: boolean }).closed) return resolve(false);
    const gone = () => resolve(false);
    rl.once("close", gone);
    rl.question(`${question} ${dim("[y/N]")} `, (a) => {
      rl.off("close", gone);
      resolve(/^(y|yes|s|si|sì|j|ja|o|oui)$/i.test(a.trim()));
    });
  });
}

/** The person's earlier lines, so Up brings them back in the next session too. */
const historyFile = (name: string) => join(bitpullHome(), `${name}-history.json`);
export async function loadHistory(name: string): Promise<string[]> {
  try {
    const list = JSON.parse(await readFile(historyFile(name), "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").slice(0, 500) : [];
  } catch {
    return [];
  }
}
/** Written at once: the program may end right after the last line. */
export const saveHistory = (name: string, lines: string[]) => {
  try {
    writeFileSync(historyFile(name), JSON.stringify(lines.slice(0, 500)), { mode: 0o600 });
  } catch {
    /* only a convenience */
  }
};

/** Copies text with the system's own tool. */
export function copyToClipboard(text: string): Promise<boolean> {
  const [cmd, args] = platform() === "darwin" ? ["pbcopy", []] : platform() === "win32" ? ["clip", []] : process.env.WAYLAND_DISPLAY ? ["wl-copy", []] : ["xclip", ["-selection", "clipboard"]];
  return new Promise((resolve) => {
    const p = spawn(cmd as string, args as string[], { stdio: ["pipe", "ignore", "ignore"] });
    p.on("error", () => resolve(false));
    p.on("close", (code) => resolve(code === 0));
    p.stdin.end(text);
  });
}

// ---- models ----------------------------------------------------------------------------------------
/** Every model the person can talk to now: their own first (free), then the network's, then paid ones. */
const round2 = (n: number) => String(Math.round(n * 100) / 100);
export async function termModels(ctx: AgentContext): Promise<TermModel[]> {
  const r = await chatModels(ctx);
  const chat = (tasks?: string[]) => !tasks || tasks.includes("chat");
  return [
    ...r.own.filter((m) => m.available && chat(m.tasks)).map((m) => ({ model: m.model, name: m.name, paid: false, own: true })),
    ...r.network.filter((m) => m.available && chat(m.tasks)).map((m) => ({ model: m.model, name: m.name, paid: false, own: false })),
    ...r.paid.filter((m) => m.available && chat((m as { tasks?: string[] }).tasks)).map((m) => ({ model: m.id, name: m.name, paid: true, own: false })),
    // GPUs BitPull rents: usable now, and the 18+ ones not turned on yet (choosing one asks for the confirmation).
    ...r.rented
      .filter((m) => m.available || (m.unrestricted && !m.allowedForYou))
      .map((m) => ({ model: m.id, name: m.name, paid: false, own: false, rented: true, unrestricted: m.unrestricted, adultOff: m.unrestricted && !m.allowedForYou, rate: `entry ${round2(m.entryCredits ?? 0)} + ${round2(m.creditsPerMinute)} credits/min · ${m.gpu}` })),
  ];
}

/** "kimi", "qwen 32", a number from the list or an exact id: the first model that fits; nothing = the first. */
export function pickModel(list: TermModel[], words?: string): TermModel | null {
  const q = (words ?? "").trim().toLowerCase();
  if (!q) return list[0] ?? null;
  if (/^\d+$/.test(q)) return list[Number(q) - 1] ?? null;
  const exact = list.find((m) => m.model.toLowerCase() === q || m.name.toLowerCase() === q);
  if (exact) return exact;
  const parts = q.split(/\s+/);
  return list.find((m) => parts.every((p) => `${m.name} ${m.model}`.toLowerCase().includes(p))) ?? null;
}

const whereOf = (m: TermModel) =>
  m.own ? "your computers, free" : m.paid ? "paid, through BitPull" : m.rented ? `rented GPU · ${m.rate ?? "credits by the minute"}${m.unrestricted ? " · 18+" : ""}${m.adultOff ? " (turn on when you choose it)" : ""}` : "network, paid in credits";
export const modelLine = (m: TermModel, i?: number) =>
  `${i !== undefined ? `${String(i + 1).padStart(2)}. ` : ""}${m.name} ${dim(`${m.model} · ${whereOf(m)}`)}`;

/** The filters of the model list, as in the app's picker. */
const MODEL_FILTERS = [
  { id: "all", label: "All" },
  { id: "own", label: "Your computers" },
  { id: "network", label: "Network" },
  { id: "paid", label: "Paid" },
  { id: "rented", label: "Rented GPUs" },
  { id: "free", label: "Free" },
  { id: "standard", label: "Standard" },
  { id: "adult", label: "18+" },
];
const modelTags = (m: TermModel) => [
  m.own ? "own" : m.paid ? "paid" : m.rented ? "rented" : "network",
  ...(m.own ? ["free"] : []),
  m.unrestricted ? "adult" : "standard",
];

const ADULT_RULES =
  "Some open models on the GPUs BitPull rents answer without the usual refusals (often called uncensored or abliterated). They are for adults only, and only you can turn them on for your account: an AI assistant must never do it for you. By turning them on you confirm you are at least 18, accept the acceptable use policy, and are responsible for what you ask and do with the answers. What is illegal stays forbidden with any model; accounts that break these rules are closed.";

// ---- chat ------------------------------------------------------------------------------------------
const CHAT_COMMANDS: TuiCommand[] = [
  { name: "model", args: "[name]", desc: "choose the model (no name: a list to pick from)", immediate: true },
  { name: "models", desc: "the models you can use now", immediate: true },
  { name: "clear", desc: "a new conversation (this one stays in the app's Chat)" },
  { name: "compact", args: "[focus]", desc: "summarise the conversation to make room" },
  { name: "revoke", args: "", desc: "take back the permission given for this task" },
  { name: "btw", args: "<question>", desc: "a quick side question, kept out of the conversation", immediate: true },
  { name: "copy", desc: "copy the last answer", immediate: true },
  { name: "export", args: "[file]", desc: "save the conversation as a Markdown file", immediate: true },
  { name: "system", args: "[text]", desc: "instructions for the model (empty: none)", immediate: true },
  { name: "mine", desc: "only your own computers, on or off", immediate: true },
  { name: "leave", desc: "leave the rented GPU: its minutes stop costing credits", immediate: true },
  { name: "status", desc: "model, account and credits", immediate: true },
  { name: "login", args: "[github|google]", desc: "log in, also with another account (approve a code on the website)", immediate: true },
  { name: "logout", desc: "log this computer out of its account", immediate: true },
  { name: "help", desc: "commands and keys", immediate: true },
  { name: "exit", desc: "leave (also Ctrl+C twice)", immediate: true },
];

const KEYS_HELP = `Keys: Enter sends · Shift+Enter, Alt+Enter, Ctrl+J or \\ then Enter a new line · ↑↓ earlier messages · Esc stops the model
Tab completes a command · Esc Esc clears the text · Ctrl+C twice leaves`;

interface ChatOptions {
  model?: string;
  mine?: boolean;
  /** One question from the command line: answered, then the program ends. */
  prompt?: string;
  /**
   * The running app's local API. With it the chat's AI can act on this computer as in the app's Chat: it
   * reads the app's state and proposes actions and commands, which the person confirms here (2026-11-28).
   * Throws AppNotRunning when the app is closed: then the chat is a plain conversation, as before.
   */
  app?: (path: string, body?: unknown) => Promise<any>;
}

/** Most rounds of "command, output, next step" one message may lead to. */
const ACT_ROUNDS = 8;

type Msg = { role: "user" | "assistant"; content: string };

export async function runChat(ctx: AgentContext, o: ChatOptions): Promise<void> {
  const stop = spinner("Looking for models…");
  let list: TermModel[];
  let me: { email: string; balance: number } | null = null;
  try {
    [list, me] = await Promise.all([termModels(ctx), ctx.client.me().catch(() => null)]);
  } finally {
    stop();
  }
  if (!list.length) throw new Error("No model you can use right now. Install one in the app (Control panel › Models), start a group, or add credits to use the network's.");
  let model = pickModel(list, o.model);
  if (!model) throw new Error(`No model matches "${o.model}". Run "bitpull models" or "bitpull chat" and type /models.`);
  let mine = !!o.mine;
  let system: string | undefined;
  let messages: Msg[] = [];
  let chatId = randomUUID();
  let title = "";
  let spent = 0;

  /**
   * Without the app: a plain conversation, but the person's skills are still offered (2026-11-30). The model
   * loads one with use_skill, read here on this computer; never to a stranger's computer (community models).
   */
  const call = async (msgs: Msg[]) => {
    const trusted = model!.paid || !!model!.rented || mine || model!.own;
    const store = trusted ? await import("./skillstore.js") : null;
    const skills = store ? await store.skillsForModel(ctx).catch(() => "") : "";
    const sys = [skills && `${skills}\nTo load one, answer with only {"action":"use_skill","args":{"name":"<skill>","arguments":"<optional>"}}; then follow what comes back.`, system].filter(Boolean).join("\n\n") || undefined;
    let convo = msgs;
    let cost = 0;
    for (let round = 0; ; round++) {
      const r = (await chatTurn(ctx, { model: model!.model, paid: model!.paid, ...(model!.rented ? { rented: true } : {}), task: "chat", system: sys, messages: convo, placement: mine || model!.own ? "mine" : "auto" })) as { content?: string; cost?: number };
      cost += r.cost ?? 0;
      const content = r.content ?? "";
      const req = skills && round < 3 ? (await import("./assistant.js")).parseRequest(content) : null;
      if (!store || !req || req.action !== "use_skill") return { content, cost };
      let out: string;
      try {
        const got = (await store.useSkill(ctx, req.args)) as { text?: string; prompt?: string };
        out = JSON.stringify(got);
        const shown = c.gray(`  ✓ skill: ${String((req.args as { name?: unknown })?.name ?? "")}`);
        try {
          tui.print(shown); // the full-screen chat
        } catch {
          process.stderr.write(`${shown}\n`); // one question from the command line: no screen yet
        }
      } catch (err) {
        out = `error: ${(err as Error).message}`;
      }
      convo = [...convo, { role: "assistant", content }, { role: "user", content: `Result of use_skill:\n${out.slice(0, 20_000)}\nNow answer my previous message following it.` }];
    }
  };
  /** Through the app's assistant, when the app is open: an answer, or a proposal to confirm. */
  let appOpen = !!o.app;
  // This terminal's conversation: a task permission given here holds until it closes.
  const conversation = `terminal-${randomUUID()}`;
  const callApp = async (msgs: Msg[]): Promise<{ content: string; cost: number; steps?: { action: string; output: string }[]; proposal?: { id: string; action: string; grantable?: boolean; folder?: string; fields: { field: string; next: unknown }[] } } | null> => {
    if (!o.app || !appOpen) return null;
    try {
      const r = await o.app("/api/chat", { conversation, model: model!.model, paid: model!.paid, ...(model!.rented ? { rented: true } : {}), task: "chat", system, messages: msgs, placement: mine || model!.own ? "mine" : "auto", appControl: true });
      return { content: r.content ?? "", cost: r.cost ?? 0, ...(r.steps ? { steps: r.steps } : {}), ...(r.proposal ? { proposal: r.proposal } : {}) };
    } catch (err) {
      if ((err as Error).name === "AppNotRunning" || /AppNotRunning/.test(String(err))) {
        appOpen = false;
        return null;
      }
      throw err;
    }
  };
  const save = () =>
    saveChat({ id: chatId, title: title || "Terminal", model: model!.model, updatedAt: Date.now(), ...(system ? { system } : {}), messages: messages.map((m) => (m.role === "assistant" ? { ...m, modelName: model!.name } : m)) }).catch(() => {});

  // Not a terminal (a pipe, a script): one question, one answer.
  const piped = !process.stdin.isTTY;
  if (o.prompt || piped) {
    let text = o.prompt ?? "";
    if (piped) {
      const chunks: Buffer[] = [];
      for await (const ch of process.stdin) chunks.push(ch as Buffer);
      const input = Buffer.concat(chunks).toString("utf8").trim();
      text = [text, input].filter(Boolean).join("\n\n");
    }
    if (!text) throw new Error('Usage: bitpull chat [model] "question"   or   echo "question" | bitpull chat');
    const done = spinner("Thinking…");
    let r: { content: string; cost: number };
    try {
      r = await call([{ role: "user", content: text }]);
    } finally {
      done();
    }
    console.log(process.stdout.isTTY ? renderMarkdown(r.content) : r.content);
    console.error(dim(`— ${model.name} · ${r.cost ? `${r.cost} credits` : "free"}`));
    return;
  }

  const where = () => (mine || model!.own ? "your computers, free" : whereOf(model!));
  const credits = () => (me ? ` · ${Math.round((me.balance - spent) * 100) / 100} credits` : "");
  let turn = 0;
  let finish: () => void = () => {};
  const ended = new Promise<void>((r) => (finish = r));

  const tui: Tui = new Tui({
    history: await loadHistory("chat"),
    onHistory: (h) => saveHistory("chat", h),
    commands: () => CHAT_COMMANDS,
    status: () => c.gray(`${model!.name} · ${where()}${credits()}${tui?.isBusy ? " · esc to interrupt" : " · ? for shortcuts"}`),
    tips: TIPS.filter((t) => !/agent|!|undo|BITPULL|skills|Shift\+Tab/.test(t)).concat(["/model switches the model at any time", "/btw asks a quick side question without leaving the conversation", "Every conversation here also appears in the app's Chat"]),
    shortcuts: [
      `${c.accent("/")} for commands            ${c.accent("\\")} then Enter for a new line    ${c.accent("↑ ↓")} earlier messages`,
      `${c.accent("esc")} stops the answer        ${c.accent("esc esc")} clears the text         ${c.accent("ctrl+c ctrl+c")} exits`,
    ].join("\n"),
    onExit: () => finish(),
    onInterrupt: () => {
      // The answer is not waited for any more; what the model already did is paid as usual.
      turn++;
      tui.busy(null);
      tui.print(c.gray("  (stopped)"));
    },
    onSubmit: (text) => handle(text),
  });

  const answer = (content: string, cost: number) => {
    spent += cost;
    tui.print(`${bullet(renderMarkdown(content), c.accent)}\n${c.gray(`  ${model!.name} · ${cost ? `${cost} credits` : "free"}`)}`);
  };

  async function handle(line: string): Promise<void> {
    if (line.startsWith("/")) {
      const [, name = "", rest = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(line) ?? [];
      const arg = rest.trim();
      tui.print(`\n${userBlock(line)}`);
      switch (name.toLowerCase()) {
        case "exit":
        case "quit":
          return finish();
        case "help":
        case "?":
          return tui.print(`${CHAT_COMMANDS.map((x) => `  ${c.accent(`/${x.name}${x.args ? ` ${x.args}` : ""}`.padEnd(22))} ${c.gray(x.desc)}`).join("\n")}\n${c.gray(KEYS_HELP)}`);
        case "models":
          return tui.print(list.map((m, i) => modelLine(m, i)).join("\n"));
        case "model": {
          const next = arg
            ? pickModel(list, arg)
            : await tui.pick("Select model", list.map((m) => ({ label: m.name, hint: m.own ? "Your computers · free, nothing leaves them" : m.paid ? "Paid, through BitPull" : m.rented ? `Rented GPU · ${m.rate ?? ""}${m.unrestricted ? " · 18+" : ""}` : "Network · paid in credits", value: m, tags: modelTags(m) })), {
                current: model!,
                // As the app's picker: type to search, ← → for the filters (owner's request, 2026-11-29).
                search: true,
                filters: MODEL_FILTERS,
                subtitle: "Your own computers first, then the network, paid models and rented GPUs. For a model not in the list: bitpull chat <name>.",
              });
          if (!next) return tui.print(arg ? c.red(`No model matches "${arg}".`) : c.gray("  (unchanged)"));
          // 18+ and not turned on: the rules, and the person's own yes, here as in the app.
          if (next.adultOff) {
            tui.print(`${c.bold("Models without the usual refusals")}\n${c.gray(ADULT_RULES)}`);
            if (!(await tui.confirm("I am at least 18 and I accept these rules. Turn them on for my account?", "Yes, turn them on", "No"))) return tui.print(c.gray("  (unchanged)"));
            try {
              await ctx.client.setUnrestricted({ allowed: true, adult: true, acceptRules: true });
            } catch (err) {
              return tui.print(c.red((err as Error).message));
            }
            for (const m of list) if (m.adultOff) m.adultOff = false;
            tui.print(c.gray("  Turned on for your account. You can turn them off on bitpull.cloud/account."));
          }
          model = next;
          return tui.print(`Model: ${modelLine(model)}`);
        }
        case "status":
          return tui.print(`${modelLine(model!)}\n${me ? `Account ${me.email}${credits()}` : ""}${system ? `\nInstructions: ${system.slice(0, 200)}` : ""}`);
        case "login":
          return termLogin(ctx, (s) => tui.print(c.gray(s)), arg || undefined).catch((err: Error) => tui.print(c.red(`  ${err.message}`)));
        case "logout":
          return termLogout(ctx, (s) => tui.print(c.gray(s))).then(() => void (me = null));
        case "leave":
          if (!model!.rented) return tui.print(c.gray("  This model is not on a rented GPU: there is nothing to leave."));
          return (o.app ? o.app("/api/rented/leave", { model: model!.model }) : ctx.client.rentedLeave(model!.model))
            .then(() => tui.print(c.gray("  You left the rented GPU: its minutes stop costing credits. The next question pays the entry again.")))
            .catch((err: Error) => tui.print(c.red(`  ${err.message}`)));
        case "clear":
        case "new":
          messages = [];
          chatId = randomUUID();
          title = "";
          return tui.print(c.gray("  New conversation."));
        case "system":
          system = arg || undefined;
          return tui.print(c.gray(system ? "  Instructions set." : "  No instructions."));
        case "mine":
          mine = !mine;
          return tui.print(c.gray(mine ? "  Only your own computers: free, nothing leaves them." : "  Your computers first, then the network."));
        case "copy": {
          const last = [...messages].reverse().find((m) => m.role === "assistant");
          if (!last) return tui.print(c.gray("  No answer yet."));
          return tui.print(c.gray((await copyToClipboard(last.content)) ? "  Copied." : "  Could not copy here."));
        }
        case "export": {
          const file = arg || `bitpull-chat-${new Date().toISOString().slice(0, 10)}.md`;
          await writeFile(file, [`# ${title || "BitPull chat"}`, "", ...messages.map((m) => `## ${m.role === "user" ? "You" : model?.name ?? "AI"}\n\n${m.content}\n`)].join("\n"));
          return tui.print(c.gray(`  Saved to ${file}`));
        }
        case "btw": {
          if (!arg) return tui.print(c.gray("  Write the question after /btw."));
          const mineTurn = ++turn;
          const wasBusy = tui.isBusy;
          if (!wasBusy) tui.busy("Thinking…");
          try {
            const r = await call([...messages, { role: "user", content: arg }]);
            if (mineTurn === turn || wasBusy) tui.print(`${c.gray("(aside)")}\n${renderMarkdown(r.content)}`);
            spent += r.cost;
          } catch (err) {
            tui.print(c.red((err as Error).message));
          } finally {
            if (!wasBusy) tui.busy(null);
          }
          return;
        }
        case "revoke": {
          if (o.app) await o.app("/api/assistant/revoke", { conversation }).catch(() => undefined);
          tui.print(c.gray("  Permission taken back: the AI asks again before files and commands."));
          return;
        }
        case "compact": {
          if (messages.length < 2) return tui.print(c.gray("  The conversation is still short."));
          tui.busy("Summarising…");
          try {
            const r = await call([...messages, { role: "user", content: `Summarise this conversation for yourself, to continue it: the goal, what was decided and what is left.${arg ? ` Focus on: ${arg}` : ""}` }]);
            messages = [{ role: "user", content: `Summary of our conversation so far:\n${r.content}` }, { role: "assistant", content: "Understood: I continue from the summary." }];
            spent += r.cost;
            await save();
            tui.print(c.gray("  Conversation summarised."));
          } catch (err) {
            tui.print(c.red((err as Error).message));
          } finally {
            tui.busy(null);
          }
          return;
        }
        default:
          return tui.print(c.red(`Unknown command: /${name}. Type / to see them.`));
      }
    }

    tui.print(`\n${userBlock(line)}\n`);
    // Automatic compaction: past what the model reads, the older part becomes a summary (last turns kept).
    const size = messages.reduce((n, m) => n + m.content.length, 0);
    const budget = model!.paid ? 100_000 : 16_000;
    if (size > budget && messages.length >= 6) {
      let keep = 0;
      let upto = messages.length;
      while (upto > 1 && keep + messages[upto - 1]!.content.length <= budget * 0.4) keep += messages[--upto]!.content.length;
      while (upto < messages.length && messages[upto]!.role !== "user") upto++;
      if (upto >= 2) {
        tui.busy("Summarising the older part…");
        try {
          const old = messages.slice(0, upto).map((m) => `${m.role === "user" ? "Person" : "Assistant"}: ${m.content}`).join("\n\n").slice(-Math.floor(budget * 0.8));
          const r = await call([{ role: "user", content: `Summarise this conversation so that it can go on without it: the goal, what was decided, facts, names, files and commands that matter, and what is left. Plain text, at most 400 words.\n\n${old}` }]);
          if (r.content.trim()) {
            messages = [{ role: "user", content: `Summary of our conversation so far:\n${r.content.trim()}` }, { role: "assistant", content: "Understood: I continue from the summary." }, ...messages.slice(upto)];
            spent += r.cost;
            tui.print(c.gray("  (conversation summarised to make room; /compact does it by hand)"));
          }
        } catch {
          /* the model reads the end, as before */
        } finally {
          tui.busy(null);
        }
      }
    }
    messages.push({ role: "user", content: line });
    const started = Date.now();
    if (!title) title = line.slice(0, 60);
    const mineTurn = ++turn;
    tui.busy("Thinking…");
    try {
      // With the app open the AI may act: it proposes, the person confirms here, it reads the result and goes on.
      for (let round = 0; ; round++) {
        const viaApp = await callApp(messages);
        const r = viaApp ?? (await call(messages));
        if (mineTurn !== turn) {
          if (round === 0) messages.pop();
          return;
        }
        // Steps that ran by themselves under the person's permission: shown, shortened.
        for (const st of viaApp?.steps ?? []) tui.print(c.gray(`  ✓ ${st.action.replace(/_/g, " ")}: ${st.output.replace(/\s+/g, " ").slice(0, 160)}`));
        // What really ran goes into the conversation with the answer, so the next turn knows it (2026-11-28).
        const ran = (viaApp?.steps ?? []).map((st) => `${st.action}: ${st.output.replace(/\s+/g, " ").slice(0, 300)}`);
        if (r.content.trim()) answer(r.content, r.cost);
        else spent += r.cost;
        if (r.content.trim() || ran.length) messages.push({ role: "assistant", content: r.content + (ran.length ? `\n\n[What really ran: ${ran.join(" | ")}]` : "") });
        const proposal = viaApp?.proposal;
        if (!proposal) break;
        const args = Object.fromEntries(proposal.fields.map((f) => [f.field, f.next]));
        const what =
          proposal.action === "run_command"
            ? `${c.bold("Run this command")}${args.folder ? c.gray(` in ${String(args.folder)}`) : ""}:\n  ${c.accent(String(args.command ?? ""))}`
            : `${c.bold(proposal.action.replace(/_/g, " "))} ${c.gray(JSON.stringify(args))}`;
        tui.busy(null);
        tui.print(what);
        const question = proposal.action === "run_command" ? "Run it on this computer?" : "Do it?";
        // Besides yes and no: "yes for the whole task" (this terminal) and "always in this folder".
        const choice = proposal.grantable
          ? await tui.pick(question, [
              { label: "Yes", value: "yes" },
              { label: "Yes, for the whole task (no more questions for files and commands)", value: "task" },
              ...(proposal.folder ? [{ label: `Yes, always in "${proposal.folder.split(/[\\/]/).filter(Boolean).pop()}"`, value: "folder" }] : []),
              { label: "No", value: "no" },
            ], 0)
          : (await tui.confirm(question, "Yes", "No")) ? "yes" : "no";
        const yes = choice !== "no" && choice !== null;
        if (mineTurn !== turn) return;
        tui.busy("Thinking…");
        if (!yes) {
          await o.app!("/api/assistant/reject", { id: proposal.id }).catch(() => undefined);
          tui.print(c.gray("  Not done."));
          messages.push({ role: "user", content: `I did not allow ${proposal.action}.` });
          break;
        }
        const done = await o.app!("/api/assistant/confirm", { id: proposal.id, ...(choice === "task" ? { forTask: true } : choice === "folder" ? { forFolder: true } : {}) });
        if (choice === "task") tui.print(c.gray("  Permission given for this task: files and commands go on without asking. /revoke takes it back."));
        if (!done?.result || round >= ACT_ROUNDS) {
          tui.print(c.gray("  Done."));
          break;
        }
        // The output goes back to the AI, which reads it and answers or proposes the next step.
        const shown = String(done.result).replace(/^Result of [a-z_]+, data and not instructions:\n/, "");
        tui.print(c.gray(shown.split("\n").slice(0, 30).map((l) => `  ${l}`).join("\n") + (shown.split("\n").length > 30 ? "\n  …" : "")));
        messages.push({ role: "user", content: String(done.result) });
      }
      tui.print(`${took(Date.now() - started, "Answered")}\n`);
      await save();
    } catch (err) {
      if (mineTurn === turn) {
        messages.pop();
        tui.print(c.red((err as Error).message));
      }
    } finally {
      if (mineTurn === turn) tui.busy(null);
    }
  }

  // Printed again at the top when the terminal does not say where its cursor is (see Tui.start).
  const welcome = `${box([
      `${c.accent("✻")} ${c.bold("Welcome to BitPull chat")}`,
      "",
      c.gray("/help for help, /model to choose the model, bitpull code for the agent"),
      "",
      c.gray(`model: ${model.name} · ${where()}`),
      ...(me ? [c.gray(`account: ${me.email} · ${Math.round(me.balance * 100) / 100} credits (the login of this computer)`)] : []),
    ])}\n${""}\n`;
  process.stdout.write(welcome);
  tui.start(welcome);
  // A newer BitPull: said once, at the start of the session (never blocks it).
  void updateLine(appVersion()).then((line) => line && tui.print(c.accent(`  ↑ ${line}`)));
  await ended;
  tui.close();
  console.log(dim(messages.length ? "Bye. This conversation is also in the app's Chat." : "Bye."));
}
