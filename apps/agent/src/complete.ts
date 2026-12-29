/**
 * Tab completion in Projects: grey text proposed while the person types, accepted with Tab.
 *
 * It runs only on this computer, with a small code model in Ollama (fill in the middle: the code
 * before and after the cursor), so it costs nothing and nothing leaves the computer. Files with
 * credentials are never sent, as everywhere else in Projects.
 */
import { homedir } from "node:os";
import { INDEX_MODEL } from "./codeindex.js";
import { installOllama, managedOllama, managedOllamaExe, ollamaAsset } from "./ollama.js";
import { isSecretPath } from "./projects.js";
import { freeDiskBytes } from "./sandbox.js";
import { addTask, hasOllama, listTasks, officialOllama, pullModel, startApp, type Task } from "./setup.js";
import { ollamaModels } from "./worker.js";

/** Small, fast and made for filling in code (Apache 2.0); about 1 GB. */
export const COMPLETION_MODEL = "qwen2.5-coder:1.5b";

export interface CompletionSettings {
  enabled: boolean;
  model: string;
}

/** On by default (owner's decision, 2026-11-30): Ollama and the model come by themselves, see autoSetupCompletion. */
export function completionSettings(saved?: Partial<CompletionSettings>): CompletionSettings {
  const model = typeof saved?.model === "string" && /^[\w.:/-]{1,100}$/.test(saved.model) ? saved.model : COMPLETION_MODEL;
  return { enabled: saved?.enabled !== false, model };
}

/** Ollama names a model "name:tag"; "name" alone means "name:latest". */
function sameModel(a: string, b: string): boolean {
  const full = (m: string) => (m.includes(":") ? m : `${m}:latest`);
  return full(a) === full(b);
}

export async function completionStatus(ollamaUrl: string, s: CompletionSettings) {
  const running = await fetch(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(2000) })
    .then((r) => r.ok)
    .catch(() => false);
  const models = running ? await ollamaModels(ollamaUrl) : [];
  return { enabled: s.enabled, model: s.model, ollama: running, ready: models.some((m) => sameModel(m, s.model)), preparing: auto.preparing, problem: auto.problem };
}

export function installCompletionModel(ollamaUrl: string, s: CompletionSettings): Task {
  return pullModel(ollamaUrl, s.model);
}

export interface CompletionRequest {
  prefix: string;
  suffix: string;
  /** Path inside the project: credentials files get no completion. */
  path?: string;
  language?: string;
}

const PREFIX_MAX = 6000;
const SUFFIX_MAX = 2000;
const LINES_MAX = 12;

/** What the model wrote, trimmed to what fits at the cursor. */
export function tidyCompletion(text: string, suffix: string): string {
  let out = text.replace(/\r\n/g, "\n");
  // Some models close the file or repeat a marker: keep only the code.
  out = out.split(/<\|(?:fim_|file_sep|endoftext|im_end)[^|]*\|>/)[0]!;
  const lines = out.split("\n");
  if (lines.length > LINES_MAX) out = lines.slice(0, LINES_MAX).join("\n");
  out = out.replace(/\s+$/, (end) => (end.includes("\n") ? "" : end));
  // Nothing that only repeats what already follows the cursor.
  const next = suffix.replace(/^\s+/, "");
  if (!out.trim() || (next && next.startsWith(out.trim()))) return "";
  // If the end of the proposal is the start of what follows, drop that overlap: any length for
  // closing signs (the ");" already after the cursor), at least 3 characters otherwise.
  const head = next.split("\n")[0]!;
  for (let n = Math.min(out.length, head.length, 200); n >= 1; n--) {
    const seg = head.slice(0, n);
    if (out.endsWith(seg) && (n >= 3 || /^[)\]};,'"`>]+$/.test(seg))) {
      out = out.slice(0, out.length - n);
      break;
    }
  }
  return out;
}

export async function inlineComplete(ollamaUrl: string, s: CompletionSettings, req: CompletionRequest, signal?: AbortSignal): Promise<{ text: string; reason?: string }> {
  if (!s.enabled) return { text: "", reason: "off" };
  if (req.path && isSecretPath(req.path)) return { text: "", reason: "secret_file" };
  const prefix = String(req.prefix ?? "").slice(-PREFIX_MAX);
  const suffix = String(req.suffix ?? "").slice(0, SUFFIX_MAX);
  if (!prefix.trim()) return { text: "", reason: "empty" };
  const res = await fetch(new URL("/api/generate", ollamaUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: s.model,
      prompt: prefix,
      // An empty suffix makes Ollama skip the fill-in-the-middle template and answer as a chat: never empty.
      suffix: suffix || "\n",
      stream: false,
      keep_alive: "15m",
      options: { temperature: 0.2, top_p: 0.9, num_predict: 96, stop: ["\n\n\n"] },
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res) return { text: "", reason: "no_answer" };
  if (res.status === 404) return { text: "", reason: "no_model" };
  if (!res.ok) {
    // A chat model chosen by hand cannot fill in code ("does not support insert").
    const why = await res.text().catch(() => "");
    return { text: "", reason: /support insert/i.test(why) ? "not_for_code" : "no_answer" };
  }
  const data = (await res.json().catch(() => ({}))) as { response?: string };
  return { text: tidyCompletion(String(data.response ?? ""), suffix) };
}

// ---- put in place by itself, when the app is installed or updated ---------------------------------------

const MODEL_BYTES = 1_100_000_000;
const INDEX_MODEL_BYTES = 650_000_000;
/** Room left on the disk after the downloads, so that BitPull never fills it. */
const DISK_MARGIN = 3 * 1024 ** 3;
/** After a failure (no network, full disk) BitPull tries again at a later start, not before this. */
const RETRY_MS = 6 * 3600_000;

const auto = { preparing: false, problem: null as string | null };

export interface CompletionSaved {
  enabled?: boolean;
  model?: string;
  /** The app version that found everything ready: nothing more to do until the next update. */
  readyVersion?: string;
  /** The same for the project search alone, for who turned Tab completion off. */
  searchReadyVersion?: string;
  lastTry?: number;
  triedVersion?: string;
}

export interface AutoSetupDeps {
  running(): Promise<boolean>;
  installed(): Promise<boolean>;
  /** Starts an Ollama that is installed but off. */
  start(): Promise<void>;
  install(onProgress: (percent: number) => void): Promise<void>;
  models(): Promise<string[]>;
  pull(model: string): Promise<void>;
  freeBytes(): Promise<number | null>;
  installBytes: number;
  now(): number;
}

function realDeps(ollamaUrl: string): AutoSetupDeps {
  const running = () => fetch(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(2000) }).then((r) => r.ok, () => false);
  return {
    running,
    installed: hasOllama,
    start: async () => {
      if (officialOllama() || !managedOllamaExe()) startApp("ollama", ollamaUrl);
      else await managedOllama.start(ollamaUrl);
      for (let i = 0; i < 60 && !(await running()); i++) await new Promise((r) => setTimeout(r, 1000));
    },
    install: (onProgress) => installOllama(onProgress),
    models: () => ollamaModels(ollamaUrl),
    pull: async (model) => {
      const task = pullModel(ollamaUrl, model);
      while (task.state === "running") await new Promise((r) => setTimeout(r, 1000));
      if (task.state === "failed") throw new Error(task.detail || "the model could not be downloaded");
    },
    freeBytes: () => freeDiskBytes(homedir()),
    installBytes: ollamaAsset()?.bytes ?? 0,
    now: Date.now,
  };
}

async function pullMissing(model: string, bytes: number, deps: AutoSetupDeps, task: Task): Promise<void> {
  if ((await deps.models()).some((m) => sameModel(m, model))) return;
  const free = await deps.freeBytes();
  if (free !== null && free < bytes + DISK_MARGIN) throw new Error("disk_full");
  task.detail = `Downloading ${model}`;
  await deps.pull(model);
}

/** Tab completion is off: the project search still gets its model. */
async function searchModelOnly(cfg: { completion?: CompletionSaved }, save: () => Promise<void>, version: string, deps: AutoSetupDeps): Promise<"off" | "ready" | "later" | "failed"> {
  const saved = cfg.completion ?? {};
  if (!(await deps.running())) return "off";
  if (saved.searchReadyVersion === version) return "ready";
  if (saved.triedVersion === version && saved.lastTry && deps.now() - saved.lastTry < RETRY_MS) return "later";
  cfg.completion = { ...saved, lastTry: deps.now(), triedVersion: version };
  await save();
  const task = addTask({ id: "search-setup", label: "Preparing the project search", state: "running", progress: 0 });
  try {
    await pullMissing(INDEX_MODEL, INDEX_MODEL_BYTES, deps, task);
    // No memory of the try: turning Tab completion on again must not wait for hours.
    cfg.completion = { ...cfg.completion, searchReadyVersion: version, lastTry: undefined, triedVersion: undefined };
    await save();
    Object.assign(task, { state: "done", progress: 100, detail: "ready" });
    return "ready";
  } catch (err) {
    Object.assign(task, { state: "failed", detail: (err as Error).message.slice(0, 300) });
    return "failed";
  }
}

/**
 * Makes Tab completion ready without the person doing anything: Ollama (if missing) and the code model
 * (if missing), once per app version. Runs in the background when the agent starts. The small model of the
 * project search (the agent's find_code) comes with it, and also when the person turned completion off (2026-12-27):
 * then only when Ollama is already running, because nothing else is put on the computer for it.
 */
export async function autoSetupCompletion(
  cfg: { completion?: CompletionSaved; ollamaUrl: string },
  save: () => Promise<void>,
  version: string,
  deps: AutoSetupDeps = realDeps(cfg.ollamaUrl),
): Promise<"off" | "ready" | "later" | "failed"> {
  const saved = cfg.completion ?? {};
  const s = completionSettings(saved);
  if (!s.enabled) return await searchModelOnly(cfg, save, version, deps);
  if (saved.readyVersion === version && (await deps.running())) return "ready";
  if (saved.triedVersion === version && saved.lastTry && deps.now() - saved.lastTry < RETRY_MS) return "later";
  cfg.completion = { ...saved, lastTry: deps.now(), triedVersion: version };
  await save();
  auto.preparing = true;
  auto.problem = null;
  const task = addTask({ id: "completion-setup", label: "Preparing Tab completion", state: "running", progress: 0 });
  try {
    if (!(await deps.running())) {
      if (!(await deps.installed())) {
        const free = await deps.freeBytes();
        if (free !== null && free < deps.installBytes * 3 + MODEL_BYTES + INDEX_MODEL_BYTES + DISK_MARGIN) throw new Error("disk_full");
        task.detail = "Downloading Ollama";
        await deps.install((p) => (task.progress = Math.round(p / 2)));
      }
      task.detail = "Starting Ollama";
      await deps.start();
      if (!(await deps.running())) throw new Error("ollama_not_starting");
    }
    task.progress = 50;
    await pullMissing(s.model, MODEL_BYTES, deps, task);
    // Then the small one of the project's search. Without it Tab completion works all the same: tried again later.
    task.progress = 80;
    try {
      await pullMissing(INDEX_MODEL, INDEX_MODEL_BYTES, deps, task);
    } catch (err) {
      Object.assign(task, { state: "failed", detail: (err as Error).message.slice(0, 300) });
      return "failed";
    }
    cfg.completion = { ...cfg.completion, readyVersion: version };
    await save();
    Object.assign(task, { state: "done", progress: 100, detail: "ready" });
    return "ready";
  } catch (err) {
    auto.problem = (err as Error).message.slice(0, 300);
    Object.assign(task, { state: "failed", detail: auto.problem });
    return "failed";
  } finally {
    auto.preparing = false;
  }
}

// ---- the project search, told to the person and turned on with one button (owner, 2026-12-28) -------------------------

/** off: Ollama is there but not running; missing: no Ollama; no_model: running without the search's model. */
export type SearchState = { state: "ready" | "off" | "missing" | "no_model" | "downloading"; progress?: number };

/** Whether the agent's search can work by meaning on this computer, and if not, why. */
export async function searchState(ollamaUrl: string, deps: AutoSetupDeps = realDeps(ollamaUrl)): Promise<SearchState> {
  if (!(await deps.running())) return { state: (await deps.installed()) ? "off" : "missing" };
  if ((await deps.models()).some((m) => sameModel(m, INDEX_MODEL))) return { state: "ready" };
  const pull = listTasks().find((x) => x.id === `model-${INDEX_MODEL}` && x.state === "running");
  return pull || searchPull || auto.preparing ? { state: "downloading", progress: pull?.progress ?? 0 } : { state: "no_model" };
}

let searchPull: Promise<void> | null = null;
let searchProblem: string | null = null;
/** Why the last download asked with the button did not work, told once. */
export const takeSearchProblem = () => {
  const p = searchProblem;
  searchProblem = null;
  return p;
};

/**
 * The button of the notice: starts the Ollama that is installed, then downloads the search's model if it is not there
 * (that goes on in the background). `ready` is called when the search works by meaning. Never installs Ollama.
 */
export async function turnSearchOn(ollamaUrl: string, ready: () => void, deps: AutoSetupDeps = realDeps(ollamaUrl)): Promise<SearchState> {
  let now = await searchState(ollamaUrl, deps);
  if (now.state === "off") {
    await deps.start();
    now = await searchState(ollamaUrl, deps);
  }
  if (now.state === "ready") ready();
  if (now.state !== "no_model") return now;
  searchProblem = null;
  const task = addTask({ id: "search-setup", label: "Preparing the project search", state: "running", progress: 0 });
  searchPull ??= pullMissing(INDEX_MODEL, INDEX_MODEL_BYTES, deps, task)
    .then(
      () => {
        Object.assign(task, { state: "done", progress: 100, detail: "ready" });
        ready();
      },
      (err: Error) => {
        searchProblem = err.message.slice(0, 300);
        Object.assign(task, { state: "failed", detail: searchProblem });
      },
    )
    .finally(() => (searchPull = null));
  return { state: "downloading", progress: 0 };
}

// ---- next edit: the change that follows from the person's recent edits, anywhere near the cursor ----------
// As Cursor's Tab "next edit": after a rename or a change, the same small model proposes the matching change a
// few lines away (another use of the name, the call to update, the closing part). Tab jumps there, Tab again applies.

export interface NextEditRequest {
  path?: string;
  language?: string;
  /** The lines around the cursor (at most 60), and where they start in the file (1-based). */
  window: string;
  firstLine: number;
  /** The cursor, as a line of the file (1-based). */
  cursorLine: number;
  /** The person's last edits in this file, oldest first: the line and its text before and after. */
  edits: { line: number; before: string; after: string }[];
}

export interface NextEdit {
  /** Lines of the file to replace (1-based, inclusive start, exclusive end: start === end inserts). */
  start: number;
  end: number;
  text: string;
}

const NEXT_EDIT_SYSTEM =
  "You predict a programmer's next edit. You get their recent edits and a window of the current file. Rewrite the window with the one edit that naturally follows from the recent ones (the same rename elsewhere, the call or type to update, the matching part to add). Change nothing else. If no edit follows, return the window unchanged. Reply with only the rewritten window inside one ``` code block.";

/** The one block of lines that differs between the window and the model's rewrite, or null. */
export function windowChange(before: string, after: string, firstLine: number, maxLines = 12): NextEdit | null {
  // Empty lines at the end are not an edit (models often drop or add them).
  const a = before.replace(/\n+$/, "").split("\n");
  const b = after.replace(/\n+$/, "").split("\n");
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const removed = a.length - p - q;
  const added = b.slice(p, b.length - q);
  if (!removed && !added.length) return null;
  // A rewrite of most of the window is a guess, not an edit.
  if (removed > maxLines || added.length > maxLines || (removed > 3 && removed > a.length / 2)) return null;
  return { start: firstLine + p, end: firstLine + p + removed, text: added.join("\n") };
}

export async function nextEdit(ollamaUrl: string, s: CompletionSettings, req: NextEditRequest, signal?: AbortSignal): Promise<{ edit: NextEdit | null; reason?: string }> {
  if (!s.enabled) return { edit: null, reason: "off" };
  if (req.path && isSecretPath(req.path)) return { edit: null, reason: "secret_file" };
  const edits = (req.edits ?? []).slice(-6).filter((e) => e.before !== e.after);
  if (!edits.length || !req.window.trim()) return { edit: null, reason: "empty" };
  const lines = req.window.split("\n").slice(0, 60);
  const window = lines.join("\n");
  const recent = edits.map((e) => `line ${e.line}:\n- ${e.before.slice(0, 300)}\n+ ${e.after.slice(0, 300)}`).join("\n");
  const content = `File: ${req.path ?? "(untitled)"}${req.language ? ` (${req.language})` : ""}\nRecent edits, oldest first:\n${recent}\n\nWindow (lines ${req.firstLine}-${req.firstLine + lines.length - 1}, cursor on line ${req.cursorLine}):\n\`\`\`\n${window}\n\`\`\``;
  const res = await fetch(new URL("/api/chat", ollamaUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: s.model,
      stream: false,
      keep_alive: "15m",
      messages: [
        { role: "system", content: NEXT_EDIT_SYSTEM },
        { role: "user", content },
      ],
      options: { temperature: 0, num_predict: Math.min(1200, window.length / 2 + 200) },
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!res) return { edit: null, reason: "no_answer" };
  if (res.status === 404) return { edit: null, reason: "no_model" };
  if (!res.ok) return { edit: null, reason: "no_answer" };
  const data = (await res.json().catch(() => ({}))) as { message?: { content?: string } };
  const reply = String(data.message?.content ?? "");
  const fenced = /```[^\n]*\n([\s\S]*?)\n?```/.exec(reply);
  if (!fenced) return { edit: null, reason: "no_answer" };
  return { edit: windowChange(window, fenced[1]!.replace(/\r\n/g, "\n"), req.firstLine) };
}
