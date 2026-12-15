import { realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { authorisedFolder, saveConfig, type Config } from "./config.js";
import { ProjectManager, type ProjectEvent } from "./projects.js";
import { pickModel, termModels } from "./termchat.js";
import type { AgentContext } from "./tools.js";

/**
 * BitPull's agent inside JetBrains IDEs (IntelliJ, PyCharm, WebStorm, PhpStorm…), Zed and other editors, through the
 * Agent Client Protocol (gap analysis, 2026-12-11). The editor starts `bitpull acp` and talks JSON-RPC over stdin and
 * stdout: a session per project folder (the editor's), each prompt runs the same agent as Projects, its words and
 * actions stream back, and every file change or command the mode asks about is a permission question in the editor.
 * The model: BITPULL_ACP_MODEL (a name from `bitpull models`), otherwise the best one on the person's own computers.
 */
type Json = Record<string, unknown>;

interface Question {
  id: string;
  type: string;
  command?: string;
  path?: string;
  parts?: { title: string; model: string }[];
  models?: { key: string; name: string }[];
}

export async function runAcp(cfg: Config, ctx: AgentContext, io: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream } = { input: process.stdin, output: process.stdout }) {
  const send = (msg: Json) => io.output.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  const pending = new Map<number, (v: Json) => void>();
  let nextId = 1;
  const request = (method: string, params: Json) =>
    new Promise<Json>((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      send({ id, method, params });
    });
  const notify = (method: string, params: Json) => send({ method, params });
  const pm = new ProjectManager({ ...ctx, config: { ...cfg, terminal: { enabled: true } } });
  const sessions = new Map<string, { id: string; stop?: AbortController }>();

  const update = (sessionId: string, u: Json) => notify("session/update", { sessionId, update: u });
  const kindOf = (action?: string) => (/write|edit|patch|delete/.test(action ?? "") ? "edit" : /run|command|shell/.test(action ?? "") ? "execute" : /read|list|find|search|grep/.test(action ?? "") ? "read" : "other");

  async function newSession(p: Json) {
    const cwd = await realpath(String(p.cwd ?? process.cwd()));
    // The editor opened this folder and started BitPull for it: it is authorised for BitPull's agent.
    let folder = await authorisedFolder(cfg, cwd);
    if (!folder) {
      cfg.folders.push(cwd);
      await saveConfig(cfg);
      folder = cwd;
    }
    const list = await termModels(ctx);
    const m = pickModel(list, process.env.BITPULL_ACP_MODEL);
    if (!m) throw new Error(list.length ? `No model matches "${process.env.BITPULL_ACP_MODEL}". Run "bitpull models".` : "No model you can use right now: start BitPull and download a model, or log in.");
    if (!m.own && !process.env.BITPULL_ACP_MODEL) throw new Error("No model runs on your own computers: set BITPULL_ACP_MODEL to a model of the network or a paid one (the code then leaves this computer).");
    const mode = ["ask", "edits", "auto", "plan"].includes(String(process.env.BITPULL_ACP_MODE)) ? String(process.env.BITPULL_ACP_MODE) : "ask";
    const v = (await pm.open({ folder, model: m.model, paid: m.paid, rented: !!m.rented, placement: m.own ? "mine" : "auto", mode, remoteConfirmed: !m.own, background: false })) as { id: string };
    sessions.set(v.id, { id: v.id });
    return { sessionId: v.id };
  }

  async function prompt(p: Json) {
    const sessionId = String(p.sessionId ?? "");
    const s = sessions.get(sessionId);
    if (!s) throw new Error("Unknown session.");
    const blocks = Array.isArray(p.prompt) ? (p.prompt as Json[]) : [];
    const text = blocks
      .map((b) => (b.type === "text" ? String(b.text ?? "") : b.type === "resource" ? `<context file="${String((b.resource as Json)?.uri ?? "")}">\n${String((b.resource as Json)?.text ?? "")}\n</context>` : b.type === "resource_link" ? `(file: ${String(b.uri ?? "")})` : ""))
      .filter(Boolean)
      .join("\n");
    s.stop = new AbortController();
    await pm.send({ id: sessionId, text });
    // The editor asks the person; a sub-agent's question says whose it is.
    const askPerson = async (id: string, q: Question, who = "") => {
      // Which model works on each part, before the yes.
      const parts = q.parts?.map((x) => `${x.title} (${q.models?.find((m) => m.key === x.model)?.name ?? "same model"})`).join(", ");
      const answer = await request("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: `p${q.id}`, title: who + (q.type === "command" ? `Run: ${q.command ?? ""}` : q.type === "write" ? `Change ${q.path ?? "a file"}` : parts ? `Start sub-agents: ${parts}` : q.type), kind: q.type === "command" ? "execute" : q.type === "write" ? "edit" : "other", status: "pending" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      });
      const out = (answer.outcome ?? {}) as Json;
      pm.approve({ id, action: q.id, approved: out.outcome === "selected" && out.optionId === "allow" });
    };
    let cursor = 0;
    for (;;) {
      if (s.stop.signal.aborted) {
        pm.stopRun({ id: sessionId });
        return { stopReason: "cancelled" };
      }
      const st = (await pm.state({ id: sessionId, after: cursor, wait: 10_000 })) as { status: string; total: number; events: ProjectEvent[]; pending: Question | null; waiting?: { id: string; title: string }[] };
      for (const e of st.events) {
        if (e.kind === "assistant" && e.text) update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: e.text } });
        else if (e.kind === "action") update(sessionId, { sessionUpdate: "tool_call", toolCallId: `e${e.n}`, title: `${e.action ?? "action"} ${e.path ?? e.text ?? ""}`.trim().slice(0, 200), kind: kindOf(e.action), status: "completed", ...(e.path ? { locations: [{ path: e.path }] } : {}) });
        else if (e.kind === "output" && e.text) update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n\`\`\`\n${e.text.slice(-4000)}\n\`\`\`\n` } });
        else if (e.kind === "error") update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n(${e.code ?? "error"}${e.text ? `: ${e.text}` : ""})\n` } });
      }
      cursor = st.total;
      for (const w of st.waiting ?? []) {
        const c = (await pm.state({ id: w.id, after: Number.MAX_SAFE_INTEGER })) as { status: string; pending: typeof st.pending };
        if (c.status === "limit") pm.stopRun({ id: w.id });
        else if (c.pending) await askPerson(w.id, c.pending, `${w.title}: `);
      }
      if (st.waiting?.length) continue;
      if (st.status === "waiting" && st.pending) {
        await askPerson(sessionId, st.pending);
        continue;
      }
      if (st.status === "limit") {
        pm.stopRun({ id: sessionId });
        return { stopReason: "max_turn_requests" };
      }
      if (!["running", "paused", "waiting"].includes(st.status)) return { stopReason: st.status === "stopped" ? "cancelled" : "end_turn" };
    }
  }

  const handle = async (msg: Json) => {
    if (msg.id !== undefined && !msg.method) {
      pending.get(Number(msg.id))?.((msg.result as Json) ?? {});
      pending.delete(Number(msg.id));
      return;
    }
    const method = String(msg.method ?? "");
    const params = (msg.params as Json) ?? {};
    if (method === "session/cancel") {
      sessions.get(String(params.sessionId ?? ""))?.stop?.abort();
      return;
    }
    if (msg.id === undefined) return;
    try {
      const result =
        method === "initialize"
          ? { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: false, audio: false, embeddedContext: true } }, authMethods: [], agentInfo: { name: "bitpull", title: "BitPull" } }
          : method === "authenticate"
            ? {}
            : method === "session/new"
              ? await newSession(params)
              : method === "session/prompt"
                ? await prompt(params)
                : method === "session/set_mode"
                  ? (pm.setMode({ id: params.sessionId, mode: params.modeId }), {})
                  : null;
      if (result === null) send({ id: msg.id, error: { code: -32601, message: `Method not found: ${method}` } });
      else send({ id: msg.id, result });
    } catch (err) {
      send({ id: msg.id, error: { code: -32000, message: (err as Error).message } });
    }
  };

  const rl = createInterface({ input: io.input });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let msg: Json;
    try {
      msg = JSON.parse(line) as Json;
    } catch {
      continue;
    }
    // Prompts run side by side with the answers to permission questions: never awaited here.
    void handle(msg);
  }
}
