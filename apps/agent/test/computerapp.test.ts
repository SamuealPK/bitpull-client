import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { brainEnvironment, ComputerUse } from "../src/computerapp.js";
import type { AgentContext } from "../src/tools.js";

/** BitPull using the computer (2026-12-17): its brain and Mac app start with the switch, and see only BitPull. */
describe("the brain and the Mac app", () => {
  it("give the brain BitPull's local address for model and voice, and none of the person's keys", () => {
    const env = brainEnvironment({ controlPort: 47801, key: "bp-local-x", ownerToken: "t", dataDir: "/d", language: "it", base: { PATH: "/bin", HOME: "/h", OPENAI_API_KEY: "sk-own", ANTHROPIC_API_KEY: "a", GEMINI_API_KEY: "g" } });
    expect(env).toMatchObject({ FREEFALL_PROVIDER: "openai-compatible:auto", FREEFALL_OPENAI_COMPATIBLE_BASE_URL: "http://127.0.0.1:47801/v1/computer", OPENAI_COMPATIBLE_API_KEY: "bp-local-x", FREEFALL_STT: "whisper-local", FREEFALL_WHISPER_LOCAL_BASE_URL: "http://127.0.0.1:47801/v1/computer", FREEFALL_DECIDER: "local", FREEFALL_STT_LANGUAGE: "it", FREEFALL_DATA_DIR: "/d", PATH: "/bin" });
    expect(Object.keys(env).filter((k) => /OPENAI_API_KEY$|ANTHROPIC|GEMINI/.test(k) && k !== "OPENAI_COMPATIBLE_API_KEY")).toEqual([]);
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
