import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bitpullHome } from "./config.js";
import { modelFit } from "./engines.js";
import { downloadVerified } from "./group.js";
import { neededWeightFile, type JobWeights } from "./jobweights.js";
import type { GpuInfo } from "./hardware.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * Models: a tab of its own (owner's request, 2026-12-12). Any open-weight model from Hugging Face, for the person
 * or for their group; trained (fine-tuned and post-trained) with Soup (Apache-2.0, github.com/MakazhanAlpamys/Soup,
 * "fine-tune LLMs from one YAML"), in versions; when the owner says a version is finished it is the model's current
 * one, available everywhere (chat, Projects, the MCP tools: it is an Ollama model on this computer) and, if they want,
 * lent to the community.
 *
 * - Download: Ollama pulls a GGUF straight from Hugging Face (hf.co/<repo>:<quant>), so any GGUF repo works.
 * - Training here: Soup in its own Python environment, made by uv (Astral, MIT/Apache) with the Python Soup needs
 *   (3.11–3.13), pinned and checked by SHA-256: on Apple silicon with MLX, elsewhere with PyTorch (CUDA when there is
 *   an NVIDIA card, otherwise the processor). Then merge, GGUF (q4_k_m) and an Ollama model "lab-<name>:v<n>".
 * - The person's data never leave this computer when the training runs here.
 * - Licences: any model can be used by the person; lending needs a licence that allows serving others (LENDABLE).
 */

const UV_VERSION = "0.13.14";
const UV: Record<string, { file: string; sha256: string }> = {
  "darwin-arm64": { file: "uv-aarch64-apple-darwin.tar.gz", sha256: "698daab0890891db80485b6f400c1952b322c651f0a2a0213ce933da91e6a368" },
  "darwin-x64": { file: "uv-x86_64-apple-darwin.tar.gz", sha256: "6d070845aa31c6733cc1e6e1900ffbbbfbaad6069a5a52a6ce5f745f179c9c3b" },
  "linux-x64": { file: "uv-x86_64-unknown-linux-gnu.tar.gz", sha256: "7102a7a85acbd33cd847451ead0b1e955ce28029e17ddb6bcc2bbc35f8fa2595" },
  "linux-arm64": { file: "uv-aarch64-unknown-linux-gnu.tar.gz", sha256: "491d65a789c851fd4c05d7bcd053086bcfd0c949f4bacf80dff267da2d2b16bc" },
  "win32-x64": { file: "uv-x86_64-pc-windows-msvc.zip", sha256: "6590eab7ee7abf178b34ac8213e3b9ecff61c79c04a4f84cc381481cd0269113" },
  "win32-arm64": { file: "uv-aarch64-pc-windows-msvc.zip", sha256: "9324c585d3f3def97fb20f5964bb30c10356243dc814c334e2b053e40ce3078f" },
};
export const SOUP_VERSION = "0.78.1";
const PYTHON = "3.12";

/** Licences that allow serving a model to other people (lending). Anything else: for the person's own use only. */
export const LENDABLE = /^(apache-2\.0|mit|bsd(-[23]-clause)?|gemma|llama3(\.[123])?|llama4|qwen|openrail|openrail\+\+|creativeml-openrail-m|cc-by-4\.0|cc-by-sa-4\.0|cc0-1\.0|deepseek|glm-4|mistral)$/;
export const lendable = (license: string | null | undefined) => !!license && LENDABLE.test(license.toLowerCase());

export type Place = "mine" | "group" | "community" | "rented" | "kaggle";
export type LabVersion = {
  n: number;
  /** "unfilter": the model without refusals (Heretic, unfilter.ts). */
  kind: "download" | "train" | "unfilter" | "realistic";
  at: string;
  /** Ollama's name for this version. */
  ollama: string | null;
  status: "running" | "ready" | "failed";
  finished: boolean;
  place: Place;
  /** Training: the base (Hugging Face repo, or the version it started from), the data and the task. */
  base?: string;
  fromVersion?: number;
  data?: { file: string; rows: number; sha256: string };
  task?: "sft" | "dpo";
  epochs?: number;
  error?: string;
  log?: string[];
  /** Made without refusals: kept by the person, never lent. What Heretic measured: refusals out of 100, before and after. */
  unfiltered?: { refusals?: string; before?: string; change?: number };
  /** Training on the person's Kaggle account: the run, so it is followed again after BitPull restarts. */
  kaggle?: string;
};
export type LabModel = {
  id: string;
  name: string;
  /** Where it came from on Hugging Face: the GGUF repo and file, and the full-weights repo used to train it. */
  repo: string;
  file: string | null;
  trainBase: string | null;
  license: string | null;
  scope: "me" | "group";
  lend: boolean;
  current: number | null;
  versions: LabVersion[];
  createdAt: string;
};

export const labRoot = () => join(bitpullHome(), "lab");
const root = labRoot;
const stateFile = () => join(root(), "models.json");
const envDir = () => join(bitpullHome(), "runtimes", "soup");
export const slugName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "model";
export const ollamaName = (m: Pick<LabModel, "name">, n: number) => `lab-${slugName(m.name)}:v${n}`;
export const currentName = (m: Pick<LabModel, "name">) => `lab-${slugName(m.name)}:latest`;

export async function labModels(): Promise<LabModel[]> {
  try {
    return JSON.parse(await readFile(stateFile(), "utf8")) as LabModel[];
  } catch {
    return [];
  }
}
export async function saveModels(list: LabModel[]) {
  await mkdir(root(), { recursive: true });
  await writeFile(`${stateFile()}.part`, JSON.stringify(list, null, 2));
  await rename(`${stateFile()}.part`, stateFile());
}
export async function updateModel(id: string, fn: (m: LabModel) => void) {
  const list = await labModels();
  const m = list.find((x) => x.id === id);
  if (!m) throw new ToolError("lab_model_not_found");
  fn(m);
  await saveModels(list);
  return m;
}

/** Ollama names of lab models the person did not choose to lend: kept out of what this computer lends. */
export async function notLent(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const m of await labModels()) {
    if (m.lend) continue;
    for (const v of m.versions) if (v.ollama) out.add(v.ollama);
    out.add(currentName(m));
  }
  return out;
}

// ---- Hugging Face -------------------------------------------------------------------------------------------------

const HF = "https://huggingface.co";
/**
 * The person's own Hugging Face token, for models that need an approval there (Llama, Gemma…): kept only on this
 * computer (~/.bitpull/lab/hf-token, readable only by the person), never sent to BitPull or to other computers — when
 * such a model trains elsewhere, this computer downloads it and sends it encrypted inside the job.
 */
const tokenFile = () => join(root(), "hf-token");
export async function hfToken(): Promise<string | null> {
  const t = (await readFile(tokenFile(), "utf8").catch(() => "")).trim();
  return /^hf_[A-Za-z0-9]{20,}$/.test(t) ? t : null;
}
export async function setHfToken(token: string) {
  const t = token.trim();
  if (!t) return rm(tokenFile(), { force: true });
  if (!/^hf_[A-Za-z0-9]{20,}$/.test(t)) throw new ToolError("lab_bad_hf_token");
  await mkdir(root(), { recursive: true });
  await writeFile(tokenFile(), t, { mode: 0o600 });
}
const auth = async (): Promise<Record<string, string>> => {
  const t = await hfToken();
  return t ? { authorization: `Bearer ${t}` } : {};
};
const licenseOf = (tags: string[] | undefined, card?: { license?: string }) => card?.license ?? tags?.find((t) => t.startsWith("license:"))?.slice(8) ?? null;

/** GGUF models on Hugging Face for a search, most downloaded first, with their licence and whether they can be lent. */
export async function searchModels(q: string, http: typeof fetch = fetch, mlx = mlxHere()) {
  // GGUF models everywhere; on a Mac with Apple silicon also MLX ones (run by Ollama on MLX).
  const filters = mlx ? ["gguf", "mlx"] : ["gguf"];
  const lists = await Promise.all(filters.map(async (f) => {
    const res = await http(`${HF}/api/models?search=${encodeURIComponent(q.slice(0, 100))}&filter=${f}&sort=downloads&direction=-1&limit=24`, { headers: await auth(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new ToolError(`lab_hf_failed: ${res.status}`);
    return (await res.json()) as { id: string; downloads?: number; likes?: number; tags?: string[]; gated?: boolean | string }[];
  }));
  const seen = new Set<string>();
  const list = lists.flat().filter((m) => !seen.has(m.id) && seen.add(m.id)).sort((a, b) => (b.downloads ?? 0) - (a.downloads ?? 0)).slice(0, 30);
  return list.map((m) => {
    const license = licenseOf(m.tags);
    return { repo: m.id, downloads: m.downloads ?? 0, likes: m.likes ?? 0, license, lendable: lendable(license), gated: !!m.gated };
  });
}

/** A repo's GGUF files (size, quantization) and the full-weights model it was made from (for training). */
export async function modelFiles(repo: string, http: typeof fetch = fetch) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new ToolError("lab_bad_repo");
  const headers = await auth();
  const [info, tree] = await Promise.all([
    http(`${HF}/api/models/${repo}`, { headers, signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.json() : null)),
    http(`${HF}/api/models/${repo}/tree/main?recursive=true`, { headers, signal: AbortSignal.timeout(20_000) }).then((r) => (r.ok ? r.json() : [])),
  ]);
  if (!info) throw new ToolError("lab_repo_not_found");
  const gated = !!(info as { gated?: boolean | string }).gated;
  const card = (info as { cardData?: { license?: string; base_model?: string | string[] }; tags?: string[] }).cardData;
  const base = Array.isArray(card?.base_model) ? card?.base_model[0] : card?.base_model;
  const files = (tree as { path: string; size?: number; lfs?: { oid?: string; size?: number } }[])
    .filter((f) => f.path.endsWith(".gguf") && !/mmproj/i.test(f.path))
    .map((f) => ({ file: f.path, bytes: f.lfs?.size ?? f.size ?? 0, sha256: f.lfs?.oid ?? null, quant: quantOf(f.path) }))
    .sort((a, b) => a.bytes - b.bytes);
  const license = licenseOf((info as { tags?: string[] }).tags, card);
  // On a Mac with Apple silicon, Ollama (0.40+) runs safetensors models with Apple's MLX: offered as one more "file".
  const st = (tree as { path: string; size?: number; lfs?: { oid?: string; size?: number } }[]).filter((f) => neededWeightFile(f.path, true));
  const stBytes = st.filter((f) => f.path.endsWith(".safetensors")).reduce((n, f) => n + (f.lfs?.size ?? f.size ?? 0), 0);
  if (mlxHere() && stBytes > 0) files.push({ file: SAFETENSORS, bytes: stBytes, sha256: null, quant: "MLX" });
  const a = (info as { gguf?: { architecture?: unknown } }).gguf?.architecture;
  // What the engine must be able to read (engines.ts); Hugging Face reads it in the file.
  const arch = typeof a === "string" && a.length <= 60 ? a : null;
  return { repo, arch, license, lendable: lendable(license), gated, trainBase: base && /^[\w.-]+\/[\w.-]+$/.test(base) ? base : null, files };
}
/** The "file" that means the whole safetensors model, run with MLX on Apple silicon (2026-12-12). */
export const SAFETENSORS = "(safetensors for MLX)";
export const mlxHere = (os = process.platform, arch = process.arch) => os === "darwin" && arch === "arm64";
export const quantOf = (file: string) => /(I?Q\d_[A-Z0-9_]+|Q\d_\d|Q\d|F16|BF16|F32)(?=[^/]*\.gguf$)/i.exec(file)?.[1]?.toUpperCase() ?? null;

// ---- tasks the page follows ---------------------------------------------------------------------------------------

export type LabTask = { id: string; model: string; what: "download" | "train" | "unfilter" | "realistic"; state: "running" | "done" | "failed"; progress: number; lines: string[]; error?: string; /** The person pressed Stop. */ stop?: boolean };
const tasks = new Map<string, LabTask>();
export const labTasks = () => [...tasks.values()];
export const newTask = (model: string, what: LabTask["what"]): LabTask => {
  const t: LabTask = { id: `${what}-${model}-${Date.now()}`, model, what, state: "running", progress: 0, lines: [] };
  tasks.set(t.id, t);
  return t;
};
export const say = (t: LabTask, line: string) => {
  t.lines.push(line.slice(0, 300));
  if (t.lines.length > 200) t.lines.splice(0, t.lines.length - 200);
};

// ---- download ------------------------------------------------------------------------------------------------------

/**
 * Downloads a GGUF model for the person (Ollama pulls it from Hugging Face) and makes it the first version of a model
 * in the Models tab. For a group, the group's own start (custom Hugging Face model) downloads it on the group's computers.
 */
export async function downloadModel(o: { ollamaUrl: string; repo: string; file: string; name?: string; scope?: "me" | "group"; accept?: boolean; coordinatorUrl?: string; /** Downloads it even if no engine here reads it. */ force?: boolean }, http: typeof fetch = fetch) {
  const info = await modelFiles(o.repo, http);
  const f = info.files.find((x) => x.file === o.file);
  if (!f) throw new ToolError("lab_file_not_found");
  // Any model may be used: the person is told its licence, and confirms when there is none (owner, 2026-12-12).
  if (!info.license && !o.accept) throw new ToolError("lab_license_confirm");
  if (info.gated && !(await hfToken())) throw new ToolError("lab_needs_hf_token");
  if (info.gated && (o.scope ?? "me") === "group") throw new ToolError("lab_gated_group");
  // Said before several GB, not after (2026-12-25). What cannot be told never stops anyone.
  if (!o.force && o.file !== SAFETENSORS && info.arch) {
    const fit = await modelFit(info.arch, o, http).catch(() => null);
    if ((o.scope ?? "me") === "group" ? fit?.group === "unsupported" : fit?.me === "unsupported") throw new ToolError(`lab_engine_unsupported: ${info.arch}`);
    if ((o.scope ?? "me") === "me" && fit?.me === "update") throw new ToolError(`lab_engine_update: ${fit.newest}`);
  }
  const list = await labModels();
  let name = slugName(o.name || o.repo.split("/")[1]!.replace(/-gguf$/i, ""));
  // Kept for a group, now also wanted on this computer: a second model, with a name of its own.
  if (!o.name && (o.scope ?? "me") === "me" && list.some((m) => slugName(m.name) === name && m.scope === "group")) name = `${name.slice(0, 37)}-me`;
  if (list.some((m) => slugName(m.name) === name)) throw new ToolError("lab_name_taken");
  const model: LabModel = { id: `${name}-${Date.now().toString(36)}`, name, repo: o.repo, file: o.file, trainBase: info.trainBase, license: info.license, scope: o.scope ?? "me", lend: false, current: null, versions: [], createdAt: new Date().toISOString() };
  const v: LabVersion = { n: 1, kind: "download", at: model.createdAt, ollama: null, status: "running", finished: false, place: "mine" };
  model.versions.push(v);
  list.push(model);
  await saveModels(list);
  const task = newTask(model.id, "download");
  if (model.scope === "group") {
    // The group downloads it on its own computers when it starts with this model (groups: "a model from Hugging Face").
    await updateModel(model.id, (m) => Object.assign(m.versions[0]!, { status: "ready", finished: true, ollama: null }, { place: "group" as Place }));
    await updateModel(model.id, (m) => (m.current = 1));
    Object.assign(task, { state: "done", progress: 100 });
    return { model: await (await labModels()).find((m) => m.id === model.id)!, task };
  }
  void (async () => {
    try {
      if (o.file === SAFETENSORS) {
        // MLX on a Mac: the whole safetensors model, each file checked, then Ollama imports it (and runs it with MLX).
        const dir = join(root(), model.id, "v1", "weights");
        const w = await baseWeights(o.repo);
        for (const [i, wf] of w.files.entries()) {
          await downloadAuthed(`${HF}/${w.repo}/resolve/${w.revision}/${wf.path.split("/").map(encodeURIComponent).join("/")}`, join(dir, wf.path), wf.sha256 ?? null);
          task.progress = Math.round(((i + 1) / w.files.length) * 95);
        }
        await ollamaFromFolder(o.ollamaUrl, ollamaName(model, 1), dir);
        await ollamaCopy(o.ollamaUrl, ollamaName(model, 1), currentName(model), http);
        await rm(dir, { recursive: true, force: true });
      } else if (info.gated) {
        // Ollama cannot log in to Hugging Face: this computer downloads the file with the person's token, then Ollama
        // makes the model from it.
        const file = join(root(), model.id, "v1", "model.gguf");
        await downloadAuthed(`${HF}/${o.repo}/resolve/main/${o.file.split("/").map(encodeURIComponent).join("/")}`, file, f.sha256, (p) => (task.progress = p));
        await ollamaFromGguf(o.ollamaUrl, ollamaName(model, 1), file);
        await ollamaCopy(o.ollamaUrl, ollamaName(model, 1), currentName(model), http);
        await rm(file, { force: true });
      } else {
        const tag = `hf.co/${o.repo}:${f.quant ?? "latest"}`;
        await ollamaPull(o.ollamaUrl, tag, (p) => (task.progress = p), http);
        await ollamaCopy(o.ollamaUrl, tag, ollamaName(model, 1), http);
        await ollamaCopy(o.ollamaUrl, tag, currentName(model), http);
      }
      await updateModel(model.id, (m) => {
        Object.assign(m.versions[0]!, { status: "ready", finished: true, ollama: ollamaName(m, 1) });
        m.current = 1;
      });
      Object.assign(task, { state: "done", progress: 100 });
    } catch (err) {
      await updateModel(model.id, (m) => Object.assign(m.versions[0]!, { status: "failed", error: (err as Error).message.slice(0, 300) })).catch(() => undefined);
      Object.assign(task, { state: "failed", error: (err as Error).message.slice(0, 300) });
    }
  })();
  return { model, task };
}

/** A file from Hugging Face with the person's token, checked against its SHA-256 when Hugging Face gives one. */
export async function downloadAuthed(url: string, file: string, sha256: string | null, onProgress: (p: number) => void = () => undefined) {
  await mkdir(join(file, ".."), { recursive: true });
  const res = await fetch(url, { headers: await auth(), redirect: "follow" });
  if (res.status === 401 || res.status === 403) throw new ToolError("lab_hf_access_denied");
  if (!res.ok || !res.body) throw new ToolError(`lab_pull_failed: ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  const hash = createHash("sha256");
  const { createWriteStream } = await import("node:fs");
  const out = createWriteStream(`${file}.part`);
  let got = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    got += value.length;
    if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
    if (total) onProgress(Math.round((got / total) * 100));
  }
  await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
  if (sha256 && hash.digest("hex") !== sha256) {
    await rm(`${file}.part`, { force: true });
    throw new ToolError("lab_download_corrupt");
  }
  await rename(`${file}.part`, file);
}

async function ollamaPull(url: string, name: string, onProgress: (p: number) => void, http: typeof fetch) {
  const res = await http(new URL("/api/pull", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name, stream: true }) });
  if (!res.ok || !res.body) throw new ToolError(`lab_pull_failed: ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const j = JSON.parse(line) as { status?: string; total?: number; completed?: number; error?: string };
      if (j.error) throw new ToolError(`lab_pull_failed: ${j.error}`);
      if (j.total && j.completed) onProgress(Math.round((j.completed / j.total) * 100));
    }
  }
}
async function ollamaCopy(url: string, from: string, to: string, http: typeof fetch) {
  const res = await http(new URL("/api/copy", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: from, destination: to }) });
  if (!res.ok) throw new ToolError(`lab_ollama_failed: ${res.status}`);
}
async function ollamaDelete(url: string, name: string, http: typeof fetch) {
  await http(new URL("/api/delete", url), { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name }) }).catch(() => undefined);
}

// ---- training with Soup ----------------------------------------------------------------------------------------------

export type Backend = "mlx" | "cuda" | "cpu";
/** The Soup config for a run (only keys Soup knows: since 0.75 it refuses unknown ones). */
export function soupConfig(o: { base: string; data: string; task: "sft" | "dpo"; epochs: number; output: string; backend: Backend; stream?: boolean }): string {
  const y = (s: string) => JSON.stringify(s);
  return [
    `base: ${y(o.base)}`,
    `task: ${o.task}`,
    ...(o.backend === "mlx" ? ["backend: mlx"] : []),
    "data:",
    `  train: ${y(o.data)}`,
    "  format: auto",
    "  val_split: 0.05",
    "training:",
    `  epochs: ${Math.max(1, Math.min(20, Math.round(o.epochs)))}`,
    `  lr: ${o.task === "dpo" ? "5e-6" : "2e-4"}`,
    "  batch_size: auto",
    "  lora:",
    "    r: 16",
    "    alpha: 32",
    `  quantization: ${o.backend === "cuda" ? "4bit" : "none"}`,
    // Layer streaming (Soup, CUDA only): the frozen base waits in the computer's memory and reaches the card one layer
    // at a time, so small cards train medium models (an 8B model on 4 GB).
    ...(o.stream && o.backend === "cuda" ? ["  stream_layers: true", "  stream_source: auto"] : []),
    `output: ${y(o.output)}`,
    "",
  ].join("\n");
}

/** What trains here: MLX on Apple silicon, CUDA with an NVIDIA card, otherwise the processor (slow, small models). */
export function backendHere(hasNvidia: boolean, os = process.platform, arch = process.arch): Backend {
  if (os === "darwin" && arch === "arm64") return "mlx";
  return hasNvidia ? "cuda" : "cpu";
}

/** A data file the person chose: JSONL rows (chat, Alpaca, ShareGPT, preference pairs or {"text": …}), checked and copied. */
export async function prepareData(file: string, into: string) {
  const s = await stat(file).catch(() => null);
  if (!s?.isFile()) throw new ToolError("lab_data_not_found");
  if (s.size > 2_000_000_000) throw new ToolError("lab_data_too_large");
  const text = await readFile(file, "utf8");
  const rows = text.split("\n").filter((l) => l.trim());
  if (rows.length < 10) throw new ToolError("lab_data_too_small");
  for (const [i, l] of rows.slice(0, 200).entries()) {
    try {
      const j = JSON.parse(l);
      if (!j || typeof j !== "object") throw new Error();
    } catch {
      throw new ToolError(`lab_data_not_jsonl: line ${i + 1}`);
    }
  }
  await mkdir(into, { recursive: true });
  const out = join(into, "train.jsonl");
  await writeFile(out, rows.join("\n") + "\n");
  return { file: out, rows: rows.length, sha256: createHash("sha256").update(text).digest("hex") };
}

const exe = (dir: string, name: string) => join(dir, process.platform === "win32" ? `${name}.exe` : name);
const venvBin = (name: string) => join(envDir(), "venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? `${name}.exe` : name);

export function runLogged(cmd: string, args: string[], cwd: string, onLine: (l: string) => void, env: Record<string, string> = {}, stopped?: () => boolean) {
  return new Promise<void>((ok, ko) => {
    // What can be stopped gets a group of its own: the programs it starts end with it, and free the card.
    const group = !!stopped && process.platform !== "win32";
    const p = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: group, env: { ...process.env, PYTHONUNBUFFERED: "1", TOKENIZERS_PARALLELISM: "false", ...env } });
    const end = () => {
      if (!p.pid) return;
      if (process.platform === "win32") return void spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => p.kill());
      try {
        process.kill(group ? -p.pid : p.pid, "SIGKILL");
      } catch {
        /* already ended */
      }
    };
    // BitPull closing ends it too: nobody would read what it makes.
    if (group) process.once("exit", end);
    const watch = stopped ? setInterval(() => void (stopped() && end()), 2000) : undefined;
    p.on("close", () => (clearInterval(watch), process.removeListener("exit", end)));
    let tail = "";
    const line = (d: Buffer) => {
      const t = d.toString();
      tail = (tail + t).slice(-2000);
      for (const l of t.split(/\r?\n|\r/)) if (l.trim()) onLine(l.trim());
    };
    p.stdout.on("data", line);
    p.stderr.on("data", line);
    p.on("error", ko);
    p.on("close", (c) => (stopped?.() ? ko(new ToolError("lab_stopped")) : c === 0 ? ok() : ko(new ToolError(`lab_step_failed: ${tail.slice(-500)}`))));
  });
}

/** uv (Astral), downloaded once and checked. */
export async function ensureUv(t: LabTask): Promise<string> {
  const a = UV[`${process.platform}-${process.arch}`];
  if (!a) throw new ToolError("lab_unsupported_system");
  const uvDir = join(envDir(), `uv-${UV_VERSION}`);
  await mkdir(uvDir, { recursive: true });
  let uv = (await findFile(uvDir, process.platform === "win32" ? "uv.exe" : "uv")) ?? null;
  if (!uv) {
    say(t, "Downloading uv (Python installer)…");
    const archive = join(uvDir, a.file);
    await downloadVerified(`https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${a.file}`, archive, a.sha256, () => undefined);
    await runLogged("tar", ["-xf", archive, "-C", uvDir], uvDir, () => undefined);
    await rm(archive, { force: true });
    uv = await findFile(uvDir, process.platform === "win32" ? "uv.exe" : "uv");
    if (!uv) throw new ToolError("lab_uv_missing");
  }
  return uv;
}
/** Where uv keeps the Python it downloads and its packages, shared by the environments of this folder. */
export const uvEnv = () => ({ UV_PYTHON_INSTALL_DIR: join(envDir(), "python"), UV_CACHE_DIR: join(envDir(), "cache") });
export const LAB_PYTHON = PYTHON;

/** uv, then a Python 3.12 environment with Soup (once; a few GB with PyTorch, less with MLX). */
async function ensureSoup(backend: Backend, t: LabTask) {
  const want = backend === "mlx" ? "mlx" : "train";
  const mark = join(envDir(), `soup-${SOUP_VERSION}-${want}.ok`);
  if (existsSync(mark) && existsSync(venvBin("soup"))) return;
  const uv = await ensureUv(t);
  say(t, `Making the training environment (Python ${PYTHON}, Soup ${SOUP_VERSION}${backend === "mlx" ? " with MLX" : " with PyTorch"}): once, a few minutes…`);
  const env = uvEnv();
  await runLogged(uv, ["venv", "--python", PYTHON, join(envDir(), "venv")], envDir(), (l) => say(t, l), env);
  // With an NVIDIA card, PyTorch for that card: on Windows the plain one works only on the processor.
  await runLogged(uv, ["pip", "install", ...(backend === "cuda" ? ["--torch-backend", "auto"] : []), "--python", venvBin("python"), `soup-cli[${want}]==${SOUP_VERSION}`, "gguf", "sentencepiece", "protobuf"], envDir(), (l) => say(t, l), env);
  await writeFile(mark, new Date().toISOString());
}
async function findFile(dir: string, name: string): Promise<string | null> {
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const r = await findFile(p, name);
      if (r) return r;
    }
  }
  return null;
}
async function newestGguf(dir: string): Promise<string | null> {
  let best: { p: string; t: number } | null = null;
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith(".gguf")) {
        const t = (await stat(p)).mtimeMs;
        if (!best || t > best.t) best = { p, t };
      }
    }
  };
  await walk(dir);
  return (best as { p: string } | null)?.p ?? null;
}

/** An Ollama model from a GGUF file on this computer (blob upload, then create). */
export async function ollamaFromGguf(url: string, name: string, gguf: string, http: typeof fetch = fetch) {
  const hash = createHash("sha256");
  await new Promise<void>((ok, ko) => createReadStream(gguf).on("data", (c) => hash.update(c)).on("end", () => ok()).on("error", ko));
  const digest = `sha256:${hash.digest("hex")}`;
  const head = await http(new URL(`/api/blobs/${digest}`, url), { method: "HEAD" });
  if (!head.ok) {
    const up = await http(new URL(`/api/blobs/${digest}`, url), { method: "POST", body: createReadStream(gguf) as never, duplex: "half" } as RequestInit);
    if (!up.ok && up.status !== 201) throw new ToolError(`lab_ollama_failed: ${up.status}`);
  }
  const res = await http(new URL("/api/create", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name, files: { "model.gguf": digest }, stream: false }) });
  if (!res.ok) throw new ToolError(`lab_ollama_failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
}

/** An Ollama model from a folder of safetensors files (config, tokenizer, weights): on Apple silicon it runs on MLX. */
export async function ollamaFromFolder(url: string, name: string, dir: string, http: typeof fetch = fetch, quantize?: string) {
  const files: Record<string, string> = {};
  const walk = async (d: string, rel = "") => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(p, r);
      else if (/\.(safetensors|json|model|txt|jinja)$/.test(e.name)) files[r] = p;
    }
  };
  await walk(dir);
  const digests: Record<string, string> = {};
  for (const [rel, p] of Object.entries(files)) {
    const hash = createHash("sha256");
    await new Promise<void>((ok, ko) => createReadStream(p).on("data", (c) => hash.update(c)).on("end", () => ok()).on("error", ko));
    const digest = `sha256:${hash.digest("hex")}`;
    const head = await http(new URL(`/api/blobs/${digest}`, url), { method: "HEAD" });
    if (!head.ok) {
      const up = await http(new URL(`/api/blobs/${digest}`, url), { method: "POST", body: createReadStream(p) as never, duplex: "half" } as RequestInit);
      if (!up.ok && up.status !== 201) throw new ToolError(`lab_ollama_failed: ${up.status}`);
    }
    digests[rel] = digest;
  }
  const res = await http(new URL("/api/create", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: name, files: digests, stream: false, ...(quantize ? { quantize } : {}) }) });
  if (!res.ok) throw new ToolError(`lab_ollama_failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
}

/** What was learned (the adapter) put into the model it was learned from: full weights in a folder. */
export async function mergeAdapter(backend: Backend, adapter: string, out: string, dir: string, t: LabTask) {
  await ensureSoup(backend, t);
  await runLogged(venvBin("soup"), ["merge", ...(backend === "mlx" ? ["--backend", "mlx"] : []), "--adapter", adapter, "--output", out], dir, (l) => say(t, l), {}, () => !!t.stop);
}

/** Unsloth on this computer's card, when it can; false: the way BitPull used before, and why is in the lines. */
async function tryUnsloth(o: { gpus: GpuInfo[]; base: string; bytes: number; data: string; task: "sft" | "dpo"; epochs: number; dir: string }, t: LabTask): Promise<boolean> {
  const u = await import("./unslothtrain.js");
  const card = u.trainingCard(o.gpus);
  const load = card && o.task === "sft" && o.bytes ? u.loadFor(o.bytes, card.vramMb) : null;
  // A size that is not known, on NVIDIA: Soup's layer streaming trains on any card.
  if (!card || o.task !== "sft" || !o.bytes || (card.maker === "nvidia" && (!card.vramMb || !load))) return false;
  // Without an NVIDIA card the other way is the processor: days, for a model that is not small.
  const large = card.maker !== "nvidia" && o.bytes > 5e9;
  if (!load || (await u.unslothState(card)) === "failed") {
    if (large) throw new ToolError(`lab_card_failed: ${card.name}`);
    return false;
  }
  try {
    await u.trainWithUnsloth({ card, base: o.base, data: o.data, epochs: o.epochs, load: card.vramMb ? load : null, bytes: o.bytes, dir: o.dir, out: join(o.dir, "merged") }, t);
    return true;
  } catch (err) {
    if (t.stop) throw err;
    await rm(join(o.dir, "merged"), { recursive: true, force: true }).catch(() => undefined);
    say(t, `Unsloth could not do it on this computer: ${(err as Error).message.slice(0, 300)}`);
    if (large) throw new ToolError(`lab_card_failed: ${(err as Error).message.slice(0, 300)}`);
    say(t, "Going on in the other way (Soup)…");
    return false;
  }
}

/**
 * Trains a new version of a model on this computer: Unsloth on a card it knows, otherwise Soup, with the person's data (LoRA; SFT or DPO), merged, turned into
 * GGUF and into the Ollama model lab-<name>:v<n>. The new version is a draft until the owner says it is finished.
 */
export async function trainHere(o: { ollamaUrl: string; id: string; data: string; task?: "sft" | "dpo"; epochs?: number; base?: string; hasNvidia: boolean; vramMb?: number; unfilter?: boolean; /** The graphics cards, to train with Unsloth where it can. */ gpus?: GpuInfo[] }) {
  const list = await labModels();
  const m = list.find((x) => x.id === o.id);
  if (!m) throw new ToolError("lab_model_not_found");
  const base = o.base || m.trainBase;
  if (!base || !/^[\w.-]+\/[\w.-]+$/.test(base)) throw new ToolError("lab_needs_base");
  if (m.versions.some((v) => v.status === "running")) throw new ToolError("lab_busy");
  const n = Math.max(...m.versions.map((v) => v.n), 0) + 1;
  const dir = join(root(), m.id, `v${n}`);
  const data = await prepareData(o.data, dir);
  const backend = backendHere(o.hasNvidia);
  const v: LabVersion = { n, kind: "train", at: new Date().toISOString(), ollama: null, status: "running", finished: false, place: "mine", base, ...(o.unfilter ? { unfiltered: {} } : {}), data: { file: o.data, rows: data.rows, sha256: data.sha256 }, task: o.task ?? "sft", epochs: o.epochs ?? 3 };
  await updateModel(m.id, (x) => x.versions.push(v));
  const t = newTask(m.id, "train");
  void (async () => {
    try {
      const bytes = await baseWeights(base).then((w) => w.bytes).catch(() => 0);
      const withUnsloth = await tryUnsloth({ gpus: o.gpus ?? [], base, bytes, data: data.file, task: v.task!, epochs: v.epochs!, dir }, t);
      if (!withUnsloth) await trainWithSoup();
      t.progress = 85;
      await asOllama(bytes, withUnsloth);
    } catch (err) {
      const msg = (err as Error).message.slice(0, 400);
      await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { status: "failed", error: msg })).catch(() => undefined);
      Object.assign(t, { state: "failed", error: msg });
    }
    async function trainWithSoup() {
      await ensureSoup(backend, t);
      t.progress = 10;
      const cfg = join(dir, "soup.yaml");
      // Layer streaming when the card cannot hold the whole base (or its size is not known).
      const bytes = await baseWeights(base!).then((w) => w.bytes).catch(() => 0);
      const stream = backend === "cuda" && (!o.vramMb || (bytes / 2) * 0.7 + 4e9 > o.vramMb * 1e6);
      await writeFile(cfg, soupConfig({ base: base!, data: data.file, task: v.task!, epochs: v.epochs!, output: join(dir, "adapter"), backend, stream }));
      say(t, `Training ${m!.name} v${n} on this computer (${backend === "mlx" ? "Apple MLX" : backend === "cuda" ? "NVIDIA" : "processor"})…`);
      const token = await hfToken();
      await runLogged(venvBin("soup"), ["train", "--config", cfg], dir, (l) => {
        if (/loss|epoch|step|error|warn/i.test(l)) say(t, l);
        const pct = /(\d{1,3})%\|/.exec(l);
        if (pct) t.progress = 10 + Math.round(Number(pct[1]) * 0.7);
      }, token ? { HF_TOKEN: token } : {}, () => !!t.stop);
      say(t, "Merging and making the GGUF file…");
      await runLogged(venvBin("soup"), ["merge", ...(backend === "mlx" ? ["--backend", "mlx"] : []), "--adapter", join(dir, "adapter"), "--output", join(dir, "merged")], dir, (l) => say(t, l), {}, () => !!t.stop);
    }
    async function asOllama(bytes: number, withUnsloth: boolean) {
      if (!m) return;
      // On Apple silicon the merged model goes to Ollama as it is (safetensors) and runs on MLX; elsewhere, or if Ollama
      // does not take this architecture on MLX, as a GGUF file.
      // "Without refusals" chosen with the training: on the trained model, before it becomes an Ollama one.
      const found = o.unfilter ? await (await import("./unfilter.js")).hereticHere({ config: { ollamaUrl: o.ollamaUrl } }, ollamaName(m, n), dir, { model: join(dir, "merged"), bytes }, o.hasNvidia, t) : null;
      const folder = (quantize?: string) => ollamaFromFolder(o.ollamaUrl, ollamaName(m, n), join(dir, "merged"), fetch, quantize).then(() => true).catch((e: Error) => (say(t, e.message), false));
      // Trained with Unsloth: Ollama makes the smaller file itself; when it does not know the architecture, Soup's way.
      const asMlx = found ? true : withUnsloth ? await folder("q4_K_M") : backend === "mlx" ? await folder() : false;
      if (!asMlx) {
        if (withUnsloth) await ensureSoup("cpu", t);
        await runLogged(venvBin("soup"), ["export", "--model", join(dir, "merged"), "--format", "gguf", "--quant", "q4_k_m"], dir, (l) => say(t, l), {}, () => !!t.stop);
        const gguf = await newestGguf(dir);
        if (!gguf) throw new ToolError("lab_no_gguf");
        await ollamaFromGguf(o.ollamaUrl, ollamaName(m, n), gguf);
      }
      await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { status: "ready", ollama: ollamaName(x, n), ...(found ? { unfiltered: found } : {}) }));
      // The big intermediate copies go: the GGUF stays (in Ollama), with the data and the adapter.
      await rm(join(dir, "merged"), { recursive: true, force: true });
      Object.assign(t, { state: "done", progress: 100 });
      say(t, `Done: ${ollamaName(m, n)}. Try it, then press "Finished" to make it the model's current version.`);
    }
  })();
  return { version: v, task: t };
}

/** The owner says a version is finished: it becomes the model's current one (lab-<name>:latest), available everywhere. */
export async function finishVersion(o: { ollamaUrl: string; id: string; n: number }, http: typeof fetch = fetch) {
  const list = await labModels();
  const m = list.find((x) => x.id === o.id);
  const v = m?.versions.find((x) => x.n === o.n);
  if (!m || !v) throw new ToolError("lab_model_not_found");
  if (v.status !== "ready") throw new ToolError("lab_version_not_ready");
  if (v.ollama) await ollamaCopy(o.ollamaUrl, v.ollama, currentName(m), http);
  return updateModel(m.id, (x) => {
    // Kaggle's free hours are for personal use: what is made with them is never lent for credits.
    if (v.place === "kaggle" || v.unfiltered) x.lend = false;
    for (const y of x.versions) if (y.n === o.n) y.finished = true;
    x.current = o.n;
  });
}

/** Lending on or off for a model; when its licence does not clearly allow serving others, only after a confirmation. */
export async function setLend(id: string, on: boolean, accept = false) {
  const m = (await labModels()).find((x) => x.id === id);
  if (!m) throw new ToolError("lab_model_not_found");
  // The person is told the licence (or that there is none) and confirms; the terms ask lenders to respect it.
  if (on && !lendable(m.license) && !accept) throw new ToolError("lab_license_confirm");
  if (on && m.current === null) throw new ToolError("lab_nothing_finished");
  if (on && m.versions.some((v) => v.n === m.current && v.unfiltered)) throw new ToolError("lab_unfilter_no_lend");
  if (on && m.versions.some((v) => v.n === m.current && v.place === "kaggle")) throw new ToolError("lab_kaggle_no_lend");
  return updateModel(id, (x) => (x.lend = on));
}

/** Removes a version (its Ollama model), or the whole model when no version is left. The current one goes last. */
export async function removeVersion(o: { ollamaUrl: string; id: string; n: number }, http: typeof fetch = fetch) {
  const list = await labModels();
  const m = list.find((x) => x.id === o.id);
  const v = m?.versions.find((x) => x.n === o.n);
  if (!m || !v) throw new ToolError("lab_model_not_found");
  if (v.status === "running") throw new ToolError("lab_busy");
  if (m.current === o.n && m.versions.length > 1) throw new ToolError("lab_current_version");
  // The name Hugging Face's download had: the same files, which would stay on the disk (2026-12-22).
  if (v.kind === "download" && m.file) await ollamaDelete(o.ollamaUrl, `hf.co/${m.repo}:${quantOf(m.file) ?? "latest"}`, http);
  if (v.ollama) await ollamaDelete(o.ollamaUrl, v.ollama, http);
  await rm(join(root(), m.id, `v${o.n}`), { recursive: true, force: true });
  m.versions = m.versions.filter((x) => x.n !== o.n);
  if (!m.versions.length) {
    await ollamaDelete(o.ollamaUrl, currentName(m), http);
    await rm(join(root(), m.id), { recursive: true, force: true });
    await saveModels(list.filter((x) => x.id !== m.id));
    return null;
  }
  await saveModels(list);
  return m;
}

// ---- training on other computers: the group's, the community's (2026-12-12) -------------------------------------------

/** BitPull's training image (Dockerfile.trainer): Soup, PyTorch with CUDA, llama.cpp's converter and quantizer. */
export const TRAINER_IMAGE = `ghcr.io/samuealpk/bitpull-trainer:${SOUP_VERSION}-3`;
/** Data up to this size travel inside the encrypted job; larger data as an encrypted job file (the limit is then what
 * the computers online lend, and the person's plan or credits, like every job's files). */
export const INLINE_DATA_MAX = 1_000_000;

/** A base model's files that training needs, at one commit, with Hugging Face's fingerprints. */
export async function baseWeights(base: string, http: typeof fetch = fetch, o: { /** Every file of a model made of several parts (video models), not only the usual ones. */ whole?: boolean } = {}): Promise<JobWeights & { bytes: number; gated: boolean }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(base)) throw new ToolError("lab_needs_base");
  const headers = await auth();
  const info = await http(`${HF}/api/models/${base}`, { headers, signal: AbortSignal.timeout(20_000) });
  if (info.status === 401 || info.status === 403) throw new ToolError(headers.authorization ? "lab_hf_access_denied" : "lab_needs_hf_token");
  if (!info.ok) throw new ToolError("lab_repo_not_found");
  const meta = (await info.json()) as { sha?: string; gated?: boolean | string };
  if (meta.gated && !headers.authorization) throw new ToolError("lab_needs_hf_token");
  if (!meta.sha || !/^[0-9a-f]{40}$/.test(meta.sha)) throw new ToolError("lab_repo_not_found");
  const tree = (await (await http(`${HF}/api/models/${base}/tree/${meta.sha}?recursive=true`, { headers, signal: AbortSignal.timeout(30_000) })).json()) as { type?: string; path: string; size?: number; oid?: string; lfs?: { oid?: string; size?: number } }[];
  const hasSafetensors = tree.some((f) => f.path.endsWith(".safetensors"));
  const files = tree
    .filter((f) => f.type !== "directory" && (neededWeightFile(f.path, hasSafetensors) || (o.whole && /^[\w./-]+\.json$/.test(f.path) && !f.path.startsWith("assets/"))))
    .map((f): JobWeights["files"][number] => (f.lfs?.oid ? { path: f.path, bytes: f.lfs.size ?? f.size ?? 0, sha256: f.lfs.oid } : { path: f.path, bytes: f.size ?? 0, sha1: f.oid ?? "" }))
    .filter((f) => !!f.sha256 || /^[0-9a-f]{40}$/.test(f.sha1 ?? ""));
  if (!files.some((f) => /\.(safetensors|bin)$/.test(f.path))) throw new ToolError("lab_base_no_weights");
  return { repo: base, revision: meta.sha, files, bytes: files.reduce((s, f) => s + f.bytes, 0), gated: !!meta.gated };
}

/**
 * The card and memory a LoRA training of a model this size needs. With layer streaming (2026-12-12, owner: "small cards
 * of the community can train medium models") the base waits in the computer's memory (4-bit) and the card holds one
 * layer at a time: up to about 32B parameters any card from 4 GB will do, larger ones need a bigger card for the layer.
 */
export function gpuFor(bytes: number, stream = true): { gpu: string; memoryMb: number; stream: boolean } {
  const params = bytes / 2;
  const resident = (params * 0.7) / 1e9 + 4;
  // The base in host memory as NF4 (about 0.55 bytes a parameter), the adapters, the data and room for the system.
  const ram = Math.round(((params * 0.6) / 1e6) * (stream ? 1 : 0.4) + 12_288);
  if (stream && params > 3e9) {
    const gpu = params <= 34e9 ? "consumer" : params <= 80e9 ? "high" : "power";
    return { gpu, memoryMb: Math.min(262_144, ram), stream: true };
  }
  const gpu = resident <= 8 ? "consumer" : resident <= 16 ? "high" : resident <= 24 ? "power" : resident <= 46 ? "datacenter" : resident <= 78 ? "a100" : "h100";
  return { gpu, memoryMb: Math.min(262_144, Math.max(16_384, ram)), stream: false };
}

/**
 * Trains a new version on other computers: the group's (free between members), the community's (credits per GPU hour,
 * like any job) or a GPU BitPull rents (credits per GPU hour, rentedjob). The config and the data travel encrypted in
 * the job; the base model is downloaded from Hugging Face by the computer that trains, or, for a model that needs an
 * approval there, by this computer with the person's token and sent encrypted with the job. The GGUF comes back
 * encrypted and becomes the Ollama model lab-<name>:v<n> here.
 */
export async function trainElsewhere(ctx: AgentContext, o: { id: string; dataText: string; task?: "sft" | "dpo"; epochs?: number; base?: string; place: "group" | "community" | "rented"; teamId?: string; unfilter?: boolean }) {
  const list = await labModels();
  const m = list.find((x) => x.id === o.id);
  if (!m) throw new ToolError("lab_model_not_found");
  if (m.versions.some((v) => v.status === "running")) throw new ToolError("lab_busy");
  const base = o.base || m.trainBase;
  if (!base) throw new ToolError("lab_needs_base");
  // Refusals are never removed on other people's computers.
  if (o.unfilter && o.place !== "rented") throw new ToolError("lab_unfilter_not_there");
  const n = Math.max(...m.versions.map((v) => v.n), 0) + 1;
  const dir = join(root(), m.id, `v${n}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "data.jsonl"), o.dataText);
  const data = await prepareData(join(dir, "data.jsonl"), dir);
  const weights = await baseWeights(base);
  const need = gpuFor(weights.bytes);
  let teamId = o.teamId;
  if (o.place === "group" && !teamId) {
    teamId = (await ctx.client.teams()).teams.find((t) => !t.company || t.office)?.id;
    if (!teamId) throw new ToolError("lab_no_group");
  }
  const v: LabVersion = { n, kind: "train", at: new Date().toISOString(), ollama: null, status: "running", finished: false, place: o.place, base, ...(o.unfilter ? { unfiltered: {} } : {}), data: { file: "data.jsonl", rows: data.rows, sha256: data.sha256 }, task: o.task ?? "sft", epochs: o.epochs ?? 3 };
  await updateModel(m.id, (x) => x.versions.push(v));
  const t = newTask(m.id, "train");
  const { submitEncrypted, sendOwnFiles } = await import("./tools.js");
  const { newJobKey } = await import("@bitpull/core");
  void (async () => {
    try {
      const key = newJobKey();
      const files: Record<string, string> = {};
      // A model that needs an approval on Hugging Face: downloaded here with the person's token, sent in the job.
      if (weights.gated) {
        say(t, "Downloading the base model here (it needs your Hugging Face approval)…");
        const local = join(root(), "bases", `${weights.repo.replace("/", "--")}@${weights.revision.slice(0, 12)}`);
        for (const [i, f] of weights.files.entries()) {
          if (t.stop) throw new ToolError("lab_stopped");
          const file = join(local, f.path);
          if (!existsSync(file)) await downloadAuthed(`${HF}/${weights.repo}/resolve/${weights.revision}/${f.path.split("/").map(encodeURIComponent).join("/")}`, file, f.sha256 ?? null);
          files[`weights/${f.path}`] = file;
          t.progress = Math.round(((i + 1) / weights.files.length) * 10);
        }
      }
      if (o.dataText.length > INLINE_DATA_MAX) files["train.jsonl"] = data.file;
      const placement = o.place === "group" ? "team" : "auto";
      const refs = Object.keys(files).length ? await sendOwnFiles(ctx, key, files, "auto") : [];
      const cfg = soupConfig({ base: weights.gated ? "/work/weights" : "/weights", data: "/work/train.jsonl", task: v.task!, epochs: v.epochs!, output: "/work/tmp/adapter", backend: "cuda", stream: need.stream });
      const diskMb = Math.ceil(((weights.gated ? weights.bytes : 0) + weights.bytes * 1.5 + o.dataText.length * 2) / 1e6) + 4096;
      if (t.stop) throw new ToolError("lab_stopped");
      const job = await submitEncrypted(
        ctx,
        "container",
        { cpus: 4, memoryMb: need.memoryMb, gpu: need.gpu, timeoutSec: 12 * 3600, diskMb, ...(o.place === "rented" ? { rented: true, trainer: true } : {}), ...(refs.length ? { files: refs.map((r) => r.id) } : {}) },
        { image: TRAINER_IMAGE, command: ["sh", "/opt/bitpull/train.sh"], inputs: { "soup.yaml": Buffer.from(cfg).toString("base64"), ...(o.unfilter ? { unfilter: Buffer.from("1").toString("base64"), bytes: Buffer.from(String(weights.bytes)).toString("base64") } : {}), ...(files["train.jsonl"] ? {} : { "train.jsonl": (await readFile(data.file)).toString("base64") }) }, files: refs, ...(weights.gated ? {} : { weights: { repo: weights.repo, revision: weights.revision, files: weights.files } }) },
        placement,
        key,
        o.place === "group" ? teamId : undefined,
      );
      await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { log: [`job ${job.id}`] }));
      say(t, `Sent to ${o.place === "group" ? "your group's computers" : o.place === "rented" ? "a GPU BitPull rents" : "the community"}: a ${need.gpu} card${need.stream ? " with layer streaming" : ""}.`);
      await collectLab(ctx, m, n, dir, job.id, t, "Training on another computer…");
    } catch (err) {
      const msg = (err as Error).message.slice(0, 400);
      await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { status: "failed", error: msg })).catch(() => undefined);
      Object.assign(t, { state: "failed", error: msg });
    }
  })();
  return { version: v, task: t, gpu: need.gpu, stream: need.stream };
}

/** Waits for a model made on another computer and puts it into Ollama. Also after BitPull was closed (resumeLab). */
export async function collectLab(ctx: AgentContext, m: LabModel, n: number, dir: string, jobId: string, t: LabTask, words: string) {
  const { waitForJob, receiveJobFiles, jobTaken } = await import("./tools.js");
  // Stop pressed while it was being sent.
  if (t.stop) await ctx.client.cancelJob(jobId).catch(() => undefined);
  const done = await waitForJob(ctx, jobId, 14 * 3600_000, 10_000, (j) => {
    const last = j.status === "running" ? words : "Waiting for a computer…";
    if (t.lines[t.lines.length - 1] !== last) say(t, last);
    t.progress = j.status === "running" ? 45 : 10;
  });
  if (done.status !== "done") {
    // Nobody waits for it any more: it must not go on being paid.
    if (!["failed", "canceled"].includes(done.status)) await ctx.client.cancelJob(jobId).catch(() => undefined);
    throw new ToolError(t.stop || done.status === "canceled" ? "lab_stopped" : `lab_step_failed: ${String((done as { error?: string }).error ?? done.status)}`);
  }
  const saved = await receiveJobFiles(ctx, done, dir, { keep: true });
  const gguf = saved.find((p) => p.endsWith("model.gguf"));
  if (!gguf) throw new ToolError("lab_no_gguf");
  await ollamaAwake(ctx.config.ollamaUrl);
  await ollamaFromGguf(ctx.config.ollamaUrl, ollamaName(m, n), gguf);
  await rm(gguf, { force: true });
  await jobTaken(ctx, done);
  const v = (await labModels()).find((x) => x.id === m.id)?.versions.find((x) => x.n === n);
  const result = saved.find((p) => p.endsWith("result.txt"));
  const found = v?.unfiltered ? (await import("./unfilter.js")).measured(result ? await readFile(result, "utf8") : String((done.result as { stdout?: string } | null)?.stdout ?? "")) : null;
  await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === n)!, { status: "ready", ollama: ollamaName(x, n), log: [], ...(found ? { unfiltered: found } : {}) }));
  Object.assign(t, { state: "done", progress: 100 });
  say(t, `Done: ${ollamaName(m, n)}. Try it, then press "Finished".`);
}
/** Right after the computer starts Ollama may not answer yet: waited for, up to five minutes. */
async function ollamaAwake(url: string) {
  for (let i = 0; i < 60; i++) {
    if (await fetch(new URL("/api/version", url), { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 5000));
  }
}
const jobOf = (v: LabVersion) => /^job (\S+)$/.exec(v.log?.[0] ?? "")?.[1];

/** Stops the version being made, wherever it is: this computer, another one, Kaggle or a rented graphics card. */
export async function stopLab(ctx: AgentContext, id: string): Promise<{ stopped: boolean }> {
  const m = (await labModels()).find((x) => x.id === id);
  const v = m?.versions.find((x) => x.status === "running");
  if (!m || !v) return { stopped: false };
  const task = [...tasks.values()].find((t) => t.model === id && t.state === "running");
  if (task) task.stop = true;
  if (v.kaggle) await (await import("./kaggle.js")).stopKaggle(v.kaggle);
  const job = jobOf(v);
  if (job) await ctx.client.cancelJob(job);
  if (!task) await updateModel(id, (x) => Object.assign(x.versions.find((y) => y.n === v.n)!, { status: "failed", error: "lab_stopped" }));
  return { stopped: true };
}

/** After BitPull was closed: what is on another computer is followed again; what ran here ended with it, and is said so. */
export async function resumeLab(ctx: AgentContext) {
  await resumeKaggleTraining(ctx.config.ollamaUrl);
  for (const m of await labModels())
    for (const v of m.versions) {
      if (v.status !== "running" || v.kaggle || [...tasks.values()].some((t) => t.model === m.id && t.state === "running")) continue;
      const job = jobOf(v);
      const fail = (error: string) => updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === v.n)!, { status: "failed", error })).catch(() => undefined);
      if (!job) {
        await fail("lab_interrupted");
        continue;
      }
      const t = newTask(m.id, v.kind === "unfilter" ? "unfilter" : "train");
      void collectLab(ctx, m, v.n, join(root(), m.id, `v${v.n}`), job, t, v.kind === "unfilter" ? "Removing the refusals on the other computer…" : "Training on another computer…").catch(async (err: Error) => {
        await fail(err.message.slice(0, 400));
        Object.assign(t, { state: "failed", error: err.message.slice(0, 400) });
      });
    }
}

/** A base model larger than this (about 8 billion parameters) does not fit Kaggle's disk and memory while it is merged. */
export const KAGGLE_BASE_MAX = 17_500_000_000;

/** llama.cpp of the converter and quantizer (2026-12-16: b6000 did not know Qwen 3.5 and Gemma 4). */
export const LLAMA_CPP_TAG = "b12119";
/** The training of Dockerfile.trainer, on Kaggle: the same Soup, llama.cpp and steps, installed at the start of the run. */
export const KAGGLE_TRAIN = `import glob, os, shutil, subprocess, sys
env = dict(os.environ, CUDA_VISIBLE_DEVICES="0")
LLAMA = "${LLAMA_CPP_TAG}"
def step(*c, **k):
    print("BITPULL", " ".join(c)[:200], flush=True)
    subprocess.run(list(c), check=True, env=env, **k)
work = "/tmp/bitpull"
venv = work + "/venv"
py = venv + "/bin/python"
step(sys.executable, "-m", "pip", "install", "-q", "uv")
step(sys.executable, "-m", "uv", "venv", "--python", "3.12", venv)
step(sys.executable, "-m", "uv", "pip", "install", "--python", py, "soup-cli[train]==${SOUP_VERSION}", "gguf>=0.17", "sentencepiece", "protobuf", "cmake")
step("git", "clone", "-q", "--depth", "1", "--branch", LLAMA, "https://github.com/ggml-org/llama.cpp", work + "/llama.cpp")
step(venv + "/bin/cmake", "-S", work + "/llama.cpp", "-B", work + "/build", "-DLLAMA_CURL=OFF", "-DBUILD_SHARED_LIBS=OFF", "-DLLAMA_BUILD_UI=OFF", "-DLLAMA_BUILD_TESTS=OFF")
step(venv + "/bin/cmake", "--build", work + "/build", "--target", "llama-quantize", "-j", "4")
os.makedirs(work + "/data", exist_ok=True)
shutil.copy(os.environ["BITPULL_INPUT"] + "/train.jsonl", work + "/data/train.jsonl")
soup = venv + "/bin/soup"
step(soup, "train", "--config", os.environ["BITPULL_INPUT"] + "/soup.yaml", cwd=work)
step(soup, "merge", "--adapter", work + "/adapter", "--output", work + "/merged", cwd=work)
shutil.rmtree(os.path.expanduser("~/.cache/huggingface"), ignore_errors=True)
after = os.environ["BITPULL_INPUT"] + "/unfilter.py"
if os.path.exists(after):
    clean = work + "/hvenv"
    step(sys.executable, "-m", "uv", "venv", "--python", "3.12", clean)
    step(sys.executable, "-m", "uv", "pip", "install", "-q", "--python", clean + "/bin/python", "heretic-llm==2.1.0", "sentencepiece", "protobuf")
    env.pop("CUDA_VISIBLE_DEVICES")
    env.update(BP_MODEL=work + "/merged", BP_OUT=work + "/clean", BP_WORK=work + "/heretic", BP_TRIALS="100")
    step(clean + "/bin/python", after)
    shutil.rmtree(work + "/merged", ignore_errors=True)
    os.rename(work + "/clean", work + "/merged")
step(py, work + "/llama.cpp/convert_hf_to_gguf.py", work + "/merged", "--outfile", work + "/f16.gguf", "--outtype", "f16")
shutil.rmtree(work + "/merged", ignore_errors=True)
step(glob.glob(work + "/build/bin/llama-quantize")[0], work + "/f16.gguf", os.environ["BITPULL_OUTPUT"] + "/model.gguf", "Q4_K_M")
`;

/** Trains a new version on the free graphics cards of the person's own Kaggle account. */
export async function trainOnKaggle(o: { ollamaUrl: string; id: string; dataText: string; task?: "sft" | "dpo"; epochs?: number; base?: string; unfilter?: boolean }) {
  const m = (await labModels()).find((x) => x.id === o.id);
  if (!m) throw new ToolError("lab_model_not_found");
  if (m.versions.some((v) => v.status === "running")) throw new ToolError("lab_busy");
  const base = o.base || m.trainBase;
  if (!base) throw new ToolError("lab_needs_base");
  const weights = await baseWeights(base);
  // The person's Hugging Face token never goes into a script on somebody else's computer.
  if (weights.gated) throw new ToolError("lab_base_gated");
  if (weights.bytes > KAGGLE_BASE_MAX) throw new ToolError("lab_kaggle_base_too_large");
  const n = Math.max(...m.versions.map((v) => v.n), 0) + 1;
  const dir = join(root(), m.id, `v${n}`);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "data.jsonl"), o.dataText);
  const data = await prepareData(join(dir, "data.jsonl"), dir);
  const v: LabVersion = { n, kind: "train", at: new Date().toISOString(), ollama: null, status: "running", finished: false, place: "kaggle", base, ...(o.unfilter ? { unfiltered: {} } : {}), data: { file: "data.jsonl", rows: data.rows, sha256: data.sha256 }, task: o.task ?? "sft", epochs: o.epochs ?? 3 };
  const cfg = soupConfig({ base, data: "/tmp/bitpull/data/train.jsonl", task: v.task!, epochs: v.epochs!, output: "/tmp/bitpull/adapter", backend: "cuda" });
  const { startKaggle } = await import("./kaggle.js");
  const run = await startKaggle({ kind: "train", title: `${m.name} v${n}`, code: KAGGLE_TRAIN, internet: true, inputs: [{ name: "soup.yaml", data: Buffer.from(cfg) }, { name: "train.jsonl", path: data.file }, ...(o.unfilter ? [{ name: "unfilter.py", data: Buffer.from((await import("./unfilter.js")).UNFILTER_SCRIPT) }] : [])], env: o.unfilter ? { BP_BYTES: String(weights.bytes) } : undefined, folder: join(dir, "kaggle") });
  v.kaggle = run.id;
  await updateModel(m.id, (x) => x.versions.push(v));
  return { version: v, task: followTraining(o.ollamaUrl, m, v) };
}

const followed = new Set<string>();
export function followTraining(ollamaUrl: string, m: LabModel, v: LabVersion): LabTask {
  const t = newTask(m.id, v.kind === "unfilter" ? "unfilter" : "train");
  followed.add(v.kaggle!);
  void (async () => {
    const { followKaggle, kaggleRuns } = await import("./kaggle.js");
    const words: Record<string, string> = { preparing: "Sending the data to your Kaggle account…", queued: "Waiting for a graphics card at Kaggle…", running: v.kind === "unfilter" ? "Removing the refusals on Kaggle (one to a few hours)…" : "Training on Kaggle…", saving: "Bringing the model here…" };
    const look = setInterval(() => void kaggleRuns().then((l) => {
      const state = l.find((x) => x.id === v.kaggle)?.state ?? "";
      if (words[state] && t.lines[t.lines.length - 1] !== words[state]) say(t, words[state]!);
      t.progress = ({ preparing: 5, queued: 10, running: 40, saving: 85 } as Record<string, number>)[state] ?? t.progress;
    }), 2000);
    try {
      const run = await followKaggle(v.kaggle!);
      if (run.state !== "done") throw new ToolError(run.state === "stopped" ? "lab_stopped" : (run.error ?? "kaggle_run_failed"));
      const gguf = run.files.includes("model.gguf") ? join(run.folder, "model.gguf") : null;
      if (!gguf) throw new ToolError("lab_no_gguf");
      await ollamaAwake(ollamaUrl);
      await ollamaFromGguf(ollamaUrl, ollamaName(m, v.n), gguf);
      await rm(gguf, { force: true });
      const measured = v.unfiltered ? (await import("./unfilter.js")).measured(await readFile(join(run.folder, "kaggle-log.txt"), "utf8").catch(() => "")) : null;
      await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === v.n)!, { status: "ready", ollama: ollamaName(x, v.n), ...(measured ? { unfiltered: measured } : {}) }));
      Object.assign(t, { state: "done", progress: 100 });
      say(t, `Done: ${ollamaName(m, v.n)}. Try it, then press "Finished".`);
    } catch (err) {
      const msg = (err as Error).message.slice(0, 400);
      await updateModel(m.id, (x) => Object.assign(x.versions.find((y) => y.n === v.n)!, { status: "failed", error: msg })).catch(() => undefined);
      Object.assign(t, { state: "failed", error: msg });
    } finally {
      clearInterval(look);
    }
  })();
  return t;
}

/** After a restart: the trainings still at Kaggle are followed again, to their model. */
export async function resumeKaggleTraining(ollamaUrl: string) {
  for (const m of await labModels()) for (const v of m.versions) if (v.place === "kaggle" && v.status === "running" && v.kaggle && !followed.has(v.kaggle)) followTraining(ollamaUrl, m, v);
}

/** What a training run would need and cost, before it starts: the card, layer streaming, credits an hour. */
export async function trainQuote(ctx: AgentContext, o: { id: string; base?: string; place: Place }) {
  const m = (await labModels()).find((x) => x.id === o.id);
  if (!m) throw new ToolError("lab_model_not_found");
  const base = o.base || m.trainBase;
  if (!base) throw new ToolError("lab_needs_base");
  const w = await baseWeights(base);
  const need = gpuFor(w.bytes);
  const out = { gpu: need.gpu, stream: need.stream, baseBytes: w.bytes, gated: w.gated, license: m.license };
  if (o.place === "mine" || o.place === "group") return { ...out, creditsPerHour: 0 };
  if (o.place === "kaggle") {
    if (w.gated) throw new ToolError("lab_base_gated");
    if (w.bytes > KAGGLE_BASE_MAX) throw new ToolError("lab_kaggle_base_too_large");
    const s = await (await import("./kaggle.js")).kaggleStatus();
    if (!s.connected) throw new ToolError("kaggle_not_connected");
    return { ...out, gpu: "T4", stream: false, creditsPerHour: 0, kaggleHoursLeft: s.quota?.gpu?.left ?? null, kaggleUser: s.user };
  }
  if (o.place === "rented") {
    const q = await ctx.client.rentedTrainQuote(need.gpu);
    if (!q.available) throw new ToolError("lab_rented_unavailable");
    return { ...out, creditsPerHour: q.creditsPerHour ?? 0, rentedGpu: q.gpu };
  }
  const plans = (await ctx.client.plans()) as unknown as { rates?: { gpuHour?: Record<string, number>; cpuCoreHour?: number; ramGbHour?: number } };
  const r = plans.rates ?? {};
  return { ...out, creditsPerHour: Math.round(((r.gpuHour?.[need.gpu] ?? 0) + 4 * (r.cpuCoreHour ?? 0) + (need.memoryMb / 1024) * (r.ramGbHour ?? 0)) * 100) / 100 };
}

/** Where a training can run, how long and how much, for the "where" step: rough, and said as such. */
export interface TrainPlace { place: Place; ok: boolean; why?: string; card?: string; minutes?: [number, number]; credits?: [number, number]; recommended?: boolean }
/** Tokens a second for a model of one billion parameters with LoRA: BitPull's own rough guesses, not measured. */
const SPEED = { nvidia: 6000, amd: 4000, intel: 2500, mlx: 900, cpu: 60, t4: 2500, rented: 9000 } as const;
export function trainMinutes(o: { params: number; tokens: number; on: keyof typeof SPEED; setup: number }): [number, number] {
  const work = (o.tokens * Math.max(0.3, o.params / 1e9)) / SPEED[o.on] / 60;
  const nice = (n: number) => (n < 10 ? Math.max(1, Math.round(n)) : n < 60 ? Math.round(n / 5) * 5 : Math.round(n / 30) * 30);
  return [nice(o.setup + work * 0.6), Math.max(nice(o.setup + work * 0.6) + 1, nice(o.setup * 2 + work * 2.5))];
}
export async function trainPlaces(ctx: AgentContext, o: { id: string; chars: number; epochs: number; base?: string }, machine: { gpus: GpuInfo[]; memoryMb: number; hasNvidia: boolean }): Promise<{ params: number; places: TrainPlace[] }> {
  const m = (await labModels()).find((x) => x.id === o.id);
  if (!m) throw new ToolError("lab_model_not_found");
  const base = o.base || m.trainBase;
  if (!base) throw new ToolError("lab_needs_base");
  const w = await baseWeights(base);
  const params = w.bytes / 2;
  const tokens = (o.chars / 3.5) * Math.max(1, Math.min(20, o.epochs));
  const u = await import("./unslothtrain.js");
  const card = u.trainingCard(machine.gpus);
  const backend = backendHere(machine.hasNvidia);
  // Downloading the base (at 10 MB a second) and, the first time, the programs that train.
  const fetchMin = w.bytes / 10e6 / 60;
  const on = backend === "mlx" ? "mlx" : card && ((u.loadFor(w.bytes, card.vramMb) && (await u.unslothState(card)) !== "failed") || card.maker === "nvidia") ? card.maker : "cpu";
  const room = machine.memoryMb * 1024 * 1024;
  const fits = on === "mlx" ? w.bytes * 1.2 + 2e9 < room * 0.75 : on === "cpu" ? w.bytes * 2 + 4e9 < room && params < 2.5e9 : true;
  const places: TrainPlace[] = [{ place: "mine", ok: fits, card: on === "mlx" ? "Apple" : on === "cpu" ? "CPU" : card!.name, ...(fits ? { minutes: trainMinutes({ params, tokens, on, setup: fetchMin + 8 }) } : { why: on === "cpu" ? "cpu" : "memory" }) }];
  for (const place of ["group", "kaggle", "community", "rented"] as const) {
    try {
      if (place === "group" && !(await ctx.client.teams().then((r) => (r as { teams?: unknown[] }).teams?.length ?? 0, () => 0))) continue;
      const q = await trainQuote(ctx, { id: o.id, base, place });
      const minutes = trainMinutes({ params, tokens, on: place === "kaggle" ? "t4" : place === "rented" ? "rented" : "nvidia", setup: place === "kaggle" ? 12 : 8 });
      places.push({ place, ok: true, ...(place === "kaggle" ? { card: q.gpu } : "rentedGpu" in q && q.rentedGpu ? { card: q.rentedGpu } : {}), minutes, ...(q.creditsPerHour > 0 ? { credits: minutes.map((x) => Math.max(1, Math.ceil((x / 60) * q.creditsPerHour))) as [number, number] } : {}) });
    } catch (err) {
      places.push({ place, ok: false, why: (err as Error).message.split(":")[0]! });
    }
  }
  // This computer when it does it well; otherwise without credits, then with.
  const best = places.find((p) => p.place === "mine" && p.ok && on !== "cpu") ?? places.find((p) => p.ok && (p.place === "kaggle" || p.place === "group")) ?? places.find((p) => p.place === "mine" && p.ok) ?? places.find((p) => p.ok);
  if (best) best.recommended = true;
  return { params, places };
}
