import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { platform } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { bitpullHome } from "./config.js";
import { COMPLETION_MODEL } from "./complete.js";
import { ToolError } from "./tools.js";

const run = promisify(execFile);

/**
 * A model that learns your code (gap analysis, 2026-12-11): a private LoRA adapter trained on THIS computer, from the
 * project's own files, on top of the small code model of Tab completion. The code never leaves the computer: training,
 * the adapter and the model made with it all stay here. Fine-tuning teaches the project's style and names, not new
 * facts: Projects keeps using its index of the project beside it.
 *
 * How: a Python environment of BitPull's (~/.bitpull/lora/venv: PyTorch, Transformers, PEFT) trains the adapter on
 * NVIDIA (CUDA), Apple (MPS) or the processor; llama.cpp's converter turns it into a GGUF adapter; Ollama gets a model
 * "<base>-<project>" = base + adapter, which Tab completion can use. "Nightly": it trains by itself between 2 and 5 at
 * night while the app is open, at most once a day, when the project changed.
 */
export const LORA_BASES: Record<string, string> = {
  "qwen2.5-coder:1.5b": "Qwen/Qwen2.5-Coder-1.5B",
  "qwen2.5-coder:0.5b": "Qwen/Qwen2.5-Coder-0.5B",
  "qwen2.5-coder:3b": "Qwen/Qwen2.5-Coder-3B",
};
const LLAMA_CPP_TAG = "b6000";
const PACKAGES = ["torch==2.7.1", "transformers==4.53.2", "peft==0.16.0", "accelerate==1.9.0", "safetensors==0.5.3", "gguf==0.17.1", "sentencepiece==0.2.0", "numpy<2.3"];
const CODE = /\.(ts|tsx|js|jsx|mjs|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|rb|vue|svelte|css|scss|html|sql|md)$/i;

const root = () => join(bitpullHome(), "lora");
export const projectKey = (folder: string) => createHash("sha256").update(folder).digest("hex").slice(0, 12);
const slug = (folder: string) => (folder.split(/[\\/]/).filter(Boolean).pop() ?? "project").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "project";
export const modelName = (folder: string, base = COMPLETION_MODEL) => `${base.split(":")[0]}-${slug(folder)}-${projectKey(folder).slice(0, 6)}:lora`;

/** The project's own code as training text: files git tracks, without keys, lock files and big files. */
export async function trainingData(folder: string, o: { maxChars?: number; chunk?: number } = {}): Promise<{ lines: string[]; files: number; hash: string }> {
  const list = (await run("git", ["ls-files"], { cwd: folder, maxBuffer: 64 * 1024 * 1024 }).then((r) => String(r.stdout).split("\n"), () => [] as string[])).filter((f) => CODE.test(f) && !/(^|\/)(\.env|.*lock|.*\.min\.|dist\/|build\/|node_modules\/)/.test(f));
  const chunk = o.chunk ?? 2000;
  const max = o.maxChars ?? 4_000_000;
  const lines: string[] = [];
  const h = createHash("sha256");
  let total = 0;
  let files = 0;
  for (const f of list) {
    const p = join(folder, f);
    const s = await stat(p).catch(() => null);
    if (!s || s.size > 300_000) continue;
    const text = await readFile(p, "utf8").catch(() => "");
    if (!text.trim() || /-----BEGIN [A-Z ]*PRIVATE KEY-----|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9]{20,}/.test(text)) continue;
    files++;
    h.update(f).update(text);
    for (let i = 0; i < text.length && total < max; i += chunk) {
      const part = text.slice(i, i + chunk);
      lines.push(JSON.stringify({ text: `<file ${f}${extname(f) ? "" : ""}>\n${part}` }));
      total += part.length;
    }
    if (total >= max) break;
  }
  return { lines, files, hash: h.digest("hex") };
}

const TRAIN_PY = `
import json, sys, os, torch
from datasets import Dataset
from huggingface_hub import snapshot_download
from transformers import AutoTokenizer, AutoModelForCausalLM, Trainer, TrainingArguments, DataCollatorForLanguageModeling
from peft import LoraConfig, get_peft_model
a = json.loads(sys.argv[1])
base = snapshot_download(a["base"])
print("BASE", base, flush=True)
dev = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
tok = AutoTokenizer.from_pretrained(base)
tok.pad_token = tok.pad_token or tok.eos_token
model = AutoModelForCausalLM.from_pretrained(base, torch_dtype=torch.float16 if dev == "cuda" else torch.float32).to(dev)
model = get_peft_model(model, LoraConfig(r=8, lora_alpha=16, lora_dropout=0.05, target_modules=["q_proj", "k_proj", "v_proj", "o_proj"], task_type="CAUSAL_LM"))
texts = [json.loads(l)["text"] for l in open(a["data"]) if l.strip()]
ds = Dataset.from_dict({"text": texts}).map(lambda b: tok(b["text"], truncation=True, max_length=512), batched=True, remove_columns=["text"])
args = TrainingArguments(output_dir=a["out"] + "/run", per_device_train_batch_size=2, gradient_accumulation_steps=4, max_steps=a["steps"], learning_rate=2e-4, logging_steps=10, save_strategy="no", report_to=[], use_cpu=(dev == "cpu"))
Trainer(model=model, args=args, train_dataset=ds, data_collator=DataCollatorForLanguageModeling(tok, mlm=False)).train()
model.save_pretrained(a["out"] + "/adapter")
print("DONE", flush=True)
`;

const py = () => join(root(), "venv", platform() === "win32" ? "Scripts" : "bin", platform() === "win32" ? "python.exe" : "python");

/** BitPull's Python environment for training (made once; a few GB, mostly PyTorch). */
export async function ensureEnv(say: (line: string) => void): Promise<string> {
  if (existsSync(py())) return py();
  await mkdir(root(), { recursive: true });
  const system = platform() === "win32" ? "python" : "python3";
  say("Making BitPull's Python environment for training (once, a few GB)…");
  await run(system, ["-m", "venv", join(root(), "venv")], { timeout: 300_000 }).catch(() => {
    throw new ToolError("lora_needs_python");
  });
  await run(py(), ["-m", "pip", "install", "--quiet", "--upgrade", "pip"], { timeout: 600_000 });
  await run(py(), ["-m", "pip", "install", "--quiet", ...PACKAGES, "datasets==4.0.0", "huggingface_hub==0.34.3"], { timeout: 3_600_000, maxBuffer: 64 * 1024 * 1024 });
  return py();
}

const runLogged = (exe: string, args: string[], cwd: string, say: (line: string) => void) =>
  new Promise<string>((ok, ko) => {
    let out = "";
    const p = spawn(exe, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: { ...process.env, PYTORCH_ENABLE_MPS_FALLBACK: "1", TOKENIZERS_PARALLELISM: "false" } });
    const line = (d: Buffer) => {
      const t = d.toString();
      out += t;
      for (const l of t.split("\n")) if (/loss|BASE|DONE|Error/i.test(l)) say(l.trim().slice(0, 300));
    };
    p.stdout.on("data", line);
    p.stderr.on("data", line);
    p.on("close", (c) => (c === 0 ? ok(out) : ko(new ToolError(`lora_training_failed: ${out.slice(-400)}`))));
    p.on("error", (e) => ko(e));
  });

/** The GGUF adapter, made by llama.cpp's converter (downloaded once at a fixed version). */
async function toGguf(adapterDir: string, baseDir: string, say: (line: string) => void): Promise<string> {
  const script = join(root(), `convert_lora_to_gguf-${LLAMA_CPP_TAG}.py`);
  if (!existsSync(script)) {
    const res = await fetch(`https://raw.githubusercontent.com/ggml-org/llama.cpp/${LLAMA_CPP_TAG}/convert_lora_to_gguf.py`, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new ToolError("lora_converter_missing");
    await writeFile(script, await res.text());
  }
  const out = join(adapterDir, "adapter.gguf");
  await runLogged(py(), [script, "--base", baseDir, "--outfile", out, "--outtype", "f16", adapterDir], adapterDir, say);
  return out;
}

/** Ollama: base model + adapter → a model of the person's own, for Tab completion. */
export async function ollamaModel(ollamaUrl: string, name: string, base: string, adapter: Buffer, http: typeof fetch = fetch) {
  const digest = `sha256:${createHash("sha256").update(adapter).digest("hex")}`;
  const up = await http(new URL(`/api/blobs/${digest}`, ollamaUrl), { method: "POST", body: new Uint8Array(adapter) });
  if (!up.ok && up.status !== 201) throw new ToolError(`lora_ollama_failed: ${up.status}`);
  const res = await http(new URL("/api/create", ollamaUrl), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name, from: base, adapters: { "adapter.gguf": digest }, stream: false }) });
  if (!res.ok) throw new ToolError(`lora_ollama_failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return name;
}

export interface LoraState {
  folder: string;
  model: string;
  base: string;
  dataHash: string;
  trainedAt: string;
  nightly: boolean;
}
const stateFile = () => join(root(), "projects.json");
export async function loraStates(): Promise<Record<string, LoraState>> {
  return JSON.parse(await readFile(stateFile(), "utf8").catch(() => "{}")) as Record<string, LoraState>;
}
async function saveState(s: LoraState) {
  const all = await loraStates();
  all[projectKey(s.folder)] = s;
  await mkdir(root(), { recursive: true });
  await writeFile(stateFile(), JSON.stringify(all, null, 2));
}

export async function trainProject(folder: string, o: { ollamaUrl: string; base?: string; steps?: number; nightly?: boolean; say?: (line: string) => void }) {
  const say = o.say ?? (() => {});
  const base = o.base ?? COMPLETION_MODEL;
  const hf = LORA_BASES[base];
  if (!hf) throw new ToolError("lora_base_unsupported");
  const data = await trainingData(folder);
  if (data.lines.length < 20) throw new ToolError("lora_too_little_code");
  const dir = join(root(), projectKey(folder));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "data.jsonl"), data.lines.join("\n"));
  say(`Training on ${data.files} files of this project, on this computer only…`);
  await ensureEnv(say);
  const script = join(root(), "train.py");
  await writeFile(script, TRAIN_PY);
  const out = await runLogged(py(), [script, JSON.stringify({ base: hf, data: join(dir, "data.jsonl"), out: dir, steps: o.steps ?? Math.min(600, Math.max(100, Math.round(data.lines.length / 4))) })], dir, say);
  const baseDir = /BASE (.+)/.exec(out)?.[1]?.trim();
  if (!baseDir) throw new ToolError("lora_training_failed");
  const gguf = await toGguf(join(dir, "adapter"), baseDir, say);
  const name = await ollamaModel(o.ollamaUrl, modelName(folder, base), base, await readFile(gguf));
  const prev = (await loraStates())[projectKey(folder)];
  await saveState({ folder, model: name, base, dataHash: data.hash, trainedAt: new Date().toISOString(), nightly: o.nightly ?? prev?.nightly ?? false });
  say(`Ready: ${name}. Choose it for Tab completion in this project.`);
  return { model: name, files: data.files };
}

/** Night training: between 2 and 5, at most once a day, only for projects that changed. */
export function startNightly(o: { ollamaUrl: () => string; busy?: () => boolean; now?: () => Date }) {
  let running = false;
  const tick = async () => {
    const now = (o.now ?? (() => new Date()))();
    if (running || now.getHours() < 2 || now.getHours() >= 5 || o.busy?.()) return;
    for (const s of Object.values(await loraStates())) {
      if (!s.nightly || Date.now() - Date.parse(s.trainedAt) < 20 * 3600_000 || !existsSync(s.folder)) continue;
      const data = await trainingData(s.folder).catch(() => null);
      if (!data || data.hash === s.dataHash) continue;
      running = true;
      await trainProject(s.folder, { ollamaUrl: o.ollamaUrl(), base: s.base, nightly: true }).catch((err) => console.error(`LoRA: ${(err as Error).message}`));
      running = false;
      return;
    }
  };
  const t = setInterval(() => void tick().catch(() => undefined), 15 * 60_000);
  t.unref();
  return () => clearInterval(t);
}

export async function setNightly(folder: string, on: boolean) {
  const s = (await loraStates())[projectKey(folder)];
  if (!s) throw new ToolError("lora_not_trained");
  await saveState({ ...s, nightly: on });
  return { nightly: on };
}
