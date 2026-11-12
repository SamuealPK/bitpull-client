/**
 * Answers and changes drawn in the terminal with colours: Markdown (headings, lists, bold, `code`),
 * code blocks with simple syntax colours, and changes to a file with line numbers on red and green.
 * Plain text when the output is not a terminal or NO_COLOR is set.
 */

const TRUE = /truecolor|24bit/i.test(process.env.COLORTERM ?? "") || process.env.TERM_PROGRAM === "BitPull" || process.env.TERM_PROGRAM === "vscode" || process.env.TERM_PROGRAM === "iTerm.app";
const on = () => !!process.stdout.isTTY && !process.env.NO_COLOR;
const sgr = (code: string) => (s: string) => (on() ? `\x1b[${code}m${s}\x1b[0m` : s);

export const c = {
  dim: sgr("2"),
  bold: sgr("1"),
  italic: sgr("3"),
  under: sgr("4"),
  red: sgr("31"),
  green: sgr("32"),
  yellow: sgr("33"),
  blue: sgr("38;5;111"),
  accent: sgr("38;5;105"),
  cyan: sgr("36"),
  magenta: sgr("38;5;176"),
  orange: sgr("38;5;215"),
  gray: sgr("38;5;245"),
  keyword: sgr("38;5;204"),
  string: sgr("38;5;186"),
  number: sgr("38;5;141"),
  comment: sgr("38;5;242"),
  fn: sgr("38;5;149"),
  // Dark bands, as editors draw changes: 24-bit colours where the terminal has them, the nearest of 256 elsewhere.
  removed: sgr(TRUE ? "48;2;61;20;23" : "48;5;52"),
  added: sgr(TRUE ? "48;2;19;52;29" : "48;5;22"),
  removedNum: sgr(TRUE ? "38;2;232;125;125;48;2;61;20;23" : "38;5;203;48;5;52"),
  addedNum: sgr(TRUE ? "38;2;125;209;140;48;2;19;52;29" : "38;5;114;48;5;22"),
};

/** Visible width of a string: colours take no room; most East Asian characters take two columns. */
export function width(s: string): number {
  let w = 0;
  for (const ch of s.replace(/\x1b\[[0-9;]*m/g, "")) {
    const cp = ch.codePointAt(0)!;
    w += (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x1f300 && cp <= 0x1faff) ? 2 : 1;
  }
  return w;
}

// ---- code ----------------------------------------------------------------------------------------
const KEYWORDS = new Set(
  (
    "abstract async await break case catch class const continue def default del do elif else enum except export extends false finally fn for from func function " +
    "go if impl import in instanceof interface is lambda let loop match mod module mut new nil none not null of or package pass private protected pub public " +
    "raise return self static struct super switch this throw true try type typeof use var void where while with yield True False None and as def"
  ).split(" "),
);

/** One line of code with colours: strings, comments, numbers, keywords and calls. */
export function highlight(line: string, lang = ""): string {
  if (!on()) return line;
  const hash = /^(py|python|sh|bash|zsh|shell|rb|ruby|yaml|yml|toml|r|perl|dockerfile|make|makefile|conf|ini)$/i.test(lang);
  let out = "";
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const comment = (hash ? /^#.*/ : /^(\/\/.*|#!.*|--\s.*)/).exec(rest) || /^\/\*.*?(\*\/|$)/.exec(rest);
    if (comment) {
      out += c.comment(comment[0]);
      i += comment[0].length;
      continue;
    }
    const str = /^("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)/.exec(rest);
    if (str) {
      out += c.string(str[0]);
      i += str[0].length;
      continue;
    }
    const num = /^\b(0x[0-9a-f]+|\d[\d_]*(\.\d+)?(e[+-]?\d+)?)\b/i.exec(rest);
    if (num) {
      out += c.number(num[0]);
      i += num[0].length;
      continue;
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(rest);
    if (word) {
      const w = word[0];
      const call = line[i + w.length] === "(";
      out += KEYWORDS.has(w) ? c.keyword(w) : call ? c.fn(w) : /^[A-Z]/.test(w) ? c.blue(w) : w;
      i += w.length;
      continue;
    }
    out += line[i];
    i++;
  }
  return out;
}

// ---- Markdown ------------------------------------------------------------------------------------
const inline = (s: string) =>
  s
    .replace(/`([^`]+)`/g, (_m, x: string) => c.cyan(x))
    .replace(/\*\*([^*]+)\*\*/g, (_m, x: string) => c.bold(x))
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, (_m, a: string, x: string) => `${a}${c.italic(x)}`)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_m, t: string, u: string) => `${c.under(t)} ${c.gray(`(${u})`)}`);

/** An answer of a model, in Markdown, drawn for the terminal. */
export function renderMarkdown(text: string): string {
  const out: string[] = [];
  let fence: { lang: string } | null = null;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const f = /^\s*(```|~~~)\s*([\w+#.-]*)/.exec(line);
    if (f) {
      if (fence) {
        fence = null;
        out.push(c.comment("  ╰─"));
      } else {
        fence = { lang: f[2] ?? "" };
        out.push(c.comment(`  ╭─ ${fence.lang || "code"}`));
      }
      continue;
    }
    if (fence) {
      out.push(`${c.comment("  │ ")}${highlight(line, fence.lang)}`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      out.push(h[1]!.length <= 2 ? c.bold(c.under(h[2]!)) : c.bold(h[2]!));
      continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      const mark = /\d/.test(li[2]!) ? c.accent(li[2]!) : c.accent("•");
      out.push(`${li[1]}${mark} ${inline(li[3]!)}`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      out.push(`${c.gray("▎")} ${c.italic(inline(line.replace(/^\s*>\s?/, "")))}`);
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push(c.gray("─".repeat(Math.min(60, (process.stdout.columns || 80) - 2))));
      continue;
    }
    out.push(inline(line));
  }
  if (fence) out.push(c.comment("  ╰─"));
  return out.join("\n");
}

// ---- changes to a file ---------------------------------------------------------------------------
/** The lines that changed between two versions, with their numbers and two lines around each change. */
export function numberedDiff(before: string, after: string, context = 2): { kind: " " | "-" | "+"; old?: number; new?: number; text: string }[] | null {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000) return null;
  const t = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const all: { kind: " " | "-" | "+"; old?: number; new?: number; text: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) all.push({ kind: " ", old: ++i, new: ++j, text: a[i - 1]! });
    else if (i < a.length && (j === b.length || t[i + 1]![j]! >= t[i]![j + 1]!)) all.push({ kind: "-", old: ++i, text: a[i - 1]! });
    else all.push({ kind: "+", new: ++j, text: b[j - 1]! });
  }
  const keep = new Set<number>();
  all.forEach((l, k) => {
    if (l.kind !== " ") for (let d = -context; d <= context; d++) keep.add(k + d);
  });
  const out: typeof all = [];
  let last = -2;
  all.forEach((l, k) => {
    if (!keep.has(k)) return;
    if (last >= 0 && k > last + 1) out.push({ kind: " ", text: "…" });
    out.push(l);
    last = k;
  });
  return out;
}

/** A change to a file, drawn with line numbers: removed lines on red, added lines on green. */
export function renderDiff(before: string, after: string, fallback = "", maxLines = 400): string {
  const lines = numberedDiff(before, after);
  if (!lines) return fallback;
  const cols = process.stdout.columns ?? 100;
  const numW = String(Math.max(before.split("\n").length, after.split("\n").length)).length;
  const out: string[] = [];
  for (const l of lines.slice(0, maxLines)) {
    if (l.text === "…" && l.old === undefined && l.new === undefined) {
      out.push(c.gray(`${" ".repeat(numW)}  …`));
      continue;
    }
    const n = String(l.kind === "+" ? l.new : l.old ?? l.new ?? "").padStart(numW);
    const body = `${n} ${l.kind} ${l.text}`;
    const pad = " ".repeat(Math.max(0, cols - 2 - width(body)));
    if (l.kind === "-") out.push(c.removedNum(`${n} -`) + c.removed(` ${highlightPlain(l.text)}${pad}`));
    else if (l.kind === "+") out.push(c.addedNum(`${n} +`) + c.added(` ${highlightPlain(l.text)}${pad}`));
    else out.push(`${c.gray(`${n}  `)} ${l.text}`);
  }
  if (lines.length > maxLines) out.push(c.gray(`… ${lines.length - maxLines} more lines`));
  return out.join("\n");
}
// Inside a coloured background the text keeps its own colour: no syntax colours that would reset it.
const highlightPlain = (s: string) => s;

// ---- the pieces of a session ---------------------------------------------------------------------
const cols = () => Math.max(20, (process.stdout.columns || 80) - 1);

/** What the person wrote, on a band of its own. */
export function userBlock(text: string): string {
  const w = cols();
  const band = sgr("48;5;237");
  return text
    .split("\n")
    .map((l, i) => {
      const line = `${i === 0 ? "› " : "  "}${l}`;
      return on() ? band(line + " ".repeat(Math.max(0, w - width(line)))) : line;
    })
    .join("\n");
}

/** One step: a coloured dot, then the text; following lines indented under it. */
export function bullet(text: string, dot: (s: string) => string = c.gray): string {
  return text
    .split("\n")
    .map((l, i) => (i === 0 ? `${dot("●")} ${l}` : `  ${l}`))
    .join("\n");
}

/** What a step gave back, under it. */
export function result(text: string, max = 12): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  const shown = lines.slice(0, max);
  const out = shown.map((l, i) => `${i === 0 ? "  ⎿  " : "     "}${c.gray(l)}`);
  if (lines.length > max) out.push(c.gray(`     … +${lines.length - max} lines`));
  return out.join("\n");
}

/** "Worked for 1m 12s · done 05:43". */
export function took(ms: number, verb = "Worked"): string {
  const s = Math.round(ms / 1000);
  const t = s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
  const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return c.gray(`✻ ${verb} for ${t} · done ${at}`);
}

/** A change as the app writes it ("- old", "+ new", "  same"), with colours. */
export function renderPlainDiff(diff: string, maxLines = 120): string {
  const w = cols();
  const lines = diff.split("\n");
  const out = lines.slice(0, maxLines).map((l) => {
    const pad = (s: string) => s + " ".repeat(Math.max(0, w - 2 - width(s)));
    if (l.startsWith("- ")) return c.removed(pad(`- ${l.slice(2)}`));
    if (l.startsWith("+ ")) return c.added(pad(`+ ${l.slice(2)}`));
    return c.gray(l);
  });
  if (lines.length > maxLines) out.push(c.gray(`… +${lines.length - maxLines} lines`));
  return out.map((l) => `     ${l}`).join("\n");
}

/** A framed box with rounded corners, for the welcome and the approvals. */
export function box(lines: string[], paint: (s: string) => string = c.accent): string {
  const w = Math.min(cols(), Math.max(40, ...lines.map((l) => width(l) + 4)));
  const out = [paint(`╭${"─".repeat(w - 2)}╮`)];
  for (const l of lines) out.push(`${paint("│")} ${l}${" ".repeat(Math.max(0, w - 4 - width(l)))} ${paint("│")}`);
  out.push(paint(`╰${"─".repeat(w - 2)}╯`));
  return out.join("\n");
}

/** "Updated src/cart.ts with 4 additions and 1 removal". */
export function changeSummary(diff: string, path: string, created = false): string {
  const add = diff.split("\n").filter((l) => l.startsWith("+ ")).length;
  const del = diff.split("\n").filter((l) => l.startsWith("- ")).length;
  if (created) return `Wrote ${add} lines to ${c.bold(path)}`;
  const parts = [add ? `${add} addition${add === 1 ? "" : "s"}` : "", del ? `${del} removal${del === 1 ? "" : "s"}` : ""].filter(Boolean);
  return `Updated ${c.bold(path)}${parts.length ? ` with ${parts.join(" and ")}` : ""}`;
}

/** Tips shown under "Working…", one at a time. */
export const TIPS = [
  "/btw asks a quick side question without stopping the agent",
  "! at the start runs a command here; the agent then answers about it",
  "Shift+Tab changes what the agent may do without asking",
  "Messages typed while the agent works wait in the queue and go when it finishes",
  "/compact makes room when the conversation gets long",
  "/undo puts the project back as it was before the agent's changes",
  "Your own computers answer for free: bitpull models lists them first",
  "BITPULL.md in the project tells the agent how to build and test it: /init writes one",
  "Custom commands live in .bitpull/skills/<name>/SKILL.md",
  "Esc stops the agent; Ctrl+C twice leaves",
];
