import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { bitpullHome } from "./config.js";
import { downloadVerified } from "./group.js";
import { dockerExe } from "./sandbox.js";

const exec = promisify(execFile);

/**
 * A job's base model (2026-12-12, training in the Models tab): the files of an open-weight model on Hugging Face that a
 * training job needs and, with no network inside the sandbox, cannot fetch itself. The lending app downloads them —
 * only from huggingface.co, at the commit the requester named, each checked against Hugging Face's own fingerprint
 * (SHA-256 for large files, the git blob's SHA-1 for small ones) — into a Docker volume kept for the next job with the
 * same model, and the job sees it read-only at /weights. Nothing on the lender's disk is visible to the job.
 */
export type JobWeights = { repo: string; revision: string; files: { path: string; bytes: number; sha256?: string; sha1?: string }[] };

const REPO = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/;
const REV = /^[0-9a-f]{40}$/;
const PATH = /^(?!.*\.\.)[A-Za-z0-9_][\w./-]{0,200}$/;
/** At most this much for one model (a 70B model in 16-bit is about 140 GB). */
export const MAX_WEIGHTS_BYTES = 160e9;

/** The weights a job asks for, checked; anything else is refused before downloading a byte. */
export function weightsFrom(raw: unknown): JobWeights | undefined {
  if (raw === undefined) return undefined;
  const w = raw as Partial<JobWeights>;
  if (!w || typeof w.repo !== "string" || !REPO.test(w.repo) || typeof w.revision !== "string" || !REV.test(w.revision) || !Array.isArray(w.files) || !w.files.length || w.files.length > 400) throw new Error("bad_job: invalid weights");
  const files = w.files.map((f) => {
    const ok = f && typeof f.path === "string" && PATH.test(f.path) && Number.isInteger(f.bytes) && f.bytes >= 0 && ((typeof f.sha256 === "string" && /^[0-9a-f]{64}$/.test(f.sha256)) || (typeof f.sha1 === "string" && /^[0-9a-f]{40}$/.test(f.sha1)));
    if (!ok) throw new Error("bad_job: invalid weights file");
    return { path: f.path, bytes: f.bytes, ...(f.sha256 ? { sha256: f.sha256 } : { sha1: f.sha1 }) };
  });
  if (files.reduce((s, f) => s + f.bytes, 0) > MAX_WEIGHTS_BYTES) throw new Error("bad_job: weights too large");
  return { repo: w.repo, revision: w.revision, files };
}

/** Git's SHA-1 of a file as a blob: how Hugging Face fingerprints files that are not in LFS. */
export const gitBlobSha1 = (data: Buffer) => createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");

export const weightsVolume = (w: JobWeights) => `bitpull-weights-${createHash("sha256").update(JSON.stringify([w.repo, w.revision, w.files.map((f) => [f.path, f.sha256 ?? f.sha1])])).digest("hex").slice(0, 20)}`;
const doneList = () => join(bitpullHome(), "lab", "weights-volumes.json");

async function completeVolumes(): Promise<string[]> {
  try {
    return JSON.parse(await readFile(doneList(), "utf8")) as string[];
  } catch {
    return [];
  }
}

/**
 * The Docker volume with a job's base model, made the first time (downloaded, checked, copied in with a container of
 * `image` that never starts), then reused. Not billed to the requester: like pulling the image, it is not the job.
 */
export async function ensureWeightsVolume(w: JobWeights, image: string, staging: string, onProgress: (p: number) => void = () => undefined): Promise<string> {
  const vol = weightsVolume(w);
  const docker = (args: string[], timeout = 120_000) => exec(dockerExe(), args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if ((await completeVolumes()).includes(vol) && (await docker(["volume", "inspect", vol]).then(() => true).catch(() => false))) return vol;
  const dir = join(staging, "weights");
  await rm(dir, { recursive: true, force: true });
  try {
    await downloadWeights(w, dir, onProgress);
    const holder = `${vol}-fill-${process.pid}`;
    await docker(["volume", "create", vol]);
    await docker(["create", "--name", holder, "--network", "none", "-v", `${vol}:/weights`, image, "true"]);
    try {
      await docker(["cp", `${dir}${process.platform === "win32" ? "\\" : "/"}.`, `${holder}:/weights`], 6 * 3600_000);
    } finally {
      await docker(["rm", "-f", holder]).catch(() => undefined);
    }
    const list = await completeVolumes();
    await mkdir(dirname(doneList()), { recursive: true });
    await writeFile(doneList(), JSON.stringify([...new Set([...list, vol])]));
    return vol;
  } catch (err) {
    await docker(["volume", "rm", "-f", vol]).catch(() => undefined);
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Downloads a job's base model into a folder, each file checked against Hugging Face's fingerprint. */
export async function downloadWeights(w: JobWeights, dir: string, onProgress: (p: number) => void = () => undefined) {
  const total = w.files.reduce((s, f) => s + f.bytes, 0) || 1;
  let done = 0;
  for (const f of w.files) {
    const file = join(dir, f.path);
    await mkdir(dirname(file), { recursive: true });
    const url = `https://huggingface.co/${w.repo}/resolve/${w.revision}/${f.path.split("/").map(encodeURIComponent).join("/")}`;
    if (f.sha256) await downloadVerified(url, file, f.sha256, (p) => onProgress(Math.round(((done + (f.bytes * p) / 100) / total) * 100)));
    else {
      const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`weights download failed (${res.status})`);
      const data = Buffer.from(await res.arrayBuffer());
      if (gitBlobSha1(data) !== f.sha1) throw new Error("the downloaded weights file is not the expected one");
      await writeFile(file, data);
    }
    done += f.bytes;
    onProgress(Math.round((done / total) * 100));
  }
}

/** Whether a file looks like a model's weights or config (what training needs), for the requester's list. */
export const neededWeightFile = (path: string, hasSafetensors: boolean) =>
  /(^|\/)(config\.json|generation_config\.json|tokenizer[^/]*|special_tokens_map\.json|vocab\.(json|txt)|merges\.txt|[^/]*\.model|chat_template[^/]*|preprocessor_config\.json)$/.test(path) ||
  (hasSafetensors ? /\.safetensors(\.index\.json)?$/.test(path) : /\.bin(\.index\.json)?$/.test(path) && !/(^|\/)training_args\.bin$/.test(path));

export async function exists(p: string) {
  return existsSync(p) && !!(await stat(p).catch(() => null));
}
