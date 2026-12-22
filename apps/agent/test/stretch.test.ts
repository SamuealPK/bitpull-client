import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIN_LEND_SPEED, STRETCH_MODELS, stretchModel, stretchPlan, stretchSuggestion } from "@bitpull/core";
import { fastEnough, measureOllama, modelSpeeds, noteSpeed } from "../src/modelspeed.js";
import { removeModel, storedModels } from "../src/modelstore.js";
import { saveModels } from "../src/modellab.js";
import { stretchArgs, StretchManager } from "../src/stretch.js";
import type { AgentContext } from "../src/tools.js";

// BitPull Stretch, the minimum speed to lend, and the complete removal of models (owner's decisions, 2026-12-22).
let home: string;
const before = process.env.BITPULL_HOME;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "bp-stretch-"));
  process.env.BITPULL_HOME = home;
});
afterEach(() => { process.env.BITPULL_HOME = before; });

const context = (more: object = {}) => ({ config: { ollamaUrl: "http://ollama", modelFolders: [], coordinatorUrl: "http://x", lending: { models: [], serveModels: true, enabled: true } }, save: async () => undefined, ...more }) as unknown as AgentContext;
const PC = { ramGb: 64, vramGb: 12, unified: false };

/** An engine that answers like llama-server, at the speed given. */
async function engine(speed: number) {
  const file = join(home, "engine.mjs");
  await writeFile(file, `
    import http from "node:http";
    const a = process.argv; const port = Number(a[a.indexOf("--port") + 1]);
    http.createServer((q, r) => {
      if (q.url === "/health") return r.end("ok");
      let b = ""; q.on("data", (c) => (b += c)); q.on("end", () => {
        const usage = { prompt_tokens: 5, completion_tokens: 30 }, timings = { predicted_per_second: ${speed} };
        if (JSON.parse(b).stream) return r.end('data: ' + JSON.stringify({ choices: [{ delta: { content: "ciao" } }] }) + '\\n\\ndata: ' + JSON.stringify({ choices: [], usage, timings }) + '\\n\\ndata: [DONE]\\n\\n');
        r.end(JSON.stringify({ choices: [{ message: { content: "ciao" } }], usage, timings }));
      });
    }).listen(port, "127.0.0.1");`);
  return { program: { exe: process.execPath, args: [file] }, modelFile: join(home, "model.gguf") };
}
const until = (fn: () => boolean) => vi.waitFor(() => expect(fn()).toBe(true), { timeout: 10_000, interval: 50 });

describe("BitPull Stretch: what to expect", () => {
  it("a large mixture-of-experts model runs from memory, a larger one from the disk, and some not at all", () => {
    const gpt = stretchModel("stretch:gpt-oss-120b")!;
    const big = stretchPlan(gpt, { ...PC, ramGb: 128 });
    expect(big).toMatchObject({ mode: "ram", ok: true });
    expect(big.speed[1]).toBeGreaterThan(big.speed[0]);
    expect(stretchPlan(gpt, PC)).toMatchObject({ mode: "disk", ok: true });
    expect(stretchPlan(gpt, PC).speed[0]).toBeLessThan(big.speed[0]);
    expect(stretchPlan(gpt, { ...PC, vramGb: 96 })).toMatchObject({ mode: "card", ok: true });
    expect(stretchPlan(stretchModel("stretch:deepseek-v4-pro")!, { ...PC, ramGb: 32 })).toMatchObject({ ok: false, why: "memory" });
    // Not a mixture of experts: every word needs all of it, so the disk is hopeless.
    expect(stretchPlan(stretchModel("stretch:devstral-2-123b")!, PC)).toMatchObject({ mode: "disk", ok: false, why: "too_slow" });
  });
  it("suggests the largest model that stays in memory", () => {
    const id = stretchSuggestion(PC)!;
    expect(stretchPlan(stretchModel(id)!, PC)).toMatchObject({ ok: true });
    expect(stretchPlan(stretchModel(id)!, PC).mode).not.toBe("disk");
    expect(stretchSuggestion({ ramGb: 4, vramGb: 0, unified: false })).toBeNull();
    expect(STRETCH_MODELS.length).toBeGreaterThan(20);
  });
  it("lets the engine divide the model, and maps the file when it is read from the disk", () => {
    const args = stretchArgs({ file: "m", port: 1, apiKey: "k", context: 4096, mode: "disk", unified: false }).join(" ");
    expect(args).toContain("--fit on");
    expect(args).toContain("--load-mode mmap");
    expect(args).not.toContain("-ngl");
  });
});

describe("BitPull Stretch: running", () => {
  it("measures the model after it starts, answers, and lends it only when it is fast enough", async () => {
    for (const [speed, lent] of [[20, true], [2, false]] as const) {
      const s = new StretchManager(context(), () => undefined, { ...(await engine(speed)), machine: { ...PC, ramGb: 128 } });
      await s.start("stretch:gpt-oss-120b");
      await until(() => s.state().state === "ready");
      expect(await s.lent()).toEqual(lent ? ["stretch:gpt-oss-120b"] : []);
      let text = "";
      expect(await s.stream({ model: "stretch:gpt-oss-120b", messages: [] }, AbortSignal.timeout(5000), (t) => (text += t))).toMatchObject({ content: "ciao", tokensPerSecond: speed });
      expect((await s.chat({ model: "stretch:gpt-oss-120b" }, AbortSignal.timeout(5000))).content).toBe("ciao");
      expect((await s.list()).models.find((m) => m.id === "stretch:gpt-oss-120b")).toMatchObject({ realSpeed: speed, lent });
      s.stop();
      expect(s.state()).toEqual({ model: null, state: "off" });
      expect(await s.lent()).toEqual([]);
    }
  });
  it("asks before a model that is read from the disk, with the speed to expect", async () => {
    const s = new StretchManager(context(), () => undefined, { ...(await engine(1)), machine: PC });
    await expect(s.start("stretch:gpt-oss-120b")).rejects.toThrow(/stretch_confirm_slow: [\d.]+-[\d.]+/);
    await s.start("stretch:gpt-oss-120b", true);
    await until(() => s.state().state === "ready");
    s.stop();
    await expect(s.start("stretch:nothing")).rejects.toThrow("stretch_unknown_model");
  });
  it("says why an engine did not start", async () => {
    const file = join(home, "bad.mjs");
    await writeFile(file, `console.error("unknown model architecture"); process.exit(1)`);
    const s = new StretchManager(context(), () => undefined, { program: { exe: process.execPath, args: [file] }, modelFile: "m", machine: { ...PC, ramGb: 128 } });
    await s.start("stretch:gpt-oss-120b");
    await until(() => s.state().state === "failed");
    expect(s.state().detail).toContain("unknown model architecture");
  });
});

describe("the minimum speed to lend", () => {
  it("one slow answer changes nothing, three in a row stop the lending, three fast ones bring it back", async () => {
    await noteSpeed("m:7b", 50, 30, true);
    await noteSpeed("m:7b", 50, 2);
    expect(await fastEnough(["m:7b"], "http://x")).toEqual(["m:7b"]);
    await noteSpeed("m:7b", 50, 2);
    await noteSpeed("m:7b", 50, MIN_LEND_SPEED - 0.1);
    expect(await fastEnough(["m:7b", "bge-m3"], "http://x")).toEqual(["bge-m3"]);
    // A few words say nothing about the speed.
    await noteSpeed("m:7b", 3, 100);
    for (let i = 0; i < 3; i++) await noteSpeed("m:7b", 50, 12);
    expect(await fastEnough(["m:7b"], "http://x")).toEqual(["m:7b"]);
    expect(JSON.parse(await readFile(join(home, "model-speeds.json"), "utf8"))["m:7b"].slow).toBe(false);
  });
  it("measures with a short answer", async () => {
    const http = (async () => Response.json({ eval_count: 60, eval_duration: 20e9 })) as unknown as typeof fetch;
    expect(await measureOllama("http://o", "slow:70b", http)).toBe(3);
    expect((await modelSpeeds())["slow:70b"]).toMatchObject({ slow: true, last: [3] });
    expect(await measureOllama("http://o", "other", (async () => { throw new Error("off"); }) as unknown as typeof fetch)).toBeNull();
  });
});

describe("models on this computer", () => {
  function ollama(tags: { name: string; digest: string; size: number }[], stuck = "") {
    return (async (u: URL, init?: { body?: string }) => {
      if (String(u).endsWith("/api/tags")) return Response.json({ models: tags });
      const { model } = JSON.parse(init!.body!) as { model: string };
      if (String(u).endsWith("/api/delete") && model !== stuck) tags.splice(tags.findIndex((t) => t.name === model), 1);
      return Response.json({});
    }) as unknown as typeof fetch;
  }
  it("removes a downloaded model under all its names, with its place in the Models tab and in the lending rules", async () => {
    const tags = [{ name: "lab-x:v1", digest: "a", size: 5 }, { name: "lab-x:latest", digest: "a", size: 5 }, { name: "hf.co/o/x:Q4", digest: "a", size: 5 }, { name: "qwen:4b", digest: "b", size: 3 }];
    await saveModels([{ id: "1", name: "x", repo: "o/x", file: "x-Q4.gguf", trainBase: null, license: null, scope: "me", lend: true, current: 1, versions: [{ n: 1, kind: "download", at: "", ollama: "lab-x:v1", status: "ready", finished: true, place: "mine" }], createdAt: "" }]);
    const ctx = context();
    ctx.config.lending.models = ["lab-x:latest"];
    const http = ollama(tags);
    const list = await storedModels(ctx, http);
    expect(list.models.map((m) => [m.name, m.names.length])).toEqual([["lab-x:v1", 2], ["qwen:4b", 0]]);
    expect(list.totalBytes).toBe(8);
    expect(await removeModel(ctx, "ollama:a", http)).toMatchObject({ ok: true, left: [] });
    expect(tags.map((t) => t.name)).toEqual(["qwen:4b"]);
    expect(JSON.parse(await readFile(join(home, "lab", "models.json"), "utf8"))).toEqual([]);
    expect(ctx.config.lending).toMatchObject({ models: [], serveModels: false });
    await expect(removeModel(ctx, "ollama:a", http)).rejects.toThrow("models_not_found");
  });
  it("says what is left and why", async () => {
    const r = await removeModel(context(), "ollama:a", ollama([{ name: "q:1b", digest: "a", size: 1 }], "q:1b"));
    expect(r).toMatchObject({ ok: false, left: [{ path: "q:1b", why: "in_use" }] });
  });
  it("finds the files of large models, unfinished ones included, and never one in use by a group", async () => {
    const m = stretchModel("stretch:gpt-oss-20b")!;
    const dir = join(home, "group-models");
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${m.files[0]!.sha256}.gguf`);
    await writeFile(file, "x");
    await truncate(file, m.bytes);
    await writeFile(`${file}.part`, "half");
    const none = ollama([]);
    const groups = { reports: () => ({ g: { state: "ready" } }), runningModels: () => [m.id] };
    const list = (await storedModels(context(), none)).models;
    expect(list.map((x) => [x.name, x.kind])).toEqual([[m.name, "network"], [m.name, "leftover"]]);
    await expect(removeModel(context({ groups }), `file:${file}`, none)).rejects.toThrow("models_in_group");
    expect(await removeModel(context(), `file:${file}`, none)).toMatchObject({ ok: true });
    expect(existsSync(file) || existsSync(`${file}.part`)).toBe(false);
  });
});
