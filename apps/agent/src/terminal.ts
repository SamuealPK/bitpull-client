import { execFileSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { timingSafeEqual } from "node:crypto";
import type { IPty } from "node-pty";
import WebSocket, { WebSocketServer } from "ws";
import { ensureCliShim } from "./clishim.js";
import { authorisedFolder, type Config } from "./config.js";

/**
 * The person's own terminal, in the dashboard: a real shell on this computer, as in a code editor.
 *
 * It is the most powerful thing the app does, so it is kept narrow on purpose:
 * - off until the person turns it on;
 * - reachable only through the local dashboard, on 127.0.0.1, from the dashboard's own page, with
 *   the dashboard's token: no server, other computer, AI model or MCP client can open or type in it;
 * - it starts in a folder the person authorised;
 * - sessions end when the app stops; a page that goes away (to the chats, the panel, a locked phone)
 *   finds its shells again when it comes back, for a while, then they end;
 * - what a phone runs can be watched, read-only, on the computer itself.
 * What an agent runs goes through the approvals of Projects; the terminal only shows it.
 */

type PtyModule = typeof import("node-pty");

/** Most a message from the page may carry: enough for a large paste, not for flooding the app. */
export const TERMINAL_MAX_MESSAGE = 256 * 1024;
// Shells of several projects stay open while the person works on another one (Projects keeps them).
const MAX_SESSIONS = 16;
const AUTH_TIMEOUT_MS = 3000;
const PAUSE_BYTES = 4 * 1024 * 1024;
/** How long a phone's shells wait for it after it went away (locked, browser closed, network lost). */
export const PHONE_KEEP_MS = 60 * 60 * 1000;
/** How long the computer's own shells wait while the person is in the chats or the panel. */
export const LOCAL_KEEP_MS = 12 * 60 * 60 * 1000;
/** The latest part of what a shell printed, shown again when its page comes back. */
const KEPT_OUTPUT = 512 * 1024;
/** Set by the phone link (remote.ts) on the connections it opens: a page cannot set it. */
export const PHONE_HEADER = "x-bitpull-phone";

let loaded: PtyModule | null | undefined;
let loadError = "";

/** Where the app keeps its own copy of the terminal component, next to the program. */
function bundledDirs(): string[] {
  const exeDir = dirname(process.execPath);
  return [
    process.env.BITPULL_PTY_DIR ?? "",
    join(exeDir, "..", "Resources", "pty"), // macOS app: Contents/MacOS → Contents/Resources
    join(exeDir, "pty"), // Windows: resources sit next to the program
    join(exeDir, "..", "lib", "BitPull", "pty"), // Linux packages and AppImage: usr/bin → usr/lib/BitPull
  ].filter(Boolean);
}

/** The helper that starts shells on macOS and Linux must be executable; some packages lose that bit. */
function fixHelper(pkgDir: string) {
  if (process.platform === "win32") return;
  for (const dir of ["build/Release", `prebuilds/${process.platform}-${process.arch}`]) {
    const helper = join(pkgDir, dir, "spawn-helper");
    if (!existsSync(helper)) continue;
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      try {
        chmodSync(helper, statSync(helper).mode | 0o111);
      } catch {
        /* read-only install: node-pty reports the problem when it starts a shell */
      }
    }
  }
}

/** The terminal component, or null when this computer has none (then the terminal says so). */
export function loadPty(): PtyModule | null {
  if (loaded !== undefined) return loaded;
  const req = createRequire(import.meta.url);
  const tries: (() => PtyModule)[] = [
    () => {
      fixHelper(dirname(req.resolve("node-pty/package.json")));
      return req("node-pty") as PtyModule;
    },
    ...bundledDirs().map((dir) => () => {
      const pkg = join(dir, "node-pty");
      if (!existsSync(join(pkg, "package.json"))) throw new Error(`not in ${dir}`);
      fixHelper(pkg);
      return createRequire(join(dir, "loader.js"))(pkg) as PtyModule;
    }),
  ];
  for (const t of tries) {
    try {
      loaded = t();
      return loaded;
    } catch (err) {
      loadError = (err as Error).message;
    }
  }
  loaded = null;
  return null;
}

export const ptyLoadError = () => loadError;

/** The person's usual shell: what a code editor opens. */
export function defaultShell(): { file: string; args: string[] } {
  if (process.platform === "win32") {
    const system = process.env.SystemRoot ?? "C:\\Windows";
    const powershell = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (existsSync(powershell)) return { file: powershell, args: ["-NoLogo"] };
    return { file: process.env.ComSpec ?? "cmd.exe", args: [] };
  }
  for (const file of [process.env.SHELL ?? "", "/bin/zsh", "/bin/bash", "/bin/sh"]) {
    if (!file) continue;
    try {
      accessSync(file, constants.X_OK);
      return { file, args: ["-l"] };
    } catch {
      /* next */
    }
  }
  return { file: "/bin/sh", args: [] };
}

/**
 * What Shift+Enter (or Alt+Enter) types when the program did not ask for the kitty keyboard protocol:
 * a new line instead of running the line. bash and sh insert one with Ctrl+V Ctrl+J; zsh and fish with
 * Esc+Enter, which is also what Claude Code, Codex, Gemini CLI and "bitpull chat" read as a new line.
 * `foreground` is the name of the program in front (node-pty's `process`).
 */
export function newlineInput(foreground: string | undefined, platform: NodeJS.Platform = process.platform): string {
  const name = (foreground ?? "").split(/[\\/]/).pop()!.replace(/\.exe$/i, "").replace(/^-/, "").toLowerCase();
  if (platform !== "win32" && (name === "bash" || name === "sh" || name === "dash")) return "\x16\n";
  return "\x1b\r";
}

/**
 * Starts a real shell the way the terminal does, types a command and waits for its answer. It tells
 * apart the three ways a terminal can fail: the component does not load, the shell never prints, or
 * what is typed never reaches the shell.
 */
export async function terminalSelfTest(timeoutMs = 20_000): Promise<{ ok: boolean; stage: "load" | "spawn" | "output" | "input" | "done"; shell: string; detail: string }> {
  const mod = loadPty();
  const shell = defaultShell();
  if (!mod) return { ok: false, stage: "load", shell: shell.file, detail: loadError };
  let pty: IPty;
  try {
    pty = mod.spawn(shell.file, shell.args, { name: "xterm-256color", cols: 100, rows: 30, cwd: process.env.HOME ?? process.env.USERPROFILE ?? process.cwd(), env: shellEnv(), useConpty: true });
  } catch (err) {
    return { ok: false, stage: "spawn", shell: shell.file, detail: (err as Error).message };
  }
  let out = "";
  pty.onData((d) => (out += d));
  const until = async (ok: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await new Promise((r) => setTimeout(r, 100));
    return ok();
  };
  try {
    // The answer is built by the shell, so it never matches what was typed.
    const command = process.platform === "win32" ? 'Write-Output ("BITPULL" + "_OK")' : "printf '%s_%s\\n' BITPULL OK";
    const printed = await until(() => out.length > 0, timeoutMs / 2);
    pty.write(`${command}\r`);
    if (await until(() => out.includes("BITPULL_OK"), timeoutMs / 2)) return { ok: true, stage: "done", shell: shell.file, detail: "" };
    const tail = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").slice(-300);
    return { ok: false, stage: printed || out.length ? "input" : "output", shell: shell.file, detail: tail };
  } finally {
    try {
      pty.kill();
    } catch {
      /* already gone */
    }
  }
}

/** Where the "bitpull" launcher is, once written (see clishim.ts). */
let cliDir: string | null = null;
export const prepareCliCommand = () =>
  ensureCliShim().then(
    (d) => void (cliDir = d),
    () => {},
  );

/**
 * The shell gets the person's environment, but nothing that belongs to the BitPull app itself; with the
 * "bitpull" command first in its PATH, so "bitpull chat" or "bitpull code" work there with nothing to install.
 */
export function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^BITPULL_/i.test(k)) env[k] = v;
  if (cliDir) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    env[key] = [cliDir, env[key]].filter(Boolean).join(process.platform === "win32" ? ";" : ":");
  }
  env.TERM = "xterm-256color";
  env.COLORTERM = "truecolor";
  env.TERM_PROGRAM = "BitPull";
  return env;
}

/** A shell and everything it started, children first: a program left running in the background ends too. */
function processTree(root: number): number[] {
  let table: string;
  try {
    table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 3000 });
  } catch {
    return [root];
  }
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid || ppid === undefined) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  const out: number[] = [];
  const walk = (p: number) => {
    for (const c of children.get(p) ?? []) walk(c);
    out.push(p);
  };
  walk(root);
  return out;
}

const signal = (pids: number[], sig: NodeJS.Signals) => {
  for (const p of pids) {
    try {
      process.kill(p, sig);
    } catch {
      /* already gone */
    }
  }
};

interface Session {
  id: number;
  pty: IPty;
  owner: object;
}

/** Every shell this app started: closed with their page, and all together when the app stops. */
export class Terminals {
  private sessions = new Map<number, Session>();
  private next = 1;

  constructor(private pty: () => PtyModule | null = loadPty) {
    process.once("exit", () => this.closeAll());
  }

  count(owner?: object) {
    return [...this.sessions.values()].filter((s) => !owner || s.owner === owner).length;
  }

  pids() {
    return [...this.sessions.values()].map((s) => s.pty.pid);
  }

  open(owner: object, cwd: string, cols: number, rows: number, onData: (d: string) => void, onExit: (code: number) => void): Session {
    const mod = this.pty();
    if (!mod) throw new Error("terminal_unavailable");
    if (this.count() >= MAX_SESSIONS) throw new Error("too_many_terminals");
    const shell = defaultShell();
    const pty = mod.spawn(shell.file, shell.args, { name: "xterm-256color", cols, rows, cwd, env: shellEnv(), useConpty: true });
    const s: Session = { id: this.next++, pty, owner };
    this.sessions.set(s.id, s);
    pty.onData(onData);
    pty.onExit(({ exitCode }) => {
      this.sessions.delete(s.id);
      onExit(exitCode);
    });
    return s;
  }

  get(owner: object, id: number) {
    const s = this.sessions.get(id);
    return s && s.owner === owner ? s : undefined;
  }

  close(owner: object, id: number) {
    const s = this.get(owner, id);
    if (s) this.end(s);
  }

  closeOwner(owner: object) {
    for (const s of [...this.sessions.values()]) if (s.owner === owner) this.end(s);
  }

  closeAll() {
    for (const s of [...this.sessions.values()]) this.end(s);
  }

  /**
   * Ends a shell and everything it started, as closing a window in a code editor does: first a hang-up
   * so programs can clean up, then, if still there, a kill. Programs a person deliberately detached
   * from the terminal (nohup, setsid, services) are theirs and stay.
   */
  private end(s: Session) {
    this.sessions.delete(s.id);
    const pid = s.pty.pid;
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", timeout: 5000, windowsHide: true });
      } catch {
        /* already gone */
      }
      try {
        s.pty.kill();
      } catch {
        /* already gone */
      }
      return;
    }
    const tree = processTree(pid);
    signal(tree, "SIGHUP");
    setTimeout(() => signal(tree, "SIGKILL"), 1500).unref();
  }
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const loopback = (addr: string | undefined) => addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";

export interface TerminalServerOptions {
  config: () => Config;
  /** The dashboard's port, known once the server listens. */
  port: () => number;
  terminals?: Terminals;
  /** How long a phone's shells wait for it; tests make it short. */
  keepMs?: number;
  /** How long the computer's own shells wait for their page; tests make it short. */
  localKeepMs?: number;
}

/** A shell and the page it writes to now: none while its phone is away. */
interface Link {
  id: number;
  owner: object;
  cwd: string;
  ws: WebSocket | null;
  /** The latest part of what it printed (phones only): the screen as it was, when the phone is back. */
  kept: string;
  keep: boolean;
  /** The page's name for its shells, when it keeps them ("local." in front for the computer's own page). */
  name: string | null;
  /** The phone that opened it, if a phone did: its shells can be watched from the computer. */
  phone: string | null;
  cols: number;
  rows: number;
  exited?: number;
  timer?: NodeJS.Timeout;
}

/** Only the computer's own phone link sets this name, with the phone's id in front. */
const KEEP_NAME = /^[A-Za-z0-9-]{8,64}\.[A-Za-z0-9_-]{16,64}$/;
const LOCAL_NAME = /^[A-Za-z0-9_-]{16,64}$/;

type FromPage =
  | { t: "auth"; token: string; keep?: string }
  | { t: "watch" }
  | { t: "attach"; id: number; cols?: number; rows?: number }
  | { t: "open"; ref?: number; cwd: string; cols?: number; rows?: number }
  | { t: "in"; id: number; d: string }
  | { t: "newline"; id: number }
  | { t: "resize"; id: number; cols: number; rows: number }
  | { t: "close"; id: number };

const size = (n: unknown, fallback: number, max: number) => (Number.isInteger(n) && (n as number) > 0 ? Math.min(n as number, max) : fallback);

/**
 * WebSocket of the terminal on the dashboard's own server. Refuses anything that is not the local
 * dashboard page: another address, another site in the same browser, a wrong or missing token.
 */
export function terminalSocket(o: TerminalServerOptions) {
  void prepareCliCommand();
  const terminals = o.terminals ?? new Terminals();
  const wss = new WebSocketServer({ noServer: true, maxPayload: TERMINAL_MAX_MESSAGE });

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): boolean => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/terminal") return false;
    const port = o.port();
    const refuse = (code: number) => {
      socket.write(`HTTP/1.1 ${code} Forbidden\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    const host = req.headers.host;
    const origin = req.headers.origin;
    const pages = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
    if (!loopback(req.socket.remoteAddress)) return refuse(403), true;
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return refuse(403), true;
    // Only the dashboard's own page: another website open in the same browser cannot reach it.
    if (!origin || !pages.includes(origin)) return refuse(403), true;
    if (!o.config().terminal?.enabled) return refuse(409), true;
    const phone = req.headers[PHONE_HEADER];
    wss.handleUpgrade(req, socket, head, (ws) => serve(ws, typeof phone === "string" && phone ? phone.slice(0, 64) : null));
    return true;
  };

  const keepMs = o.keepMs ?? PHONE_KEEP_MS;
  const localKeepMs = o.localKeepMs ?? LOCAL_KEEP_MS;
  /** The computer's own pages that watch what phones run. */
  const watchers = new Set<WebSocket>();
  const toWatchers = (m: unknown) => {
    const data = JSON.stringify(m);
    // A page that cannot keep up misses some output rather than slowing the phone's shell.
    for (const w of watchers) if (w.readyState === WebSocket.OPEN && w.bufferedAmount < PAUSE_BYTES) w.send(data);
  };
  const phoneName = (id: string) => o.config().remote?.phones.find((p) => p.id === id)?.name ?? "";
  const watched = (l: Link) => ({ t: "wopen", id: l.id, cwd: l.cwd, phone: phoneName(l.phone ?? ""), cols: l.cols, rows: l.rows });
  // A phone's shells belong to its name, not to one connection: they outlive a lost connection.
  const keptOwners = new Map<string, object>();
  const links = new Map<number, Link>();

  const deliver = (l: Link, s: { pty: IPty }, d: string) => {
    const ws = l.ws;
    // Appended as it comes and trimmed only now and then: copying half a megabyte for every piece of output
    // made a program that redraws its screen often (a chat scrolled with the wheel) slow.
    if (l.keep) {
      l.kept += d;
      if (l.kept.length > 2 * KEPT_OUTPUT) l.kept = l.kept.slice(-KEPT_OUTPUT);
    }
    if (l.phone && watchers.size) toWatchers({ t: "wout", id: l.id, d });
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ t: "out", id: l.id, d }));
    // A program that prints faster than the page reads waits instead of filling memory.
    if (ws.bufferedAmount > PAUSE_BYTES) {
      s.pty.pause();
      const wait = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount < PAUSE_BYTES / 2) {
          clearInterval(wait);
          s.pty.resume();
        }
      }, 20);
    }
  };

  const resize = (l: Link, s: { pty: IPty }, cols: unknown, rows: unknown) => {
    l.cols = size(cols, 80, 500);
    l.rows = size(rows, 24, 300);
    s.pty.resize(l.cols, l.rows);
    if (l.phone) toWatchers({ t: "wsize", id: l.id, cols: l.cols, rows: l.rows });
  };

  const serve = (ws: WebSocket, phone: string | null) => {
    let owner: object = {};
    let keep: string | null = null;
    let authed = false;
    const send = (m: unknown) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    };
    const timer = setTimeout(() => !authed && ws.close(4401, "unauthorized"), AUTH_TIMEOUT_MS);
    // A message too large or malformed must end this connection, never the app.
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(timer);
      watchers.delete(ws);
      if (!keep) {
        for (const l of links.values()) if (l.ws === ws) links.delete(l.id);
        return terminals.closeOwner(owner);
      }
      // A phone's shells keep running for a while: it may be locked, or between networks.
      for (const l of links.values()) {
        if (l.ws !== ws) continue;
        l.ws = null;
        l.timer = setTimeout(() => {
          links.delete(l.id);
          if (l.phone) toWatchers({ t: "wend", id: l.id });
          terminals.close(owner, l.id);
        }, l.phone ? keepMs : localKeepMs);
        l.timer.unref();
      }
    });
    ws.on("message", async (raw, isBinary) => {
      let m: FromPage;
      try {
        if (isBinary) throw new Error("binary");
        m = JSON.parse(String(raw)) as FromPage;
      } catch {
        return ws.close(4400, "bad message");
      }
      if (!authed) {
        if (m.t !== "auth" || typeof m.token !== "string" || !safeEqual(m.token, o.config().controlToken)) return ws.close(4401, "unauthorized");
        authed = true;
        clearTimeout(timer);
        // A phone's name comes with its id in front (remote.ts puts it there); the computer's own page
        // sends a plain one, which gets "local." in front: a phone can never take the computer's shells.
        const name = typeof m.keep !== "string" ? null : KEEP_NAME.test(m.keep) ? m.keep : !phone && LOCAL_NAME.test(m.keep) ? `local.${m.keep}` : null;
        if (name) {
          keep = name;
          owner = keptOwners.get(keep) ?? {};
          keptOwners.set(keep, owner);
        }
        // The shells this phone left running, for its page to pick up again.
        const kept = keep ? [...links.values()].filter((l) => l.owner === owner).filter((l) => !l.ws || l.ws.readyState !== WebSocket.OPEN) : [];
        return send({ t: "ready", kept: kept.map((l) => ({ id: l.id, cwd: l.cwd })) });
      }
      // Turned off while open: nothing more is typed or started.
      if (!o.config().terminal?.enabled) {
        terminals.closeOwner(owner);
        return ws.close(4409, "terminal_off");
      }
      // The computer's own page watches what phones run: read-only, nothing typed reaches those shells.
      if (m.t === "watch") {
        if (phone) return send({ t: "error", error: "not_allowed" });
        watchers.add(ws);
        for (const l of links.values()) {
          if (!l.phone || l.exited !== undefined) continue;
          send(watched(l));
          if (l.kept) send({ t: "wout", id: l.id, d: l.kept.slice(-KEPT_OUTPUT) });
        }
        return;
      }
      if (m.t === "open") {
        const cwd = typeof m.cwd === "string" ? await authorisedFolder(o.config(), m.cwd) : null;
        const ref = Number.isInteger(m.ref) ? m.ref : 0;
        if (!cwd) return send({ t: "error", ref, error: "folder_not_authorised" });
        try {
          let link: Link | null = null;
          const s = terminals.open(
            owner,
            cwd,
            size(m.cols, 80, 500),
            size(m.rows, 24, 300),
            (d) => link && deliver(link, s, d),
            (code) => {
              if (!link) return;
              if (link.phone) toWatchers({ t: "wend", id: link.id, code });
              if (link.ws && link.ws.readyState === WebSocket.OPEN) {
                link.ws.send(JSON.stringify({ t: "exit", id: link.id, code }));
                links.delete(link.id);
              } else if (keep) link.exited = code;
              else links.delete(link.id);
            },
          );
          const fromPhone = phone ?? (keep && !keep.startsWith("local.") ? keep.split(".")[0]! : null);
          link = { id: s.id, owner, cwd, ws, kept: "", keep: !!keep, name: keep, phone: fromPhone, cols: size(m.cols, 80, 500), rows: size(m.rows, 24, 300) };
          links.set(s.id, link);
          if (link.phone) toWatchers(watched(link));
          send({ t: "opened", ref, id: s.id, cwd, pid: s.pty.pid });
        } catch (err) {
          send({ t: "error", ref, error: (err as Error).message });
        }
        return;
      }
      const id = (m as { id?: unknown }).id;
      // The phone is back: its shell writes to this page again, starting with what it printed meanwhile.
      if (m.t === "attach") {
        const l = typeof id === "number" ? links.get(id) : undefined;
        const s = l ? terminals.get(owner, l.id) : undefined;
        if (!keep || !l || l.owner !== owner || (!s && l.exited === undefined)) return send({ t: "error", error: "no_terminal", id });
        clearTimeout(l.timer);
        l.timer = undefined;
        if (l.ws && l.ws !== ws && l.ws.readyState === WebSocket.OPEN) l.ws.close(4410, "taken");
        l.ws = ws;
        send({ t: "attached", id: l.id, cwd: l.cwd, pid: s?.pty.pid });
        if (l.kept) send({ t: "out", id: l.id, d: l.kept.slice(-KEPT_OUTPUT) });
        if (s) resize(l, s, m.cols, m.rows);
        else {
          send({ t: "exit", id: l.id, code: l.exited });
          links.delete(l.id);
        }
        return;
      }
      const s = typeof id === "number" ? terminals.get(owner, id) : undefined;
      if (!s || links.get(s.id)?.ws !== ws) return send({ t: "error", error: "no_terminal" });
      if (m.t === "in" && typeof m.d === "string") s.pty.write(m.d);
      else if (m.t === "newline") s.pty.write(newlineInput(s.pty.process));
      else if (m.t === "resize") resize(links.get(s.id)!, s, m.cols, m.rows);
      else if (m.t === "close") {
        if (links.get(s.id)?.phone) toWatchers({ t: "wend", id: s.id });
        links.delete(s.id);
        terminals.close(owner, s.id);
      }
    });
  };

  /** Ends at once the shells of a phone that was removed, or of every phone when phones are turned off. */
  const forgetPhones = (phoneId?: string) => {
    for (const l of [...links.values()]) {
      if (!l.phone || (phoneId && l.phone !== phoneId)) continue;
      clearTimeout(l.timer);
      links.delete(l.id);
      toWatchers({ t: "wend", id: l.id });
      if (l.ws && l.ws.readyState === WebSocket.OPEN) l.ws.close(4403, "removed");
      terminals.close(l.owner, l.id);
    }
  };

  /** The shells phones are running now, for the computer's pages to say so. */
  const phoneShells = () => [...links.values()].filter((l) => l.phone && l.exited === undefined).map((l) => ({ id: l.id, cwd: l.cwd, phone: phoneName(l.phone!) }));

  return { handleUpgrade, terminals, forgetPhones, phoneShells, close: () => (terminals.closeAll(), wss.close()) };
}
