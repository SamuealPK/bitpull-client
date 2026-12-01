/**
 * The bridge between BitPull's Projects page and the real VS Code (VSCodium) shown inside it.
 *
 * BitPull's own extension in VSCodium ("BitPull bridge", ui/vscode-bridge) talks to the dashboard's server
 * with a token of its own, which opens only the /bridge/ addresses below, from this computer only:
 * - it waits for commands (open a file at a line, show the agent's changes as a diff);
 * - it tells what the person is looking at (file, selection), for the agent;
 * - it asks for Tab completion (the same local model as the classic editor) and applies the settings
 *   brought from Cursor / VS Code.
 */
import { randomBytes } from "node:crypto";

export type BridgeCommand =
  | { type: "open"; folder: string; path: string; line?: number }
  | { type: "diff"; path: string; work: string; id: string; title: string }
  | { type: "reload"; folder: string; path: string }
  | { type: "apply"; settings?: Record<string, unknown>; extensions?: string[]; keybindings?: unknown[] }
  | { type: "command"; command: string }
  | { type: "theme"; dark: boolean }
  | { type: "drop"; paths: string[] };

export interface BridgeEvent {
  n: number;
  type: "active" | "ask" | "ready" | "applied";
  path?: string;
  line?: number;
  selection?: string;
  folder?: string;
  /** "applied": how many settings, extensions and shortcuts VS Code took. */
  done?: { settings: number; extensions: number; of: number; keybindings: number };
}

const MAX_QUEUE = 50;
const MAX_EVENTS = 100;

/** A project's folder as each side writes it (VS Code, BitPull): the same folder compares equal. */
const folderKey = (f: string | null | undefined): string | null => (f ? f.replace(/[\\/]+$/, "").toLowerCase() : null);

export class VscodeBridge {
  readonly token = randomBytes(24).toString("hex");
  /** Changes when BitPull restarts: the page then reads events from the start again. */
  readonly epoch = randomBytes(6).toString("hex");
  /**
   * Projects keeps one VS Code window per project open (see ide.js): a command for a project goes to that
   * project's window. `folder` null: any window (settings, theme), or a window of an older bridge that does
   * not say its folder.
   */
  private queue: { cmd: BridgeCommand; folder: string | null }[] = [];
  private waiting: { folder: string | null; done: (c: BridgeCommand | null) => void }[] = [];
  private events: BridgeEvent[] = [];
  private nextEvent = 0;
  /** What the person has open in VS Code now: shown to the agent on request. */
  current: { path?: string; line?: number; selection?: string; folder?: string; at?: number } = {};
  /** BitPull's theme (dark or light), which VS Code follows. */
  theme: { dark: boolean } = { dark: true };
  /** The model chosen in BitPull's agent panel, for VS Code's AI buttons (commit message, conflicts). */
  model: { model: string; label: string; paid?: boolean; rented?: boolean; placement: "auto" | "mine" } | null = null;
  /** Settings and extensions waiting to be applied (from "Import from Cursor / VS Code"). */
  pendingSetup: Extract<BridgeCommand, { type: "apply" }> | null = null;

  /** `folder`: the project whose window must do it (open, reload and diff say it themselves; drop is told). */
  send(cmd: BridgeCommand, folder?: string | null) {
    const want = folderKey(folder ?? ("folder" in cmd ? cmd.folder : null));
    // That project's window first; else a window that does not say its folder; any window when no project is named.
    const i = want ? this.waiting.findIndex((w) => w.folder === want) : 0;
    const j = i >= 0 ? i : this.waiting.findIndex((w) => w.folder === null);
    const w = j >= 0 ? this.waiting[j] : undefined;
    if (w) return w.done(cmd);
    this.queue.push({ cmd, folder: want });
    if (this.queue.length > MAX_QUEUE) this.queue.shift();
  }

  /** The extension's long wait for the next command for its window (`folder`): one, or null after `waitMs`. */
  poll(waitMs = 25_000, folder?: string | null): Promise<BridgeCommand | null> {
    const mine = folderKey(folder);
    const i = this.queue.findIndex((q) => !q.folder || !mine || q.folder === mine);
    const queued = i >= 0 ? this.queue.splice(i, 1)[0] : undefined;
    if (queued) return Promise.resolve(queued.cmd);
    return new Promise((resolve) => {
      const entry = {
        folder: mine,
        done: (x: BridgeCommand | null) => {
          clearTimeout(timer);
          this.waiting = this.waiting.filter((w) => w !== entry);
          resolve(x);
        },
      };
      const timer = setTimeout(() => entry.done(null), waitMs);
      timer.unref?.();
      this.waiting.push(entry);
    });
  }

  event(e: Omit<BridgeEvent, "n">): BridgeEvent {
    const ev: BridgeEvent = {
      n: this.nextEvent++,
      type: e.type,
      ...(typeof e.path === "string" ? { path: e.path.slice(0, 2000) } : {}),
      ...(typeof e.line === "number" ? { line: e.line } : {}),
      ...(typeof e.selection === "string" ? { selection: e.selection.slice(0, 20_000) } : {}),
      ...(typeof e.folder === "string" ? { folder: e.folder.slice(0, 2000) } : {}),
      ...(e.done ? { done: e.done } : {}),
    };
    if (ev.type === "active") this.current = { path: ev.path, line: ev.line, selection: ev.selection, folder: ev.folder, at: Date.now() };
    this.events.push(ev);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    return ev;
  }

  /** VS Code is open and waiting for commands. */
  get connected(): boolean {
    return this.waiting.length > 0;
  }

  /** Settings and extensions for VS Code: now if it is open, else when it next connects. */
  setup(cmd: Extract<BridgeCommand, { type: "apply" }>) {
    if (this.connected) this.send(cmd);
    else this.pendingSetup = cmd;
  }

  eventsAfter(n: number): BridgeEvent[] {
    return this.events.filter((e) => e.n >= n);
  }

  /** Waiting commands are dropped when VS Code restarts (they were for the old window). */
  reset() {
    this.queue = [];
    for (const w of this.waiting.splice(0)) w.done(null);
  }
}
