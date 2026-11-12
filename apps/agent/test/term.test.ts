import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureCliShim } from "../src/clishim.js";
import { localApiKey } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { connectAider, openaiEnv } from "../src/integrations.js";
import { pickModel, type TermModel } from "../src/termchat.js";
import { prepareCliCommand, shellEnv } from "../src/terminal.js";

/** The network's models in the terminal: bitpull chat, bitpull code, the app's terminal and other programs. */
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

const LIST: TermModel[] = [
  { model: "qwen2.5-coder:7b", name: "Qwen 2.5 Coder 7B", paid: false, own: true },
  { model: "group:kimi-k2", name: "Kimi K2", paid: false, own: false },
  { model: "claude-x", name: "Claude X", paid: true, own: false },
];

describe("choosing a model by name", () => {
  it("takes a word, several words, a number or an exact id; nothing chooses the first (the person's own)", () => {
    expect(pickModel(LIST, "kimi")?.model).toBe("group:kimi-k2");
    expect(pickModel(LIST, "QWEN coder")?.model).toBe("qwen2.5-coder:7b");
    expect(pickModel(LIST, "3")?.model).toBe("claude-x");
    expect(pickModel(LIST, "group:kimi-k2")?.name).toBe("Kimi K2");
    expect(pickModel(LIST)?.own).toBe(true);
    expect(pickModel(LIST, "llama")).toBeNull();
    expect(pickModel(LIST, "9")).toBeNull();
    expect(pickModel([], undefined)).toBeNull();
  });
});

describe("the bitpull command in the app's terminal", () => {
  it("is a launcher of this same program, written once, first in the terminal's PATH", async () => {
    const home = mkdtempSync(join(tmpdir(), "bitpull-shim-"));
    const dir = await ensureCliShim("darwin", home, ["/Apps/Bit Pull/bitpull-agent"]);
    const file = join(dir, "bitpull");
    const text = readFileSync(file, "utf8");
    expect(text).toBe(`#!/bin/sh\n# Made by the BitPull app for its own terminal.\nexec '/Apps/Bit Pull/bitpull-agent' "$@"\n`);
    expect(statSync(file).mode & 0o111).toBeTruthy();
    const win = await ensureCliShim("win32", home, ["C:\\Program Files\\BitPull\\bitpull-agent.exe"]);
    expect(readFileSync(join(win, "bitpull.cmd"), "utf8")).toBe('@echo off\r\n"C:\\Program Files\\BitPull\\bitpull-agent.exe" %*\r\n');
  });

  it("runs: the launcher starts the program with the words typed after it", async () => {
    if (process.platform === "win32") return;
    const home = mkdtempSync(join(tmpdir(), "bitpull-shim-"));
    const dir = await ensureCliShim(process.platform, home, ["/bin/echo", "it ran:"]);
    expect(execFileSync(join(dir, "bitpull"), ["chat", "kimi"], { encoding: "utf8" })).toBe("it ran: chat kimi\n");
  });

  it("the terminal's shell finds it first, and still gets nothing of the app's own settings", async () => {
    await prepareCliCommand();
    const env = shellEnv();
    const path = env.PATH ?? env.Path ?? "";
    expect(path.split(process.platform === "win32" ? ";" : ":")[0]).toBe(join(process.env.BITPULL_HOME!, "bin"));
    expect(Object.keys(env).some((k) => /^BITPULL_/i.test(k))).toBe(false);
  });
});

describe("other programs with BitPull's models", () => {
  it("get their own key, which opens the models and never the dashboard", async () => {
    const config = { folders: [], controlToken: "dashboard-secret", controlPort: 0, lending: { sandbox: "auto" } };
    const key = localApiKey(config);
    expect(key).toMatch(/^bp-local-[\w-]{40}$/);
    expect(key).not.toContain("dashboard-secret");
    expect(localApiKey({ controlToken: "other" })).not.toBe(key);
    const models_ = { models: [{ model: "qwen2.5:7b", nodes: 2 }] };
    const client = new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : async () => (k === "models" ? models_ : { nodes: [], groups: [], models: [] })) });
    const server = await startControlServer({ config, client } as never, {} as never, 0);
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const models = await fetch(`${base}/v1/models`, { headers: { authorization: `Bearer ${key}` } });
    expect(models.status).toBe(200);
    expect(((await models.json()) as { data: { id: string }[] }).data.map((m) => m.id)).toEqual(["qwen2.5:7b"]);
    expect((await fetch(`${base}/v1/models`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    // The dashboard's API refuses it.
    expect((await fetch(`${base}/api/status`, { headers: { "x-bitpull-token": key } })).status).toBe(401);
  });

  it("bitpull env prints the variables for the shell in use", () => {
    expect(openaiEnv(47801, "bp-local-x", "darwin")).toBe('export OPENAI_BASE_URL="http://127.0.0.1:47801/v1"\nexport OPENAI_API_BASE="http://127.0.0.1:47801/v1"\nexport OPENAI_API_KEY="bp-local-x"');
    expect(openaiEnv(47801, "bp-local-x", "win32")).toContain('$env:OPENAI_API_KEY="bp-local-x"');
  });

  it("aider is set up in its own file, keeping what is there, and never changing a model or key the person chose", async () => {
    const home = mkdtempSync(join(tmpdir(), "bitpull-aider-"));
    const r = await connectAider(47801, "bp-local-x", "qwen2.5-coder:7b", home);
    expect(readFileSync(r.file, "utf8")).toContain("openai-api-base: http://127.0.0.1:47801/v1\nopenai-api-key: bp-local-x\nmodel: openai/qwen2.5-coder:7b\n");
    expect(statSync(r.file).mode & 0o077).toBe(0);
    await expect(connectAider(47801, "bp-local-x", "other", home)).rejects.toThrow(/already chooses/);
    const other = mkdtempSync(join(tmpdir(), "bitpull-aider-"));
    writeFileSync(join(other, ".aider.conf.yml"), "dark-mode: true\n");
    await connectAider(47801, "k", "m", other);
    const text = readFileSync(join(other, ".aider.conf.yml"), "utf8");
    expect(text.startsWith("dark-mode: true\n\n# Added by BitPull")).toBe(true);
    expect(readFileSync(join(other, ".aider.conf.yml.bitpull-backup"), "utf8")).toBe("dark-mode: true\n");
  });
});

describe("drawing in the terminal", () => {
  it("numbers the lines of a change and keeps two lines around it", async () => {
    const { numberedDiff, changeSummary } = await import("../src/termrender.js");
    const d = numberedDiff("a\nb\nc\nd\ne\nf\ng", "a\nb\nc\nD\ne\nf\ng")!;
    expect(d.map((l) => `${l.kind}${l.old ?? ""}/${l.new ?? ""} ${l.text}`)).toEqual([" 2/2 b", " 3/3 c", "-4/ d", "+/4 D", " 5/5 e", " 6/6 f"]);
    expect(changeSummary("  x\n- a\n+ b\n+ c", "src/x.ts").replace(/\x1b\[[0-9;]*m/g, "")).toBe("Updated src/x.ts with 2 additions and 1 removal");
  });

  it("the / menu finds a command from the start of its name or of a word inside it", async () => {
    const { matchCommands } = await import("../src/tui.js");
    const list = [{ name: "review", desc: "" }, { name: "security-review", desc: "" }, { name: "model", desc: "" }, { name: "models", desc: "" }];
    expect(matchCommands(list, "rev").map((x) => x.name)).toEqual(["review", "security-review"]);
    expect(matchCommands(list, "mod").map((x) => x.name)).toEqual(["model", "models"]);
    expect(matchCommands(list, "").length).toBe(4);
    expect(matchCommands(list, "zz")).toEqual([]);
  });

  it("Markdown and code come out as plain text when the output is not a terminal", async () => {
    const { renderMarkdown } = await import("../src/termrender.js");
    expect(renderMarkdown("# Title\n- **one** `two`\n```js\nconst a = 1;\n```")).toBe("Title\n• one two\n  ╭─ js\n  │ const a = 1;\n  ╰─");
  });
});

describe("the box where a message is typed", () => {
  /** A box drawn into a string, on a terminal of the given size. */
  async function box(cols: number, rows: number) {
    const { Tui } = await import("../src/tui.js");
    const out: string[] = [];
    const tui = new Tui({ history: ["sent before"], onSubmit: () => undefined, onExit: () => undefined, commands: () => [], status: () => "status" });
    const t = tui as any;
    const write = process.stdout.write;
    const size = { columns: process.stdout.columns, rows: process.stdout.rows };
    const draw = () => {
      (process.stdout as any).columns = cols;
      (process.stdout as any).rows = rows;
      process.stdout.write = ((s: string) => (out.push(s), true)) as any;
      try {
        t.draw();
      } finally {
        process.stdout.write = write;
        (process.stdout as any).columns = size.columns;
        (process.stdout as any).rows = size.rows;
      }
      return out.at(-1)!;
    };
    const key = (name: string) => {
      (process.stdout as any).columns = cols;
      (process.stdout as any).rows = rows;
      process.stdout.write = ((s: string) => (out.push(s), true)) as any;
      try {
        return t.key(undefined, { name });
      } finally {
        process.stdout.write = write;
        (process.stdout as any).columns = size.columns;
        (process.stdout as any).rows = size.rows;
      }
    };
    const within = <T>(fn: () => T): T => {
      (process.stdout as any).columns = cols;
      try {
        return fn();
      } finally {
        (process.stdout as any).columns = size.columns;
      }
    };
    return { t, draw, key, within };
  }

  it("never grows past the screen: a long message scrolls inside it and says how much is hidden", async () => {
    const { t, draw } = await box(40, 12);
    t.set(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n"));
    const shown = draw().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
    // The caret is at the end: the last rows are shown, and the rule above says what is hidden.
    expect(shown).toContain("line 30");
    expect(shown).not.toContain("line 1\r");
    expect(shown).toMatch(/↑ \d+ more lines/);
    expect(shown.split("\r\n").length).toBeLessThanOrEqual(12);
  });

  it("up and down move through the rows of a long line before going to what was sent before", async () => {
    const { t, key, within } = await box(30, 20);
    const long = "word ".repeat(30).trim();
    t.set(long);
    const rows = within(() => t.grid().length);
    expect(rows).toBeGreaterThan(3);
    for (let i = 1; i < rows; i++) {
      await key("up");
      expect(t.text).toBe(long);
    }
    expect(within(() => t.caretRowIn(t.grid()))).toBe(0);
    await key("up");
    expect(t.text).toBe("sent before");
    await key("down");
    expect(t.text).toBe(long);
  });
});
