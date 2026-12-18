/**
 * Group models: one model run by several computers of the same person. Files are pinned by SHA-256,
 * so the app refuses anything different from what was reviewed here.
 */

import { GROUP_CATALOG } from "./group-catalog.js";

export const GROUP_PREFIX = "group:";
/** The models on a company's own computers, wherever a model is chosen: "company:qwen3:32b" (BitPull Business, 2026-12-17). */
export const COMPANY_PREFIX = "company:";

export interface GroupFile {
  url: string;
  sha256: string;
  bytes: number;
}

export interface GroupModel {
  id: string;
  name: string;
  family: string;
  license: string;
  /** Large models come in several parts, in order. */
  files: GroupFile[];
  bytes: number;
  /** Memory the computers need together, in GB: the model plus room for the conversation. */
  memoryGb: number;
  /** The top open models, which need far more memory than one person usually has. */
  frontier?: boolean;
  /** Oldest app that can run it: older ones do not have it in their list. */
  minAgent?: string;
}

const hf = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/main/${file}`;

const one = (id: string, name: string, url: string, sha256: string, bytes: number, memoryGb: number): GroupModel => ({ id, name, family: "Qwen", license: "Apache-2.0", files: [{ url, sha256, bytes }], bytes, memoryGb });

/**
 * Every model can be served to other people for credits, so only licences that allow it are listed.
 * The list is not limited by what computers can do today: what a group can run is decided when it starts.
 */
export const GROUP_MODELS: GroupModel[] = [
  one("group:qwen2.5-0.5b", "Qwen 2.5 0.5B (test)", hf("Qwen/Qwen2.5-0.5B-Instruct-GGUF", "qwen2.5-0.5b-instruct-q4_k_m.gguf"), "74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db", 491_400_032, 1),
  one("group:qwen2.5-7b", "Qwen 2.5 7B", hf("bartowski/Qwen2.5-7B-Instruct-GGUF", "Qwen2.5-7B-Instruct-Q4_K_M.gguf"), "65b8fcd92af6b4fefa935c625d1ac27ea29dcb6ee14589c55a8f115ceaaa1423", 4_683_074_240, 6),
  one("group:qwen2.5-14b", "Qwen 2.5 14B", hf("bartowski/Qwen2.5-14B-Instruct-GGUF", "Qwen2.5-14B-Instruct-Q4_K_M.gguf"), "e47ad95dad6ff848b431053b375adb5d39321290ea2c638682577dafca87c008", 8_988_110_976, 11),
  one("group:qwen2.5-32b", "Qwen 2.5 32B", hf("bartowski/Qwen2.5-32B-Instruct-GGUF", "Qwen2.5-32B-Instruct-Q4_K_M.gguf"), "2e5f6daea180dbc59f65a40641e94d3973b5dbaa32b3c0acf54647fa874e519e", 19_851_336_576, 23),
  ...GROUP_CATALOG,
];

export const groupModel = (id: string) => GROUP_MODELS.find((m) => m.id === id);

/** A model chosen by the person: never reviewed here, so it stays private to their own group. */
export const GROUP_CUSTOM_PREFIX = "group:custom:";

export interface HubFile {
  path: string;
  size: number;
  sha256?: string;
}

/** The models in a repository: single files, and the parts of split ones together. Never anything but GGUF. */
export function ggufModels(entries: HubFile[]): { file: string; parts: HubFile[]; bytes: number }[] {
  const out = new Map<string, HubFile[]>();
  for (const e of entries) {
    if (!e.path.endsWith(".gguf") || /(^|\/)mmproj/i.test(e.path)) continue;
    const key = e.path.replace(/-\d{5}-of-\d{5}\.gguf$/, "");
    out.set(key, [...(out.get(key) ?? []), e]);
  }
  return [...out.values()].map((parts) => {
    const sorted = [...parts].sort((a, b) => a.path.localeCompare(b.path));
    return { file: sorted[0]!.path, parts: sorted, bytes: sorted.reduce((n, p) => n + p.size, 0) };
  });
}

/** The first computer also keeps the input layer of the model, which no other computer can hold. */
const HOST_RESERVE = 0.1;
/** A computer with less than this adds nothing a model can use. */
export const MIN_COMPUTER_GB = 0.5;

export interface GroupShare {
  id: string;
  /** Part of the model's layers it gets: what the engine is told. */
  percent: number;
  /** Memory it needs for that part, in GB. */
  gb: number;
  fits: boolean;
  tooSmall: boolean;
}

/**
 * How a model is divided: each computer gets a part in proportion to the memory it offers, so all fit
 * or none does. The app and the server use this same sum, and the engine is told the same parts.
 */
export function groupShares(needGb: number, computers: { id: string; memoryGb: number; host?: boolean }[]) {
  const reserve = (c: { host?: boolean }) => (c.host ? needGb * HOST_RESERVE : 0);
  const usable = computers.map((c) => Math.max(0, c.memoryGb - reserve(c)));
  const total = usable.reduce((n, u) => n + u, 0);
  const shares: GroupShare[] = computers.map((c, i) => {
    const part = total > 0 ? usable[i]! / total : 0;
    const gb = needGb * part + reserve(c);
    const tooSmall = usable[i]! < MIN_COMPUTER_GB;
    return { id: c.id, percent: tooSmall ? 0 : Math.max(1, Math.round(part * 100)), gb: Math.round(gb * 10) / 10, fits: !tooSmall && gb <= c.memoryGb, tooSmall };
  });
  return { shares, fits: shares.length > 0 && shares.every((s) => s.fits) };
}

/**
 * The engine (llama.cpp, MIT licence). This build is the fallback; from 2026-12-11 the server follows llama.cpp's
 * releases (GET /public/group-engine) so security fixes arrive without a new app: every computer of a group asks it
 * when the group starts, so all run the same build. Fingerprints always come with it.
 */
export const GROUP_ENGINE_BUILD = "b12119";
/** The files of one engine build per system (key: os-cpu, with -gpu for the Vulkan build). */
export interface GroupEngine {
  build: string;
  files: Record<string, { file: string; sha256: string }>;
}
/** The keys the server must find in a new release before it switches to it. */
export const GROUP_ENGINE_KEYS = ["darwin-arm64", "darwin-x64", "linux-x64", "win32-x64", "linux-x64-gpu", "win32-x64-gpu"] as const;
export const ENGINE_FILES: Record<string, { file: string; sha256: string }> = {
  "darwin-arm64": { file: "macos-arm64.tar.gz", sha256: "51fc160bc6f6a6b53fef3c50d12b27314cfaf8fc37766fc605e0bd30d87a79b8" },
  "darwin-x64": { file: "macos-x64.tar.gz", sha256: "79cdaf30cfd10d6ebbb39f65ae95d542bf526730292698056f39443d9d3f7f29" },
  "linux-x64": { file: "ubuntu-x64.tar.gz", sha256: "b766529b1a5082c65b9dc5a5f1a78092c6e107344dc383c53a00b83da47c16a6" },
  "win32-x64": { file: "win-cpu-x64.zip", sha256: "37a6c6c9eae5b7baa2619cba513781fad15ca0f63f7d07362ec83a294cf96f86" },
  // With a graphics card (NVIDIA, AMD or Intel): the Vulkan build, which also keeps the processor as a device.
  "linux-x64-gpu": { file: "ubuntu-vulkan-x64.tar.gz", sha256: "6d4f7e69257f57f0897a6a562d2b31d11055c55748672d8f0955476174e0bc11" },
  "win32-x64-gpu": { file: "win-vulkan-x64.zip", sha256: "da6f3e49f5b2383bc79dd9bfcb17205e69df4aaa8ccf72d3db02da72cdb5e89a" },
};

/** The engine for a system; `gpu` asks for the build that uses the graphics card where there is one (Windows, Linux). */
export function groupEngineAsset(os: string, cpu: string, gpu = false, engine: GroupEngine = { build: GROUP_ENGINE_BUILD, files: ENGINE_FILES }): { url: string; file: string; sha256: string; build: string } | null {
  if (!/^b\d{3,6}$/.test(engine.build)) return null;
  const a = (gpu ? engine.files[`${os}-${cpu}-gpu`] : undefined) ?? engine.files[`${os}-${cpu}`];
  if (!a || !/^[0-9a-f]{64}$/.test(a.sha256) || !/^[a-z0-9.-]+$/.test(a.file)) return null;
  const file = `llama-${engine.build}-bin-${a.file}`;
  return { url: `https://github.com/ggml-org/llama.cpp/releases/download/${engine.build}/${file}`, file, sha256: a.sha256, build: engine.build };
}
