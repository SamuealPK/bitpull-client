/**
 * Cloud agents from the person's computer (as Cursor's): start one on a GitHub repository, or move the work of
 * this computer to the cloud (handoff: the branch, the changes not committed yet and the conversation so far),
 * follow it, write to it, stop it, and bring its result back. The machine side is cloudworker.ts; the server
 * side is services/coordinator/src/cloudagents.ts.
 */
import { createReadStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import type { CoordinatorClient } from "./client.js";

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env) =>
  new Promise<string>((resolve, reject) =>
    execFile("git", args, { cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000, windowsHide: true }, (err, out, e) => (err ? reject(new Error(String(e || err.message).trim().slice(0, 500))) : resolve(String(out)))),
  );

export interface CloudStart {
  folder: string;
  prompt: string;
  model: string;
  modelName?: string;
  paid?: boolean;
  rented?: boolean;
  /** "github": the repository's pushed branch; "copy": what is on this computer, uncommitted changes included. */
  from: "github" | "copy";
  title?: string;
  context?: string;
  createPr?: boolean;
  autopilot?: boolean;
  snapshotId?: string;
  saveSnapshot?: string;
  setup?: string;
  env?: Record<string, string>;
  subagents?: { choice: "auto" | "same"; models?: Record<string, string> };
}

/** "NAME=value" lines, as in a .env file. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const l = line.trim();
    if (!l || l.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]{0,99})\s*=\s*(.*)$/.exec(l);
    if (!m) throw new CloudError("cloud_env_line", l.slice(0, 40).replace(/=.*/, "=…"));
    out[m[1]!] = m[2]!.replace(/^(["'])([\s\S]*)\1$/, "$2");
  }
  return out;
}

export class CloudError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/** The GitHub repository of a folder ("owner/name"), from its origin remote. */
export async function githubRepo(folder: string): Promise<string | null> {
  const url = (await git(folder, ["remote", "get-url", "origin"]).catch(() => "")).trim();
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}

/** Whether what is on this computer is all on GitHub (no local commits, no changes): else a copy is needed. */
export async function pushedState(folder: string): Promise<{ branch: string; pushed: boolean; dirty: boolean }> {
  const branch = (await git(folder, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  const dirty = !!(await git(folder, ["status", "--porcelain"])).trim();
  const ahead = await git(folder, ["rev-list", "--count", "@{upstream}..HEAD"]).then((x) => Number(x.trim()), () => -1);
  return { branch, pushed: ahead === 0, dirty };
}

/**
 * A git bundle of the current branch with the changes not committed yet as one more commit (refs/bitpull/handoff),
 * made with a separate index: the person's files, index and branches are not touched.
 */
export async function makeBundle(folder: string): Promise<{ file: string; branch: string; bytes: number; cleanup: () => Promise<void> }> {
  const branch = (await git(folder, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  if (branch === "HEAD") throw new CloudError("cloud_detached", "The project is not on a branch: switch to one first.");
  const dir = await mkdtemp(join(tmpdir(), "bitpull-handoff-"));
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, "index") };
  await git(folder, ["read-tree", "HEAD"], env);
  await git(folder, ["add", "-A"], env);
  const tree = (await git(folder, ["write-tree"], env)).trim();
  const head = (await git(folder, ["rev-parse", "HEAD^{tree}"])).trim();
  const refs = [branch];
  if (tree !== head) {
    const commit = (await git(folder, ["-c", "user.name=BitPull", "-c", "user.email=handoff@bitpull.local", "commit-tree", tree, "-p", "HEAD", "-m", "Changes not committed yet (BitPull handoff)"])).trim();
    await git(folder, ["update-ref", "refs/bitpull/handoff", commit]);
    refs.push("refs/bitpull/handoff");
  }
  const file = join(dir, "project.bundle");
  try {
    await git(folder, ["bundle", "create", file, ...refs]);
  } finally {
    await git(folder, ["update-ref", "-d", "refs/bitpull/handoff"]).catch(() => undefined);
  }
  return { file, branch, bytes: (await stat(file)).size, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export async function startCloudAgent(client: Pick<CoordinatorClient, "cloud">, o: CloudStart, put: (url: string, file: string, bytes: number) => Promise<void> = putFile): Promise<{ id: string; from: "github" | "copy"; repo: string | null }> {
  const repo = await githubRepo(o.folder);
  const base = { title: o.title, prompt: o.prompt, model: o.model, modelName: o.modelName, paid: !!o.paid, rented: !!o.rented, context: o.context, createPr: !!o.createPr, autopilot: !!o.autopilot, snapshotId: o.snapshotId, saveSnapshot: o.saveSnapshot, setup: o.setup, ...(o.env && Object.keys(o.env).length ? { env: o.env } : {}), ...(o.subagents ? { subagents: o.subagents } : {}) };
  if (o.from === "github" && !repo) {
    // GitLab, Bitbucket or Azure DevOps (2026-12-11): the same, through the person's login to BitPull's app there.
    const { repoHost } = await import("./githosts.js");
    const h = await repoHost(o.folder);
    if (h && (h.host === "gitlab" || h.host === "bitbucket" || h.host === "azure")) {
      const st = await pushedState(o.folder);
      if (!st.pushed || st.dirty) throw new CloudError("cloud_not_pushed", "Some work on this computer is not pushed yet (commits not pushed or changes not committed): push it, or send a copy from this computer instead.");
      const r = (await client.cloud("POST", "", { ...base, source: { kind: "git", host: h.host, repo: h.path, branch: st.branch } })) as { id: string };
      return { id: r.id, from: "github", repo: h.path };
    }
  }
  if (o.from === "github") {
    if (!repo) throw new CloudError("cloud_not_github", "This project has no GitHub repository (origin): send a copy from this computer instead.");
    const st = await pushedState(o.folder);
    if (!st.pushed || st.dirty) throw new CloudError("cloud_not_pushed", "Some work on this computer is not on GitHub yet (commits not pushed or changes not committed): push it, or send a copy from this computer instead.");
    const r = (await client.cloud("POST", "", { ...base, source: { kind: "github", repo, branch: st.branch } })) as { id: string };
    return { id: r.id, from: "github", repo };
  }
  const b = await makeBundle(o.folder);
  try {
    const r = (await client.cloud("POST", "", { ...base, createPr: false, autopilot: false, source: { kind: "bundle", branch: b.branch, bytes: b.bytes, ...(repo ? { repo } : {}) } })) as { id: string; upload: string };
    await put(r.upload, b.file, b.bytes);
    await client.cloud("POST", `/${r.id}/uploaded`, {});
    return { id: r.id, from: "copy", repo };
  } finally {
    await b.cleanup();
  }
}

async function putFile(url: string, file: string, bytes: number) {
  const res = await fetch(url, { method: "PUT", body: Readable.toWeb(createReadStream(file)) as never, headers: { "content-length": String(bytes) }, duplex: "half", signal: AbortSignal.timeout(60 * 60_000) } as RequestInit);
  if (!res.ok) throw new CloudError("cloud_upload_failed", `The project's copy could not be uploaded (HTTP ${res.status}).`);
}

async function getFile(url: string, file: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok || !res.body) throw new CloudError("cloud_download_failed", `The result could not be downloaded (HTTP ${res.status}).`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file));
}

/**
 * The agent's result on this computer, as a branch (bitpull/cloud-…): from its copy, or fetched from GitHub. The
 * person's current branch and files are not touched; they merge it themselves (Git panel, or `git merge`).
 */
export async function bringBack(client: Pick<CoordinatorClient, "cloud">, folder: string, id: string, get: (url: string, file: string) => Promise<void> = getFile): Promise<{ branch: string; prUrl: string | null }> {
  const r = (await client.cloud("GET", `/${encodeURIComponent(id)}/result`)) as { branch: string | null; prUrl: string | null; bundleUrl: string | null };
  if (!r.branch) throw new CloudError("cloud_no_result", "This cloud agent has no result yet.");
  if (r.bundleUrl) {
    const dir = await mkdtemp(join(tmpdir(), "bitpull-result-"));
    try {
      const file = join(dir, "result.bundle");
      await get(r.bundleUrl, file);
      await git(folder, ["fetch", "--quiet", file, `+refs/heads/${r.branch}:refs/heads/${r.branch}`]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } else {
    await git(folder, ["fetch", "--quiet", "origin", `+refs/heads/${r.branch}:refs/heads/${r.branch}`]);
  }
  return { branch: r.branch, prUrl: r.prUrl };
}
