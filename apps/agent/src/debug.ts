import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import WebSocket from "ws";
import { authorisedFolder, type Config } from "./config.js";
import { cleanEnv } from "./projects.js";
import { prepareCommand } from "./toolpath.js";
import { ToolError } from "./tools.js";

/**
 * Run and Debug in Projects, as in VS Code: launch configurations (.vscode/launch.json, or found in the
 * project), breakpoints, stepping, variables, the call stack and a console.
 *   Node.js: started with --inspect-brk, spoken to with its own inspector protocol (Chrome DevTools).
 *   Python: through debugpy's adapter, spoken to with the Debug Adapter Protocol (DAP).
 *   C and C++ (lldb-dap, part of LLVM), C# (netcoredbg, MIT) and PHP (Xdebug, through the PHP Debug adapter from
 *   Open VSX) and Java (jdtls with Microsoft's java-debug plugin, its DAP server on a local port): the same DAP,
 *   from launch.json (gap analysis, 2026-12-11).
 * Everything runs on this computer, in an authorised folder, started only by the person.
 */

export interface LaunchConfig {
  name: string;
  type: "node" | "python" | "cpp" | "csharp" | "php" | "java";
  /** Java: the class with main, and the project (from launch.json, else found by jdtls). */
  mainClass?: string;
  projectName?: string;
  /** "launch": debug; "run": only run, in the terminal (a command). */
  request: "launch" | "run";
  program?: string;
  module?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  runtimeExecutable?: string;
  runtimeArgs?: string[];
  command?: string;
  source: "launch.json" | "found";
}

export interface Frame {
  id: string;
  name: string;
  path: string | null;
  line: number;
  column: number;
}

export interface DebugEvent {
  n: number;
  kind: "output" | "paused" | "resumed" | "ended" | "breakpoints" | "error";
  text?: string;
  category?: "stdout" | "stderr" | "console";
  reason?: string;
  frames?: Frame[];
  breakpoints?: { path: string; line: number; verified: boolean }[];
}

export interface Variable {
  name: string;
  value: string;
  type?: string;
  ref?: string;
}

// ---- launch configurations ----------------------------------------------------------------------
/** launch.json is JSON with comments and trailing commas. */
export function parseJsonc(text: string): unknown {
  let out = "";
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const ch = text[i]!;
    if (inStr) {
      out += ch;
      if (ch === "\\") out += text[++i] ?? "";
      else if (ch === '"') inStr = false;
      i++;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
    } else if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

const subst = (v: string, folder: string, file?: string) =>
  v
    .replace(/\$\{workspaceFolder\}|\$\{workspaceRoot\}/g, folder)
    .replace(/\$\{file\}/g, file ?? "")
    .replace(/\$\{fileDirname\}/g, file ? resolve(file, "..") : folder)
    .replace(/\$\{env:([A-Za-z_]\w*)\}/g, (_m, k: string) => process.env[k] ?? "");

const exists = (p: string) => stat(p).then(() => true, () => false);

/** The project's configurations: launch.json's first, then what the project shows (scripts, main files). */
export async function configurations(cfg: Config, folderIn: string): Promise<LaunchConfig[]> {
  const folder = await authorisedFolder(cfg, folderIn);
  if (!folder) throw new ToolError("project_folder_not_authorised");
  const out: LaunchConfig[] = [];
  const launch = await readFile(join(folder, ".vscode", "launch.json"), "utf8").catch(() => null);
  if (launch) {
    try {
      const d = parseJsonc(launch) as { configurations?: Record<string, unknown>[] };
      for (const c of d.configurations ?? []) {
        const type = String(c.type ?? "");
        const kind = /^(node|pwa-node)$/.test(type) ? "node" : /^(python|debugpy)$/.test(type) ? "python" : /^(lldb|lldb-dap|cppdbg|cppvsdbg)$/.test(type) ? "cpp" : /^(coreclr|netcoredbg)$/.test(type) ? "csharp" : type === "php" ? "php" : type === "java" ? "java" : null;
        if (!kind || c.request !== "launch") continue;
        out.push({
          name: String(c.name ?? type),
          type: kind,
          request: "launch",
          program: typeof c.program === "string" ? c.program : undefined,
          mainClass: typeof c.mainClass === "string" ? c.mainClass : undefined,
          projectName: typeof c.projectName === "string" ? c.projectName : undefined,
          module: typeof c.module === "string" ? c.module : undefined,
          args: Array.isArray(c.args) ? c.args.map(String) : undefined,
          cwd: typeof c.cwd === "string" ? c.cwd : undefined,
          env: c.env && typeof c.env === "object" ? Object.fromEntries(Object.entries(c.env as object).map(([k, v]) => [k, String(v)])) : undefined,
          runtimeExecutable: typeof c.runtimeExecutable === "string" ? c.runtimeExecutable : undefined,
          runtimeArgs: Array.isArray(c.runtimeArgs) ? c.runtimeArgs.map(String) : undefined,
          source: "launch.json",
        });
      }
    } catch {
      /* a broken launch.json: the found ones still help */
    }
  }
  const pkg = await readFile(join(folder, "package.json"), "utf8").then((t) => JSON.parse(t) as { main?: string; scripts?: Record<string, string> }, () => null);
  if (pkg) {
    for (const main of [pkg.main, "index.js", "server.js", "app.js", "src/index.js", "main.js"]) {
      if (main && /\.(c|m)?js$/.test(main) && (await exists(join(folder, main)))) {
        out.push({ name: `Debug ${main}`, type: "node", request: "launch", program: `\${workspaceFolder}/${main}`, source: "found" });
        break;
      }
    }
    for (const [name] of Object.entries(pkg.scripts ?? {}).slice(0, 12)) out.push({ name: `npm run ${name}`, type: "node", request: "run", command: `npm run ${name}`, source: "found" });
  }
  for (const main of ["main.py", "app.py", "manage.py", "src/main.py", "__main__.py"]) {
    if (await exists(join(folder, main))) {
      out.push({ name: `Debug ${main}`, type: "python", request: "launch", program: `\${workspaceFolder}/${main}`, source: "found" });
      break;
    }
  }
  if (await exists(join(folder, "Cargo.toml"))) out.push({ name: "cargo run", type: "node", request: "run", command: "cargo run", source: "found" });
  if (await exists(join(folder, "go.mod"))) out.push({ name: "go run .", type: "node", request: "run", command: "go run .", source: "found" });
  if (await exists(join(folder, "Makefile"))) out.push({ name: "make", type: "node", request: "run", command: "make", source: "found" });
  return out;
}

/** A launch.json to start from, as VS Code writes one. */
export function launchTemplate(found: LaunchConfig[]): string {
  const node = found.find((c) => c.type === "node" && c.request === "launch");
  const py = found.find((c) => c.type === "python");
  const configs = [
    node ? { type: "node", request: "launch", name: node.name, program: node.program, skipFiles: ["<node_internals>/**"] } : { type: "node", request: "launch", name: "Launch Program", program: "${workspaceFolder}/index.js", skipFiles: ["<node_internals>/**"] },
    ...(py ? [{ type: "debugpy", request: "launch", name: py.name, ...(py.module ? { module: py.module } : { program: py.program }), console: "integratedTerminal" }] : []),
  ];
  return `{\n  // Run and Debug in BitPull reads this file, as VS Code does.\n  "version": "0.2.0",\n  "configurations": ${JSON.stringify(configs, null, 2).replace(/\n/g, "\n  ")}\n}\n`;
}

// ---- sessions ------------------------------------------------------------------------------------
interface Backend {
  cont(): Promise<void>;
  next(): Promise<void>;
  stepIn(): Promise<void>;
  stepOut(): Promise<void>;
  pause(): Promise<void>;
  stop(): Promise<void>;
  setBreakpoints(path: string, lines: number[]): Promise<{ line: number; verified: boolean }[]>;
  scopes(frameId: string): Promise<Variable[]>;
  variables(ref: string): Promise<Variable[]>;
  evaluate(expression: string, frameId?: string): Promise<Variable>;
}

class Session {
  id = randomUUID();
  status: "starting" | "running" | "paused" | "ended" = "starting";
  frames: Frame[] = [];
  events: DebugEvent[] = [];
  n = 0;
  backend!: Backend;
  waiters = new Set<() => void>();
  ended = 0;
  constructor(
    readonly folder: string,
    readonly config: LaunchConfig,
  ) {}
  emit(e: Omit<DebugEvent, "n">) {
    this.events.push({ ...e, n: this.n++ });
    if (this.events.length > 5000) this.events.splice(0, this.events.length - 4000);
    for (const w of this.waiters) w();
    this.waiters.clear();
  }
}

const OUTPUT_MAX = 200_000;
const MAX_SESSIONS = 4;

// ---- Node.js: the inspector protocol --------------------------------------------------------------
class NodeBackend implements Backend {
  private ws!: WebSocket;
  private seq = 0;
  private pending = new Map<number, { ok: (v: any) => void; ko: (e: Error) => void }>();
  private scripts = new Map<string, string>();
  private callFrames: any[] = [];
  private bps = new Map<string, string[]>();
  private proc!: ChildProcess;

  constructor(private s: Session) {}

  private send(method: string, params: object = {}): Promise<any> {
    const id = ++this.seq;
    return new Promise((ok, ko) => {
      this.pending.set(id, { ok, ko });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async start(initial: Map<string, number[]>) {
    const c = this.s.config;
    const cwd = c.cwd ? subst(c.cwd, this.s.folder) : this.s.folder;
    const program = c.program ? subst(c.program, this.s.folder) : null;
    if (!program) throw new ToolError("debug_no_program");
    if (!c.runtimeExecutable) await prepareCommand("node", cwd).catch(() => undefined);
    const runtime = c.runtimeExecutable ?? "node";
    const args = [...(c.runtimeArgs ?? []), "--inspect-brk=127.0.0.1:0", program, ...(c.args ?? []).map((a) => subst(a, this.s.folder))];
    this.proc = spawn(runtime, args, { cwd, env: { ...cleanEnv(), ...(c.env ?? {}) }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const url = await new Promise<string>((ok, ko) => {
      let err = "";
      const timer = setTimeout(() => ko(new ToolError("debug_no_inspector")), 15_000);
      this.proc.stderr!.on("data", (d: Buffer) => {
        const text = d.toString();
        const m = /ws:\/\/[^\s]+/.exec(text);
        if (m) {
          clearTimeout(timer);
          ok(m[0]);
        }
        // The program has finished but waits for the debugger to let go: let go, so it ends.
        if (/Waiting for the debugger to disconnect/.test(text)) {
          try {
            this.ws?.close();
          } catch {
            /* gone */
          }
          setTimeout(() => this.proc.kill(), 2000);
          return;
        }
        if (!/Debugger (listening|attached)|For help, see/.test(text)) {
          err += text;
          this.s.emit({ kind: "output", category: "stderr", text });
        }
      });
      this.proc.stdout!.on("data", (d: Buffer) => this.s.emit({ kind: "output", category: "stdout", text: d.toString().slice(0, OUTPUT_MAX) }));
      this.proc.on("error", (e) => ko(new ToolError(`debug_start_failed: ${e.message}`)));
      this.proc.on("exit", (code) => {
        clearTimeout(timer);
        if (this.s.status === "starting") ko(new ToolError(`debug_start_failed: ${err.trim().slice(0, 300) || `exit ${code}`}`));
        this.ended(code);
      });
    });
    this.ws = new WebSocket(url);
    await new Promise<void>((ok, ko) => {
      this.ws.once("open", () => ok());
      this.ws.once("error", (e) => ko(e));
    });
    this.ws.on("message", (raw) => this.message(JSON.parse(String(raw))));
    this.ws.on("close", () => this.ended(null));
    await this.send("Runtime.enable");
    await this.send("Debugger.enable");
    for (const [path, lines] of initial) await this.setBreakpoints(path, lines);
    this.s.status = "running";
    await this.send("Runtime.runIfWaitingForDebugger");
  }

  private ended(code: number | null) {
    if (this.s.status === "ended") return;
    this.s.status = "ended";
    this.s.ended = Date.now();
    this.s.emit({ kind: "ended", text: code === null ? "" : String(code) });
    try {
      this.ws?.close();
    } catch {
      /* gone */
    }
  }

  private message(m: any) {
    if (m.id && this.pending.has(m.id)) {
      const p = this.pending.get(m.id)!;
      this.pending.delete(m.id);
      if (m.error) p.ko(new ToolError(m.error.message ?? "debug_error"));
      else p.ok(m.result);
      return;
    }
    if (m.method === "Debugger.scriptParsed") this.scripts.set(m.params.scriptId, m.params.url);
    if (m.method === "Debugger.paused") {
      this.callFrames = m.params.callFrames;
      // The pause before the first line (--inspect-brk) is passed by itself unless there is a breakpoint there.
      if (!this.startPassed) {
        this.startPassed = true;
        if (!m.params.hitBreakpoints?.length) {
          void this.send("Debugger.resume").catch(() => {});
          return;
        }
      }
      this.s.status = "paused";
      this.s.frames = this.callFrames.map((f, i) => ({ id: String(i), name: f.functionName || "(anonymous)", path: toPath(f.url || this.scripts.get(f.location.scriptId) || ""), line: f.location.lineNumber + 1, column: (f.location.columnNumber ?? 0) + 1 }));
      this.s.emit({ kind: "paused", reason: m.params.hitBreakpoints?.length ? "breakpoint" : m.params.reason === "exception" ? "exception" : "step", frames: this.s.frames });
    }
    if (m.method === "Debugger.resumed") {
      this.s.status = "running";
      this.s.frames = [];
      this.s.emit({ kind: "resumed" });
    }
    // console.log reaches stdout too: shown once, from there.
    if (m.method === "Runtime.exceptionThrown") this.s.emit({ kind: "output", category: "stderr", text: `${m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? "Exception"}\n` });
  }
  private startPassed = false;

  cont = () => this.send("Debugger.resume").then(() => {});
  next = () => this.send("Debugger.stepOver").then(() => {});
  stepIn = () => this.send("Debugger.stepInto").then(() => {});
  stepOut = () => this.send("Debugger.stepOut").then(() => {});
  pause = () => this.send("Debugger.pause").then(() => {});
  async stop() {
    this.proc?.kill();
    this.ended(null);
  }

  async setBreakpoints(path: string, lines: number[]) {
    for (const id of this.bps.get(path) ?? []) await this.send("Debugger.removeBreakpoint", { breakpointId: id }).catch(() => {});
    const ids: string[] = [];
    const out: { line: number; verified: boolean }[] = [];
    const url = pathToFileURL(path).href;
    for (const line of lines) {
      try {
        const r = await this.send("Debugger.setBreakpointByUrl", { lineNumber: line - 1, url });
        ids.push(r.breakpointId);
        out.push({ line: r.locations?.[0] ? r.locations[0].lineNumber + 1 : line, verified: true });
      } catch {
        out.push({ line, verified: false });
      }
    }
    this.bps.set(path, ids);
    return out;
  }

  async scopes(frameId: string): Promise<Variable[]> {
    const f = this.callFrames[Number(frameId)];
    if (!f) return [];
    return f.scopeChain
      .filter((s: any) => s.type !== "global")
      .map((s: any) => ({ name: s.type === "local" ? "Local" : s.type === "closure" ? "Closure" : s.type === "block" ? "Block" : s.type === "module" ? "Module" : s.type, value: "", ref: s.object.objectId }));
  }

  async variables(ref: string): Promise<Variable[]> {
    const r = await this.send("Runtime.getProperties", { objectId: ref, ownProperties: true, generatePreview: true });
    return (r.result ?? [])
      .filter((p: any) => p.value && !/^__proto__$/.test(p.name))
      .slice(0, 500)
      .map((p: any) => describe(p.name, p.value));
  }

  async evaluate(expression: string, frameId?: string): Promise<Variable> {
    const f = frameId !== undefined ? this.callFrames[Number(frameId)] : null;
    const r = f ? await this.send("Debugger.evaluateOnCallFrame", { callFrameId: f.callFrameId, expression, generatePreview: true }) : await this.send("Runtime.evaluate", { expression, generatePreview: true });
    if (r.exceptionDetails) return { name: expression, value: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "error", type: "error" };
    return describe(expression, r.result);
  }
}

function describe(name: string, v: any): Variable {
  const value = v.type === "string" ? JSON.stringify(v.value) : v.value !== undefined ? String(v.value) : v.unserializableValue ?? v.description ?? v.type;
  return { name, value: String(value).slice(0, 2000), type: v.subtype ?? v.type, ...(v.objectId && v.type === "object" && v.subtype !== "null" ? { ref: v.objectId } : v.type === "function" ? {} : {}) };
}

const toPath = (url: string) => {
  if (url.startsWith("file://")) {
    try {
      return fileURLToPath(url);
    } catch {
      return null;
    }
  }
  return isAbsolute(url) ? url : null;
};

// ---- Python: debugpy through the Debug Adapter Protocol -----------------------------------------------
class DapBackend implements Backend {
  private proc!: ChildProcess;
  /** Java: the debug server is a TCP port of jdtls, not the adapter's stdin and stdout. */
  private out: import("node:net").Socket | null = null;
  private seq = 0;
  private buffer = Buffer.alloc(0);
  private pending = new Map<number, { ok: (v: any) => void; ko: (e: Error) => void }>();
  private thread = 0;
  private initialized!: Promise<void>;

  constructor(private s: Session) {}

  private dead = false;
  private request(command: string, args: object = {}): Promise<any> {
    if (this.dead) return Promise.reject(new ToolError("debug_ended"));
    const seq = ++this.seq;
    const body = JSON.stringify({ seq, type: "request", command, arguments: args });
    (this.out ?? this.proc.stdin!).write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    return new Promise((ok, ko) => this.pending.set(seq, { ok, ko }));
  }

  async start(initial: Map<string, number[]>) {
    const c = this.s.config;
    const python = c.runtimeExecutable ?? (process.platform === "win32" ? "python" : "python3");
    let java: import("./javadebug.js").JavaSession | null = null;
    let adapter = { file: python, args: ["-m", "debugpy.adapter"], id: "debugpy" };
    if (c.type === "java") {
      java = await (await import("./javadebug.js")).startJavaDebug(this.s.folder, { mainClass: c.mainClass, projectName: c.projectName });
      this.proc = java.jdtls;
      const { connect } = await import("node:net");
      this.out = connect(java.port, "127.0.0.1");
      await new Promise<void>((ok, ko) => (this.out!.once("connect", ok), this.out!.once("error", ko)));
      adapter = { file: "", args: [], id: "java" };
    } else {
      if (c.type !== "python") adapter = await otherAdapter(c.type);
      this.proc = spawn(adapter.file, adapter.args, { cwd: this.s.folder, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    }
    let err = "";
    this.proc.stderr?.on("data", (d: Buffer) => (err += d.toString()));
    // The adapter gone (debugpy missing, Python missing): every question waiting gets its answer now.
    const gone = () => {
      this.dead = true;
      for (const p of this.pending.values()) p.ko(new ToolError("debug_ended"));
      this.pending.clear();
      this.ended();
    };
    this.proc.on("exit", gone);
    this.proc.on("error", (e) => ((err += e.message), gone()));
    if (this.out) {
      this.out.on("data", (d: Buffer) => this.data(d));
      this.out.on("close", gone);
    } else this.proc.stdout!.on("data", (d: Buffer) => this.data(d));
    let onInit!: () => void;
    this.initialized = new Promise((r) => (onInit = r));
    this.onInitialized = onInit;
    try {
      await Promise.race([this.request("initialize", { clientID: "bitpull", adapterID: adapter.id, linesStartAt1: true, columnsStartAt1: true, pathFormat: "path", supportsVariableType: true }), new Promise((_, ko) => setTimeout(() => ko(new Error("timeout")), 15_000))]);
    } catch {
      this.proc.kill();
      throw new ToolError(/No module named '?debugpy/.test(err) ? "debug_needs_debugpy" : /ENOENT/.test(err) ? (c.type === "python" ? "debug_needs_python" : `debug_needs_${c.type}`) : `debug_start_failed: ${err.trim().slice(0, 300)}`);
    }
    const cwd = c.cwd ? subst(c.cwd, this.s.folder) : this.s.folder;
    const launched = java ? this.request("launch", { ...java.launch, args: (c.args ?? []).map((a) => subst(a, this.s.folder)).join(" "), cwd, env: c.env ?? {}, console: "internalConsole", stopOnEntry: false }) : c.type !== "python" ? this.request("launch", {
      ...(c.type === "php" ? { port: 9003, ...(c.program ? { program: subst(c.program, this.s.folder), runtimeExecutable: c.runtimeExecutable ?? "php" } : {}) } : { program: subst(c.program ?? "", this.s.folder) }),
      args: (c.args ?? []).map((a) => subst(a, this.s.folder)),
      cwd,
      env: c.env ?? {},
      ...(c.type === "csharp" ? { stopAtEntry: false } : c.type === "cpp" ? { stopOnEntry: false } : {}),
    }) : this.request("launch", {
      ...(c.module ? { module: c.module } : { program: subst(c.program ?? "", this.s.folder) }),
      args: (c.args ?? []).map((a) => subst(a, this.s.folder)),
      cwd,
      env: c.env ?? {},
      console: "internalConsole",
      justMyCode: true,
      python: [python],
    });
    await this.initialized;
    for (const [path, lines] of initial) await this.setBreakpoints(path, lines);
    await this.request("setExceptionBreakpoints", { filters: ["uncaught"] }).catch(() => {});
    await this.request("configurationDone");
    await launched;
    this.s.status = "running";
  }
  private onInitialized: () => void = () => {};

  private data(d: Buffer) {
    this.buffer = Buffer.concat([this.buffer, d]);
    for (;;) {
      const head = this.buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const len = Number(/Content-Length: (\d+)/i.exec(this.buffer.subarray(0, head).toString())?.[1] ?? 0);
      if (this.buffer.length < head + 4 + len) return;
      const msg = JSON.parse(this.buffer.subarray(head + 4, head + 4 + len).toString());
      this.buffer = this.buffer.subarray(head + 4 + len);
      this.message(msg);
    }
  }

  private message(m: any) {
    if (m.type === "response") {
      const p = this.pending.get(m.request_seq);
      if (!p) return;
      this.pending.delete(m.request_seq);
      if (m.success) p.ok(m.body ?? {});
      else p.ko(new ToolError(m.message ?? "debug_error"));
      return;
    }
    if (m.type !== "event") return;
    if (m.event === "initialized") this.onInitialized();
    if (m.event === "output" && m.body?.category !== "telemetry") this.s.emit({ kind: "output", category: m.body.category === "stderr" ? "stderr" : m.body.category === "console" ? "console" : "stdout", text: String(m.body.output ?? "").slice(0, OUTPUT_MAX) });
    if (m.event === "stopped") {
      this.thread = m.body.threadId ?? this.thread;
      void this.request("stackTrace", { threadId: this.thread, levels: 50 }).then((r) => {
        this.s.status = "paused";
        this.s.frames = (r.stackFrames ?? []).map((f: any) => ({ id: String(f.id), name: f.name, path: f.source?.path ?? null, line: f.line, column: f.column }));
        this.s.emit({ kind: "paused", reason: m.body.reason === "breakpoint" ? "breakpoint" : m.body.reason === "exception" ? "exception" : "step", frames: this.s.frames });
      });
    }
    if (m.event === "continued") {
      this.s.status = "running";
      this.s.frames = [];
      this.s.emit({ kind: "resumed" });
    }
    if (m.event === "terminated" || m.event === "exited") this.ended();
  }

  private ended() {
    if (this.s.status === "ended") return;
    this.s.status = "ended";
    this.s.ended = Date.now();
    this.s.emit({ kind: "ended" });
    setTimeout(() => (this.out?.destroy(), this.proc?.kill()), 500);
  }

  private resumed() {
    this.s.status = "running";
    this.s.frames = [];
    this.s.emit({ kind: "resumed" });
  }
  cont = () => this.request("continue", { threadId: this.thread }).then(() => this.resumed());
  next = () => this.request("next", { threadId: this.thread }).then(() => this.resumed());
  stepIn = () => this.request("stepIn", { threadId: this.thread }).then(() => this.resumed());
  stepOut = () => this.request("stepOut", { threadId: this.thread }).then(() => this.resumed());
  pause = () => this.request("pause", { threadId: this.thread }).then(() => {});
  async stop() {
    if (!this.dead) await Promise.race([this.request("disconnect", { terminateDebuggee: true }).catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    this.ended();
  }

  async setBreakpoints(path: string, lines: number[]) {
    const r = await this.request("setBreakpoints", { source: { path }, breakpoints: lines.map((line) => ({ line })) });
    return (r.breakpoints ?? []).map((b: any, i: number) => ({ line: b.line ?? lines[i], verified: !!b.verified }));
  }
  async scopes(frameId: string) {
    const r = await this.request("scopes", { frameId: Number(frameId) });
    return (r.scopes ?? []).filter((s: any) => !/global/i.test(s.name)).map((s: any) => ({ name: s.name, value: "", ref: String(s.variablesReference) }));
  }
  async variables(ref: string) {
    const r = await this.request("variables", { variablesReference: Number(ref) });
    return (r.variables ?? []).slice(0, 500).map((v: any) => ({ name: v.name, value: String(v.value).slice(0, 2000), type: v.type, ...(v.variablesReference ? { ref: String(v.variablesReference) } : {}) }));
  }
  async evaluate(expression: string, frameId?: string) {
    try {
      const r = await this.request("evaluate", { expression, frameId: frameId !== undefined ? Number(frameId) : undefined, context: "repl" });
      return { name: expression, value: String(r.result), type: r.type, ...(r.variablesReference ? { ref: String(r.variablesReference) } : {}) };
    } catch (err) {
      return { name: expression, value: (err as Error).message, type: "error" };
    }
  }
}

// ---- the manager the routes use ----------------------------------------------------------------------
export class DebugManager {
  private sessions = new Map<string, Session>();
  constructor(private cfg: () => Config) {}

  private get(id: unknown) {
    const s = this.sessions.get(String(id ?? ""));
    if (!s) throw new ToolError("debug_not_found");
    return s;
  }

  private async inFolder(folder: string, path: string) {
    const abs = isAbsolute(path) ? path : join(folder, path);
    if (relative(folder, abs).startsWith("..")) throw new ToolError("path_outside_folder");
    return abs;
  }

  async start(b: { folder?: unknown; config?: unknown; breakpoints?: unknown }) {
    const cfg = this.cfg();
    if (!cfg.terminal?.enabled) throw new ToolError("terminal_off");
    const folder = await authorisedFolder(cfg, String(b.folder ?? ""));
    if (!folder) throw new ToolError("project_folder_not_authorised");
    const c = b.config as LaunchConfig;
    if (!c || !["node", "python", "cpp", "csharp", "php", "java"].includes(c.type) || c.request !== "launch") throw new ToolError("debug_bad_config");
    for (const [id, s] of this.sessions) if (s.status === "ended" && Date.now() - s.ended > 60_000) this.sessions.delete(id);
    if ([...this.sessions.values()].filter((s) => s.status !== "ended").length >= MAX_SESSIONS) throw new ToolError("debug_too_many");
    const s = new Session(folder, c);
    const initial = new Map<string, number[]>();
    for (const [p, lines] of Object.entries((b.breakpoints ?? {}) as Record<string, number[]>)) {
      if (Array.isArray(lines) && lines.length) initial.set(await this.inFolder(folder, p), lines.map(Number).filter((n) => n > 0));
    }
    const backend = c.type === "node" ? new NodeBackend(s) : new DapBackend(s);
    s.backend = backend;
    this.sessions.set(s.id, s);
    try {
      await backend.start(initial);
    } catch (err) {
      this.sessions.delete(s.id);
      await backend.stop().catch(() => {});
      throw err;
    }
    return this.view(s, 0);
  }

  view(s: Session, after: number) {
    return { id: s.id, status: s.status, frames: s.frames, events: s.events.filter((e) => e.n >= after), next: s.n, config: s.config.name };
  }

  async state(b: { id?: unknown; after?: unknown; wait?: unknown }) {
    const s = this.get(b.id);
    const after = Math.max(0, Number(b.after) || 0);
    const wait = Math.min(Math.max(0, Number(b.wait) || 0), 20_000);
    if (wait && s.n <= after && s.status !== "ended") await new Promise<void>((r) => { const t = setTimeout(r, wait); s.waiters.add(() => { clearTimeout(t); r(); }); });
    return this.view(s, after);
  }

  async action(b: { id?: unknown; action?: unknown }) {
    const s = this.get(b.id);
    const a = String(b.action ?? "");
    const be = s.backend;
    if (a === "continue") await be.cont();
    else if (a === "next") await be.next();
    else if (a === "stepIn") await be.stepIn();
    else if (a === "stepOut") await be.stepOut();
    else if (a === "pause") await be.pause();
    else if (a === "stop") await be.stop();
    else throw new ToolError("debug_bad_action");
    return this.view(s, s.n);
  }

  async breakpoints(b: { id?: unknown; path?: unknown; lines?: unknown }) {
    const s = this.get(b.id);
    const path = await this.inFolder(s.folder, String(b.path ?? ""));
    const lines = (Array.isArray(b.lines) ? b.lines : []).map(Number).filter((n) => n > 0);
    const r = await s.backend.setBreakpoints(path, lines);
    return { breakpoints: r };
  }

  async scopes(b: { id?: unknown; frame?: unknown }) {
    return { variables: await this.get(b.id).backend.scopes(String(b.frame ?? "0")) };
  }
  async variables(b: { id?: unknown; ref?: unknown }) {
    return { variables: await this.get(b.id).backend.variables(String(b.ref ?? "")) };
  }
  async evaluate(b: { id?: unknown; expression?: unknown; frame?: unknown }) {
    const s = this.get(b.id);
    return s.backend.evaluate(String(b.expression ?? "").slice(0, 4000), s.status === "paused" && b.frame !== undefined ? String(b.frame) : undefined);
  }

  /** The app is closing: nothing it started keeps running. */
  async stopAll() {
    for (const s of this.sessions.values()) if (s.status !== "ended") await s.backend.stop().catch(() => {});
  }
}

/**
 * The debug adapter of C/C++, C# and PHP: lldb-dap (or lldb-vscode) from LLVM, netcoredbg, and the PHP Debug
 * extension's adapter (installed from Open VSX the first time, run with Node.js; PHP needs Xdebug 3 on port 9003).
 */
export async function otherAdapter(type: string): Promise<{ file: string; args: string[]; id: string }> {
  const { toolOnPath } = await import("./toolpath.js");
  if (type === "cpp") {
    let file = ["lldb-dap", "lldb-vscode"].find((t) => toolOnPath(t)) ?? null;
    // macOS: Xcode's command line tools have it, found with xcrun.
    if (!file && process.platform === "darwin") file = await new Promise<string | null>((r) => execFile("xcrun", ["-f", "lldb-dap"], { timeout: 10_000 }, (e, out) => r(e ? null : String(out).trim() || null)));
    if (!file) throw new ToolError("debug_needs_cpp");
    return { file, args: [], id: "lldb-dap" };
  }
  if (type === "csharp") {
    if (!toolOnPath("netcoredbg")) throw new ToolError("debug_needs_csharp");
    return { file: "netcoredbg", args: ["--interpreter=vscode"], id: "coreclr" };
  }
  if (type === "php") {
    if (!toolOnPath("node")) throw new ToolError("debug_needs_node");
    return { file: "node", args: [await phpAdapter()], id: "php" };
  }
  throw new ToolError("debug_unsupported");
}

/** The PHP Debug adapter (xdebug.php-debug, MIT) from Open VSX, kept in ~/.bitpull/debug-adapters the first time. */
async function phpAdapter(): Promise<string> {
  const { bitpullHome } = await import("./config.js");
  const { readZip } = await import("./extensions.js");
  const dir = join(bitpullHome(), "debug-adapters", "php-debug");
  const script = join(dir, "out", "phpDebug.js");
  if (await stat(script).then(() => true, () => false)) return script;
  const meta = (await (await fetch("https://open-vsx.org/api/xdebug/php-debug", { signal: AbortSignal.timeout(30_000) })).json()) as { files?: { download?: string } };
  const url = meta.files?.download;
  if (!url?.startsWith("https://")) throw new ToolError("debug_needs_php");
  const zip = readZip(Buffer.from(await (await fetch(url, { signal: AbortSignal.timeout(120_000) })).arrayBuffer()));
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  for (const [name, data] of zip) {
    if (!name.startsWith("extension/") || name.includes("..")) continue;
    const target = join(dir, name.slice("extension/".length));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data);
  }
  return script;
}
