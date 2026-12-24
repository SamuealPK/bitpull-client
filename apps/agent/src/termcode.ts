import { appVersion, updateLine } from "./updatenote.js";
import { spawn } from "node:child_process";
import { readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { authorisedFolder, bitpullHome, saveConfig, type Config } from "./config.js";
import { ProjectManager, type ProjectEvent } from "./projects.js";
import { openInBrowser } from "./setup.js";
import { expandSkill, listSkills, SkillTrustError, trustSkill } from "./quick.js";
import { copyToClipboard, dim, loadHistory, modelLine, pickModel, saveHistory, spinner, termModels, type TermModel } from "./termchat.js";
import { box, bullet, c, changeSummary, renderDiff, renderMarkdown, renderPlainDiff, result, TIPS, took, userBlock } from "./termrender.js";
import type { AgentContext } from "./tools.js";
import { Tui, type TuiCommand } from "./tui.js";
import { termLogin, termLogout } from "./termlogin.js";
import { stats } from "./stats.js";

/**
 * The agent of Projects in the terminal, on the folder the person is in: "bitpull code".
 * The same agent, modes, approvals, limits and undo as in the app; approvals are chosen here by the
 * person, so it runs only in a real terminal, never from a script or another program.
 */

const PROMPTS: Record<string, string> = {
  review: "Review the changes in this project that are not committed yet (git diff), or the files I name. List real problems first: bugs, security, missing error handling, then smaller things. Do not change files.",
  "security-review": "Do a security review of the changes not committed yet (git diff): injection, secrets in code, unsafe input handling, permissions, dependencies. Explain each problem and how to fix it. Do not change files.",
  simplify: "Look at the recently changed code for duplication, needless complexity and dead code, and simplify it without changing what it does. Then run the tests.",
  verify: "Check that the work done so far really works: build it, run the tests and, where possible, run the program. Report what passed and what failed.",
  debug: "Help me find the cause of a problem. Reproduce it first, read the relevant code and logs, form a hypothesis, check it, then fix it.",
  init: "Create (or improve, if it exists) an instruction file for this project named BITPULL.md in the project's root: what the project is, how to install, build, test and run it, the layout of the folders, and the rules for the code style that you can see. Keep it short and exact.",
};

const BUILTIN: TuiCommand[] = [
  { name: "mode", args: "[ask|edits|auto]", desc: "what the agent may do without asking (also Shift+Tab)", immediate: true },
  { name: "model", desc: "the model of this conversation (another one: /clear then choose)", immediate: true },
  { name: "review", args: "[focus]", desc: "review the changes for bugs and problems" },
  { name: "security-review", desc: "look for security problems in the changes" },
  { name: "simplify", args: "[target]", desc: "simplify the recently changed code" },
  { name: "verify", desc: "check that the work really works: build, tests, run" },
  { name: "debug", args: "[problem]", desc: "find the cause of a problem step by step" },
  { name: "init", desc: "write an instruction file for this project (BITPULL.md)" },
  { name: "plan", args: "[description]", desc: "plan first, without changing files" },
  { name: "multitask", args: "<request>", desc: "split a big request among sub-agents working at the same time, each in its own copy" },
  { name: "subagents", args: "[auto|same|ask]", desc: "which models sub-agents use: chosen by BitPull, always yours, or asked every time", immediate: true },
  { name: "compact", args: "[focus]", desc: "summarise the conversation to make room" },
  { name: "btw", args: "<question>", desc: "a side question, kept out of the conversation", immediate: true },
  { name: "recap", desc: "what was done and what is left", immediate: true },
  { name: "export", args: "[file]", desc: "save the conversation as a Markdown file", immediate: true },
  { name: "copy", desc: "copy the agent's last answer", immediate: true },
  { name: "todos", desc: "the agent's list of steps for this request", immediate: true },
  { name: "memory", desc: "where the instructions and memories it follows are", immediate: true },
  { name: "add-dir", args: "<folder>", desc: "let the agent also work in another folder, for this session", immediate: true },
  { name: "usage", args: "[days]", desc: "what the AI wrote for you, with which models, for how much (also /stats)", immediate: true },
  { name: "context", desc: "how full the conversation is", immediate: true },
  { name: "undo", desc: "put the project back as it was before the agent's changes" },
  { name: "diff", desc: "the changes not committed (git diff)", immediate: true },
  { name: "clear", desc: "a new conversation (the model can be chosen again)" },
  { name: "resume", desc: "go on with an earlier conversation of this folder" },
  { name: "skills", desc: "your custom commands", immediate: true },
  { name: "status", desc: "model, mode, limits and use", immediate: true },
  { name: "login", args: "[github|google]", desc: "log in, also with another account (approve a code on the website)", immediate: true },
  { name: "logout", desc: "log this computer out of its account", immediate: true },
  { name: "help", desc: "commands and keys", immediate: true },
  { name: "exit", desc: "leave (also Ctrl+C twice)", immediate: true },
];

const NOTES: Record<string, string> = {
  command_ended: "exit code {code}",
  command_timeout: "the command took too long and was stopped",
  undone: "the project is back as it was",
  refused: "refused",
  limit_steps: "limit of steps reached",
  limit_minutes: "limit of minutes reached",
  limit_credits: "limit of credits reached",
  compacted: "conversation summarised",
  compacted_clm: "old results no longer needed left out (CLM)",
  format_retry: "the model answered in words: asked again for an action",
  access_reminder: "reminded the model that it works on this computer",
  memory_project: "remembered in the project's instructions: {code}",
  memory_all: "remembered for all your projects: {code}",
  memory_refused: "not remembered",
  hook: "hook {code}",
  restarted: "BitPull restarted: the agent is back with its history",
  diagnostics: "the language server reports {code} errors in the file just changed: the agent fixes them",
  plan_only: "plan mode: {code} not done (switch mode with shift+tab, then ask it to carry out the plan)",
  delegated: "started a sub-agent: {code}",
  sub_fallback: "the lighter model stopped, the main one goes on: {code}",
  delegated_done: "all {code} sub-agents finished",
  merged_agents: "{code}",
  context_pr: "added the pull request: description and changes",
  context_git: "added the project's git: branch, changes, commits and diff",
  context_web: "read the page {code}",
  context_web_search: "this answer may search the web (each search is paid in credits)",
  web_search_unsupported: "this model cannot search the web",
  context_docs: "searched the documentation {code}",
};

const VERBS: Record<string, string> = { list_dir: "List", read_file: "Read", search: "Search", write_file: "Write", edit_file: "Update", run: "Run", serve: "Serve", look: "Look", click: "Click", type: "Type", scroll: "Scroll", screenshot: "Screenshot" };
const MODES = ["ask", "edits", "auto", "plan"] as const;
type Mode = (typeof MODES)[number];
const MODE_LINE: Record<Mode, string> = { ask: "⏵ ask before every change", edits: "⏵⏵ accept edits on", auto: "⏵⏵ auto mode on", plan: "⏸ plan mode on: it only reads, then writes a plan" };
const BUSY = new Set(["running", "waiting", "paused", "limit"]);

const SHORTCUTS = [
  `${c.accent("/")} for commands            ${c.accent("!")} for a command run here     ${c.accent("\\")} then Enter for a new line`,
  `${c.accent("shift+tab")} changes the mode   ${c.accent("esc")} stops the agent         ${c.accent("esc esc")} clears the text`,
  `${c.accent("↑ ↓")} earlier messages        ${c.accent("ctrl+c ctrl+c")} exits            ${c.accent("ctrl+l")} clears the screen`,
].join("\n");

interface CodeOptions {
  model?: string;
  mode?: string;
  prompt?: string;
}

type DelegatePending = {
  id: string;
  parts?: { title: string; model: string }[];
  models?: { key: string; name: string; own: boolean; paid: boolean; leaves: boolean; upTo: number }[];
};

type View = {
  status: string;
  events: ProjectEvent[];
  total: number;
  pending: { id: string; type: string; path?: string; diff?: string; before?: string; after?: string; command?: string; cwd?: string; risk?: string } | null;
  /** Sub-agents that wait for the person. */
  waiting?: { id: string; title: string; status: string }[];
  used: { steps: number; minutes: number; credits: number };
  limits: { steps: number; minutes: number; credits: number };
  changes: { path: string; diff: string }[];
};

export async function runCode(cfg: Config, ctx: AgentContext, o: CodeOptions): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('"bitpull code" asks you to approve changes: run it yourself in a terminal (not from a script or another program).');
  let mode: Mode = (o.mode ?? "ask") as Mode;
  if (!MODES.includes(mode)) throw new Error("--mode is ask, edits, auto or plan");

  const stop = spinner("Looking for models…");
  let list: TermModel[];
  let me: { email: string; balance: number } | null = null;
  try {
    [list, me] = await Promise.all([termModels(ctx), ctx.client.me().catch(() => null)]);
  } finally {
    stop();
  }
  let model = pickModel(list, o.model);
  if (!model) throw new Error(list.length ? `No model matches "${o.model}". Run "bitpull models".` : "No model you can use right now. Install one in the app (Control panel › Models), start a group, or add credits to use the network's.");

  const here = await realpath(process.cwd());
  let folder = await authorisedFolder(cfg, here);
  let finish: () => void = () => {};
  const ended = new Promise<void>((r) => (finish = r));
  // "!" runs in this terminal anyway: here it does not depend on the dashboard's terminal switch.
  const local: AgentContext = { ...ctx, config: { ...cfg, terminal: { enabled: true } } };
  // The preview of a site opens in the system browser, where the AI still sees, clicks and types.
  const pm = new ProjectManager(local, {
    // Kept between one "bitpull code" and the next: /resume opens them again.
    persist: process.env.BITPULL_NO_PERSIST !== "1",
    savedIn: join(bitpullHome(), "terminal-agents"),
    openPreview: (url) => openInBrowser(url),
    // Into the person's real settings, not this session's copy (which has the terminal turned on).
    saveSubagents: async (settings) => {
      cfg.subagents = settings;
      await saveConfig(cfg);
    },
  });
  let session: { id: string } | null = null;
  let remoteConfirmed = false;
  let cursor = 0;
  let following = false;
  let started = 0;
  const shownDiffs = new Map<string, string>();
  let skillCommands: TuiCommand[] = [];

  const tui: Tui = new Tui({
    history: await loadHistory("code"),
    onHistory: (h) => saveHistory("code", h),
    bang: true,
    commands: () => [...BUILTIN, ...skillCommands],
    status: () => `${(mode === "auto" ? c.orange : mode === "edits" ? c.accent : c.gray)(MODE_LINE[mode])} ${c.gray("(shift+tab to cycle)")}${tui?.isBusy ? c.gray(" · esc to interrupt") : c.gray(" · ? for shortcuts")}`,
    tips: TIPS,
    shortcuts: SHORTCUTS,
    onExit: () => finish(),
    onInterrupt: () => {
      if (session) pm.stopRun({ id: session.id });
      tui.print(c.gray("  (stopping)"));
    },
    onCycle: () => void setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]!),
    onSubmit: (text) => handle(text),
  });

  async function setMode(next: Mode) {
    if (session) pm.setMode({ id: session.id, mode: next, remoteConfirmed });
    mode = next;
  }

  /** The conversation with the agent, opened with the person's yes when the model is not on their computers. */
  async function open(): Promise<boolean> {
    remoteConfirmed = false;
    if (!model!.own) {
      tui.print(c.yellow(`${model!.name} runs ${model!.paid ? "at the platform's provider" : "on other people's computers"}: the files and output the agent reads leave this computer (files with keys never do).`));
      remoteConfirmed = await tui.confirm("Continue with this model?", "Yes, continue", "No");
      if (!remoteConfirmed) return false;
    }
    session = (await pm.open({ folder, model: model!.model, modelName: model!.name, paid: model!.paid, placement: model!.own ? "mine" : "auto", mode, remoteConfirmed })) as { id: string };
    cursor = 0;
    shownDiffs.clear();
    return true;
  }

  let output = "";
  let running: string | null = null;
  /** What a step did, in a few words under it ("Read 42 lines", "Listed 12 paths"). */
  const summary = async (action: string, path: string): Promise<string> => {
    try {
      const abs = join(folder!, path);
      if (action === "read_file") {
        const st = await stat(abs);
        if (st.size > 2_000_000) return `Read ${Math.round(st.size / 1000)} KB`;
        const n = (await readFile(abs, "utf8")).split("\n").length;
        return `Read ${c.bold(String(n))} lines`;
      }
      if (action === "list_dir") return `Listed ${c.bold(String((await readdir(abs)).length))} paths`;
    } catch {
      /* the step tells its own problem */
    }
    return "";
  };
  const print = async (e: ProjectEvent, v: View) => {
    if (e.kind === "user") return;
    if (e.kind === "assistant") return tui.print(`\n${bullet(renderMarkdown(e.text ?? ""), c.accent)}`);
    // The agent's list of steps, each time it changes.
    if (e.kind === "todo") return tui.print(c.gray((e.text ?? "").split("\n").map((l) => `  ${l}`).join("\n")));
    if (e.kind === "output") {
      output += e.text ?? "";
      return;
    }
    if (e.kind === "action") {
      const verb = VERBS[e.action ?? ""] ?? e.action ?? "";
      const what = e.action === "run" || e.action === "serve" ? (e.text ?? "") : e.action === "search" ? `pattern: "${e.text ?? ""}"` : (e.path ?? e.text ?? "");
      tui.print(`\n${bullet(`${c.bold(verb)}(${what})`, e.action === "run" ? c.orange : e.action === "write_file" || e.action === "edit_file" ? c.green : c.blue)}`);
      if (e.action === "run") {
        running = e.text ?? "";
        output = "";
        tui.busy(`Running ${running.slice(0, 40)}…`);
        return;
      }
      // A change made without asking (accept edits, auto): its summary and its colours.
      if ((e.action === "write_file" || e.action === "edit_file") && e.path) {
        const ch = v.changes.find((x) => x.path === e.path);
        if (ch && shownDiffs.get(e.path) !== ch.diff) {
          shownDiffs.set(e.path, ch.diff);
          tui.print(result(changeSummary(ch.diff, e.path, !ch.diff.split("\n").some((l) => l.startsWith("- ") || l.startsWith("  ")))));
          tui.print(renderPlainDiff(ch.diff));
        }
        return;
      }
      const s = e.path ? await summary(e.action ?? "", e.path) : "";
      if (s) tui.print(result(s));
      return;
    }
    if (e.kind === "preview") return tui.print(`\n${bullet(`${c.bold("Preview")}(${e.text ?? ""})`, c.blue)}\n${result(`open in the browser: ${e.url ?? ""}`)}`);
    if (e.kind === "image") return tui.print(result("picture of the page taken (see it in the browser's preview)"));
    if (e.kind === "error") return tui.print(result(c.red(`${e.code ?? ""}${e.text ? ` ${e.text}` : ""}`)));
    if ((e.code === "command_ended" || e.code === "command_timeout") && running !== null) {
      // The output of a command, short: its first lines and how many more.
      const lines = output.replace(/\s+$/, "").split("\n").filter((l, i, all) => l || i < all.length - 1);
      const head = lines.slice(0, 6).join("\n") || "(no output)";
      tui.print(result(`${head}${lines.length > 6 ? `\n… +${lines.length - 6} lines` : ""}${e.code === "command_timeout" ? "\nthe command took too long and was stopped" : e.text && e.text !== "0" ? `\nexit code ${e.text}` : ""}`, 8));
      running = null;
      output = "";
      tui.busy("Working…");
      return;
    }
    const note = NOTES[e.code ?? ""];
    tui.print(result(note ? note.replace("{code}", e.text ?? "") : (e.code ?? "")));
  };

  /** The sub-agents the agent wants to start, each with the model proposed for it: one yes, or another model for any part. */
  async function answerDelegate(id: string, p: DelegatePending) {
    const parts = p.parts ?? [];
    const picked = parts.map((x) => x.model);
    const modelOf = (key: string) => p.models?.find((m) => m.key === key);
    const cost = (m?: { own: boolean; upTo: number }) => (!m || m.own ? "free, on your computers" : m.upTo ? `up to ${m.upTo} credits, then it asks` : "credits");
    let changed = false;
    for (;;) {
      tui.print(`\n${box([c.bold(`Start ${parts.length} sub-agents`), "", ...parts.flatMap((x, i) => [`  • ${x.title}`, c.gray(`    ${modelOf(picked[i]!)?.name ?? ""} · ${cost(modelOf(picked[i]!))}`)]), "", c.gray("  each in its own copy of the project")], c.yellow)}`);
      const lighter = picked.some((k) => k !== "main");
      const choice = await tui.pick<string>("Start them?", [
        { label: "Yes", value: "yes" },
        ...(lighter ? [{ label: `Yes, all with ${modelOf("main")?.name ?? "my model"}`, value: "main" }] : []),
        ...((p.models?.length ?? 0) > 1 ? [{ label: "Change a model", value: "change" }] : []),
        { label: "No, do the work without sub-agents", hint: "esc", value: "no" },
      ], { footer: "Enter to choose · Esc for no · /subagents sets this for good" });
      if (choice === "change") {
        const i = await tui.pick<number>("Which part?", parts.map((x, k) => ({ label: x.title, hint: modelOf(picked[k]!)?.name, value: k })), {});
        if (i === null) continue;
        const key = await tui.pick<string>(parts[i]!.title, p.models!.map((m) => ({ label: m.name, hint: cost(m), value: m.key })), { current: picked[i]! });
        if (key) {
          changed ||= key !== picked[i];
          picked[i] = key;
        }
        continue;
      }
      if (choice === "main") picked.fill("main");
      const approved = choice === "yes" || choice === "main";
      let leaves = false;
      if (approved && modelOf("main")?.own && picked.some((k) => modelOf(k)?.leaves)) {
        leaves = await tui.confirm("A model you chose is not on your computers: the files those parts read leave this computer. Continue?", "Yes, continue", "No, choose again");
        if (!leaves) continue;
      }
      const remember = approved && changed && choice === "yes" && (await tui.confirm("Use these models next time too, for parts like these?", "Yes, remember", "Only now"));
      pm.approve({ id, action: p.id, approved, ...(approved ? { models: picked, remember, remoteConfirmed: leaves } : {}) });
      return;
    }
  }

  /** One question of the agent, or of one of its sub-agents, answered here by the person. */
  async function answerPending(id: string, p: NonNullable<View["pending"]>) {
    // "Yes to all" given to a sub-agent holds for that sub-agent only.
    const modeFor = async (next: Mode) => {
      if (id === session?.id) return setMode(next);
      pm.setMode({ id, mode: next, remoteConfirmed });
    };
    if (p.type === "write") {
      const created = p.before === undefined || p.before === "";
      tui.print(`\n${box([c.bold(created ? "Create file" : "Edit file"), c.gray(p.path ?? "")], c.yellow)}`);
      tui.print(p.before !== undefined && p.after !== undefined ? renderDiff(p.before, p.after, renderPlainDiff(p.diff ?? "")) : renderPlainDiff(p.diff ?? ""));
      const choice = await tui.pick(`Do you want to ${created ? "create" : "make this edit to"} ${(p.path ?? "").split("/").pop()}?`, [
        { label: "Yes", value: "yes" },
        { label: "Yes, allow all edits during this session", hint: "shift+tab", value: "edits" },
        { label: "No, and tell the agent what to do differently", hint: "esc", value: "no" },
      ], { footer: "Enter to choose · 1-3 · Esc for no" });
      if (choice === "edits") await modeFor("edits");
      pm.approve({ id, action: p.id, approved: choice === "yes" || choice === "edits" });
      if (choice === "no" || choice === null) tui.hint("Refused. Type what the agent should do instead.");
    } else if (p.type === "delegate") {
      await answerDelegate(id, p as DelegatePending);
    } else if (p.type === "merge") {
      const { tasks = [], unfinished = [] } = p as { tasks?: string[]; unfinished?: string[] };
      tui.print(`\n${box([c.bold(`Merge ${tasks.length} sub-agents' work`), "", ...tasks.map((x) => `  • ${x}${unfinished.includes(x) ? c.yellow(" (not finished)") : ""}`), c.gray("  into the project's current branch")], c.yellow)}`);
      const yes = await tui.confirm("Merge now?", "Yes", "No");
      pm.approve({ id, action: p.id, approved: yes });
    } else if (p.type === "memory") {
      const m = p as { memory?: string; scope?: string };
      tui.print(`\n${box([c.bold("Remember"), "", `  ${m.memory ?? ""}`], c.yellow)}`);
      const choice = await tui.pick("Should the agent remember this?", [
        { label: "Yes, for this project", hint: "BITPULL.md", value: "project" },
        { label: "Yes, for all my projects", hint: "~/.bitpull/BITPULL.md", value: "all" },
        { label: "No", hint: "esc", value: "no" },
      ], { footer: "Enter to choose · 1-3 · Esc for no" });
      pm.approve({ id, action: p.id, approved: choice === "project" || choice === "all", scope: choice ?? undefined });
    } else if ((p.type as string) === "folder") {
      const folder = (p as { folder?: string }).folder ?? "";
      tui.print(`\n${box([c.bold("Use another folder"), "", `  ${folder}`, c.gray("  outside this project: the agent may read and change files there")], c.yellow)}`);
      const choice = await tui.pick("Allow it?", [
        { label: "Only for this agent", value: "once" },
        { label: "Always (add it to your projects)", value: "always" },
        { label: "No", hint: "esc", value: "no" },
      ], { footer: "Enter to choose · Esc for no" });
      pm.approve({ id, action: p.id, approved: choice === "once" || choice === "always", scope: choice ?? undefined });
    } else if ((p.type as string) === "site") {
      const site = (p as { site?: string }).site ?? "";
      tui.print(`\n${box([c.bold("Use a site in your browser"), "", `  ${site}`, c.gray("  through BitPull's browser extension; allowed from now on (Control panel › Browser)")], c.yellow)}`);
      const yes = await tui.confirm(`Allow the agent to use ${site}?`, "Yes", "No");
      pm.approve({ id, action: p.id, approved: yes });
    } else if (p.type === "tool") {
      tui.print(`\n${box([c.bold("Use tool"), "", `  ${(p as { tool?: string }).tool ?? ""}`, c.gray(`  ${((p as { args?: string }).args ?? "{}").slice(0, 300)}`)], c.yellow)}`);
      const yes = await tui.confirm("Do you want to use this tool?", "Yes", "No, and tell the agent what to do differently");
      pm.approve({ id, action: p.id, approved: yes });
    } else {
      tui.print(`\n${box([c.bold("Run command"), "", `  ${p.command}`, c.gray(`  in ${p.cwd} · on this computer`), ...(p.risk ? [c.yellow(`  ${p.risk}`)] : [])], c.yellow)}`);
      const choice = await tui.pick("Do you want to proceed?", [
        { label: "Yes", value: "yes" },
        { label: "Yes, and run commands by themselves during this session", hint: "auto mode", value: "auto" },
        { label: "No, and tell the agent what to do differently", hint: "esc", value: "no" },
      ], { footer: "Enter to choose · 1-3 · Esc for no" });
      if (choice === "auto") await modeFor("auto");
      pm.approve({ id, action: p.id, approved: choice === "yes" || choice === "auto" });
      if (choice === "no" || choice === null) tui.hint("Refused. Type what the agent should do instead.");
    }
  }

  /** Follows the agent until it stops: shows what it does, and asks each approval here. */
  async function follow() {
    if (!session || following) return;
    following = true;
    started = Date.now();
    tui.busy("Working…");
    try {
      for (;;) {
        const v = (await pm.state({ id: session.id, after: cursor, wait: 15_000 })) as View;
        for (const e of v.events) await print(e, v);
        cursor = v.total;
        // Its sub-agents' questions come here too: before 0.1.67 nobody saw them, and the job waited for ever.
        for (const w of v.waiting ?? []) {
          const sub = (await pm.state({ id: w.id, after: Number.MAX_SAFE_INTEGER })) as View;
          if (sub.status !== "limit" && !sub.pending) continue;
          tui.print(c.gray(`\n  Sub-agent: ${w.title}`));
          if (sub.status === "limit") {
            if (await tui.confirm(`It used ${sub.used.steps} steps, ${sub.used.minutes} min, ${Math.round(sub.used.credits * 100) / 100} credits: its limit. Continue anyway?`, "Continue", "Stop")) pm.proceed({ id: w.id });
            else pm.stopRun({ id: w.id });
          } else await answerPending(w.id, sub.pending!);
        }
        if (v.waiting?.length) continue;
        if (v.status === "waiting" && v.pending) {
          await answerPending(session.id, v.pending);
          continue;
        }
        if (v.status === "limit") {
          tui.print(c.yellow(`Limit reached: ${v.used.steps} steps, ${v.used.minutes} min, ${Math.round(v.used.credits * 100) / 100} credits used.`));
          if (await tui.confirm("Continue anyway?", "Continue", "Stop")) pm.proceed({ id: session.id });
          else pm.stopRun({ id: session.id });
          continue;
        }
        if (!BUSY.has(v.status)) {
          if (v.status === "error" || v.status === "stopped") tui.print(result(v.status));
          tui.print(`${took(Date.now() - started)}\n`);
          return;
        }
      }
    } finally {
      following = false;
      tui.busy(null);
    }
  }

  async function send(text: string, multitask = false) {
    if (!session && !(await open())) return;
    try {
      await pm.send({ id: session!.id, text, words: text, ...(multitask ? { multitask: true } : {}) });
      await follow();
    } catch (err) {
      tui.print(c.red((err as Error).message));
    }
  }

  async function handle(line: string): Promise<void> {
    tui.print(`\n${userBlock(line)}\n`);
    try {
      if (line.startsWith("!")) {
        const command = line.slice(1).trim();
        if (!command) return;
        if (!session && !(await open())) return;
        void pm.shell({ id: session!.id, command, reply: true }).catch((err: Error) => tui.print(c.red(err.message)));
        await new Promise((r) => setTimeout(r, 50));
        return follow();
      }
      if (!line.startsWith("/")) return send(line);
      const [, name = "", rest = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(line) ?? [];
      const arg = rest.trim();
      switch (name.toLowerCase()) {
        case "exit":
        case "quit":
          return finish();
        case "help":
        case "?":
          return tui.print(
            `${[...BUILTIN, ...skillCommands].map((x) => `  ${c.accent(`/${x.name}${x.args ? ` ${x.args}` : ""}`.padEnd(26))} ${c.gray(x.desc)}`).join("\n")}\n` +
              c.gray("Keys: Enter sends · Shift+Enter, Alt+Enter, Ctrl+J or \\ then Enter a new line · ↑↓ earlier messages · Shift+Tab mode · Esc stops · Ctrl+C twice leaves\n! at the start runs a command here; the agent then answers about it"),
          );
        case "mode":
        case "permissions": {
          const next = MODES.includes(arg as Mode)
            ? (arg as Mode)
            : await tui.pick(
                "What may the agent do without asking?",
                [
                  { label: "Ask before every change", hint: "ask", value: "ask" as Mode },
                  { label: "Change files by itself, ask before commands", hint: "edits", value: "edits" as Mode },
                  { label: "Change files and run commands by itself, within limits", hint: "auto", value: "auto" as Mode },
                ],
                { current: mode, subtitle: "Shift+Tab changes it at any time." },
              );
          if (next) await setMode(next);
          return tui.print(result(`mode: ${mode}`));
        }
        case "model": {
          if (session) return tui.print(result(`${model!.name} — to use another model: /clear, then /model.`));
          const next = await tui.pick("Select model", list.map((m) => ({ label: m.name, hint: m.own ? "Your computers · free, nothing leaves them" : m.paid ? "Paid, through BitPull" : "Network · paid in credits", value: m })), { current: model!, subtitle: "Your own computers come first, then the network, then paid models. The choice is for this conversation." });
          if (next) model = next;
          return tui.print(result(`model: ${model!.name}`));
        }
        case "plan":
          await setMode("ask");
          if (arg) return send(`Make a plan, step by step, before changing anything: ${arg}`);
          return tui.print(result("mode: ask. The agent asks before every change."));
        case "multitask":
          if (!arg) return tui.print(c.gray("  Write the request after /multitask."));
          return send(arg, true);
        case "subagents": {
          const now = await pm.subagentSettings();
          const kept = Object.entries(now.models);
          const options = [
            { label: "Automatic", hint: "easier parts to a free or cheaper model, the rest to yours; in auto mode without asking", value: "auto" },
            { label: "Always my model", hint: "every sub-agent works with the model of the conversation", value: "same" },
            { label: "Always ask me", hint: "the proposal is shown in auto mode too", value: "ask" },
            ...(kept.length ? [{ label: "Forget the models I chose", hint: kept.map(([level, key]) => `${level}: ${key === "main" ? "mine" : key.replace(/^\w+:/, "")}`).join(" · "), value: "forget" }] : []),
          ];
          const next = ["auto", "same", "ask"].includes(arg) ? arg : await tui.pick<string>("Models of the sub-agents", options, { current: now.choice, subtitle: "They never cost more than your model, and your project goes to nobody new without your yes." });
          if (next === "forget") await pm.subagentSettings({ forget: true });
          else if (next) await pm.subagentSettings({ choice: next });
          return tui.print(result(`sub-agents: ${options.find((o) => o.value === (next ?? now.choice))!.label.toLowerCase()}`));
        }
        case "review":
        case "security-review":
        case "simplify":
        case "verify":
        case "debug":
        case "init":
          return send(`${PROMPTS[name.toLowerCase()]}${arg ? ` ${name === "debug" ? "The problem" : "Focus on"}: ${arg}` : ""}`);
        case "compact": {
          if (!session) return tui.print(result("nothing to summarise yet"));
          tui.busy("Summarising…");
          try {
            await pm.compact({ id: session.id, instructions: arg });
            tui.print(result("conversation summarised"));
          } finally {
            tui.busy(null);
          }
          return;
        }
        case "btw":
        case "recap": {
          const q = name === "recap" ? "In a few lines: what have we done so far, and what is left to do?" : arg;
          if (!q) return tui.print(result("write the question after /btw"));
          if (!session) return tui.print(result("ask the agent something first"));
          const wasBusy = tui.isBusy;
          if (!wasBusy) tui.busy("Thinking…");
          try {
            const r = await pm.aside({ id: session.id, question: q });
            tui.print(bullet(`${c.gray("(aside)")} ${renderMarkdown(r.answer)}`, c.magenta));
          } finally {
            if (!wasBusy) tui.busy(null);
          }
          return;
        }
        case "context": {
          if (!session) return tui.print(result("the conversation is empty"));
          const x = pm.context({ id: session.id });
          const pct = Math.min(100, Math.round((x.used / x.limit) * 100));
          const bar = `${c.accent("█".repeat(Math.round(pct / 5)))}${c.gray("░".repeat(20 - Math.round(pct / 5)))}`;
          return tui.print(`${bar} ${pct}% ${c.gray(`(${x.used} of ${x.limit} characters, ${x.messages} messages)`)}`);
        }
        case "undo":
        case "rewind":
          if (!session) return tui.print(result("nothing to put back"));
          if (await tui.confirm("Put the project back as it was before the agent's changes?", "Yes, put it back", "No")) {
            await pm.undo({ id: session.id });
            await follow();
          }
          return;
        case "diff": {
          const out = await new Promise<string>((resolve) => {
            let text = "";
            const p = spawn("git", ["--no-pager", "diff"], { cwd: folder! });
            p.stdout.on("data", (d: Buffer) => (text += d.toString()));
            p.on("close", () => resolve(text));
            p.on("error", () => resolve(""));
          });
          return tui.print(
            out.trim()
              ? out
                  .split("\n")
                  .map((l) => (l.startsWith("+") && !l.startsWith("+++") ? c.green(l) : l.startsWith("-") && !l.startsWith("---") ? c.red(l) : l.startsWith("@@") ? c.cyan(l) : c.gray(l)))
                  .join("\n")
              : result("no changes"),
          );
        }
        case "clear":
        case "new":
          if (session) await pm.leave({ id: session.id }).catch(() => {});
          session = null;
          return tui.print(result("new conversation (the one before: /resume)"));
        case "resume": {
          const saved = (await pm.listSaved(folder!)).slice(0, 15);
          if (!saved.length) return tui.print(c.gray("  No earlier conversation in this folder."));
          const id = await tui.pick("Which conversation?", saved.map((x) => ({ label: x.title || "(no title)", hint: `${x.modelName} · ${new Date(x.updated).toLocaleString()}`, value: x.id })));
          const one = saved.find((x) => x.id === id);
          if (!one) return;
          let yes = false;
          if (!one.own) {
            tui.print(c.yellow(`${one.modelName} does not run on your computers: the files and output the agent reads leave this computer (files with keys never do).`));
            yes = await tui.confirm("Continue with this model?", "Yes, continue", "No");
            if (!yes) return;
          }
          if (session) await pm.leave({ id: session.id }).catch(() => {});
          session = await pm.resumeSaved(one.id);
          remoteConfirmed = yes;
          pm.setMode({ id: session.id, mode, remoteConfirmed });
          model = list.find((m) => m.model === one.model) ?? model;
          shownDiffs.clear();
          const v = (await pm.state({ id: session.id, after: 0 })) as View;
          cursor = v.total;
          const last = [...v.events].reverse().find((e) => e.kind === "assistant");
          tui.print(result(`back to "${one.title || "(no title)"}"`));
          return last?.text ? tui.print(`\n${bullet(renderMarkdown(last.text), c.accent)}`) : undefined;
        }
        case "copy": {
          const v = session ? ((await pm.state({ id: session.id, after: 0 })) as View) : null;
          const last = v ? [...v.events].reverse().find((e) => e.kind === "assistant") : null;
          if (!last?.text) return tui.print(c.gray("  No answer yet."));
          return tui.print(c.gray((await copyToClipboard(last.text)) ? "  Copied." : "  Could not copy here."));
        }
        case "todos": {
          const v = session ? ((await pm.state({ id: session.id, after: 0 })) as View & { todos?: { text: string; done: boolean }[] }) : null;
          const list = v?.todos ?? [];
          if (!list.length) return tui.print(c.gray("  No list of steps for this request (the agent writes one for tasks of 3 steps or more)."));
          const next = list.findIndex((i) => !i.done);
          return tui.print(list.map((i, k) => `  ${i.done ? c.green("✓") : k === next ? c.accent("›") : c.gray("○")} ${i.text}`).join("\n"));
        }
        case "memory": {
          const files = ["BITPULL.md", "AGENTS.md", "CLAUDE.md", ".cursorrules"].filter((f) => existsSync(join(folder!, f)));
          return tui.print(
            `  This project: ${files.length ? files.map((f) => join(folder!, f)).join(", ") : `none yet (/init writes ${join(folder!, "BITPULL.md")})`}\n  All your projects: ${join(bitpullHome(), "BITPULL.md")}${existsSync(join(bitpullHome(), "BITPULL.md")) ? "" : " (none yet)"}\n  The agent adds to them when you say yes to "remember this".`,
          );
        }
        case "add-dir": {
          if (!arg) return tui.print(c.gray("  Write the folder after /add-dir."));
          const dir = await realpath(arg.replace(/^~(?=$|[\\/])/, homedir())).catch(() => null);
          if (!dir || !(await stat(dir)).isDirectory()) return tui.print(c.red("  Not a folder."));
          // A new list for this session only: the saved settings keep the person's own projects as they are.
          if (!local.config.folders.includes(dir)) local.config.folders = [...local.config.folders, dir];
          return tui.print(c.gray(`  The agent may also work in ${dir} (full paths), for this session.`));
        }
        case "usage":
        case "stats":
        case "cost": {
          const r = await stats.summary(Math.min(365, Math.max(1, Number(arg) || 30)));
          return tui.print(
            `Last ${r.days} days (kept on this computer only)\n  requests to the agent ${r.requests} · lines +${r.added} −${r.removed} in ${r.files} files · Cmd+K edits ${r.inline} · credits ${r.credits}` +
              (r.models.length ? `\n  models: ${r.models.slice(0, 6).map((m) => `${m.name} ${m.requests}`).join(" · ")}` : ""),
          );
        }
        case "export": {
          if (!session) return tui.print(c.gray("  Nothing to save yet."));
          const md = pm.exportMarkdown({ id: session.id });
          const file = arg || `${md.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60) || "bitpull-agent"}.md`;
          await writeFile(file, md.markdown + "\n");
          return tui.print(c.gray(`  Saved to ${file}`));
        }
        case "login":
          return termLogin(ctx, (s) => tui.print(c.gray(s)), arg || undefined).catch((err: Error) => tui.print(c.red(`  ${err.message}`)));
        case "logout":
          return termLogout(ctx, (s) => tui.print(c.gray(s)));
        case "status": {
          const v = session ? ((await pm.state({ id: session.id, after: cursor })) as View) : null;
          return tui.print(
            `${modelLine(model!)}\nmode ${mode}${v ? ` · used ${v.used.steps} steps, ${v.used.minutes} min, ${Math.round(v.used.credits * 100) / 100} credits · limits ${v.limits.steps} steps, ${v.limits.minutes} min, ${v.limits.credits || "—"} credits` : ""}${me ? `\nAccount ${me.email}` : ""}\nFolder ${folder}`,
          );
        }
        case "skills": {
          await loadSkills();
          if (!skillCommands.length) return tui.print(result("no custom commands: write one in .bitpull/skills/<name>/SKILL.md or ~/.bitpull/skills/<name>/SKILL.md"));
          return tui.print(skillCommands.map((x) => `  ${c.accent(`/${x.name}`)} ${c.gray(x.desc)}`).join("\n"));
        }
        default: {
          // A custom command (skill), with the person's yes the first time it runs commands.
          let r: { prompt: string };
          try {
            r = await expandSkill(cfg, { folder: folder!, name, args: arg, sessionId: session?.id });
          } catch (err) {
            if (err instanceof SkillTrustError) {
              tui.print(bullet(`/${err.skill} came with the project and runs these commands on this computer:`, c.yellow));
              tui.print(result(err.commands.join("\n")));
              if (!(await tui.confirm("Run them? (asked again if the file changes)", "Yes, run them", "No"))) return;
              await trustSkill(cfg, { folder: folder!, name });
              r = await expandSkill(cfg, { folder: folder!, name, args: arg, sessionId: session?.id });
            } else if ((err as Error).message === "unknown_command") {
              return tui.print(c.red(`Unknown command: /${name}. Type / to see them.`));
            } else throw err;
          }
          return send(r.prompt);
        }
      }
    } catch (err) {
      tui.print(c.red((err as Error).message));
    }
  }

  async function loadSkills() {
    const skills = await listSkills(cfg, folder!).catch(() => []);
    skillCommands = skills.map((s) => ({ name: s.name, args: s.argumentHint, desc: s.description || "custom command" }));
  }

  // Printed again at the top when the terminal does not say where its cursor is (see Tui.start).
  const welcome = `${box([
      `${c.accent("✻")} ${c.bold("Welcome to BitPull code")}`,
      "",
      c.gray("/help for help, /model to choose the model, ! to run a command"),
      "",
      c.gray(`cwd: ${here}`),
      c.gray(`model: ${model.name} · ${model.own ? "your computers, free" : model.paid ? "paid, through BitPull" : "network"}`),
      ...(me ? [c.gray(`account: ${me.email} · ${Math.round(me.balance * 100) / 100} credits`)] : []),
    ])}\n${c.gray(" Tips for getting started:\n  1. Ask for a change, a fix or an explanation in plain words\n  2. /init writes BITPULL.md, so the agent knows how to build and test this project\n  3. Shift+Tab: ask before every change → accept edits → auto\n")}\n`;
  process.stdout.write(welcome);
  tui.start(welcome);
  // A newer BitPull: said once, at the start of the session (never blocks it).
  void updateLine(appVersion()).then((line) => line && tui.print(c.accent(`  ↑ ${line}`)));

  // The folder the person is in, authorised once with their yes, as in the app.
  if (!folder) {
    tui.print(c.yellow(`BitPull may work only in folders you authorise:\n  ${here}`));
    if (!(await tui.confirm("Authorise this folder?", "Yes, authorise it", "No"))) {
      tui.close();
      return;
    }
    cfg.folders.push(here);
    await saveConfig(cfg);
    folder = here;
  }
  await loadSkills();
  if (o.prompt) void handle(o.prompt);
  await ended;
  tui.close();
  const last = session as { id: string } | null;
  if (last) await pm.leave({ id: last.id }).catch(() => {});
  console.log(dim(last ? "Bye. To go on from here: bitpull code, then /resume." : "Bye."));
}
