/**
 * `bitpull code -p "request"`: the agent of Projects without a terminal to answer it, for scripts and CI.
 *
 * Nobody can click, so the rules are decided before it starts:
 * - files change by themselves only with --mode edits or auto (with ask, every change is refused);
 * - commands run only in auto mode, and only those without risk; risky ones are always refused;
 * - publishing, services, integrations' tools, memories and sub-agents are refused unless --yes;
 * - a model outside this computer needs --yes (the code leaves it);
 * - the folder must be authorised already, or --allow-folder authorises the one it runs in.
 * It prints what happens (plain lines, or JSON lines with --json) and ends with 0 when the agent finished,
 * 1 when it stopped, failed or reached a limit.
 */
import { realpath } from "node:fs/promises";
import { authorisedFolder, saveConfig, type Config } from "./config.js";
import { ProjectManager, type ProjectEvent } from "./projects.js";
import { pickModel, termModels } from "./termchat.js";
import type { AgentContext } from "./tools.js";

export interface HeadlessOptions {
  prompt: string;
  model?: string;
  mode?: string;
  yes?: boolean;
  json?: boolean;
  allowFolder?: boolean;
  cwd?: string;
  /** Tests: where lines go, and the manager. */
  out?: (line: string) => void;
  manager?: ProjectManager;
}

export async function runCodeHeadless(cfg: Config, ctx: AgentContext, o: HeadlessOptions): Promise<number> {
  const out = o.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const say = (kind: string, data: Record<string, unknown>, text: string) => out(o.json ? JSON.stringify({ kind, ...data }) : text);
  const mode = o.mode ?? "edits";
  if (!["ask", "edits", "auto", "plan"].includes(mode)) throw new Error("--mode is ask, edits, auto or plan");
  const here = await realpath(o.cwd ?? process.cwd());
  let folder = await authorisedFolder(cfg, here);
  if (!folder) {
    if (!o.allowFolder) throw new Error(`This folder is not authorised for BitPull: ${here}. Add --allow-folder to authorise it.`);
    cfg.folders.push(here);
    await saveConfig(cfg);
    folder = here;
  }
  let model = o.model;
  let paid = false;
  let own = true;
  let rented = false;
  if (!o.manager) {
    const list = await termModels(ctx);
    const m = pickModel(list, o.model);
    if (!m) throw new Error(list.length ? `No model matches "${o.model}". Run "bitpull models".` : "No model you can use right now.");
    if (!m.own && !o.yes) throw new Error(`${m.name} works outside this computer: the code would leave it. Add --yes, or choose a model on your computers with --model.`);
    model = m.model;
    paid = m.paid;
    own = m.own;
    rented = !!m.rented;
  }
  const pm = o.manager ?? new ProjectManager({ ...ctx, config: { ...cfg, terminal: { enabled: true } } });
  const v = (await pm.open({ folder, model: model ?? "m", paid, rented, placement: own ? "mine" : "auto", mode, remoteConfirmed: !own, background: true })) as { id: string };
  await pm.send({ id: v.id, text: o.prompt });
  const end = await driveAgent(pm, v.id, { mode, yes: !!o.yes, say });
  return end === "done" ? 0 : 1;
}

/**
 * Follows an agent nobody can click for, until it ends: its events go to `say`, its questions are answered
 * by the rules of `bitpull code -p` (files only outside ask mode, risky commands never, the rest with yes).
 * Returns how it ended: done, limit, stopped or error.
 */
export async function driveAgent(pm: ProjectManager, id: string, o: { mode: string; yes: boolean; say: (kind: string, data: Record<string, unknown>, text: string) => void; signal?: AbortSignal }): Promise<string> {
  const { mode, say } = o;
  const decide = (p: { type: string }) => (p.type === "write" ? mode !== "ask" : p.type === "command" ? false : o.yes);
  let cursor = 0;
  for (;;) {
    if (o.signal?.aborted) {
      pm.stopRun({ id });
      return "stopped";
    }
    const st = (await pm.state({ id, after: cursor, wait: 15_000 })) as { status: string; total: number; events: ProjectEvent[]; pending: { id: string; type: string; command?: string; risk?: string; path?: string } | null; used: { steps: number; credits: number }; waiting?: { id: string; title: string; status: string }[] };
    for (const e of st.events) {
      if (e.kind === "assistant") say("answer", { text: e.text }, e.text ?? "");
      else if (e.kind === "action") say("action", { action: e.action, path: e.path, text: e.text }, `· ${e.action} ${e.path ?? e.text ?? ""}`.trimEnd());
      else if (e.kind === "output") say("output", { text: e.text }, (e.text ?? "").replace(/\n$/, ""));
      else if (e.kind === "error") say("error", { code: e.code, text: e.text }, `! ${e.code}${e.text ? `: ${e.text}` : ""}`);
      else if (e.kind === "notice") say("notice", { code: e.code, text: e.text }, `· ${e.code}${e.text ? ` ${e.text}` : ""}`);
    }
    cursor = st.total;
    // The sub-agents' questions, by the same rules: nobody else would answer them and the job would never end.
    for (const w of st.waiting ?? []) {
      const c = (await pm.state({ id: w.id, after: Number.MAX_SAFE_INTEGER })) as { status: string; pending: { id: string; type: string; command?: string; path?: string } | null };
      if (c.status === "limit") {
        say("notice", { code: "sub_limit", text: w.title }, `· limit reached by the sub-agent ${w.title}`);
        pm.stopRun({ id: w.id });
      } else if (c.pending) {
        const yes = decide(c.pending);
        say("decision", { type: c.pending.type, approved: yes, command: c.pending.command, path: c.pending.path, agent: w.title }, `· ${w.title}: ${yes ? "approved" : "refused"} ${c.pending.type}${c.pending.command ? `: ${c.pending.command}` : c.pending.path ? `: ${c.pending.path}` : ""}`);
        pm.approve({ id: w.id, action: c.pending.id, approved: yes });
      }
    }
    if (st.status === "waiting" && st.pending) {
      // Nobody can click: decided by the rules above.
      const p = st.pending;
      const yes = decide(p);
      say("decision", { type: p.type, approved: yes, command: p.command, path: p.path }, `· ${yes ? "approved" : "refused"} ${p.type}${p.command ? `: ${p.command}` : p.path ? `: ${p.path}` : ""}`);
      pm.approve({ id, action: p.id, approved: yes });
      continue;
    }
    if (st.status === "limit") {
      say("end", { status: "limit", steps: st.used.steps, credits: st.used.credits }, `Limit reached (${st.used.steps} steps).`);
      pm.stopRun({ id });
      return "limit";
    }
    if (!["running", "paused", "waiting"].includes(st.status)) {
      say("end", { status: st.status, steps: st.used.steps, credits: st.used.credits }, st.status === "done" ? "" : `Ended: ${st.status}`);
      return st.status;
    }
  }
}
