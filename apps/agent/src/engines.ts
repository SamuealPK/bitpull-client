import { mkdir, readFile, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { join } from "node:path";
import {
  compareVersions, ENGINE_FILES, GROUP_ENGINE_BUILD, isBuild, isOllamaVersion, llamaArchUrl, parseArchs, readsArch,
  type EngineInfo, type EnginesNow, type GroupEngine,
} from "@bitpull/core";
import { bitpullHome } from "./config.js";

/**
 * Which models the engines of this computer can start, said before a download of several GB (owner, 2026-12-25).
 *
 * A GGUF file names its architecture; llama.cpp lists the ones it reads in its source, and Ollama says which llama.cpp
 * it is made with. So the answer comes from the exact version that is here, not from a list kept by hand. What cannot
 * be told is "unknown", and never stops anyone.
 */

let cached: { at: number; url: string; value: EnginesNow } | null = null;
/** The versions that passed BitPull's try (coordinator engineupdate.ts), or null when the server cannot be asked. */
export async function enginesNow(coordinatorUrl: string | undefined, http: typeof fetch = fetch): Promise<EnginesNow | null> {
  if (!coordinatorUrl) return null;
  if (cached && cached.url === coordinatorUrl && Date.now() - cached.at < 10 * 60_000) return cached.value;
  const res = await http(new URL("/public/engines", coordinatorUrl), { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const e = res?.ok ? ((await res.json().catch(() => null)) as EnginesNow | null) : null;
  if (!e || typeof e !== "object" || !e.base?.build) return null;
  cached = { at: Date.now(), url: coordinatorUrl, value: e };
  return e;
}
export const forgetEngines = () => void (cached = null);

const system = () => `${platform()}-${arch()}`;
/** The newest build for this computer alone (BitPull Stretch). */
export function newestBuild(e: EnginesNow | null, sys = system()): GroupEngine {
  const has = (i: EngineInfo | null | undefined): i is EngineInfo => !!i?.files?.[sys];
  return has(e?.llama) ? e!.llama! : has(e?.intel) ? e!.intel! : { build: GROUP_ENGINE_BUILD, files: ENGINE_FILES };
}

/** Kept on disk: what a version reads never changes. */
async function onDisk<T>(name: string, make: () => Promise<T | null>): Promise<T | null> {
  const dir = join(bitpullHome(), "cache", "engines");
  const saved = await readFile(join(dir, `${name}.json`), "utf8").then((s) => JSON.parse(s) as T, () => null);
  if (saved) return saved;
  const value = await make().catch(() => null);
  if (value) await mkdir(dir, { recursive: true }).then(() => writeFile(join(dir, `${name}.json`), JSON.stringify(value))).catch(() => undefined);
  return value;
}
const text = async (url: string, http: typeof fetch) => {
  const res = await http(url, { signal: AbortSignal.timeout(20_000) });
  return res.ok ? res.text() : null;
};

/** The architectures an Ollama version reads, from the llama.cpp it is made with; null before 0.30 or when unknown. */
export async function ollamaArchs(version: string, http: typeof fetch = fetch): Promise<string[] | null> {
  if (!isOllamaVersion(version)) return null;
  return onDisk(`ollama-${version}`, async () => {
    const build = (await text(`https://raw.githubusercontent.com/ollama/ollama/v${version}/LLAMA_CPP_VERSION`, http))?.trim();
    if (!isBuild(build)) return null;
    const archs = parseArchs((await text(llamaArchUrl(build), http)) ?? "");
    return archs.length >= 40 ? archs : null;
  });
}

/** The version of the Ollama that answers, or null. */
export async function ollamaVersion(ollamaUrl: string, http: typeof fetch = fetch): Promise<string | null> {
  const res = await http(new URL("/api/version", ollamaUrl), { signal: AbortSignal.timeout(2500) }).catch(() => null);
  const v = res?.ok ? ((await res.json().catch(() => null)) as { version?: unknown } | null)?.version : null;
  return isOllamaVersion(v) ? v : null;
}

export interface ModelFit {
  arch: string | null;
  /** On this computer: it starts; it starts after updating Ollama; no version reads it yet; it cannot be told. */
  me: "ok" | "update" | "unsupported" | "unknown";
  /** For a group of computers (llama.cpp). The server checks it again when the group starts. */
  group: "ok" | "unsupported" | "unknown";
  have: string | null;
  newest: string | null;
}

export async function modelFit(a: string | null, o: { ollamaUrl: string; coordinatorUrl?: string }, http: typeof fetch = fetch): Promise<ModelFit> {
  const [have, now] = await Promise.all([ollamaVersion(o.ollamaUrl, http), enginesNow(o.coordinatorUrl, http)]);
  const newest = now?.ollama?.version ?? null;
  const fit: ModelFit = { arch: a, me: "unknown", group: "unknown", have, newest };
  if (!a) return fit;
  const here = have ? readsArch(await ollamaArchs(have, http), a) : null;
  const later = newest && (!have || compareVersions(newest, have) > 0) ? readsArch(await ollamaArchs(newest, http), a) : null;
  if (here === true || (!have && later === true)) fit.me = "ok";
  else if (here === false) fit.me = later === true ? "update" : "unsupported";
  const g = readsArch((now?.llama ?? now?.base)?.archs, a);
  if (g !== null) fit.group = g ? "ok" : "unsupported";
  return fit;
}

// ---- "Tell me when it works" ----------------------------------------------------------------------------------------

export interface Watched {
  repo: string;
  arch: string;
  since: string;
  /** Set when an engine began to read it: the person has been told. */
  ready?: "ok" | "update";
}
const watchFile = () => join(bitpullHome(), "lab", "watch.json");
export const watched = async (): Promise<Watched[]> => {
  const list = await readFile(watchFile(), "utf8").then((s) => JSON.parse(s) as unknown, () => []);
  return Array.isArray(list) ? (list as Watched[]).filter((w) => typeof w?.repo === "string" && typeof w.arch === "string") : [];
};
async function saveWatched(list: Watched[]) {
  await mkdir(join(bitpullHome(), "lab"), { recursive: true });
  await writeFile(watchFile(), JSON.stringify(list, null, 2));
}
export async function watchModel(repo: string, a: string | null, on: boolean): Promise<Watched[]> {
  const rest = (await watched()).filter((w) => w.repo !== repo);
  if (on && a) rest.push({ repo, arch: a, since: new Date().toISOString() });
  await saveWatched(rest.slice(-50));
  return rest.slice(-50);
}
/** Looks again at what the person waits for; returns what works now and was not said yet. */
export async function checkWatched(o: { ollamaUrl: string; coordinatorUrl?: string }, http: typeof fetch = fetch): Promise<Watched[]> {
  const list = await watched();
  const news: Watched[] = [];
  for (const w of list.filter((x) => !x.ready)) {
    const fit = await modelFit(w.arch, o, http);
    if (fit.me === "ok" || fit.me === "update") news.push(Object.assign(w, { ready: fit.me }));
  }
  if (news.length) {
    // The person may have changed the list meanwhile: only the marks are written.
    const latest = await watched();
    await saveWatched(latest.map((w) => news.find((n) => n.repo === w.repo) ?? w));
  }
  return news;
}
