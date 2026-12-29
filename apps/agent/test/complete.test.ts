import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INDEX_MODEL, indexKeepAlive } from "../src/codeindex.js";
import { autoSetupCompletion, COMPLETION_MODEL, completionSettings, completionStatus, inlineComplete, nextEdit, searchState, takeSearchProblem, tidyCompletion, turnSearchOn, windowChange } from "../src/complete.js";

// A stand-in for Ollama: /api/generate answers with `reply`, and remembers what it was asked.
let reply = "";
let asked: any = null;
let models = [{ name: COMPLETION_MODEL }];
let server: Server;
let url = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/api/version") return res.end(JSON.stringify({ version: "0.0.0" }));
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models }));
      if (req.url === "/api/chat") {
        asked = JSON.parse(body);
        return res.end(JSON.stringify({ message: { role: "assistant", content: reply } }));
      }
      if (req.url === "/api/generate") {
        asked = JSON.parse(body);
        if (asked.model === "chat:4b") {
          res.statusCode = 400;
          return res.end(JSON.stringify({ error: "registry.ollama.ai/library/chat:4b does not support insert" }));
        }
        if (asked.model !== COMPLETION_MODEL) {
          res.statusCode = 404;
          return res.end(JSON.stringify({ error: "model not found" }));
        }
        return res.end(JSON.stringify({ response: reply }));
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server?.close());

const on = completionSettings();

describe("Tab completion", () => {
  it("is on by default, with the small code model", () => {
    expect(on).toEqual({ enabled: true, model: COMPLETION_MODEL });
    expect(completionSettings({ enabled: false }).enabled).toBe(false);
    expect(completionSettings({ model: "bad name; rm -rf" }).model).toBe(COMPLETION_MODEL);
  });

  it("asks the local model with the code before and after the cursor", async () => {
    reply = "a + b;";
    const out = await inlineComplete(url, on, { prefix: "function sum(a, b) {\n  return ", suffix: "\n}\n", path: "src/sum.js" });
    expect(out.text).toBe("a + b;");
    expect(asked).toMatchObject({ model: COMPLETION_MODEL, prompt: "function sum(a, b) {\n  return ", suffix: "\n}\n", stream: false });
  });

  it("sends only the last part of a long file", async () => {
    reply = "x";
    await inlineComplete(url, on, { prefix: "a".repeat(20_000), suffix: "b".repeat(20_000) });
    expect(asked.prompt.length).toBe(6000);
    expect(asked.suffix.length).toBe(2000);
  });

  it("never sends a file with credentials, and does nothing when off", async () => {
    asked = null;
    expect(await inlineComplete(url, on, { prefix: "KEY=", suffix: "", path: ".env" })).toEqual({ text: "", reason: "secret_file" });
    expect(await inlineComplete(url, completionSettings({ enabled: false }), { prefix: "x", suffix: "" })).toEqual({ text: "", reason: "off" });
    expect(asked).toBeNull();
  });

  it("says so when the model is not on the computer, or Ollama does not answer", async () => {
    expect(await inlineComplete(url, completionSettings({ model: "other:1b" }), { prefix: "x", suffix: "" })).toEqual({ text: "", reason: "no_model" });
    expect(await inlineComplete(url, completionSettings({ model: "chat:4b" }), { prefix: "x", suffix: "" })).toEqual({ text: "", reason: "not_for_code" });
    expect(await inlineComplete("http://127.0.0.1:1", on, { prefix: "x", suffix: "" })).toEqual({ text: "", reason: "no_answer" });
  });

  it("reports whether Ollama runs and the model is there", async () => {
    expect(await completionStatus(url, on)).toMatchObject({ enabled: true, model: COMPLETION_MODEL, ollama: true, ready: true, preparing: false });
    models = [];
    expect((await completionStatus(url, on)).ready).toBe(false);
    models = [{ name: COMPLETION_MODEL }];
    expect(await completionStatus("http://127.0.0.1:1", on)).toMatchObject({ ollama: false, ready: false });
  });
});

describe("what the model proposes", () => {
  it("drops what only repeats the code after the cursor", () => {
    expect(tidyCompletion("}\n", "}\n")).toBe("");
    expect(tidyCompletion("x + 1);", ");\n")).toBe("x + 1");
  });

  it("stops at the model's own markers and keeps at most 12 lines", () => {
    expect(tidyCompletion("done();<|endoftext|>junk", "")).toBe("done();");
    expect(tidyCompletion(Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n"), "").split("\n")).toHaveLength(12);
    expect(tidyCompletion("   \n\n", "")).toBe("");
  });
});

describe("Tab completion ready by itself", () => {
  // A computer described by flags; each step records itself.
  function computer(o: { running?: boolean; installed?: boolean; models?: string[]; free?: number | null; failInstall?: boolean } = {}) {
    const state = { running: false, installed: false, models: [] as string[], free: 50e9 as number | null, failInstall: false, ...o };
    const steps: string[] = [];
    let clock = 1_000_000;
    const deps = {
      running: async () => state.running,
      installed: async () => state.installed,
      start: async () => { steps.push("start"); if (state.installed) state.running = true; },
      install: async () => { steps.push("install"); if (state.failInstall) throw new Error("no network"); state.installed = true; },
      models: async () => state.models,
      pull: async (m: string) => { steps.push(`pull ${m}`); state.models.push(m); },
      freeBytes: async () => state.free,
      installBytes: 189e6,
      now: () => clock,
    };
    return { state, steps, deps, later: (ms: number) => (clock += ms) };
  }
  const saves = () => { let n = 0; return { save: async () => void n++, count: () => n }; };

  it("installs Ollama, starts it and downloads the model on a new computer", async () => {
    const c = computer();
    const cfg: any = { ollamaUrl: "http://x" };
    expect(await autoSetupCompletion(cfg, saves().save, "0.1.49", c.deps)).toBe("ready");
    expect(c.steps).toEqual(["install", "start", `pull ${COMPLETION_MODEL}`, `pull ${INDEX_MODEL}`]);
    expect(cfg.completion.readyVersion).toBe("0.1.49");
  });

  it("only downloads the model when Ollama is already there, and only starts it when it is off", async () => {
    const a = computer({ running: true, installed: true });
    await autoSetupCompletion({ ollamaUrl: "x" }, async () => {}, "v", a.deps);
    expect(a.steps).toEqual([`pull ${COMPLETION_MODEL}`, `pull ${INDEX_MODEL}`]);
    const b = computer({ installed: true, models: [COMPLETION_MODEL, INDEX_MODEL] });
    await autoSetupCompletion({ ollamaUrl: "x" }, async () => {}, "v", b.deps);
    expect(b.steps).toEqual(["start"]);
  });

  it("does nothing more once ready for this version, and again after an update", async () => {
    const c = computer();
    const cfg: any = { ollamaUrl: "x" };
    await autoSetupCompletion(cfg, async () => {}, "0.1.49", c.deps);
    c.steps.length = 0;
    expect(await autoSetupCompletion(cfg, async () => {}, "0.1.49", c.deps)).toBe("ready");
    expect(c.steps).toEqual([]);
    c.state.models = [INDEX_MODEL]; // the person removed the code model: the next version brings it back
    expect(await autoSetupCompletion(cfg, async () => {}, "0.1.50", c.deps)).toBe("ready");
    expect(c.steps).toEqual([`pull ${COMPLETION_MODEL}`]);
  });

  it("completion off: the project search still gets its model, but nothing is installed or started for it", async () => {
    const on = computer({ running: true, installed: true });
    const cfg: any = { ollamaUrl: "x", completion: { enabled: false } };
    expect(await autoSetupCompletion(cfg, async () => {}, "v", on.deps)).toBe("ready");
    expect(on.steps).toEqual([`pull ${INDEX_MODEL}`]);
    expect(await autoSetupCompletion(cfg, async () => {}, "v", on.deps)).toBe("ready");
    expect(on.steps).toHaveLength(1);
    // Turned on again: its own model comes at once.
    cfg.completion.enabled = true;
    expect(await autoSetupCompletion(cfg, async () => {}, "v", on.deps)).toBe("ready");
    expect(on.steps).toEqual([`pull ${INDEX_MODEL}`, `pull ${COMPLETION_MODEL}`]);
    const c = computer();
    expect(await autoSetupCompletion({ ollamaUrl: "x", completion: { enabled: false } }, async () => {}, "v", c.deps)).toBe("off");
    expect(c.steps).toEqual([]);
  });

  it("the project search: why it works by words only, and one button that turns it on", async () => {
    const state = async (o: object) => (await searchState("x", computer(o).deps)).state;
    expect(await state({})).toBe("missing");
    expect(await state({ installed: true })).toBe("off");
    expect(await state({ installed: true, running: true })).toBe("no_model");
    expect(await state({ installed: true, running: true, models: [INDEX_MODEL] })).toBe("ready");

    let ready = 0;
    // Off, with its model: started, nothing downloaded.
    const off = computer({ installed: true, models: [INDEX_MODEL] });
    expect((await turnSearchOn("x", () => ready++, off.deps)).state).toBe("ready");
    expect([off.steps, ready]).toEqual([["start"], 1]);
    // Its model is missing: downloaded once in the background, also when the button is pressed twice.
    const bare = computer({ installed: true });
    let go = () => {};
    const pull = bare.deps.pull;
    bare.deps.pull = async (m) => { await new Promise<void>((r) => (go = r)); await pull(m); };
    expect((await turnSearchOn("x", () => ready++, bare.deps)).state).toBe("downloading");
    expect((await turnSearchOn("x", () => ready++, bare.deps)).state).toBe("downloading");
    expect(ready).toBe(1);
    go();
    await expect.poll(() => ready).toBe(2);
    expect(bare.steps).toEqual(["start", `pull ${INDEX_MODEL}`]);
    expect((await searchState("x", bare.deps)).state).toBe("ready");
    // Never installs Ollama; an Ollama that does not start stays "off".
    const none = computer();
    expect((await turnSearchOn("x", () => ready++, none.deps)).state).toBe("missing");
    expect(none.steps).toEqual([]);
    const stuck = computer({ installed: true });
    stuck.deps.start = async () => {};
    expect((await turnSearchOn("x", () => ready++, stuck.deps)).state).toBe("off");
    // A full disk is told, once, and the button can be pressed again.
    const full = computer({ installed: true, running: true, free: 1e9 });
    await turnSearchOn("x", () => ready++, full.deps);
    await expect.poll(async () => (await searchState("x", full.deps)).state).toBe("no_model");
    expect([takeSearchProblem(), takeSearchProblem(), full.steps, ready]).toEqual(["disk_full", null, [], 2]);
  });

  it("the search's model leaves the memory sooner on a computer with 8 GB", () => {
    expect([8 * 1024 ** 3, 7.8 * 1024 ** 3, 16 * 1024 ** 3].map((m) => indexKeepAlive(m))).toEqual(["2m", "2m", "10m"]);
  });

  it("a search model that does not download leaves Tab completion as it is, and is tried again", async () => {
    const c = computer({ running: true, installed: true, models: [COMPLETION_MODEL] });
    const cfg: any = { ollamaUrl: "x" };
    const pull = c.deps.pull;
    c.deps.pull = async () => { throw new Error("no network"); };
    expect(await autoSetupCompletion(cfg, async () => {}, "v", c.deps)).toBe("failed");
    expect((await completionStatus("http://127.0.0.1:1", completionSettings())).problem).toBeNull();
    c.deps.pull = pull;
    c.later(7 * 3600_000);
    expect(await autoSetupCompletion(cfg, async () => {}, "v", c.deps)).toBe("ready");
  });

  it("does not fill the disk, and tries again later after a failure", async () => {
    const full = computer({ free: 2e9 });
    expect(await autoSetupCompletion({ ollamaUrl: "x" }, async () => {}, "v", full.deps)).toBe("failed");
    expect(full.steps).toEqual([]);
    expect((await completionStatus("http://127.0.0.1:1", completionSettings())).problem).toBe("disk_full");

    const offline = computer({ failInstall: true });
    const cfg: any = { ollamaUrl: "x" };
    expect(await autoSetupCompletion(cfg, async () => {}, "v", offline.deps)).toBe("failed");
    expect(await autoSetupCompletion(cfg, async () => {}, "v", offline.deps)).toBe("later");
    offline.state.failInstall = false;
    offline.later(7 * 3600_000);
    expect(await autoSetupCompletion(cfg, async () => {}, "v", offline.deps)).toBe("ready");
  });
});

describe("Tab next edit", () => {
  const window = "function total(items) {\n  let sum = 0;\n  for (const item of items) {\n    count += item.price;\n  }\n  return count;\n}";
  const edits = [{ line: 11, before: "  let count = 0;", after: "  let sum = 0;" }];

  it("finds the one block of lines the model changed, in the file's own line numbers", () => {
    expect(windowChange("a\nb\nc", "a\nB\nc", 10)).toEqual({ start: 11, end: 12, text: "B" });
    expect(windowChange("a\nc", "a\nb\nc", 1)).toEqual({ start: 2, end: 2, text: "b" });
    expect(windowChange("a\nb\nc", "a\nc", 1)).toEqual({ start: 2, end: 3, text: "" });
    expect(windowChange("a\nb", "a\nb", 1)).toBeNull();
    expect(windowChange("a\nb\nc\nd\n\n", "a\nB\nc\nd", 1)).toEqual({ start: 2, end: 3, text: "B" });
    // A rewrite of most of the window is a guess.
    expect(windowChange("1\n2\n3\n4\n5\n6", "x\ny\nz\nw\nv\nu", 1)).toBeNull();
  });

  it("asks the local model with the recent edits and proposes the matching change", async () => {
    reply = "Here:\n```js\nfunction total(items) {\n  let sum = 0;\n  for (const item of items) {\n    sum += item.price;\n  }\n  return sum;\n}\n```";
    const r = await nextEdit(url, on, { path: "a.js", language: "javascript", window, firstLine: 10, cursorLine: 11, edits });
    expect(r.edit).toEqual({ start: 13, end: 16, text: "    sum += item.price;\n  }\n  return sum;" });
    expect(asked.model).toBe(COMPLETION_MODEL);
    expect(asked.messages[1].content).toContain("- " + "  let count = 0;");
    expect(asked.messages[1].content).toContain("cursor on line 11");
  });

  it("proposes nothing without edits, for files with keys, when off, or when the answer is not code", async () => {
    expect((await nextEdit(url, on, { window, firstLine: 1, cursorLine: 1, edits: [] })).reason).toBe("empty");
    expect((await nextEdit(url, on, { path: ".env", window, firstLine: 1, cursorLine: 1, edits })).reason).toBe("secret_file");
    expect((await nextEdit(url, { ...on, enabled: false }, { window, firstLine: 1, cursorLine: 1, edits })).reason).toBe("off");
    reply = "I think you should rename it.";
    expect((await nextEdit(url, on, { window, firstLine: 1, cursorLine: 1, edits })).edit).toBeNull();
  });
});
