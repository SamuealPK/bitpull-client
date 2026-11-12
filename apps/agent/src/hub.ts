import { ggufModels } from "@bitpull/core";
import { ToolError } from "./tools.js";

const API = "https://huggingface.co/api/models";

async function read<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new ToolError("custom_model_not_found");
  return (await res.json()) as T;
}

/** Repositories on Hugging Face that hold GGUF models. */
export async function searchHub(query: string) {
  const list = await read<{ id: string; downloads?: number }[]>(`${API}?search=${encodeURIComponent(query)}&filter=gguf&sort=downloads&limit=20`);
  return list.map((m) => ({ repo: m.id, downloads: m.downloads ?? 0 }));
}

/** The models of a repository, with the size of each: only GGUF, which holds data and no code. */
export async function hubFiles(repo: string) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new ToolError("custom_model_not_found");
  const tree = await read<{ path: string; size: number; lfs?: { size?: number } }[]>(`${API}/${repo}/tree/main?recursive=true`);
  return ggufModels(tree.map((e) => ({ path: e.path, size: e.lfs?.size ?? e.size }))).map((m) => ({ file: m.file, gb: Math.round(m.bytes / 1e8) / 10 }));
}
