import { GROUP_ENGINE_KEYS, type GroupEngine } from "./groups.js";

/**
 * Engines that follow their makers' releases (owner, 2026-12-25). Which architectures an engine reads is taken from
 * its own source at that exact version, so the app can say before a download whether a model will start.
 */

/** Where the versions that passed BitPull's weekly try (.github/workflows/engine-check.yml) are listed. */
export const TESTED_ENGINES_URL = "https://raw.githubusercontent.com/SamuealPK/bitpull-releases/main/engines.json";
export const llamaArchUrl = (build: string) => `https://raw.githubusercontent.com/ggml-org/llama.cpp/${build}/src/llama-arch.cpp`;

/** Systems llama.cpp still builds for. Intel Macs were dropped after b13171 (December 2026): they keep that build. */
export const ENGINE_KEYS_NOW = GROUP_ENGINE_KEYS.filter((k) => k !== "darwin-x64");

export const isBuild = (v: unknown): v is string => typeof v === "string" && /^b\d{3,6}$/.test(v);
export const buildNumber = (b: string) => Number(b.slice(1));
export const isOllamaVersion = (v: unknown): v is string => typeof v === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,4}$/.test(v);

export interface EngineInfo extends GroupEngine {
  /** Model architectures it reads (GGUF "general.architecture"); empty when not known. */
  archs: string[];
}
export interface OllamaInfo {
  version: string;
  /** SHA-256 of the packages BitPull installs, by file name. */
  files: Record<string, string>;
}
/** GET /public/engines */
export interface EnginesNow {
  /** The newest build, for every system but Intel Macs. */
  llama: EngineInfo | null;
  /** The newest build that also has the Intel Mac's file. */
  intel: EngineInfo | null;
  /** The build of apps before this system: groups with one of them use it. */
  base: EngineInfo;
  ollama: OllamaInfo | null;
}

/** The architecture names in llama.cpp's src/llama-arch.cpp. */
export function parseArchs(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(/\{\s*LLM_ARCH_[A-Z0-9_]+\s*,\s*"([^"]{1,60})"\s*\}/g)) if (m[1] !== "(unknown)") out.add(m[1]!);
  return [...out].sort();
}

/** true, false, or null when it cannot be told: what is not known never stops anyone. */
export function readsArch(archs: string[] | null | undefined, arch: string | null | undefined): boolean | null {
  // A list this short is a file that changed shape, not an engine that reads almost nothing.
  if (!arch || !archs || archs.length < 40) return null;
  return archs.includes(arch);
}

/** -1, 0, 1 for versions such as 0.40.19. */
export function compareVersions(a: string, b: string): number {
  const x = a.split(/[.-]/).map(Number), y = b.split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0) ? -1 : 1;
  return 0;
}

/**
 * The one build for all the computers of a group (systems as "darwin-arm64"; undefined for an app that does not say).
 * Every computer must run the same one: llama.cpp's protocol between computers changes with its versions.
 */
export function groupBuildFor(e: EnginesNow, systems: (string | undefined)[], refused: string[] = []): EngineInfo {
  if (systems.some((s) => !s)) return e.base;
  const has = (i: EngineInfo | null): i is EngineInfo => !!i && !refused.includes(i.build) && systems.every((s) => !!i.files[s!]);
  return has(e.llama) ? e.llama : has(e.intel) ? e.intel : e.base;
}
