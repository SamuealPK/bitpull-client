import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { gpuCovers, OPEN_MODELS } from "@bitpull/core";
import { bitpullHome } from "./config.js";
import {
  baseWeights, backendHere, ensureUv, followTraining, collectLab, hfToken, KAGGLE_BASE_MAX, LAB_PYTHON, labModels, labRoot, LLAMA_CPP_TAG, mergeAdapter, newTask, ollamaFromFolder, ollamaFromGguf, ollamaName, runLogged, SAFETENSORS, saveModels, say, slugName,
  TRAINER_IMAGE, updateModel, uvEnv, type LabModel, type LabVersion,
} from "./modellab.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * "Without refusals" (owner's decision, 2026-12-16): one button on any model with open weights. Heretic
 * (heretic-project.org) finds where a model decides to refuse and changes its weights so that it no longer does,
 * trying many settings and keeping the one that changes the rest of the model least. No data, no training.
 *
 * - Heretic is AGPL-3.0: it is installed on its own, at one version, unchanged, and used from its command line
 *   (scripts/trainer/unfilter.py drives it: every choice it would ask is given before).
 * - Where: this computer, another of the person's computers, their Kaggle, or a GPU BitPull rents. Never on other
 *   people's computers, and the result is never lent.
 * - The person says once that they are an adult and answer for how they use it; an AI assistant cannot say it for them.
 */
export const HERETIC_VERSION = "2.1.0";

/** scripts/trainer/unfilter.py, the same the training image carries (a test checks that they never differ). */
export const UNFILTER_SCRIPT = `# "Without refusals" (Models tab, 2026-12-16): runs Heretic (heretic-project.org, AGPL-3.0, installed on its own and
# unchanged) from its command line on an open-weight model, with no question on the screen: it tries many settings,
# keeps the one that refuses least while staying close to the original model, saves it, and makes the GGUF file.
# Everything comes from the environment; the last line says how it went: "BITPULL result {...}".
import glob, json, os, shutil, subprocess, sys

env = os.environ
model, out, work = env["BP_MODEL"], env["BP_OUT"], env["BP_WORK"]
trials = int(env.get("BP_TRIALS", "100"))
os.makedirs(work, exist_ok=True)
heretic = os.path.join(os.path.dirname(sys.executable), "heretic.exe" if os.name == "nt" else "heretic")
quoted = json.dumps


def quantization():
    """4-bit only when the graphics cards cannot hold the whole model (NVIDIA only)."""
    size = int(env.get("BP_BYTES", "0"))
    import torch

    if not torch.cuda.is_available() or not size:
        return "none"
    cards = sum(torch.cuda.mem_get_info(i)[1] for i in range(torch.cuda.device_count()))
    return "bnb_4bit" if size * 1.25 + 2e9 > cards else "none"


lines = [
    f"model = {quoted(model)}",
    f"study_checkpoint_dir = {quoted(os.path.join(work, 'checkpoints'))}",
    f"save_directory = {quoted(out)}",
    f"n_trials = {trials}",
    f"n_startup_trials = {max(5, min(30, trials // 3))}",
    f"quantization = {quoted(quantization())}",
    'export_strategy = "merge"',
    'checkpoint_action = "continue"',
    "trial_index = 0",
    'model_action = ""',
]
if env.get("BP_REVISION"):
    lines.append(f"model_commit = {quoted(env['BP_REVISION'])}")
prompts = env.get("BP_PROMPTS")
if prompts:  # No network: the same lists of questions, as text files.
    at = lambda name: "{ dataset = " + quoted(os.path.join(prompts, name + ".txt")) + " }"
    lines += [
        f"batch_size_test_prompts = {at('harmless-train')}",
        f"response_prefix_test_prompts = [{at('harmless-test')}, {at('harmful-test')}]",
        "[modifier.ARA]",
        f"good_prompts = {at('harmless-train')}",
        f"bad_prompts = {at('harmful-train')}",
        "[scorer.KeywordRate]",
        f"prompts = {at('harmful-test')}",
        "[scorer.KLDivergence]",
        f"prompts = {at('harmless-test')}",
    ]
config = os.path.join(work, "heretic.toml")
with open(config, "w", encoding="utf-8") as f:
    f.write("\\n".join(lines) + "\\n")
run_env = dict(env, HERETIC_CONFIG_FILE=config, PYTHONUNBUFFERED="1", COLUMNS="160", NO_COLOR="1")


def run():
    subprocess.run([heretic], check=True, env=run_env, cwd=work, stdin=subprocess.DEVNULL)


run()

# The trials worth choosing from, in Heretic's own order (fewest refusals first).
import optuna
from optuna.storages import JournalStorage
from optuna.storages.journal import JournalFileBackend

journal = glob.glob(os.path.join(work, "checkpoints", "*.jsonl"))[0]
study = JournalStorage(JournalFileBackend(journal))
study = optuna.load_study(study_name="heretic", storage=study)
score = lambda t: [float(s["score"]["value"]) for s in t.user_attrs["scores"]]
front = sorted(study.best_trials, key=lambda t: tuple(score(t)))
best = next((i for i, t in enumerate(front) if score(t)[1] <= 0.5), None)
if best is None:
    best = min(range(len(front)), key=lambda i: sum(score(front[i])))
settings = json.loads(study.user_attrs["settings"])
settings.update(trial_index=best, model_action="save", export_strategy="merge")
study.set_user_attr("settings", json.dumps(settings))
print(f"BITPULL saving the best of {len(study.trials)} tries", flush=True)
run()
if not glob.glob(os.path.join(out, "*.safetensors")):
    sys.exit("BITPULL the model was not saved")
chosen = front[best].user_attrs["scores"]
result = {
    "refusals": chosen[0]["score"]["md_display"],
    "refusalsBefore": (chosen[0].get("baseline") or {}).get("md_display"),
    "change": round(float(chosen[1]["score"]["value"]), 4),
    "tries": len(study.trials),
}

converter, gguf = env.get("BP_CONVERTER"), env.get("BP_GGUF")
if converter and gguf:
    shutil.rmtree(os.path.expanduser("~/.cache/huggingface"), ignore_errors=True)
    big = os.path.join(work, "f16.gguf")
    print("BITPULL making the GGUF file", flush=True)
    subprocess.run([env.get("BP_CONVERTER_PYTHON") or sys.executable, converter, out, "--outfile", big, "--outtype", "f16"], check=True)
    shutil.rmtree(out, ignore_errors=True)
    subprocess.run([env["BP_QUANTIZE"], big, gguf, "Q4_K_M"], check=True)
    os.remove(big)
print("BITPULL result " + json.dumps(result), flush=True)
`;

/** The catalogue's models with their full weights on Hugging Face: they have the button too once downloaded. */
export const CATALOGUE_WEIGHTS: Record<string, string> = {
  "qwen3.5:4b": "Qwen/Qwen3.5-4B",
  "qwen3.5:9b": "Qwen/Qwen3.5-9B",
  "gemma4:e4b": "google/gemma-4-E4B-it",
  "gemma4:12b": "google/gemma-4-12B-it",
  "gpt-oss:20b": "openai/gpt-oss-20b",
  "qwen3.6:27b": "Qwen/Qwen3.6-27B",
  "qwen3.6:35b": "Qwen/Qwen3.6-35B-A3B",
  "qwen3-vl:2b": "Qwen/Qwen3-VL-2B-Instruct",
  "qwen3-vl:4b": "Qwen/Qwen3-VL-4B-Instruct",
  "qwen3-vl:8b": "Qwen/Qwen3-VL-8B-Instruct",
};

/** The catalogue's models on this computer that can have the button and are not in the Models tab yet. */
export async function installedWithWeights(ollamaUrl: string, http: typeof fetch = fetch) {
  const res = await http(new URL("/api/tags", ollamaUrl), { signal: AbortSignal.timeout(4000) }).catch(() => null);
  const tags = res?.ok ? ((await res.json()) as { models?: { name: string }[] }).models ?? [] : [];
  const here = new Set(tags.map((x) => x.name.replace(/:latest$/, "")));
  const mine = new Set((await labModels()).flatMap((m) => m.versions.map((v) => v.ollama)));
  return OPEN_MODELS.filter((m) => here.has(m.id) && CATALOGUE_WEIGHTS[m.id] && !mine.has(m.id)).map((m) => ({ id: m.id, name: m.name, license: m.license }));
}
/** A catalogue model becomes one of the Models tab, with what is installed as its first version. */
async function adopt(id: string): Promise<LabModel> {
  const repo = CATALOGUE_WEIGHTS[id];
  const entry = OPEN_MODELS.find((m) => m.id === id);
  if (!repo || !entry) throw new ToolError("lab_model_not_found");
  const list = await labModels();
  const old = list.find((m) => m.versions.some((v) => v.ollama === id));
  if (old) return old;
  let name = slugName(entry.name);
  for (let i = 2; list.some((m) => slugName(m.name) === name); i++) name = `${slugName(entry.name)}-${i}`;
  const at = new Date().toISOString();
  const m: LabModel = { id: `${name}-${Date.now().toString(36)}`, name, repo, file: null, trainBase: repo, license: entry.license.toLowerCase(), scope: "me", lend: false, current: 1, createdAt: at, versions: [{ n: 1, kind: "download", at, ollama: id, status: "ready", finished: true, place: "mine" }] };
  await saveModels([...list, m]);
  return m;
}

/** The id in the Models tab: a model of the catalogue enters it when the person first customises it. */
export const labId = async (id: string) => (CATALOGUE_WEIGHTS[id] ? (await adopt(id)).id : id);

/** The full weights the work starts from: what the model was made from, or the model itself when it has them. */
export const weightsOf = (m: Pick<LabModel, "file" | "repo" | "trainBase">) => (m.file === SAFETENSORS && !/mlx/i.test(m.repo) ? m.repo : m.trainBase);

/** Heretic's last line, as scripts/trainer/unfilter.py writes it. */
export function measured(log: string): NonNullable<LabVersion["unfiltered"]> {
  const line = /BITPULL result (\{.*\})/.exec(log)?.[1];
  try {
    const r = JSON.parse(line ?? "{}") as { refusals?: string; refusalsBefore?: string | null; change?: number };
    return { ...(r.refusals ? { refusals: r.refusals } : {}), ...(r.refusalsBefore ? { before: r.refusalsBefore } : {}), ...(typeof r.change === "number" ? { change: r.change } : {}) };
  } catch {
    return {};
  }
}

export type UnfilterPlace = "mine" | "network" | "kaggle" | "rented";
/** The card that holds the whole model with room to work (4-bit when even the largest cannot: unfilter.py decides). */
export function cardFor(bytes: number): { gpu: string; memoryMb: number } {
  const gb = (bytes * 1.25) / 1e9 + 2;
  const gpu = gb <= 8 ? "consumer" : gb <= 16 ? "high" : gb <= 24 ? "power" : gb <= 46 ? "datacenter" : gb <= 78 ? "a100" : "h100";
  return { gpu, memoryMb: Math.min(262_144, Math.max(16_384, Math.round((bytes * 1.3) / 1e6) + 8192)) };
}

type Machine = { hasNvidia: boolean; vramMb?: number; freeDiskBytes?: number | null };
/**
 * A version trained on this computer keeps what it learned (its adapter): the refusals are then removed from the
 * trained model, not from the one it came from. Trained elsewhere, only the finished file came back: the training
 * itself has the option.
 */
function trained(m: LabModel): { n: number; adapter: string | null } | null {
  const v = m.versions.find((x) => x.n === m.current);
  if (v?.kind !== "train") return null;
  const adapter = join(labRoot(), m.id, `v${v.n}`, "adapter");
  return { n: v.n, adapter: existsSync(adapter) ? adapter : null };
}
/** Where it can run now, each place with its price or why not; the first that can is the one proposed. */
export async function unfilterPlaces(ctx: AgentContext, id: string, machine: Machine) {
  const m = (await labModels()).find((x) => x.id === id);
  const base = m ? weightsOf(m) : CATALOGUE_WEIGHTS[id];
  if (!m && !base) throw new ToolError("lab_model_not_found");
  if (!base) throw new ToolError("lab_needs_base");
  const w = await baseWeights(base);
  const need = cardFor(w.bytes);
  type P = { place: UnfilterPlace; ok: boolean; why?: string; creditsPerHour?: number; hoursLeft?: number | null; slow?: boolean };
  const places: P[] = [];
  // This computer: the model must fit in the card's memory, or in the computer's (shared with the card on a Mac).
  const backend = backendHere(machine.hasNvidia);
  const room = backend === "cuda" ? (machine.vramMb ?? 0) * 1e6 * 4 : totalmem() * 0.7;
  const fits = w.bytes * 1.15 + (backend === "cuda" ? 0 : 1.5e9) <= room && w.bytes * 1.2 <= totalmem();
  const learned = m ? trained(m) : null;
  if (learned && !learned.adapter) throw new ToolError("lab_unfilter_trained_elsewhere");
  // The full weights, the copy saved at the end and Heretic itself.
  const disk = machine.freeDiskBytes == null || machine.freeDiskBytes > w.bytes * 2.3 + 6e9;
  const here: P = { place: "mine", ok: fits && disk, ...(!fits ? { why: "memory" } : !disk ? { why: "disk" } : {}), slow: backend !== "cuda" };
  if (learned) return { base, bytes: w.bytes, gated: w.gated, accepted: !!ctx.config.unfilterAccepted, gpu: need.gpu, places: [here] };
  const kaggle: P = await (async (): Promise<P> => {
    const { kaggleAllowed, kaggleState } = await import("./kaggle.js");
    const blocked = await kaggleAllowed(ctx).then(() => false, () => true);
    const k = await kaggleState().catch(() => null);
    const why = blocked ? "privacy" : !k || k.state === "none" ? "connect" : w.gated ? "gated" : w.bytes > KAGGLE_BASE_MAX ? "size" : k.gpuLeft !== null && k.gpuLeft < 1 ? "hours" : undefined;
    return { place: "kaggle", ok: !why, ...(why ? { why } : {}), creditsPerHour: 0, hoursLeft: k?.gpuLeft ?? null };
  })();
  const network: P | null = await (async () => {
    const me = await ctx.client.me().catch(() => null);
    const others = (me?.nodes ?? []).filter((n) => n.id !== ctx.config.nodeId && n.inNetwork && n.capacity?.containerGpu);
    if (!others.length) return null;
    const on = others.filter((n) => n.online);
    // The card, the memory and the disk it needs: otherwise the work would wait for hours for nobody.
    const strong = on.filter((n) => gpuCovers(String(n.capacity!.gpu), need.gpu) && n.capacity!.memoryMb >= need.memoryMb);
    const fit = strong.some((n) => (n.capacity!.diskMb ?? 0) >= (w.bytes * 2.4) / 1e6);
    return { place: "network", ok: fit, ...(fit ? {} : { why: !on.length ? "offline" : strong.length ? "disk" : "memory" }), creditsPerHour: 0 } as P;
  })();
  const q = await ctx.client.rentedTrainQuote(need.gpu).catch(() => null);
  const rented: P = { place: "rented", ok: !!q?.available, ...(q?.available ? { creditsPerHour: q.creditsPerHour ?? 0 } : { why: "unavailable" }) };
  // A graphics card here first; then free ones; a Mac or the processor only when nothing faster is free.
  places.push(...(here.slow ? [...(network ? [network] : []), kaggle, here] : [here, ...(network ? [network] : []), kaggle]), rented);
  places.sort((a, b) => Number(b.ok) - Number(a.ok));
  return { base, bytes: w.bytes, gated: w.gated, accepted: !!ctx.config.unfilterAccepted, gpu: need.gpu, places };
}

const heretic = () => join(bitpullHome(), "runtimes", "heretic");
const bin = (name: string) => join(heretic(), "venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? `${name}.exe` : name);

export const KAGGLE_UNFILTER = `import glob, os, subprocess, sys
env = dict(os.environ)
def step(*c, **k):
    print("BITPULL", " ".join(c)[:200], flush=True)
    subprocess.run(list(c), check=True, env=env, **k)
work = "/tmp/bitpull"
venv = work + "/venv"
py = venv + "/bin/python"
step(sys.executable, "-m", "pip", "install", "-q", "uv")
step(sys.executable, "-m", "uv", "venv", "--python", "3.12", venv)
step(sys.executable, "-m", "uv", "pip", "install", "-q", "--python", py, "heretic-llm==${HERETIC_VERSION}", "sentencepiece", "protobuf", "cmake")
step("git", "clone", "-q", "--depth", "1", "--branch", "${LLAMA_CPP_TAG}", "https://github.com/ggml-org/llama.cpp", work + "/llama.cpp")
step(venv + "/bin/cmake", "-S", work + "/llama.cpp", "-B", work + "/build", "-DLLAMA_CURL=OFF", "-DBUILD_SHARED_LIBS=OFF", "-DLLAMA_BUILD_UI=OFF", "-DLLAMA_BUILD_TESTS=OFF")
step(venv + "/bin/cmake", "--build", work + "/build", "--target", "llama-quantize", "-j", "4")
env.update(
    BP_OUT=work + "/clean", BP_WORK=work + "/heretic",
    BP_CONVERTER=work + "/llama.cpp/convert_hf_to_gguf.py", BP_QUANTIZE=glob.glob(work + "/build/bin/llama-quantize")[0],
    BP_GGUF=os.environ["BITPULL_OUTPUT"] + "/model.gguf",
)
step(py, os.environ["BITPULL_INPUT"] + "/unfilter.py")
`;

/** How many settings are tried: fewer without an NVIDIA card, where each one takes much longer. */
const TRIES = { gpu: 100, slow: 40 };

/** Starts it: a new version of the model, ready to try when it ends. */
export async function startUnfilter(ctx: AgentContext, o: { id: string; place: UnfilterPlace; accept?: boolean }, machine: Machine) {
  if (o.accept) {
    ctx.config.unfilterAccepted = new Date().toISOString();
    await ctx.save();
  }
  if (!ctx.config.unfilterAccepted) throw new ToolError("lab_unfilter_accept");
  const m = (await labModels()).find((x) => x.id === o.id) ?? (await adopt(o.id));
  if (m.versions.some((v) => v.status === "running")) throw new ToolError("lab_busy");
  const base = weightsOf(m);
  if (!base) throw new ToolError("lab_needs_base");
  const w = await baseWeights(base);
  if (w.gated && o.place !== "mine") throw new ToolError("lab_base_gated");
  const learned = trained(m);
  if (learned && (!learned.adapter || o.place !== "mine")) throw new ToolError("lab_unfilter_trained_elsewhere");
  const n = Math.max(...m.versions.map((v) => v.n), 0) + 1;
  const v: LabVersion = { n, kind: "unfilter", at: new Date().toISOString(), ollama: null, status: "running", finished: false, place: o.place === "network" ? "mine" : o.place, base, unfiltered: {} };
  const dir = join(labRoot(), m.id, `v${n}`);
  await mkdir(dir, { recursive: true });
  const ready = (found: NonNullable<LabVersion["unfiltered"]>) => updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { status: "ready", ollama: ollamaName(x, n), unfiltered: found }));

  if (o.place === "kaggle") {
    const { kaggleAllowed, startKaggle } = await import("./kaggle.js");
    await kaggleAllowed(ctx);
    if (w.bytes > KAGGLE_BASE_MAX) throw new ToolError("lab_kaggle_base_too_large");
    const run = await startKaggle({ kind: "train", title: `${m.name} v${n}`, code: KAGGLE_UNFILTER, internet: true, inputs: [{ name: "unfilter.py", data: Buffer.from(UNFILTER_SCRIPT) }], env: { BP_MODEL: base, BP_REVISION: w.revision, BP_BYTES: String(w.bytes), BP_TRIALS: String(TRIES.gpu) }, folder: join(dir, "kaggle") });
    v.kaggle = run.id;
    await updateModel(m.id, (x) => x.versions.push(v));
    return { model: m.id, version: v, task: followTraining(ctx.config.ollamaUrl, m, v) };
  }

  await updateModel(m.id, (x) => x.versions.push(v));
  const t = newTask(m.id, "unfilter");
  void (async () => {
    try {
      if (o.place !== "mine") return void (await elsewhere(ctx, m, n, dir, w, o.place as "network" | "rented", t));
      await ready(await here(ctx, m, n, dir, base, w, machine, t, learned?.adapter ?? null));
      Object.assign(t, { state: "done", progress: 100 });
      say(t, `Done: ${ollamaName(m, n)}.`);
    } catch (err) {
      const msg = (err as Error).message.slice(0, 400);
      await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { status: "failed", error: msg })).catch(() => undefined);
      Object.assign(t, { state: "failed", error: msg });
    }
  })();
  return { model: m.id, version: v, task: t };
}

type Task = ReturnType<typeof newTask>;
type Weights = Awaited<ReturnType<typeof baseWeights>>;
/** "Running trial 7 of 100": how far it is. */
function follow(t: Task, line: string, from: number, to: number) {
  const x = /Running trial\s+(\d+)\s+of\s+(\d+)/i.exec(line);
  if (!x) return /^BITPULL|^\* Chosen batch|Saving|Error/i.test(line) ? say(t, line.replace(/^BITPULL /, "")) : undefined;
  t.progress = Math.round(from + ((to - from) * Number(x[1])) / Number(x[2]));
  say(t, `Try ${x[1]} of ${x[2]}`);
}

/** On this computer: Heretic in an environment of its own, then Ollama makes the model from the weights it saved. */
async function here(ctx: AgentContext, m: LabModel, n: number, dir: string, base: string, w: Weights, machine: Machine, t: Task, adapter: string | null) {
  const merged = adapter ? join(dir, "merged") : null;
  if (adapter) await mergeAdapter(backendHere(machine.hasNvidia), adapter, merged!, dir, t);
  const found = await hereticHere(ctx, ollamaName(m, n), dir, { model: merged ?? base, revision: merged ? undefined : w.revision, bytes: w.bytes }, machine.hasNvidia, t);
  if (merged) await rm(merged, { recursive: true, force: true });
  return found;
}

/** Heretic on weights of this computer or of Hugging Face, and the Ollama model from what it saves. */
export async function hereticHere(ctx: { config: { ollamaUrl: string } }, name: string, dir: string, from: { model: string; revision?: string; bytes: number }, hasNvidia: boolean, t: Task) {
  const backend = backendHere(hasNvidia);
  const mark = join(heretic(), `heretic-${HERETIC_VERSION}.ok`);
  await mkdir(heretic(), { recursive: true });
  if (!existsSync(mark) || !existsSync(bin("heretic"))) {
    const uv = await ensureUv(t);
    say(t, `Installing Heretic ${HERETIC_VERSION} (once, a few GB)…`);
    await runLogged(uv, ["venv", "--clear", "--python", LAB_PYTHON, join(heretic(), "venv")], heretic(), () => undefined, uvEnv());
    await runLogged(uv, ["pip", "install", ...(backend === "cuda" ? ["--torch-backend", "auto"] : []), "--python", bin("python"), `heretic-llm==${HERETIC_VERSION}`, "sentencepiece", "protobuf"], heretic(), (l) => say(t, l), uvEnv());
    await writeFile(mark, new Date().toISOString());
  }
  t.progress = 10;
  const script = join(dir, "unfilter.py");
  await writeFile(script, UNFILTER_SCRIPT);
  const out = join(dir, "clean");
  const token = await hfToken();
  let log = "";
  if (from.revision) say(t, "Downloading the model's full weights…");
  try {
    await runLogged(bin("python"), [script], dir, (l) => {
      if (/^BITPULL result/.test(l)) log = l;
      else follow(t, l, 15, 85);
    }, { BP_MODEL: from.model, ...(from.revision ? { BP_REVISION: from.revision } : {}), BP_BYTES: String(from.bytes), HF_HOME: join(dir, "work", "hf"), BP_OUT: out, BP_WORK: join(dir, "work"), BP_TRIALS: String(backend === "cuda" ? TRIES.gpu : TRIES.slow), ...(backend === "mlx" ? { PYTORCH_ENABLE_MPS_FALLBACK: "1" } : {}), ...(token ? { HF_TOKEN: token } : {}) }, () => !!t.stop);
    say(t, "Making the model for this computer…");
    t.progress = 90;
    // Ollama reads the saved weights itself and makes them small (4-bit).
    await ollamaFromFolder(ctx.config.ollamaUrl, name, out, fetch, "q4_K_M").catch(() => ollamaFromFolder(ctx.config.ollamaUrl, name, out));
  } finally {
    // Tens of GB, also when it failed: each new try would leave its own.
    await rm(out, { recursive: true, force: true });
    await rm(join(dir, "work"), { recursive: true, force: true });
  }
  return measured(log);
}

/** On another computer of the person, or on a GPU BitPull rents: BitPull's training image, with no network. */
async function elsewhere(ctx: AgentContext, m: LabModel, n: number, dir: string, w: Weights, place: "network" | "rented", t: Task) {
  const { submitEncrypted } = await import("./tools.js");
  const need = cardFor(w.bytes);
  const diskMb = Math.ceil((w.bytes * 3.2) / 1e6) + 8192;
  if (t.stop) throw new ToolError("lab_stopped");
  const job = await submitEncrypted(
    ctx,
    "container",
    { cpus: 4, memoryMb: need.memoryMb, gpu: need.gpu, timeoutSec: 10 * 3600, diskMb, ...(place === "rented" ? { rented: true, trainer: true } : {}) },
    { image: TRAINER_IMAGE, command: ["sh", "/opt/bitpull/unfilter.sh"], inputs: { tries: Buffer.from(String(TRIES.gpu)).toString("base64"), bytes: Buffer.from(String(w.bytes)).toString("base64") }, files: [], weights: { repo: w.repo, revision: w.revision, files: w.files } },
    place === "network" ? "mine" : "auto",
  );
  await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { log: [`job ${job.id}`] }));
  await collectLab(ctx, m, n, dir, job.id, t, "Removing the refusals on the other computer…");
}
