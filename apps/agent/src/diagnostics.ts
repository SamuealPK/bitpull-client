/**
 * Errors after each change, for the Projects agent (as Cursor's agent sees the linter and compiler errors of
 * what it just wrote, and fixes them). The same language servers as the editor (lsp.ts), started here
 * without a page: TypeScript/JavaScript and Python are installed the first time (small npm packages, with
 * BitPull's own Node.js); Go only when gopls is already there. Rust is left out: rust-analyzer builds the
 * whole project and is too slow for each change.
 *
 * One server per project and language, kept for a few minutes after its last use.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { frame, prepareServer, reader, type LspId } from "./lsp.js";

const LANG: Record<string, { id: LspId; language: string }> = {
  ".ts": { id: "typescript", language: "typescript" },
  ".mts": { id: "typescript", language: "typescript" },
  ".cts": { id: "typescript", language: "typescript" },
  ".tsx": { id: "typescript", language: "typescriptreact" },
  ".js": { id: "typescript", language: "javascript" },
  ".mjs": { id: "typescript", language: "javascript" },
  ".cjs": { id: "typescript", language: "javascript" },
  ".jsx": { id: "typescript", language: "javascriptreact" },
  ".py": { id: "python", language: "python" },
  ".go": { id: "go", language: "go" },
};

/** Modules that exist only inside the program that runs the file: Blender's, FreeCAD's, Maya's, a notebook's or a board's. */
const HOST_MODULES = /^(bpy|bmesh|mathutils|bpy_extras|bgl|blf|gpu|gpu_extras|freestyle|aud|imbuf|idprop|FreeCAD|FreeCADGui|Part|maya|pymel|hou|unreal|c4d|nuke|machine|micropython|google\.colab)(\.|$)/;

/**
 * "Import … could not be resolved" that nobody can fix: a host program's module, or a file beside this one that the
 * program finds when it runs. The agent was told to fix "bpy" after every change of a film (2026-12-24): paid steps
 * for nothing.
 */
export function impossibleError(message: string, abs: string): boolean {
  const name = /^Import "([^"]+)" could not be resolved/.exec(message)?.[1];
  if (!name) return false;
  if (HOST_MODULES.test(name)) return true;
  const beside = join(dirname(abs), ...name.replace(/^\.+/, "").split(".").slice(0, 1));
  return existsSync(`${beside}.py`) || existsSync(beside);
}

const IDLE_MS = 5 * 60_000;
/** How long one check may take: the first one starts the server (a few seconds), later ones are quick. */
const FIRST_MS = 20_000;
const SETTLE_MS = 700;

interface Server {
  child: ChildProcess;
  nextId: number;
  waiting: Map<number, (result: unknown) => void>;
  versions: Map<string, number>;
  listeners: Set<(uri: string, diags: Diagnostic[]) => void>;
  ready: Promise<void>;
  idle?: NodeJS.Timeout;
}

interface Diagnostic {
  range: { start: { line: number; character: number } };
  severity?: number;
  message: string;
  source?: string;
}

export class Diagnostics {
  private servers = new Map<string, Promise<Server | null>>();

  /** Whether a file has a language checked here. */
  static supports(path: string): boolean {
    return !!LANG[extname(path).toLowerCase()];
  }

  /**
   * The errors (not warnings) of `rel` with this text, as "line:column message", at most `max`.
   * Empty when the language is not checked here or the server cannot start: the agent goes on as before.
   */
  async check(folder: string, rel: string, abs: string, text: string, max = 20): Promise<string[]> {
    const lang = LANG[extname(rel).toLowerCase()];
    if (!lang) return [];
    const server = await this.server(folder, lang.id);
    if (!server) return [];
    this.touch(folder, lang.id, server);
    const uri = pathToFileURL(abs).href;
    const diags = await new Promise<Diagnostic[] | null>((resolve) => {
      let last: Diagnostic[] | null = null;
      let settle: NodeJS.Timeout | undefined;
      const done = (v: Diagnostic[] | null) => {
        clearTimeout(timer);
        clearTimeout(settle);
        server.listeners.delete(listen);
        resolve(v);
      };
      // Servers send errors in steps (syntax first, types later): the last list within a short pause counts.
      const listen = (u: string, list: Diagnostic[]) => {
        if (u !== uri) return;
        last = list;
        clearTimeout(settle);
        settle = setTimeout(() => done(last), SETTLE_MS);
      };
      const timer = setTimeout(() => done(last), FIRST_MS);
      server.listeners.add(listen);
      const version = (server.versions.get(uri) ?? 0) + 1;
      server.versions.set(uri, version);
      if (version === 1) this.notify(server, "textDocument/didOpen", { textDocument: { uri, languageId: lang.language, version, text } });
      else this.notify(server, "textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
    });
    return (diags ?? [])
      .filter((d) => (d.severity ?? 1) === 1 && !impossibleError(d.message, abs))
      .slice(0, max)
      .map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1} ${d.message.split("\n")[0]!.slice(0, 300)}${d.source ? ` (${d.source})` : ""}`);
  }

  /** Ends every server (the app is closing). */
  close() {
    for (const p of this.servers.values()) void p.then((s) => s?.child.kill());
    this.servers.clear();
  }

  private touch(folder: string, id: LspId, server: Server) {
    clearTimeout(server.idle);
    server.idle = setTimeout(() => {
      this.servers.delete(`${id}\0${folder}`);
      server.child.kill();
    }, IDLE_MS);
    server.idle.unref?.();
  }

  private server(folder: string, id: LspId): Promise<Server | null> {
    const key = `${id}\0${folder}`;
    let p = this.servers.get(key);
    if (!p) {
      p = this.start(folder, id).catch(() => null);
      this.servers.set(key, p);
      // A server that could not start is tried again next time (it may have been installing).
      void p.then((s) => {
        if (!s) this.servers.delete(key);
      });
    }
    return p;
  }

  private async start(folder: string, id: LspId): Promise<Server | null> {
    // Go: only a gopls already there (installing it builds Go code: not for each change).
    const gopls = process.platform === "win32" ? "gopls.exe" : "gopls";
    if (id === "go" && !(process.env.PATH ?? "").split(delimiter).some((d) => d && existsSync(join(d, gopls)))) return null;
    const launch = await prepareServer(id);
    const child = spawn(launch.cmd, launch.args, { cwd: folder, env: launch.env ?? process.env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    const server: Server = { child, nextId: 1, waiting: new Map(), versions: new Map(), listeners: new Set(), ready: Promise.resolve() };
    child.on("error", () => undefined);
    child.on("exit", () => this.servers.delete(`${id}\0${folder}`));
    child.stdout!.on(
      "data",
      reader((text) => {
        let m: { id?: number; method?: string; params?: { uri?: string; diagnostics?: Diagnostic[] }; result?: unknown };
        try {
          m = JSON.parse(text);
        } catch {
          return;
        }
        if (m.method === "textDocument/publishDiagnostics" && m.params?.uri) for (const fn of server.listeners) fn(m.params.uri, m.params.diagnostics ?? []);
        else if (typeof m.id === "number" && server.waiting.has(m.id) && !m.method) {
          server.waiting.get(m.id)!(m.result);
          server.waiting.delete(m.id);
        } else if (typeof m.id === "number" && m.method) {
          // Requests from the server (configuration, progress): answered empty.
          child.stdin!.write(frame({ jsonrpc: "2.0", id: m.id, result: m.method === "workspace/configuration" ? [] : null }));
        }
      }),
    );
    const root = pathToFileURL(folder).href;
    const init = this.request(server, "initialize", {
      processId: process.pid,
      rootUri: root,
      workspaceFolders: [{ uri: root, name: "project" }],
      capabilities: { textDocument: { publishDiagnostics: { relatedInformation: false }, synchronization: { didSave: false } }, workspace: { configuration: true } },
      ...(launch.initializationOptions ? { initializationOptions: launch.initializationOptions } : {}),
    });
    const ok = await Promise.race([init.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), FIRST_MS))]);
    if (!ok) {
      child.kill();
      return null;
    }
    this.notify(server, "initialized", {});
    return server;
  }

  private request(server: Server, method: string, params: unknown): Promise<unknown> {
    const id = server.nextId++;
    return new Promise((resolve) => {
      server.waiting.set(id, resolve);
      server.child.stdin!.write(frame({ jsonrpc: "2.0", id, method, params }));
    });
  }

  private notify(server: Server, method: string, params: unknown) {
    server.child.stdin!.write(frame({ jsonrpc: "2.0", method, params }));
  }
}

/** The text the agent gets after a change, when the file has errors. */
export function errorsNote(rel: string, errors: string[]): string {
  return `\nThe language server now reports ${errors.length} error${errors.length === 1 ? "" : "s"} in ${rel}:\n${errors.map((e) => `  ${e}`).join("\n")}\nFix them (they may come from this change or from code it uses) before going on, unless the task is not finished yet and they will go away.`;
}
