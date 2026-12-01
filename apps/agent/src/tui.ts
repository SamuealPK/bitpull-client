import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { emitKeypressEvents } from "node:readline";
import { c, width } from "./termrender.js";

/**
 * The input of "bitpull chat" and "bitpull code" in a terminal: a framed box at the bottom with a status
 * line under it, the "/" menu of commands (chosen with the arrows), lists to choose from (models,
 * approvals), a line that says the model is working, and a queue for what is typed meanwhile.
 * What the session prints goes above the box, which is drawn again below it.
 */

export interface TuiCommand {
  name: string;
  args?: string;
  desc: string;
  /** Runs at once even while the model works (it only shows or changes something here). */
  immediate?: boolean;
}

export interface PickItem<T> {
  label: string;
  hint?: string;
  value: T;
  /** For the list's filters (see pick's "filters"): which ones it belongs to. */
  tags?: string[];
}

/** A filter of a long list, chosen with ← →: "all" shows everything. */
export interface PickFilter {
  id: string;
  label: string;
}

interface Key {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  code?: string;
}

/** Keys the kitty keyboard protocol sends as "ESC [ code ; modifiers u", by their code. */
const CSI_U_NAMES: Record<number, string> = { 9: "tab", 13: "return", 27: "escape", 32: "space", 127: "backspace" };

/**
 * Terminals that speak the kitty keyboard protocol (kitty, Ghostty, WezTerm, iTerm2, foot, Alacritty)
 * tell Shift+Enter from Enter, but Node does not read their "ESC [ 13 ; 2 u": this turns such a key
 * into the one Node would have given, with its modifiers. Anything else is returned as it came.
 */
export function fromCsiU(k: Key): Key {
  const m = /^\x1b?\[(\d+)(?::\d+)*(?:;(\d+)(?::\d+)?)?u$/.exec(k.sequence ?? "") ?? /^\[(\d+)(?::\d+)*(?:;(\d+)(?::\d+)?)?u$/.exec(k.code ?? "");
  if (!m) return k;
  const code = Number(m[1]);
  const mods = Math.max(0, Number(m[2] ?? 1) - 1);
  const shift = !!(mods & 1);
  const meta = !!(mods & 2);
  const ctrl = !!(mods & 4);
  const named = CSI_U_NAMES[code];
  if (named) return { name: named, shift, meta, ctrl, sequence: named === "return" ? "\r" : named === "escape" ? "\x1b" : named === "tab" ? "\t" : named === "backspace" ? "\x7f" : " " };
  const ch = String.fromCodePoint(code);
  const lower = ch.toLowerCase();
  const sequence = ctrl && /^[a-z]$/.test(lower) ? String.fromCharCode(lower.charCodeAt(0) & 0x1f) : shift ? ch.toUpperCase() : ch;
  return { name: /^[a-z0-9]$/.test(lower) ? lower : undefined, shift, meta, ctrl, sequence };
}

/** Asks the terminal to tell modified keys apart (kitty protocol, flag 1); terminals without it ignore it. */
const KEYS_ON = "\x1b[>1u";
const KEYS_OFF = "\x1b[<u";

export interface TuiOptions {
  history: string[];
  onHistory?: (h: string[]) => void;
  /** A message or a command, typed and sent. */
  onSubmit: (text: string) => void | Promise<void>;
  /** Esc while busy (stop the model). */
  onInterrupt?: () => void;
  /** Shift+Tab (the mode, in "bitpull code"). */
  onCycle?: () => void;
  onExit: () => void;
  commands: () => TuiCommand[];
  status: () => string;
  /** "!" at the start: a command run here (only in "bitpull code"). */
  bang?: boolean;
  /** Shown under "Working…", one at a time. */
  tips?: string[];
  /** The keys, for "?" on an empty box. */
  shortcuts?: string;
}

/** A line cut to the terminal's width, so that the box is always redrawn in the same place. */
function fit(line: string, cols: number): string {
  if (width(line) <= cols) return line;
  const plain = line.replace(/\x1b\[[0-9;]*m/g, "");
  let out = "";
  let w = 0;
  for (const ch of plain) {
    const cw = width(ch);
    if (w + cw > cols - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}…`;
}

/** Words of a text in rows of at most `w` columns. */
function wrap(text: string, w: number): string[] {
  const out: string[] = [];
  let row = "";
  for (const word of text.split(/\s+/)) {
    if (row && width(row) + 1 + width(word) > w) {
      out.push(row);
      row = word;
    } else row = row ? `${row} ${word}` : word;
  }
  if (row) out.push(row);
  return out.length ? out : [""];
}

/** The typed letters in bold where they appear, the rest painted. */
function boldMatch(text: string, q: string, paint: (s: string) => string): string {
  if (!q) return paint(text);
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return paint(text);
  return `${paint(text.slice(0, i))}${c.bold(paint(text.slice(i, i + q.length)))}${paint(text.slice(i + q.length))}`;
}

const SPIN = ["✶", "✸", "✹", "✺", "✹", "✸"];
const norm = (s: string) => s.toLowerCase().replace(/[:_-]/g, "");

/** Commands for "/q": from the start of the name or of a word inside it; the first is chosen. */
export function matchCommands(list: TuiCommand[], q: string): TuiCommand[] {
  const n = norm(q);
  if (!n) return list;
  const words = (s: string) => s.toLowerCase().split(/[:_-]+/);
  const hit = list.filter((x) => norm(x.name).startsWith(n) || words(x.name).some((w) => w.startsWith(n)));
  return hit.sort((a, b) => Number(norm(b.name).startsWith(n)) - Number(norm(a.name).startsWith(n)) || a.name.localeCompare(b.name));
}

export class Tui {
  private text = "";
  private caret = 0;
  private drawnRow = 0;
  private menuIndex = 0;
  private menuItems: TuiCommand[] = [];
  private histPos = -1;
  private draft = "";
  /** The first row of the input shown, when it is taller than the room on the screen. */
  private scroll = 0;
  private busyLabel: string | null = null;
  private busySince = 0;
  private frame = 0;
  private timer: NodeJS.Timeout | null = null;
  private queue: string[] = [];
  private pasting = false;
  private lastCtrlC = 0;
  private lastEsc = 0;
  private note = "";
  private picking: {
    title: string; subtitle?: string; footer?: string; current?: unknown; items: PickItem<unknown>[]; index: number; done: (v: unknown) => void;
    /** Long lists (owner's request, 2026-11-29): typing searches, ← → change the filter. */
    all?: PickItem<unknown>[]; search?: boolean; query?: string; filters?: PickFilter[]; filter?: number;
  } | null = null;
  private closed = false;
  /**
   * Full screen (owner's request, 2026-11-28): the conversation is kept here and drawn above the box, which
   * stays on the last rows even while the person scrolls back (wheel, PageUp/PageDown), as in Claude Code.
   */
  private full = false;
  private transcript: string[] = [];
  /** Lines of the transcript that were also printed on the normal screen before (the welcome). */
  private shownLines = 0;
  /** Screen rows scrolled back from the newest line. */
  private back = 0;
  private wrapped: { cols: number; upto: number; rows: string[] } = { cols: 0, upto: 0, rows: [] };
  private input: PassThrough | null = null;
  private decoder = new StringDecoder("utf8");
  /** Keys come through here: the wheel's mouse reports are taken out first, readline would type them. */
  private readonly onData = (d: Buffer) => {
    const text = this.decoder.write(d).replace(/\x1b\[<(\d+);\d+;\d+[Mm]/g, (_m, b: string) => {
      const button = Number(b);
      if (button === 64) this.scrollBy(3);
      else if (button === 65) this.scrollBy(-3);
      return "";
    });
    if (text) this.input?.write(text);
  };
  /**
   * The screen row (from 1) where the box's region starts, right under what was printed; null when the
   * terminal did not say where its cursor is. Blank rows fill the space down to the box, so the box sits
   * on the last rows of the terminal, as in Claude Code and Codex, and what is printed scrolls above it.
   */
  private top: number | null = null;
  /** Blank rows drawn between what was printed and the box. */
  private pad = 0;
  private readonly onKey = (s: string | undefined, k: Key | undefined) => {
    // A late answer to "where is the cursor?" is not a key the person pressed.
    if (/^\x1b\[\d+;\d+R$/.test(k?.sequence ?? s ?? "")) return;
    void this.key(s, fromCsiU(k ?? {}));
  };
  /** If the program ends without closing, the terminal still gets its keys back as they were. */
  private readonly onExit = () => void process.stdout.write(KEYS_OFF);
  private readonly onResize = () => this.draw();

  constructor(private o: TuiOptions) {}

  /**
   * Starts reading keys. `shown` is what was printed just before (the welcome): if the terminal does not say
   * where its cursor is (the app's terminal can answer late), the screen is cleared and it is printed again
   * at the top, so the box still goes to the last rows (owner's request, 2026-11-28).
   */
  start(shown?: string) {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdout.on("resize", this.onResize);
    // Pasted text arrives marked, so its line breaks stay in the message instead of sending it.
    process.stdout.write("\x1b[?2004h");
    // Shift+Enter starts a new line, where the terminal can tell it from Enter.
    if (process.stdout.isTTY) {
      process.stdout.write(KEYS_ON);
      process.once("exit", this.onExit);
    }
    const listen = () => {
      if (this.closed) return;
      this.input = new PassThrough();
      emitKeypressEvents(this.input);
      this.input.on("keypress", this.onKey);
      process.stdin.on("data", this.onData);
      this.draw();
    };
    if (!process.stdin.isTTY || !process.stdout.isTTY) return listen();
    // A terminal: the whole screen, its own scrolling, the wheel reported (Shift or Option + drag still selects).
    this.full = true;
    process.stdout.write("\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[H");
    if (shown !== undefined) {
      const lines = shown.replace(/\n+$/, "").split(/\r?\n/);
      this.transcript.push(...lines, "");
      this.shownLines = this.transcript.length;
    }
    return listen();
    // Where is the cursor? The answer ("ESC [ row ; col R") comes on the input, before any key is read.
    let got = "";
    const onData = (d: Buffer) => {
      got += d.toString("latin1");
      const m = /\x1b\[(\d+);(\d+)R/.exec(got);
      if (m) finish(Number(m[1]));
    };
    const finish = (row: number | null) => {
      clearTimeout(timer);
      process.stdin.off("data", onData);
      if (row) this.top = row;
      else if (shown !== undefined) {
        const text = shown.endsWith("\n") ? shown : `${shown}\n`;
        process.stdout.write(`\x1b[2J\x1b[3J\x1b[H${text.replace(/\r?\n/g, "\r\n")}`);
        this.top = Math.min(this.rows(), this.rowsOf(text) + 1);
      }
      listen();
    };
    const timer = setTimeout(() => finish(null), 1200);
    process.stdin.on("data", onData);
    process.stdout.write("\x1b[6n");
  }

  private rows() {
    return Math.max(5, process.stdout.rows || 24);
  }

  /** How many screen rows a text takes once the terminal wraps it. */
  private rowsOf(text: string) {
    const cols = Math.max(1, process.stdout.columns || 80);
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    let n = 0;
    for (const raw of lines) {
      const line = raw.split("\r").at(-1)!.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
      n += Math.max(1, Math.ceil(width(line) / cols));
    }
    return n;
  }

  /** Printed text moved the place where the box starts. */
  private moved(text: string) {
    if (this.top !== null) this.top = Math.min(this.rows(), this.top + this.rowsOf(text));
  }

  /** Puts the terminal back as it was. */
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.full) {
      // Back to the normal screen, where the conversation stays written (the welcome already is).
      process.stdout.write("\x1b[?1000l\x1b[?1006l\x1b[?1049l");
      const rest = this.transcript.slice(this.shownLines);
      if (rest.length) process.stdout.write(`${rest.join("\n")}\n`);
    } else this.clearRegion();
    process.stdout.write("\x1b[?2004l\x1b[?25h");
    if (process.stdout.isTTY) process.stdout.write(KEYS_OFF);
    process.off("exit", this.onExit);
    process.stdin.off("data", this.onData);
    this.input?.off("keypress", this.onKey);
    this.input?.end();
    process.stdout.off("resize", this.onResize);
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    process.stdin.pause();
  }

  /** Text above the box. */
  print(text = "") {
    if (this.closed) return void process.stdout.write(`${text}\n`);
    if (this.full) return this.append(text.replace(/\n$/, ""));
    this.clearRegion();
    const out = text.endsWith("\n") ? text : `${text}\n`;
    process.stdout.write(out);
    this.moved(out);
    this.draw();
  }

  /** Raw output (a command's), above the box, as it comes. */
  write(chunk: string) {
    if (!chunk) return;
    if (this.full) return this.append(chunk.replace(/\r?\n$/, ""));
    this.clearRegion();
    process.stdout.write(chunk.replace(/\r?\n/g, "\r\n"));
    if (!chunk.endsWith("\n")) process.stdout.write("\r\n");
    this.moved(chunk.endsWith("\n") ? chunk : `${chunk}\n`);
    this.draw();
  }

  /** A short line under the box, until the next key. */
  hint(text: string) {
    this.note = text;
    this.draw();
  }

  /** The model works ("Thinking…") or has finished (null): then what waits in the queue goes. */
  busy(label: string | null) {
    this.busyLabel = label;
    if (label) {
      this.busySince = Date.now();
      if (!this.timer) this.timer = setInterval(() => {
        this.frame++;
        this.draw();
      }, 250);
    } else {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      const next = this.queue.shift();
      if (next !== undefined) setImmediate(() => void this.o.onSubmit(next));
    }
    this.draw();
  }

  get isBusy() {
    return this.busyLabel !== null;
  }

  /** A choice with the arrows (or its number), in place of the box. Esc gives null. */
  pick<T>(title: string, items: PickItem<T>[], opts: number | { start?: number; subtitle?: string; footer?: string; current?: T; search?: boolean; filters?: PickFilter[] } = 0): Promise<T | null> {
    const o = typeof opts === "number" ? { start: opts } : opts;
    const start = o.start ?? (o.current !== undefined ? Math.max(0, items.findIndex((it) => it.value === o.current)) : 0);
    return new Promise((resolve) => {
      this.picking = { title, subtitle: o.subtitle, footer: o.footer, current: o.current, items: items as PickItem<unknown>[], index: Math.max(0, Math.min(items.length - 1, start)), done: (v) => resolve(v as T | null) };
      if (o.search || o.filters?.length) Object.assign(this.picking, { all: items as PickItem<unknown>[], search: !!o.search, query: "", filters: o.filters, filter: 0 });
      this.draw();
    });
  }

  /** The rows the search and the filter leave. */
  private refilter() {
    const p = this.picking;
    if (!p || !p.all) return;
    const keep = p.items[p.index]?.value;
    const f = p.filters?.[p.filter ?? 0];
    const words = (p.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    p.items = p.all.filter((it) => (!f || f.id === "all" || (it.tags ?? []).includes(f.id)) && words.every((w) => `${it.label} ${it.hint ?? ""}`.toLowerCase().includes(w)));
    const i = p.items.findIndex((it) => it.value === keep);
    p.index = i >= 0 ? i : 0;
  }

  async confirm(question: string, yes = "Yes", no = "No"): Promise<boolean> {
    return (await this.pick(question, [{ label: yes, value: true }, { label: no, value: false }], 0)) === true;
  }

  /** New lines at the end of the conversation; someone reading further up keeps their place. */
  private append(text: string) {
    const before = this.rowsWrapped().length;
    this.transcript.push(...text.split(/\r?\n/).map((l) => l.split("\r").at(-1)!));
    if (this.transcript.length > 5000) {
      this.transcript.splice(0, this.transcript.length - 5000);
      this.shownLines = 0;
      this.wrapped.upto = Number.MAX_SAFE_INTEGER;
    }
    if (this.back > 0) this.back += this.rowsWrapped().length - before;
    this.draw();
  }

  /** The conversation cut to the width of the terminal (only new lines are cut again). */
  private rowsWrapped() {
    const cols = this.cols();
    if (this.wrapped.cols !== cols || this.wrapped.upto > this.transcript.length) this.wrapped = { cols, upto: 0, rows: [] };
    for (const line of this.transcript.slice(this.wrapped.upto)) this.wrapped.rows.push(...wrapAnsi(line, cols));
    this.wrapped.upto = this.transcript.length;
    return this.wrapped.rows;
  }

  /** Scrolls the conversation: positive goes back to older lines. */
  private scrollBy(n: number) {
    if (!this.full) return;
    this.back = Math.max(0, this.back + n);
    this.draw();
  }

  // ---- drawing -----------------------------------------------------------------------------------
  private cols() {
    return Math.max(20, (process.stdout.columns || 80) - 1);
  }

  private clearRegion() {
    let s = "";
    if (this.drawnRow > 0) s += `\x1b[${this.drawnRow}A`;
    s += "\r\x1b[J";
    process.stdout.write(s);
    this.drawnRow = 0;
    this.pad = 0;
  }

  /** The input split into rows that fit, and where the caret is among them. */
  private layout(prefixFirst: string, prefixOther: string) {
    const max = this.cols() - width(prefixFirst);
    const rows: string[] = [];
    let row = "";
    let w = 0;
    let caretRow = 0;
    let caretCol = 0;
    const chars = [...this.text];
    let index = 0;
    const atCaret = () => {
      caretRow = rows.length;
      caretCol = w;
    };
    for (const ch of chars) {
      if (index === this.caretCharIndex()) atCaret();
      if (ch === "\n") {
        rows.push(row);
        row = "";
        w = 0;
      } else {
        const cw = width(ch);
        if (w + cw > max) {
          rows.push(row);
          row = "";
          w = 0;
          if (index === this.caretCharIndex()) atCaret();
        }
        row += ch;
        w += cw;
      }
      index++;
    }
    if (index === this.caretCharIndex()) atCaret();
    rows.push(row);
    return { rows: rows.map((r, i) => (i === 0 ? prefixFirst : prefixOther) + r), caretRow, caretCol: caretCol + width(prefixFirst) };
  }

  /** Where each row of the box starts and ends in the text (offsets), wrapped as layout() wraps it. */
  private grid() {
    const max = this.cols() - 2;
    const rows: { off: number; end: number }[] = [];
    let start = 0;
    let w = 0;
    let off = 0;
    for (const ch of this.text) {
      if (ch === "\n") {
        rows.push({ off: start, end: off });
        off += 1;
        start = off;
        w = 0;
        continue;
      }
      const cw = width(ch);
      if (w + cw > max) {
        rows.push({ off: start, end: off });
        start = off;
        w = 0;
      }
      w += cw;
      off += ch.length;
    }
    rows.push({ off: start, end: off });
    return rows;
  }

  /** The row the caret is on (at a wrap, the caret is at the start of the next row, as drawn). */
  private caretRowIn(grid: { off: number }[]) {
    let r = 0;
    while (r + 1 < grid.length && grid[r + 1]!.off <= this.caret) r++;
    return r;
  }

  /** The offset in a row closest to a column. */
  private columnIn(row: { off: number; end: number }, col: number) {
    let i = row.off;
    let w = 0;
    for (const ch of this.text.slice(row.off, row.end)) {
      const cw = width(ch);
      if (w + cw > col) break;
      w += cw;
      i += ch.length;
    }
    return i;
  }

  /** The caret counted in characters (the text may hold characters made of two UTF-16 units). */
  private caretCharIndex() {
    return [...this.text.slice(0, this.caret)].length;
  }

  private draw() {
    if (this.closed) return;
    const cols = this.cols();
    const lines: string[] = [];
    let caretLine = 0;
    let caretCol = 0;
    if (this.busyLabel) {
      const s = Math.floor((Date.now() - this.busySince) / 1000);
      const t = s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
      lines.push(`${c.orange(SPIN[this.frame % SPIN.length]!)} ${c.orange(this.busyLabel)} ${c.gray(`(${t} · esc to interrupt)`)}`);
      const tips = this.o.tips ?? [];
      if (tips.length && s >= 3) lines.push(c.gray(`  ⎿  Tip: ${tips[Math.floor((this.busySince / 1000 + s) / 20) % tips.length]}`));
      lines.push("");
    }
    for (const q of this.queue) lines.push(c.gray(`  ↳ queued: ${q.split("\n")[0]!.slice(0, cols - 14)}`));
    if (this.picking) {
      // A list in place of the box: title, a line about it, numbered rows with a second column,
      // the current value marked, at most ten rows at a time, and what the keys do.
      const p = this.picking;
      lines.push(c.accent("─".repeat(cols)));
      lines.push(`  ${c.bold(c.accent(p.title))}`);
      if (p.subtitle) for (const l of wrap(p.subtitle, cols - 4)) lines.push(`  ${c.gray(l)}`);
      if (p.filters?.length) lines.push(`  ${p.filters.map((f, i) => (i === (p.filter ?? 0) ? c.accent(`[${f.label}]`) : c.gray(f.label))).join(c.gray(" · "))}`);
      if (p.search) lines.push(`  ${c.gray("Search:")} ${p.query ?? ""}${c.accent("▏")}${p.all ? c.gray(`  ${p.items.length}/${p.all.length}`) : ""}`);
      lines.push("");
      if (!p.items.length) lines.push(`  ${c.gray("Nothing matches: change the search or the filter.")}`);
      const visible = 10;
      const first = Math.max(0, Math.min(p.index - visible + 1, p.items.length - visible));
      const top = Math.max(0, Math.min(first, p.index));
      const shown = p.items.slice(top, top + visible);
      const numW = String(p.items.length).length + 1;
      const labelW = Math.min(36, Math.max(...shown.map((it) => width(it.label) + (it.value === p.current ? 2 : 0))) + 2);
      shown.forEach((it, k) => {
        const i = top + k;
        const on = i === p.index;
        const isCurrent = p.current !== undefined && it.value === p.current;
        const mark = on ? c.accent("❯") : k === shown.length - 1 && top + visible < p.items.length ? c.gray("↓") : k === 0 && top > 0 ? c.gray("↑") : " ";
        const num = c.gray(`${i + 1}.`.padStart(numW));
        const label = `${it.label}${isCurrent ? " ✔" : ""}`;
        const painted = isCurrent ? c.green(label) : on ? c.accent(label) : label;
        const pad = " ".repeat(Math.max(1, labelW - width(label)));
        const hintW = Math.max(10, cols - 6 - numW - labelW);
        const hint = it.hint ? wrap(it.hint, hintW) : [""];
        lines.push(`  ${mark} ${num} ${painted}${pad}${c.gray(hint[0] ?? "")}`);
        for (const more of hint.slice(1)) lines.push(`${" ".repeat(5 + numW + labelW)}${c.gray(more)}`);
      });
      if (top + visible < p.items.length) lines.push(c.gray(`      … +${p.items.length - top - visible} more`));
      lines.push("");
      lines.push(`  ${c.gray(p.footer ?? (p.all ? `Type to search · ${p.filters?.length ? "← → filter · " : ""}↑↓ move · Enter choose · Esc cancel` : "Enter to choose · ↑↓ to move · Esc to cancel"))}`);
      caretLine = lines.length - 1;
      caretCol = 0;
    } else {
      // The "/" menu sits above the box: what was typed is in bold, in the name and in the description.
      this.updateMenu();
      if (this.menuItems.length) {
        const q = (/^\/(\S*)$/.exec(this.text)?.[1] ?? "").toLowerCase();
        const from = Math.max(0, Math.min(this.menuIndex - 3, this.menuItems.length - 8));
        const shown = this.menuItems.slice(from, from + 8);
        const nameW = Math.min(30, Math.max(...shown.map((x) => width(`/${x.name}${x.args ? ` ${x.args}` : ""}`))) + 4);
        const descW = Math.max(10, cols - nameW - 4);
        for (const it of shown) {
          const on = this.menuItems.indexOf(it) === this.menuIndex;
          const name = `/${it.name}${it.args ? ` ${it.args}` : ""}`;
          const nameText = boldMatch(name, q, on ? c.accent : (x) => x);
          const desc = wrap(it.desc, descW);
          const paint = on ? c.accent : c.gray;
          lines.push(`  ${on ? c.accent("❯") : " "} ${nameText}${" ".repeat(Math.max(1, nameW - width(name)))}${boldMatch(desc[0] ?? "", q, paint)}`);
          for (const more of desc.slice(1, 2)) lines.push(`    ${" ".repeat(nameW)}${paint(more)}`);
        }
        lines.push("");
      }
      const shell = this.o.bang && this.text.startsWith("!");
      const rule = (shell ? c.orange : c.gray)("─".repeat(cols));
      const L = this.layout(shell ? `${c.orange("!")} ` : `${c.accent("❯")} `, "  ");
      // A long message scrolls inside the box, which never grows past the screen: the rows around the
      // caret are shown, and the rules say how many more there are above and below.
      const room = Math.max(1, this.rows() - lines.length - 4);
      const shown = Math.min(L.rows.length, room);
      this.scroll = Math.max(0, Math.min(this.scroll, L.rows.length - shown));
      if (L.caretRow < this.scroll) this.scroll = L.caretRow;
      if (L.caretRow >= this.scroll + shown) this.scroll = L.caretRow - shown + 1;
      const above = this.scroll;
      const below = L.rows.length - this.scroll - shown;
      const paint = shell ? c.orange : c.gray;
      const ruleWith = (note: string) => (note ? `${paint("── ")}${c.gray(note)}${paint(` ${"─".repeat(Math.max(0, cols - width(note) - 4))}`)}` : rule);
      lines.push(ruleWith(above ? `↑ ${above} more line${above === 1 ? "" : "s"}` : ""));
      caretLine = lines.length + L.caretRow - this.scroll;
      caretCol = L.caretCol;
      if (!this.text) L.rows[0] = `${L.rows[0]}${c.gray(shell ? "" : "Type a message, / for commands")}`;
      lines.push(...L.rows.slice(this.scroll, this.scroll + shown));
      lines.push(ruleWith(below ? `↓ ${below} more line${below === 1 ? "" : "s"}` : ""));
      lines.push(`  ${this.note ? c.yellow(this.note) : this.text.startsWith("!") && this.o.bang ? c.orange("! runs this command here, then the agent answers about it · esc to leave") : this.o.status()}`);
    }
    if (this.full) return this.drawFull(lines, caretLine, caretCol, cols);
    // Blank rows down to the box, so that it stays on the last rows of the terminal.
    const rows = this.rows();
    if (this.top !== null) this.top = Math.min(this.top, rows);
    const pad = this.top === null ? 0 : Math.max(0, rows - (this.top - 1) - lines.length);
    let s = "\x1b[?25l";
    if (this.drawnRow > 0) s += `\x1b[${this.drawnRow}A`;
    s += "\r\x1b[J";
    s += "\r\n".repeat(pad);
    s += lines.map((l) => fit(l, cols)).join("\r\n");
    const up = lines.length - 1 - caretLine;
    if (up > 0) s += `\x1b[${up}A`;
    s += "\r";
    if (caretCol > 0) s += `\x1b[${caretCol}C`;
    s += "\x1b[?25h";
    process.stdout.write(s);
    // A box taller than the room left scrolled the screen: what was printed went up with it.
    if (this.top !== null) this.top = Math.max(1, Math.min(this.top, rows - lines.length - pad + 1));
    this.pad = pad;
    this.drawnRow = caretLine + pad;
  }

  /** The whole screen: the conversation where it was scrolled to, then the box on the last rows. */
  private drawFull(box: string[], caretLine: number, caretCol: number, cols: number) {
    const rows = this.rows();
    const room = Math.max(1, rows - box.length);
    const all = this.rowsWrapped();
    this.back = Math.min(this.back, Math.max(0, all.length - room));
    const end = all.length - this.back;
    const view = all.slice(Math.max(0, end - room), end);
    while (view.length < room) view.unshift("");
    if (this.back > 0) view[view.length - 1] = c.gray(`── ↓ ${this.back} more row${this.back === 1 ? "" : "s"} below · PageDown or the wheel to go back ──`);
    let s = "\x1b[?25l\x1b[H";
    s += [...view, ...box].map((l) => `${fit(l, cols)}\x1b[K`).join("\r\n");
    s += `\x1b[${Math.min(rows, room + caretLine + 1)};${caretCol + 1}H\x1b[?25h`;
    process.stdout.write(s);
  }

  private updateMenu() {
    const m = /^\/(\S*)$/.exec(this.text);
    if (!m || this.picking) {
      this.menuItems = [];
      return;
    }
    const before = this.menuItems.map((x) => x.name).join();
    this.menuItems = matchCommands(this.o.commands(), m[1]!);
    if (this.menuItems.map((x) => x.name).join() !== before) this.menuIndex = 0;
    this.menuIndex = Math.min(this.menuIndex, Math.max(0, this.menuItems.length - 1));
  }

  // ---- keys --------------------------------------------------------------------------------------
  private set(text: string, caret = text.length) {
    this.text = text;
    this.caret = caret;
  }

  private insert(s: string) {
    this.set(this.text.slice(0, this.caret) + s + this.text.slice(this.caret), this.caret + s.length);
  }

  private submit() {
    let text = this.text.trim();
    // A command being typed with a highlighted one: that one (one that needs words gets them first).
    if (this.menuItems.length && /^\/\S*$/.test(text)) {
      const it = this.menuItems[this.menuIndex]!;
      if (it.args?.startsWith("<")) {
        this.set(`/${it.name} `);
        return;
      }
      text = `/${it.name}`;
    }
    if (!text) return;
    const h = this.o.history.filter((x) => x !== text);
    h.unshift(text);
    this.o.history.splice(0, this.o.history.length, ...h.slice(0, 500));
    this.o.onHistory?.(this.o.history);
    this.histPos = -1;
    this.set("");
    this.menuItems = [];
    const immediate = text.startsWith("/") && this.o.commands().find((x) => x.name === text.slice(1).split(/\s/)[0])?.immediate;
    if (this.busyLabel && !immediate) this.queue.push(text);
    else void this.o.onSubmit(text);
  }

  private wordLeft() {
    let i = this.caret;
    while (i > 0 && /\s/.test(this.text[i - 1]!)) i--;
    while (i > 0 && !/\s/.test(this.text[i - 1]!)) i--;
    return i;
  }

  private wordRight() {
    let i = this.caret;
    while (i < this.text.length && /\s/.test(this.text[i]!)) i++;
    while (i < this.text.length && !/\s/.test(this.text[i]!)) i++;
    return i;
  }

  private async key(s: string | undefined, k: Key) {
    if (this.closed) return;
    const seq = k.sequence ?? s ?? "";
    if (k.name === "paste-start" || seq === "\x1b[200~") return void (this.pasting = true);
    if (k.name === "paste-end" || seq === "\x1b[201~") return void ((this.pasting = false), this.draw());
    if (this.pasting) {
      this.insert(seq === "\r" ? "\n" : seq);
      return;
    }
    if (this.note && k.name !== undefined) this.note = "";

    // A list to choose from.
    if (this.picking) {
      const p = this.picking;
      const done = (v: unknown) => {
        this.picking = null;
        this.draw();
        p.done(v);
      };
      const n = Math.max(1, p.items.length);
      if (k.name === "up") p.index = (p.index - 1 + n) % n;
      else if (k.name === "down" || (k.name === "tab" && !p.filters?.length)) p.index = (p.index + 1) % n;
      else if (p.filters?.length && (k.name === "right" || k.name === "tab")) { p.filter = ((p.filter ?? 0) + 1) % p.filters.length; this.refilter(); }
      else if (p.filters?.length && k.name === "left") { p.filter = ((p.filter ?? 0) - 1 + p.filters.length) % p.filters.length; this.refilter(); }
      else if (k.name === "return") return p.items.length ? done(p.items[p.index]!.value) : this.draw();
      else if (p.search && k.name === "backspace") { p.query = (p.query ?? "").slice(0, -1); this.refilter(); }
      else if (p.search && !k.ctrl && !k.meta && seq.length === 1 && seq >= " " && !(/^[1-9]$/.test(seq) && !p.query)) { p.query = (p.query ?? "") + seq; this.refilter(); }
      else if (k.name === "escape" || (k.ctrl && k.name === "c")) return done(null);
      else if (/^[1-9]$/.test(seq) && Number(seq) <= p.items.length) return done(p.items[Number(seq) - 1]!.value);
      else if (/^[yYsS]$/.test(seq) && p.items.length === 2) return done(p.items[0]!.value);
      else if (/^[nN]$/.test(seq) && p.items.length === 2) return done(p.items[1]!.value);
      return this.draw();
    }

    const menu = this.menuItems.length > 0;
    if (k.ctrl && k.name === "c") {
      if (this.busyLabel) {
        this.o.onInterrupt?.();
      } else if (this.text) {
        this.set("");
      } else if (Date.now() - this.lastCtrlC < 2000) {
        return this.o.onExit();
      } else {
        this.lastCtrlC = Date.now();
        this.note = "Press Ctrl+C again to exit";
      }
      return this.draw();
    }
    if (k.ctrl && k.name === "d") {
      if (!this.text) return this.o.onExit();
      this.set(this.text.slice(0, this.caret) + this.text.slice(this.caret + 1), this.caret);
      return this.draw();
    }
    if (k.name === "escape") {
      if (menu) this.set("");
      else if (this.busyLabel) this.o.onInterrupt?.();
      else if (this.text && Date.now() - this.lastEsc < 600) this.set("");
      else if (this.text.startsWith("!") && this.text.length === 1) this.set("");
      this.lastEsc = Date.now();
      return this.draw();
    }
    if (seq === "?" && !this.text && this.o.shortcuts) {
      this.print(this.o.shortcuts);
      return;
    }
    if (k.name === "tab" && k.shift) {
      this.o.onCycle?.();
      return this.draw();
    }
    if (k.name === "tab") {
      if (menu) this.set(`/${this.menuItems[this.menuIndex]!.name} `);
      return this.draw();
    }
    if (k.name === "return") {
      // Shift+Enter or Alt+Enter: a new line. Enter alone sends.
      if (k.meta || k.shift) this.insert("\n");
      else if (this.text[this.caret - 1] === "\\") this.set(`${this.text.slice(0, this.caret - 1)}\n${this.text.slice(this.caret)}`, this.caret);
      else this.submit();
      return this.draw();
    }
    if (k.name === "enter" || (k.ctrl && k.name === "j")) {
      this.insert("\n");
      return this.draw();
    }
    if (k.name === "up" || k.name === "down") {
      if (menu) {
        this.menuIndex = (this.menuIndex + (k.name === "up" ? -1 : 1) + this.menuItems.length) % this.menuItems.length;
        return this.draw();
      }
      // Up and down move through the rows as they are shown (a long line wraps into several);
      // past the first or the last row they go through what was sent before.
      const grid = this.grid();
      const row = this.caretRowIn(grid);
      const firstLine = row === 0;
      const lastLine = row === grid.length - 1;
      if (k.name === "up" && firstLine && this.o.history.length) {
        if (this.histPos === -1) this.draft = this.text;
        this.histPos = Math.min(this.o.history.length - 1, this.histPos + 1);
        this.set(this.o.history[this.histPos]!);
      } else if (k.name === "down" && lastLine && this.histPos >= 0) {
        this.histPos--;
        this.set(this.histPos >= 0 ? this.o.history[this.histPos]! : this.draft);
      } else if (k.name === "up" && !firstLine) this.caret = this.columnIn(grid[row - 1]!, width(this.text.slice(grid[row]!.off, this.caret)));
      else if (k.name === "down" && !lastLine) this.caret = this.columnIn(grid[row + 1]!, width(this.text.slice(grid[row]!.off, this.caret)));
      return this.draw();
    }
    // Page up and down: a screen of rows at a time, in a long message.
    if ((k.name === "pageup" || k.name === "pagedown") && this.full && (k.shift || !this.text.includes("\n"))) {
      return this.scrollBy((k.name === "pageup" ? 1 : -1) * Math.max(1, this.rows() - 8));
    }
    if (k.name === "pageup" || k.name === "pagedown") {
      const grid = this.grid();
      const row = this.caretRowIn(grid);
      const step = Math.max(1, this.rows() - 6);
      const to = Math.max(0, Math.min(grid.length - 1, row + (k.name === "pageup" ? -step : step)));
      this.caret = this.columnIn(grid[to]!, width(this.text.slice(grid[row]!.off, this.caret)));
      return this.draw();
    }
    if (k.name === "left") this.caret = k.meta || k.ctrl ? this.wordLeft() : Math.max(0, this.caret - (this.text.codePointAt(this.caret - 2)! > 0xffff ? 2 : 1));
    else if (k.name === "right") this.caret = k.meta || k.ctrl ? this.wordRight() : Math.min(this.text.length, this.caret + (this.text.codePointAt(this.caret)! > 0xffff ? 2 : 1));
    else if (k.name === "home" || (k.ctrl && k.name === "a")) this.caret = this.text.lastIndexOf("\n", this.caret - 1) + 1;
    else if (k.name === "end" || (k.ctrl && k.name === "e")) this.caret = ((i) => (i < 0 ? this.text.length : i))(this.text.indexOf("\n", this.caret));
    else if (k.name === "backspace") {
      if (k.meta || k.ctrl) {
        const i = this.wordLeft();
        this.set(this.text.slice(0, i) + this.text.slice(this.caret), i);
      } else if (this.caret > 0) {
        const n = this.text.codePointAt(this.caret - 2)! > 0xffff ? 2 : 1;
        this.set(this.text.slice(0, this.caret - n) + this.text.slice(this.caret), this.caret - n);
      }
    } else if (k.name === "delete") this.set(this.text.slice(0, this.caret) + this.text.slice(this.caret + 1), this.caret);
    else if (k.ctrl && k.name === "u") {
      const start = this.text.lastIndexOf("\n", this.caret - 1) + 1;
      this.set(this.text.slice(0, start) + this.text.slice(this.caret), start);
    }
    else if (k.ctrl && k.name === "k") this.set(this.text.slice(0, this.caret), this.caret);
    else if (k.ctrl && k.name === "w") {
      const i = this.wordLeft();
      this.set(this.text.slice(0, i) + this.text.slice(this.caret), i);
    } else if (k.meta && k.name === "b") this.caret = this.wordLeft();
    else if (k.meta && k.name === "f") this.caret = this.wordRight();
    else if (k.ctrl && k.name === "l") {
      if (this.full) {
        this.transcript = [];
        this.shownLines = 0;
        this.back = 0;
        this.wrapped = { cols: 0, upto: 0, rows: [] };
      }
      process.stdout.write("\x1b[2J\x1b[H");
      this.drawnRow = 0;
      if (this.top !== null) this.top = 1;
    } else if (seq && !k.ctrl && !k.meta && !/^\x1b/.test(seq) && seq >= " ") this.insert(seq);
    else if (seq && !k.ctrl && !k.meta && seq.length > 1 && !/^\x1b/.test(seq)) this.insert(seq.replace(/\r/g, "\n"));
    this.draw();
  }
}

/**
 * A line cut into rows of the terminal's width, colours kept: escape codes take no room, and the colour in
 * use at a cut starts the next row again.
 */
export function wrapAnsi(line: string, cols: number): string[] {
  if (!line) return [""];
  const out: string[] = [];
  let row = "";
  let w = 0;
  let sgr = "";
  const re = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|[\s\S]/gu;
  for (const m of line.matchAll(re)) {
    const piece = m[0];
    if (piece.startsWith("\x1b")) {
      row += piece;
      if (piece.endsWith("m")) sgr = /\x1b\[0?m/.test(piece) ? "" : sgr + piece;
      continue;
    }
    const pw = width(piece);
    if (w + pw > cols && w > 0) {
      out.push(`${row}\x1b[0m`);
      row = sgr;
      w = 0;
    }
    row += piece;
    w += pw;
  }
  out.push(row);
  return out;
}
