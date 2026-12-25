import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { arch, platform, totalmem } from "node:os";
import { isStretchModel, MIN_LEND_SPEED, STRETCH_MODELS, stretchModel, stretchPlan, stretchSuggestion, type StretchMachine, type StretchPlan } from "@bitpull/core";
import type { ToolDef } from "./aitasks.js";
import { askEngine, cachedGroupModels, ensureEngine, ensureModel, exeName, findExe, freePort, groupFileOf, startEngine, stopLeftovers, streamEngine, wantsGpuEngine } from "./group.js";
import { machineInfo } from "./hardware.js";
import { modelSpeeds, noteSpeed, usualSpeed } from "./modelspeed.js";
import { ToolError, type AgentContext } from "./tools.js";
import { enginesNow, newestBuild } from "./engines.js";

/**
 * BitPull Stretch: an open model larger than this computer's graphics card, on this computer alone (packages/core
 * stretch.ts says what to expect). The engine is the one groups use (llama.cpp's llama-server): it fills the card
 * first, keeps the rest in memory, and what does not fit there is read from the disk while it answers. One at a time.
 */

export type StretchState = { model: string | null; state: "off" | "installing" | "downloading" | "loading" | "ready" | "failed"; detail?: string; context?: number };

export interface StretchOptions {
  /** Replaces the engine and the model file, so tests run everything else for real. */
  program?: { exe: string; args: string[] };
  modelFile?: string;
  machine?: StretchMachine;
  idleMs?: number;
}

/** Without questions for this long, a model that is not lent leaves the memory; the next question loads it again. */
const IDLE_MS = 30 * 60_000;
const CONTEXTS = [16_384, 8_192, 4_096];

export async function stretchMachine(): Promise<StretchMachine> {
  const info = await machineInfo();
  const unified = platform() === "darwin" && arch() === "arm64";
  return { ramGb: totalmem() / 1024 ** 3, vramGb: unified ? 0 : Math.max(0, ...info.gpus.map((g) => (g.memoryMb ?? 0) / 1024)), unified, gpuCores: Math.max(0, ...info.gpus.map((g) => g.cores ?? 0)) };
}

/** llama-server for one computer: without -ngl, it measures the free memory of the card and divides the model itself. */
export function stretchArgs(o: { file: string; port: number; apiKey: string; context: number; mode: StretchPlan["mode"]; unified: boolean }) {
  return [
    "-m", o.file, "--host", "127.0.0.1", "--port", String(o.port), "--api-key", o.apiKey, "-c", String(o.context), "--parallel", "1",
    // Room left on the card for the screen and the other apps; more on a Mac, where it is everybody's memory.
    "--fit", "on", "--fit-target", o.unified ? "2048" : "1024",
    // From the disk, the file is read where it is (the system keeps in memory what fits); otherwise it is loaded whole.
    "--load-mode", o.mode === "disk" ? "mmap" : "auto",
  ];
}

export class StretchManager {
  private now: StretchState = { model: null, state: "off" };
  private engine: { url: string; apiKey: string; context: number; stop: () => void } | null = null;
  private starting: Promise<void> | null = null;
  private turn: AbortController | null = null;
  private lastUse = 0;
  private busy = 0;
  private idle: NodeJS.Timeout | null = null;

  constructor(private ctx: AgentContext, private changed: () => void = () => {}, private options: StretchOptions = {}) {}

  private set(s: StretchState) {
    this.now = s;
    this.changed();
  }
  state = () => this.now;
  machine = () => (this.options.machine ? Promise.resolve(this.options.machine) : stretchMachine());

  /** The models already on this disk (a group's files are the same). */
  installed(): string[] {
    const have = new Set(cachedGroupModels(this.ctx.config.modelFolders));
    return STRETCH_MODELS.filter((x) => have.has(x.model.id)).map((x) => x.id);
  }

  /** The model running now, when it is fast enough for other people and its owner lends models. */
  async lent(): Promise<string[]> {
    if (this.now.state !== "ready" || !this.now.model || this.ctx.config.stretchLend === false) return [];
    const s = (await modelSpeeds())[this.now.model];
    return s && !s.slow && (usualSpeed(s) ?? 0) >= MIN_LEND_SPEED ? [this.now.model] : [];
  }

  async list() {
    const [c, speeds] = await Promise.all([this.machine(), modelSpeeds()]);
    const installed = new Set(this.installed());
    const lent = await this.lent();
    return {
      minSpeed: MIN_LEND_SPEED,
      lend: this.ctx.config.stretchLend !== false,
      state: this.now,
      machine: { ramGb: Math.round(c.ramGb), vramGb: Math.round(c.vramGb), unified: c.unified },
      suggestion: stretchSuggestion(c),
      models: STRETCH_MODELS.map(({ id, model }) => ({
        id, name: model.name, license: model.license, gb: Math.round(model.bytes / 1e8) / 10, installed: installed.has(id), lent: lent.includes(id),
        realSpeed: usualSpeed(speeds[id]), slow: speeds[id]?.slow ?? false, ...stretchPlan(model, c),
      })),
    };
  }

  /** Starts a model: downloads it if needed, loads it, measures it. Answers at once; the state says how it goes. */
  async start(id: string, accept = false): Promise<StretchState> {
    const model = stretchModel(id);
    if (!model) throw new ToolError("stretch_unknown_model");
    const plan = stretchPlan(model, await this.machine());
    if (!plan.ok && !this.options.program) throw new ToolError(`stretch_${plan.why}`);
    // Read from the disk at each word: very slow, said with its numbers before downloading or starting.
    if (plan.mode === "disk" && !accept) throw new ToolError(`stretch_confirm_slow: ${plan.speed[0]}-${plan.speed[1]}`);
    if (this.now.model === id && (this.engine || this.starting)) return this.now;
    this.stop();
    const turn = (this.turn = new AbortController());
    this.starting = this.run(id, plan, turn.signal)
      .catch((err: Error) => {
        if (turn.signal.aborted) return;
        this.engine?.stop();
        this.engine = null;
        this.set({ model: id, state: "failed", detail: err.message.slice(0, 300) });
      })
      .finally(() => {
        if (this.turn === turn) this.starting = null;
      });
    return this.now;
  }

  /** The newest engine that passed the try; one that does not run on this computer leaves its place to the app's own. */
  private async install(onProgress: (p: number) => void) {
    const gpu = await wantsGpuEngine();
    try {
      return await ensureEngine(onProgress, gpu, newestBuild(await enginesNow(this.ctx.config.coordinatorUrl)));
    } catch (err) {
      if (!/^engine_unusable/.test((err as Error).message)) throw err;
      return ensureEngine(onProgress, gpu);
    }
  }

  private async run(id: string, plan: StretchPlan, stopped: AbortSignal) {
    const model = stretchModel(id)!;
    const say = (state: StretchState["state"], detail?: string) => !stopped.aborted && this.set({ model: id, state, ...(detail ? { detail } : {}) });
    const { program, modelFile } = this.options;
    say("installing");
    await stopLeftovers("stretch").catch(() => undefined);
    const dir = program ? "" : await this.install((p) => say("installing", `${p}%`));
    stopped.throwIfAborted();
    say("downloading");
    const file = modelFile ?? (await ensureModel(model, (p) => say("downloading", `${p}%`), this.ctx.config.modelFolders, undefined, stopped));
    stopped.throwIfAborted();
    say("loading");
    const { exe, args } = program ?? { exe: (await findExe(dir, exeName("llama-server")))!, args: [] };
    const { unified } = await this.machine();
    for (const [i, context] of CONTEXTS.entries()) {
      const port = await freePort();
      const apiKey = randomBytes(24).toString("hex");
      let ended: string | null = null;
      const child = startEngine(exe, [...args, ...stretchArgs({ file, port, apiKey, context, mode: plan.mode, unified })], (detail) => {
        ended = detail;
        if (this.engine?.apiKey !== apiKey) return;
        this.engine = null;
        if (!stopped.aborted) this.set({ model: id, state: "failed", detail });
      }, args[0] ?? exe, "stretch");
      const stop = () => child.kill();
      stopped.addEventListener("abort", stop, { once: true });
      const url = `http://127.0.0.1:${port}`;
      while (ended === null && !stopped.aborted) {
        if (await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false)) {
          this.engine = { url, apiKey, context, stop };
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      stopped.throwIfAborted();
      if (this.engine) break;
      if (i === CONTEXTS.length - 1 || !/memory|alloc|out of|oom|context|kv|buffer/i.test(ended ?? "")) throw new Error(ended ?? "the engine did not start");
    }
    this.lastUse = Date.now();
    say("loading", "speed");
    await this.measure(id, stopped).catch(() => undefined);
    stopped.throwIfAborted();
    if (!this.engine) throw new Error("the engine stopped");
    this.set({ model: id, state: "ready", context: this.engine.context });
    this.idle ??= setInterval(() => void this.rest(), 60_000);
    this.idle.unref?.();
  }

  /** The real speed, with a short answer: it decides whether the model can be lent. */
  private async measure(id: string, stopped: AbortSignal) {
    const r = await askEngine(this.engine!, { messages: [{ role: "user", content: "Count from one to thirty in words." }], maxTokens: 48, temperature: 0 }, AbortSignal.any([stopped, AbortSignal.timeout(300_000)]));
    await noteSpeed(id, r.completionTokens, r.tokensPerSecond, true);
  }

  private async rest() {
    if (this.engine && !this.busy && Date.now() - this.lastUse > (this.options.idleMs ?? IDLE_MS) && !((await this.lent()).length && this.ctx.config.lending.enabled)) this.stop();
  }

  /** Leaves the memory; the file stays. */
  stop() {
    this.turn?.abort();
    this.turn = null;
    this.engine?.stop();
    this.engine = null;
    this.starting = null;
    if (this.idle) clearInterval(this.idle);
    this.idle = null;
    if (this.now.state !== "off") this.set({ model: null, state: "off" });
  }

  canStream = (model: string) => isStretchModel(model) && (this.installed().includes(model) || (this.now.model === model && !!this.engine));

  /** The engine for this model, started again if it was resting (its owner had already accepted how it runs). */
  private async ready(model: string, signal: AbortSignal) {
    if (!(this.now.model === model && this.engine && this.now.state === "ready")) {
      if (!this.installed().includes(model) && this.now.model !== model) throw new Error("stretch_not_installed");
      await this.start(model, true);
      const gone = new Promise<never>((_r, reject) => signal.addEventListener("abort", () => reject(new Error("stretch_loading: the model is still loading")), { once: true }));
      await Promise.race([this.starting, gone]);
      if (!this.engine) throw new Error(`stretch_failed: ${this.now.detail ?? this.now.state}`);
    }
    return this.engine;
  }

  async chat(spec: { model: string; messages?: unknown[]; maxTokens?: number; temperature?: number; tools?: ToolDef[] }, signal: AbortSignal) {
    return this.use(spec.model, signal, (e) => askEngine(e, spec, signal));
  }

  async stream(spec: { model: string; messages: unknown[]; maxTokens?: number; temperature?: number }, signal: AbortSignal, onText: (text: string) => void) {
    return this.use(spec.model, signal, (e) => streamEngine(e, spec, signal, onText));
  }

  private async use<T extends { completionTokens: number; tokensPerSecond?: number | null }>(model: string, signal: AbortSignal, ask: (e: { url: string; apiKey: string; context: number }) => Promise<T>) {
    const e = await this.ready(model, signal);
    this.busy++;
    try {
      const r = await ask(e);
      await noteSpeed(model, r.completionTokens, r.tokensPerSecond);
      return r;
    } finally {
      this.busy--;
      this.lastUse = Date.now();
    }
  }

  /** Deletes a model's files, stopping it first. */
  async forget(id: string) {
    if (this.now.model === id) this.stop();
    for (const p of groupFileOf(stretchModel(id)!, this.ctx.config.modelFolders)) if (existsSync(p)) await rm(p, { recursive: true, force: true });
  }
}
