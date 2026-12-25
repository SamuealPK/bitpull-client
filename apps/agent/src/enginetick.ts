import { platform } from "node:os";
import { compareVersions } from "@bitpull/core";
import { checkWatched, enginesNow, forgetEngines, ollamaVersion, watched } from "./engines.js";
import { machineInfo, inferenceSlots } from "./hardware.js";
import { labTasks } from "./modellab.js";
import { managedOllama, managedOllamaExe, ollamaAsset, ollamaUpdateDeps, ollamaUpdateState, updateOllama } from "./ollama.js";
import { systemNotify, uiText } from "./schedule.js";
import { addTask, listTasks, officialOllama } from "./setup.js";
import { ToolError, type AgentContext } from "./tools.js";

/** Ollama's own page: where the person updates an Ollama that BitPull did not install. */
const OLLAMA_PAGE = "https://ollama.com/download";

/** Whether the Ollama that answers is the one BitPull unpacked and started: only that one is BitPull's to replace. */
const ours = () => platform() !== "win32" && !!managedOllamaExe() && !officialOllama() && managedOllama.running;

const busy = (ctx: AgentContext) => async () =>
  !!ctx.jobRunning?.() || labTasks().some((t) => t.state === "running") || listTasks().some((t) => t.state === "running" && t.id !== "ollama-update");

export async function enginesStatus(ctx: AgentContext) {
  const [have, now, state, waiting] = await Promise.all([ollamaVersion(ctx.config.ollamaUrl), enginesNow(ctx.config.coordinatorUrl), ollamaUpdateState(), watched()]);
  const newest = now?.ollama?.version ?? null;
  return {
    ollama: { version: have, newest, update: !!have && !!newest && compareVersions(newest, have) > 0, ours: ours(), auto: ctx.config.engineAutoUpdate !== false, page: OLLAMA_PAGE, last: state.last ?? null },
    group: { newest: now?.llama?.build ?? null },
    watched: waiting,
  };
}

async function run(ctx: AgentContext, asked: boolean): Promise<"updated" | "busy" | "failed" | "none"> {
  const [have, now, state] = await Promise.all([ollamaVersion(ctx.config.ollamaUrl), enginesNow(ctx.config.coordinatorUrl), ollamaUpdateState()]);
  const want = now?.ollama;
  if (!have || !want || compareVersions(want.version, have) <= 0) return "none";
  if (!asked && state.refused?.includes(want.version)) return "none";
  const asset = ollamaAsset();
  const task = asked ? addTask({ id: "ollama-update", label: "Updating Ollama", state: "running", progress: 0 }) : null;
  const slots = await machineInfo().then(inferenceSlots, () => 1);
  const r = await updateOllama({ version: want.version, sha256: asset ? want.files[asset.file] : undefined }, ollamaUpdateDeps(ctx.config.ollamaUrl, slots, busy(ctx)), (p) => task && (task.progress = p));
  if (task) Object.assign(task, r === "failed" ? { state: "failed", detail: (await ollamaUpdateState()).last?.why ?? "" } : { state: "done", progress: 100, detail: r });
  return r;
}

/** The person's click. The download can be long: the page follows it as a task. */
export async function updateNow(ctx: AgentContext) {
  if (!ours()) throw new ToolError("lab_ollama_theirs");
  forgetEngines();
  const want = (await enginesNow(ctx.config.coordinatorUrl))?.ollama?.version;
  const have = await ollamaVersion(ctx.config.ollamaUrl);
  if (!want || !have || compareVersions(want, have) <= 0) return { state: "none" };
  void run(ctx, true).catch(() => undefined);
  return { state: "started", version: want };
}

let watchedAt = 0;
/** Every half hour: a new Ollama when nothing uses it, and every six hours the models the person waits for. */
export async function engineTick(ctx: AgentContext): Promise<void> {
  if (ours() && ctx.config.engineAutoUpdate !== false) await run(ctx, false).catch(() => undefined);
  if (Date.now() - watchedAt < 6 * 3600_000 - 60_000) return;
  watchedAt = Date.now();
  for (const w of await checkWatched(ctx.config).catch(() => [])) systemNotify("BitPull", await uiText(ctx, w.ready === "update" ? "lab.watch.update" : "lab.watch.ready", { repo: w.repo }));
}
