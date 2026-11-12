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
export async function termModels(ctx: AgentContext): Promise<TermModel[]> {
  const r = await chatModels(ctx);
  const chat = (tasks?: string[]) => !tasks || tasks.includes("chat");
  return [
    ...r.own.filter((m) => m.available && chat(m.tasks)).map((m) => ({ model: m.model, name: m.name, paid: false, own: true })),
    ...r.network.filter((m) => m.available && chat(m.tasks)).map((m) => ({ model: m.model, name: m.name, paid: false, own: false })),
    ...r.paid.filter((m) => m.available && chat((m as { tasks?: string[] }).tasks)).map((m) => ({ model: m.id, name: m.name, paid: true, own: false })),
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

export const modelLine = (m: TermModel, i?: number) =>
  `${i !== undefined ? `${String(i + 1).padStart(2)}. ` : ""}${m.name} ${dim(`${m.model} · ${m.own ? "your computers, free" : m.paid ? "paid, through BitPull" : "network, paid in credits"}`)}`;

// ---- chat ------------------------------------------------------------------------------------------
const CHAT_COMMANDS: TuiCommand[] = [
  { name: "model", args: "[name]", desc: "choose the model (no name: a list to pick from)", immediate: true },
  { name: "models", desc: "the models you can use now", immediate: true },
  { name: "clear", desc: "a new conversation (this one stays in the app's Chat)" },
  { name: "compact", args: "[focus]", desc: "summarise the conversation to make room" },
  { name: "btw", args: "<question>", desc: "a quick side question, kept out of the conversation", immediate: true },
  { name: "copy", desc: "copy the last answer", immediate: true },
  { name: "export", args: "[file]", desc: "save the conversation as a text file", immediate: true },
  { name: "system", args: "[text]", desc: "instructions for the model (empty: none)", immediate: true },
  { name: "mine", desc: "only your own computers, on or off", immediate: true },
  { name: "status", desc: "model, account and credits", immediate: true },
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
}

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

  const call = async (msgs: Msg[]) => {
    const r = (await chatTurn(ctx, { model: model!.model, paid: model!.paid, task: "chat", system, messages: msgs, placement: mine || model!.own ? "mine" : "auto" })) as { content?: string; cost?: number };
    return { content: r.content ?? "", cost: r.cost ?? 0 };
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

  const where = () => (mine || model!.own ? "your computers, free" : model!.paid ? "paid, through BitPull" : "network, paid in credits");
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
            : await tui.pick("Select model", list.map((m) => ({ label: m.name, hint: m.own ? "Your computers · free, nothing leaves them" : m.paid ? "Paid, through BitPull" : "Network · paid in credits", value: m })), {
                current: model!,
                subtitle: "Your own computers come first, then the network, then paid models. For a model not in the list: bitpull chat <name>.",
              });
          if (!next) return tui.print(arg ? c.red(`No model matches "${arg}".`) : c.gray("  (unchanged)"));
          model = next;
          return tui.print(`Model: ${modelLine(model)}`);
        }
        case "status":
          return tui.print(`${modelLine(model!)}\n${me ? `Account ${me.email}${credits()}` : ""}${system ? `\nInstructions: ${system.slice(0, 200)}` : ""}`);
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
          const file = arg || `bitpull-chat-${new Date().toISOString().slice(0, 10)}.txt`;
          await writeFile(file, messages.map((m) => `${m.role === "user" ? "> " : ""}${m.content}`).join("\n\n") + "\n");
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
    messages.push({ role: "user", content: line });
    const started = Date.now();
    if (!title) title = line.slice(0, 60);
    const mineTurn = ++turn;
    tui.busy("Thinking…");
    try {
      const r = await call(messages);
      if (mineTurn !== turn) {
        messages.pop();
        return;
      }
      messages.push({ role: "assistant", content: r.content });
      answer(r.content, r.cost);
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

  console.log(
    box([
      `${c.accent("✻")} ${c.bold("Welcome to BitPull chat")}`,
      "",
      c.gray("/help for help, /model to choose the model, bitpull code for the agent"),
      "",
      c.gray(`model: ${model.name} · ${where()}`),
      ...(me ? [c.gray(`account: ${me.email} · ${Math.round(me.balance * 100) / 100} credits (the login of this computer)`)] : []),
    ]),
  );
  console.log("");
  tui.start();
  await ended;
  tui.close();
  console.log(dim(messages.length ? "Bye. This conversation is also in the app's Chat." : "Bye."));
}
