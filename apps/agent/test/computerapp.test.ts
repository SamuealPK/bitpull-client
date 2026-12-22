import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../src/config.js";
import { brainEnvironment, brandClean, ComputerUse, computerPaths, saidLines, taskLines, TEST_LOG } from "../src/computerapp.js";
import type { AgentContext } from "../src/tools.js";

/** BitPull using the computer (2026-12-17): its brain and Mac app start with the switch, and see only BitPull. */
describe("the brain and the Mac app", () => {
  it("give the brain BitPull's local address for model and voice, and none of the person's keys", () => {
    const env = brainEnvironment({ controlPort: 47801, key: "bp-local-x", ownerToken: "t", dataDir: "/d", language: "it", base: { PATH: "/bin", HOME: "/h", OPENAI_API_KEY: "sk-own", ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" } });
    expect(env).toMatchObject({ FREEFALL_PROVIDER: "openai-compatible:auto", FREEFALL_OPENAI_COMPATIBLE_BASE_URL: "http://127.0.0.1:47801/v1/computer", OPENAI_COMPATIBLE_API_KEY: "bp-local-x", FREEFALL_STT: "whisper-local", FREEFALL_WHISPER_LOCAL_BASE_URL: "http://127.0.0.1:47801/v1/computer", FREEFALL_WHISPER_LOCAL_API_KEY: "bp-local-x", FREEFALL_DECIDER: "local", FREEFALL_STT_LANGUAGE: "it", FREEFALL_DATA_DIR: "/d", PATH: "/bin", FREEFALL_VERIFY_DECIDER: "structured:openai-compatible:auto", FREEFALL_MAX_TURNS: "150", FREEFALL_MAX_SECONDS: "1800", FREEFALL_COMPUTER_PROFILE: "1" });
    expect(Object.keys(env).filter((k) => /OPENAI_API_KEY$|ANTHROPIC|GEMINI/.test(k) && k !== "OPENAI_COMPATIBLE_API_KEY")).toEqual([]);
    expect(env.FREEFALL_LIVE_PROVIDER).toBeUndefined();
  });

  it("with Live, send the realtime session to BitPull's bridge with the local key, never a key of OpenAI", () => {
    const env = brainEnvironment({ controlPort: 47801, key: "bp-local-x", ownerToken: "t", dataDir: "/d", language: "it", base: { OPENAI_API_KEY: "sk-own" }, live: "gpt-realtime-2.1" });
    expect(env).toMatchObject({ FREEFALL_LIVE_PROVIDER: "openai-realtime:gpt-realtime-2.1", FREEFALL_OPENAI_BASE_URL: "http://127.0.0.1:47801/v1/computer/openai", OPENAI_API_KEY: "bp-local-x", FREEFALL_LIVE_VIA_BITPULL: "1", FREEFALL_LIVE_CHECK: "structured:openai-compatible:auto", FREEFALL_DECIDER: "local", FREEFALL_LIVE_FPS: "2", FREEFALL_LIVE_BURST_FPS: "5", FREEFALL_LIVE_SILENCE_MS: "800" });
  });

  it("start with the switch, stop with it, and say when this computer cannot run them", async () => {
    const started: { cmd: string; args: string[]; env: NodeJS.ProcessEnv; stdio: unknown; child: EventEmitter & { kill: () => void; killed?: boolean } }[] = [];
    const run = ((cmd: string, args: string[], o: { env: NodeJS.ProcessEnv; stdio: unknown }) => {
      const child = Object.assign(new EventEmitter(), { kill() { (child as { killed?: boolean }).killed = true; child.emit("exit"); } });
      started.push({ cmd, args, env: o.env, stdio: o.stdio, child });
      return child;
    }) as never;
    const home = await mkdtemp(join(tmpdir(), "bp-cu-"));
    const ctx = { config: { ...defaultConfig(), language: "it", computerUse: { enabled: false, model: "auto" } }, home } as unknown as AgentContext;
    let paths: { python: string; app: string | null } | null = { python: "/py", app: "/BitPull Computer" };
    const cu = new ComputerUse(ctx, () => 47801, () => paths, run);
    await cu.sync();
    expect(started).toEqual([]);
    ctx.config.computerUse!.enabled = true;
    await cu.sync();
    expect(started.map((s) => s.cmd)).toEqual(["/py", "/BitPull Computer"]);
    expect(started[0]!.args.slice(0, 3)).toEqual(["-m", "freefall", "serve"]);
    // The brain stops when its stdin closes: it must get a pipe that stays open, never "ignore" (1.69.0 stopped at once).
    expect((started[0]!.stdio as unknown[])[0]).toBe("pipe");
    const port = started[0]!.args.at(-1);
    expect(started[1]!.args).toEqual(["--brain", `ws://127.0.0.1:${port}/v1/session`, "--lang", "it", "--panel", "http://127.0.0.1:47801"]);
    // The Mac app never gets the key to the model, only what it needs to reach the brain.
    expect(started[1]!.env.OPENAI_COMPATIBLE_API_KEY).toBe("");
    expect(started[1]!.env.FREEFALL_OWNER_TOKEN).toBe(started[0]!.env.FREEFALL_OWNER_TOKEN);
    await cu.sync();
    expect(started).toHaveLength(2);
    expect(cu.state).toEqual({ running: true });
    // The brain stops by itself: the app goes with it, and the panel says so.
    started[0]!.child.emit("exit");
    expect(started[1]!.child.killed).toBe(true);
    expect(cu.state).toEqual({ running: false, problem: "brain_stopped" });
    ctx.config.computerUse!.enabled = false;
    await cu.sync();
    expect(cu.state).toEqual({ running: false });
    paths = null;
    ctx.config.computerUse!.enabled = true;
    await cu.sync();
    expect(cu.state).toEqual({ running: false, problem: "unsupported" });
  });

  it("tell the Mac's circle to stay silent only when answers aloud are off", async () => {
    const started: { cmd: string; args: string[] }[] = [];
    const run = ((cmd: string, args: string[]) => {
      const child = Object.assign(new EventEmitter(), { kill() { child.emit("exit"); } });
      started.push({ cmd, args });
      return child;
    }) as never;
    const home = await mkdtemp(join(tmpdir(), "bp-cuq-"));
    const ctx = { config: { ...defaultConfig(), language: "it", computerUse: { enabled: true, model: "auto", speak: false } }, home } as unknown as AgentContext;
    const cu = new ComputerUse(ctx, () => 47801, () => ({ python: "/py", app: "/BitPull Computer" }), run);
    await cu.sync();
    expect(started.find((s) => s.cmd === "/BitPull Computer")!.args).toContain("--quiet");
    cu.stop();
  });

  it("keep the new brain and app when the old ones end late (switched off and on, 2026-12-22)", async () => {
    const started: { cmd: string; child: EventEmitter & { killed?: boolean } }[] = [];
    const run = ((cmd: string) => {
      const child: EventEmitter & { killed?: boolean; kill?: () => void } = new EventEmitter();
      child.kill = () => { child.killed = true; };
      started.push({ cmd, child });
      return child;
    }) as never;
    const home = await mkdtemp(join(tmpdir(), "bp-cul-"));
    const ctx = { config: { ...defaultConfig(), computerUse: { enabled: true, model: "auto" } }, home } as unknown as AgentContext;
    const cu = new ComputerUse(ctx, () => 47801, () => ({ python: "/py", app: "/BitPull Computer" }), run);
    await cu.sync();
    cu.stop();
    await cu.sync();
    expect(started).toHaveLength(4);
    started[0]!.child.emit("exit");
    started[1]!.child.emit("exit");
    expect(started[3]!.child.killed).toBeUndefined();
    expect(cu.state).toEqual({ running: true });
    await cu.sync();
    expect(started).toHaveLength(4);
    cu.stop();
    expect(started[2]!.child.killed).toBe(true);
    expect(started[3]!.child.killed).toBe(true);
  });

  it("write nothing of a session on people's computers, only where BitPull is tested (2026-12-22)", async () => {
    const envs: NodeJS.ProcessEnv[] = [];
    const run = ((_cmd: string, _args: string[], o: { env: NodeJS.ProcessEnv }) => {
      envs.push(o.env);
      return Object.assign(new EventEmitter(), { kill() {} });
    }) as never;
    const home = await mkdtemp(join(tmpdir(), "bp-cut-"));
    const ctx = { config: { ...defaultConfig(), computerUse: { enabled: true, model: "auto" } }, home } as unknown as AgentContext;
    const runs = join(home, "computer", "runs");
    await mkdir(runs, { recursive: true });
    await writeFile(join(runs, "s_old.jsonl"), "{}");
    const start = async () => { const cu = new ComputerUse(ctx, () => 47801, () => ({ python: "/py", app: null }), run); await cu.sync(); cu.stop(); };
    await start();
    expect(envs[0]).toMatchObject({ FREEFALL_LOG_SESSIONS: "0", BITPULL_TEST_LOG: "0" });
    expect(existsSync(runs)).toBe(false);
    await mkdir(runs);
    await writeFile(join(home, "computer", TEST_LOG), "");
    await start();
    expect(envs[1]).toMatchObject({ FREEFALL_LOG_SESSIONS: "1", BITPULL_TEST_LOG: "1" });
    expect(existsSync(runs)).toBe(true);
  });

  it("start once when asked twice at the same moment (two circles in 1.69.1)", async () => {
    const started: string[] = [];
    const run = ((cmd: string) => {
      started.push(cmd);
      return Object.assign(new EventEmitter(), { kill() {} });
    }) as never;
    const home = await mkdtemp(join(tmpdir(), "bp-cu-"));
    const ctx = { config: { ...defaultConfig(), language: "en", computerUse: { enabled: true, model: "auto" } }, home } as unknown as AgentContext;
    const cu = new ComputerUse(ctx, () => 47801, () => ({ python: "/py", app: "/BitPull Computer" }), run);
    await Promise.all([cu.sync(), cu.sync(), cu.sync()]);
    expect(started).toEqual(["/py", "/BitPull Computer"]);
  });
});

describe("the translations in the packaged app", () => {
  it("are read by name like the other files, so the Mac app gets its words", async () => {
    (globalThis as { __BITPULL_UI_I18N__?: unknown }).__BITPULL_UI_I18N__ = { it: { "mac.ask": "Cosa faccio per te?" } };
    try {
      const { uiAsset } = await import("../src/uiassets.js");
      expect(JSON.parse(String(await uiAsset("i18n/it.json")))).toEqual({ "mac.ask": "Cosa faccio per te?" });
      expect(await uiAsset("i18n/xx.json")).toBeNull();
    } finally {
      delete (globalThis as { __BITPULL_UI_I18N__?: unknown }).__BITPULL_UI_I18N__;
    }
  });
});

describe("the Mac app's words", () => {
  it("are the person's language's mac.* words, English where one is missing", async () => {
    const files: Record<string, object> = { en: { "mac.ask": "What shall I do?", "mac.stop": "Stop", "cu.title": "x" }, it: { "mac.ask": "Cosa faccio?" } };
    const read = async (rel: string) => Buffer.from(JSON.stringify(files[rel.slice(5, 7)] ?? {}));
    const { macWords } = await import("../src/computerapp.js");
    expect(JSON.parse(await macWords("it", read))).toEqual({ "mac.ask": "Cosa faccio?", "mac.stop": "Stop" });
  });

  it("are all in the twelve languages, with the spoken yes and no", async () => {
    const { macWords } = await import("../src/computerapp.js");
    for (const l of ["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "ru", "id", "de", "it"]) {
      const w = JSON.parse(await macWords(l));
      expect(Object.keys(w).length).toBeGreaterThan(30);
      expect(w["mac.voice.yes"].split(",").length).toBeGreaterThan(2);
    }
  });
});

/** Windows and Linux (2026-12-18): the same brain, Freefall's client for one request at a time, and no "Freefall". */
describe("using the computer on Windows and Linux", () => {
  const all = () => true;
  it("finds the parts where each installer puts them", () => {
    expect(computerPaths({}, "C:\\Program Files\\BitPull\\bitpull-agent.exe", "win32", "x64", all)?.client).toMatch(/computer[\\/]bin[\\/]bitpull-computer\.exe$/);
    const linux = computerPaths({}, "/usr/bin/bitpull-agent", "linux", "x64", all);
    expect(linux?.python).toBe("/usr/lib/BitPull/computer/python/bin/python3");
    expect(linux?.client).toBe("/usr/lib/BitPull/computer/bin/bitpull-computer");
    expect(linux?.app).toBeNull();
    expect(computerPaths({}, "/usr/bin/bitpull-agent", "linux", "arm64", all)).toBeNull();
    expect(computerPaths({}, "/usr/bin/bitpull-agent", "linux", "x64", () => false)).toBeNull();
    expect(computerPaths({}, "/x/MacOS/bitpull-agent", "darwin", "x64", all)).toBeNull();
  });

  it("shows what the client says as a person reads it, never naming Freefall", () => {
    expect(brandClean("Freefall is sharing the window of Freefall.app")).toBe("BitPull is sharing the window of BitPull");
    const lines = taskLines(
      "session s1 with ws://127.0.0.1:1/v1/session\nbrain verified\nconsent: accepted with --yes for OpenAI\ncapture: notepad\nc1 ok=true\nc2 ok=false no_target_app\nsay: Ho scritto la lettera.\nlog: /tmp/x",
      "error: another Freefall is running\n",
    );
    expect(lines).toEqual(["no_target_app", "Ho scritto la lettera.", "another BitPull is running"]);
  });

  it("keeps only what BitPull said, to be read aloud", () => {
    expect(saidLines("c1 ok=true\nsay: Ho aperto Freefall.\nsay:\nlog: /tmp/x\r\nsay: Fatto.\r\n")).toEqual(["Ho aperto BitPull.", "Fatto."]);
    expect(saidLines("")).toEqual([]);
  });

  it("runs one request on the whole computer, stoppable from the panel, and refuses a second at the same time", async () => {
    const started: { cmd: string; args: string[]; env: NodeJS.ProcessEnv; child: EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => void } }[] = [];
    const run = ((cmd: string, args: string[], o: { env: NodeJS.ProcessEnv }) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() { child.emit("exit", null); } });
      started.push({ cmd, args, env: o?.env ?? {}, child });
      return child;
    }) as never;
    const home = await mkdtemp(join(tmpdir(), "bp-cuw-"));
    const config = { ...defaultConfig(), computerUse: { enabled: true, model: "auto", wake: false } };
    const ctx = { config, home, save: async () => {} } as unknown as AgentContext;
    const cu = new ComputerUse(ctx, () => 47801, () => ({ python: "py", app: null, client: "client" }), run);
    process.env.SOME_API_KEY = "secret";
    const done = cu.runTask("scrivi ciao");
    // Until it has started: a fixed 20 ms was too short on a slow machine (GitHub, 2026-12-22).
    await vi.waitFor(() => expect(started.some((s) => s.cmd === "client")).toBe(true), 5000);
    expect(cu.state.panel).toBe(true);
    const client = started.find((s) => s.cmd === "client")!;
    expect(client.args).toEqual(expect.arrayContaining(["--text", "scrivi ciao", "--mode", "drive", "--yes"]));
    expect(client.args).not.toContain("--private");
    expect(client.env.BITPULL_WHOLE_COMPUTER).toBe("1");
    expect(started[0]!.env.BITPULL_WHOLE_COMPUTER).toBe("1");
    expect(client.env.BITPULL_PANEL_STOP).toBe("1");
    expect(client.env.FREEFALL_OWNER_TOKEN).toBeTruthy();
    expect(client.env.SOME_API_KEY).toBeUndefined();
    await expect(cu.runTask("altro")).rejects.toThrow("computer_busy");
    client.child.stdout.emit("data", Buffer.from("say: Fatto da Freefall\n"));
    cu.stopTask();
    const last = await done;
    expect(last.running).toBe(false);
    expect(last.lines).toEqual(["Fatto da BitPull"]);
    // What it said is kept apart, for the panel to read aloud.
    expect(last.said).toEqual(["Fatto da BitPull"]);
    delete process.env.SOME_API_KEY;
    cu.stop();
  });
});
