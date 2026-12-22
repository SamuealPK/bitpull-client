import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { catalogModel, GROUP_MODELS, GROUP_PREFIX, MIN_LEND_SPEED, STRETCH_PREFIX, stretchModel } from "@bitpull/core";
import { bitpullHome } from "./config.js";
import { groupFileOf, inChosenFolder, modelDir } from "./group.js";
import { lemonade } from "./lemonade.js";
import { labModels, labRoot, saveModels } from "./modellab.js";
import { forgetSpeed, modelSpeeds, speedTest, usualSpeed } from "./modelspeed.js";
import { freeDiskBytes } from "./sandbox.js";
import { ToolError, type AgentContext } from "./tools.js";

/**
 * Every AI model on this computer, whatever put it there, and its complete removal (owner's request, 2026-12-22):
 * the files, their other names, unfinished downloads and settings; then a check that nothing is left, with the space
 * that came back. Only what BitPull or Ollama keeps: a file of the person is never touched.
 */
export interface StoredModel {
  /** What to pass to removeModel. */
  key: string;
  name: string;
  /** Every other name of the same files. */
  names: string[];
  bytes: number;
  engine: "ollama" | "llamacpp" | "lemonade" | "clm" | "lab";
  /** whole: a model on this computer; network: the files of a model that several computers run together, or of BitPull
   * Stretch; part: what this computer holds for a group led by another one; leftover: a download or a training that no
   * model uses any more. */
  kind: "whole" | "network" | "part" | "leftover";
  folder: string;
  usedAt: string | null;
  lent: boolean;
  /** In use now by BitPull Stretch or by a running group. */
  running: boolean;
  speed: number | null;
  slow: boolean;
}

export interface Removal {
  ok: boolean;
  freedBytes: number;
  removed: string[];
  /** What is still there, and why. */
  left: { path: string; why: string }[];
}

async function sizeOf(path: string): Promise<number> {
  const s = await stat(path).catch(() => null);
  if (!s) return 0;
  if (!s.isDirectory()) return s.size;
  let n = 0;
  for (const f of await readdir(path).catch(() => [] as string[])) n += await sizeOf(join(path, f));
  return n;
}
const touched = async (path: string) => (await stat(path).catch(() => null))?.mtime.toISOString() ?? null;

interface OllamaTag { name: string; size: number; digest: string; modified_at?: string }
async function ollamaTags(url: string, http: typeof fetch): Promise<OllamaTag[] | null> {
  return http(new URL("/api/tags", url), { signal: AbortSignal.timeout(4000) }).then(async (r) => (r.ok ? ((await r.json()) as { models?: OllamaTag[] }).models ?? [] : null), () => null);
}

const roots = (ctx: AgentContext) => [...(ctx.config.modelFolders ?? []).filter((f) => existsSync(f)).map(inChosenFolder), modelDir()];
const partsDir = () => join(bitpullHome(), "group-cache");
const clmDir = () => join(bitpullHome(), "runtimes", "clm");
/** Models of running groups and of BitPull Stretch: their files cannot go now. */
const inUse = (ctx: AgentContext) => {
  const groups = Object.values(ctx.groups?.reports() ?? {}).some((s) => s.state !== "error");
  return { groups, models: new Set(ctx.groups?.runningModels() ?? []), stretch: ctx.stretch?.state().state === "off" ? null : (ctx.stretch?.state().model ?? null) };
};

export async function storedModels(ctx: AgentContext, http: typeof fetch = fetch) {
  const speeds = await modelSpeeds();
  const capacity = await ctx.capacity?.().catch(() => null);
  const lentNow = new Set(capacity?.models ?? []);
  const use = inUse(ctx);
  const out: StoredModel[] = [];
  const entry = (m: Omit<StoredModel, "lent" | "running" | "speed" | "slow" | "usedAt"> & { usedAt?: string | null; running?: boolean }, ids = [m.name, ...m.names]) => {
    const s = ids.map((i) => speeds[i]).find(Boolean);
    out.push({ ...m, usedAt: s?.usedAt ?? m.usedAt ?? null, lent: ids.some((i) => lentNow.has(i)), running: m.running ?? false, speed: usualSpeed(s), slow: s?.slow ?? false });
  };

  // Ollama: names that point to the same files are one model.
  const tags = await ollamaTags(ctx.config.ollamaUrl, http);
  const lab = await labModels();
  const byDigest = new Map<string, OllamaTag[]>();
  for (const t of tags ?? []) byDigest.set(t.digest, [...(byDigest.get(t.digest) ?? []), t]);
  for (const [digest, list] of byDigest) {
    const names = list.map((t) => t.name).sort((a, b) => Number(a.startsWith("hf.co/")) - Number(b.startsWith("hf.co/")) || a.length - b.length);
    const mine = lab.find((m) => m.versions.some((v) => v.ollama && names.includes(v.ollama)));
    entry({ key: `ollama:${digest}`, name: mine ? names.find((n) => mine.versions.some((v) => v.ollama === n))! : names[0]!, names: names.filter((n) => !mine || !mine.versions.some((v) => v.ollama === n)).filter((n) => mine || n !== names[0]), bytes: list[0]!.size, engine: "ollama", kind: "whole", folder: "Ollama", usedAt: list[0]!.modified_at ?? null }, names);
  }

  // Files of group models and of BitPull Stretch, in BitPull's folder and in the ones the person chose.
  for (const root of roots(ctx)) {
    for (const f of await readdir(root).catch(() => [] as string[])) {
      const path = join(root, f);
      const sha = f.replace(/\.gguf(\.part)?$/, "").replace(/\.part$/, "");
      const model = GROUP_MODELS.find((m) => m.files[0]!.sha256 === sha);
      const custom = !model && [...use.models].some((m) => m.startsWith(`${GROUP_PREFIX}custom:`));
      const bytes = await sizeOf(path);
      const partial = f.endsWith(".part") || (!!model && bytes < model.bytes);
      const stretch = model ? STRETCH_PREFIX + model.id.slice(GROUP_PREFIX.length) : null;
      entry({
        key: `file:${path}`, name: model?.name ?? f, names: [], bytes, engine: "llamacpp", kind: partial ? "leftover" : "network", folder: root, usedAt: await touched(path),
        running: (!!model && (use.models.has(model.id) || use.stretch === stretch)) || custom,
      }, model ? [model.id, stretch!] : []);
    }
  }
  const parts = await sizeOf(partsDir());
  if (parts) entry({ key: "parts", name: "", names: [], bytes: parts, engine: "llamacpp", kind: "part", folder: partsDir(), usedAt: await touched(partsDir()), running: use.groups });

  for (const id of await lemonade.models().catch(() => [] as string[])) {
    const m = catalogModel(id);
    entry({ key: `lemonade:${id}`, name: id, names: [], bytes: (m?.sizeGb ?? 0) * 1e9, engine: "lemonade", kind: "whole", folder: "Lemonade" });
  }
  if (existsSync(clmDir())) entry({ key: "clm", name: "clm-8b", names: [], bytes: await sizeOf(clmDir()), engine: "clm", kind: "whole", folder: clmDir(), usedAt: await touched(clmDir()) });

  // Work of trainings whose model is gone.
  for (const d of await readdir(labRoot(), { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory() || d.name === "uploads" || lab.some((m) => m.id === d.name)) continue;
    const path = join(labRoot(), d.name);
    const bytes = await sizeOf(path);
    if (bytes) entry({ key: `file:${path}`, name: d.name, names: [], bytes, engine: "lab", kind: "leftover", folder: labRoot(), usedAt: await touched(path) });
  }
  return { models: out.sort((a, b) => b.bytes - a.bytes), totalBytes: out.reduce((n, m) => n + m.bytes, 0), freeBytes: await freeDiskBytes(), ollama: tags !== null, minSpeed: MIN_LEND_SPEED, testing: speedTest(), costBelow: COST_BELOW };
}

/** Below this speed a computer with a graphics card may use more electricity than the credits earned are worth
 * (Italian household prices, a large model); a Mac or a laptop uses far less, so it is not said there. */
const COST_BELOW = process.platform === "darwin" ? 0 : 15;

const why = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY" ? "in_use" : code === "EACCES" ? "no_permission" : String((err as Error)?.message ?? err).slice(0, 200);
};

/** Deletes one model completely, then looks whether anything of it is left. */
export async function removeModel(ctx: AgentContext, key: string, http: typeof fetch = fetch): Promise<Removal> {
  const m = (await storedModels(ctx, http)).models.find((x) => x.key === key);
  if (!m) throw new ToolError("models_not_found");
  const use = inUse(ctx);
  const before = await freeDiskBytes();
  const removed: string[] = [];
  const left: Removal["left"] = [];
  const names = [m.name, ...m.names];

  if (key.startsWith("ollama:")) {
    const lab = await labModels();
    if (lab.some((x) => x.versions.some((v) => v.status === "running" && v.ollama && names.includes(v.ollama)))) throw new ToolError("lab_busy");
    const url = ctx.config.ollamaUrl;
    const send = (path: string, method: string, body: unknown) => http(new URL(path, url), { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    // Out of the memory first: on Windows a file in use cannot be deleted.
    await send("/api/generate", "POST", { model: m.name, keep_alive: 0 }).catch(() => undefined);
    const errors = new Map<string, string>();
    for (const n of names) {
      const r = await send("/api/delete", "DELETE", { model: n }).catch((err: Error) => err);
      if (r instanceof Error) errors.set(n, r.message);
      else if (!r.ok && r.status !== 404) errors.set(n, `HTTP ${r.status}`);
    }
    const still = await ollamaTags(url, http);
    for (const n of names) {
      if (still === null || still.some((t) => t.name === n)) left.push({ path: n, why: still === null ? "ollama_off" : (errors.get(n) ?? "in_use") });
      else removed.push(n);
    }
    if (!left.length) {
      // The Models tab: its versions with these files, and the model itself when none is left.
      for (const x of lab) {
        for (const v of x.versions.filter((y) => y.ollama && names.includes(y.ollama))) await rm(join(labRoot(), x.id, `v${v.n}`), { recursive: true, force: true }).catch(() => undefined);
        x.versions = x.versions.filter((v) => !v.ollama || !names.includes(v.ollama));
        if (x.current !== null && !x.versions.some((v) => v.n === x.current)) Object.assign(x, { current: null, lend: false });
        if (!x.versions.length) await rm(join(labRoot(), x.id), { recursive: true, force: true }).catch(() => undefined);
      }
      await saveModels(lab.filter((x) => x.versions.length));
    }
  } else if (key.startsWith("lemonade:")) {
    const r = await lemonade.post("/v1/delete", { model: m.name, model_name: m.name }).catch((err: Error) => err);
    if ((await lemonade.models()).includes(m.name)) left.push({ path: m.name, why: r instanceof Error ? r.message : r.ok ? "in_use" : `HTTP ${r.status}` });
    else removed.push(m.name);
  } else {
    const path = key === "parts" ? partsDir() : key === "clm" ? clmDir() : key.slice(5);
    const model = GROUP_MODELS.find((x) => basename(path).startsWith(x.files[0]!.sha256));
    if (key === "parts" ? use.groups : m.running && !(model && use.stretch && stretchModel(use.stretch)?.id === model.id && !use.models.has(model.id))) throw new ToolError("models_in_group");
    if (model && use.stretch && stretchModel(use.stretch)?.id === model.id) {
      ctx.stretch!.stop();
      await new Promise((r) => setTimeout(r, 500));
    }
    // A model of the catalogue: its download left half way too, in every folder BitPull uses.
    const paths = new Set([path, ...(model ? groupFileOf(model, ctx.config.modelFolders) : [])]);
    for (const p of paths) {
      if (!existsSync(p)) continue;
      const error = await rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }).then(() => null, why);
      if (existsSync(p)) left.push({ path: p, why: error ?? "in_use" });
      else removed.push(p);
    }
    if (model && !left.length) for (const id of [model.id, STRETCH_PREFIX + model.id.slice(GROUP_PREFIX.length)]) await forgetSpeed(id);
  }
  if (!left.length) {
    for (const n of names) await forgetSpeed(n);
    const chosen = ctx.config.lending.models;
    if (chosen.some((n) => names.includes(n))) {
      ctx.config.lending.models = chosen.filter((n) => !names.includes(n));
      // An empty list means "all": the person had chosen some, so lending models stops until they choose again.
      if (!ctx.config.lending.models.length) ctx.config.lending.serveModels = false;
      await ctx.save();
    }
  }
  const after = await freeDiskBytes();
  // Files shared with another model stay: what came back is what the disk says, not the model's size.
  return { ok: !left.length, freedBytes: before !== null && after !== null ? Math.max(0, after - before) : left.length ? 0 : m.bytes, removed: removed.map((p) => (p.startsWith(dirname(bitpullHome())) ? basename(p) : p)), left };
}
