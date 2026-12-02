/**
 * Agents in parallel on one project: each one that starts while another is working gets its own copy of the
 * project, a git worktree on its own branch, kept in ~/.bitpull/worktrees. The person compares, merges
 * or discards it (owner's plan, 2026-11-30). The project's own folder is touched only by "Merge".
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { bitpullHome } from "./config.js";

export interface Worktree {
  path: string;
  branch: string;
}

/** git, without asking anything (no editor, no password prompt). */
export function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile("git", args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_EDITOR: "true" } }, (err, out, errOut) =>
      err ? reject(new Error(String(errOut || err.message).trim().split("\n").slice(-4).join(" ").slice(0, 400))) : resolve(String(out)),
    ),
  );
}

/** A git repository with at least one commit (a worktree starts from a commit). */
export async function canBranch(folder: string): Promise<boolean> {
  return git(folder, ["rev-parse", "--verify", "HEAD"]).then(() => true, () => false);
}

export const worktreesRoot = (folder: string, home = bitpullHome()) => join(home, "worktrees", createHash("sha256").update(folder).digest("hex").slice(0, 16));

/**
 * A new copy of the project at its latest commit (or at `from`, the branch of the agent that delegates to a
 * sub-agent of its own), on branch bitpull/agent-<name>.
 */
export async function addWorktree(folder: string, name: string, home = bitpullHome(), from = "HEAD"): Promise<Worktree> {
  const safe = name.replace(/[^a-z0-9-]/gi, "").slice(0, 12) || "agent";
  const path = join(worktreesRoot(folder, home), safe);
  const branch = `bitpull/agent-${safe}`;
  await mkdir(worktreesRoot(folder, home), { recursive: true });
  await git(folder, ["worktree", "add", "-b", branch, path, from]);
  // Local settings that git does not keep (.env, .env.local…): the copy runs like the project.
  for (const e of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (e.isFile() && /^\.env(\..+)?$/.test(e.name)) await copyFile(join(folder, e.name), join(path, e.name)).catch(() => undefined);
  }
  // Its real path (no symbolic link in it, /var → /private/var on macOS): the checks on "inside the project" compare real paths.
  return { path: await realpath(path), branch };
}

/** What the agent changed in its copy, against the commit it started from (new files included). */
export async function worktreeDiff(w: Worktree, maxBytes = 400_000): Promise<{ stat: string; diff: string; files: number }> {
  // "Intent to add": new files show in the diff without being committed.
  await git(w.path, ["add", "-A", "-N"]);
  const stat = await git(w.path, ["diff", "--stat", "HEAD"]);
  let diff = await git(w.path, ["diff", "HEAD"]);
  if (diff.length > maxBytes) diff = `${diff.slice(0, maxBytes)}\n…`;
  const files = (await git(w.path, ["diff", "--name-only", "HEAD"])).split("\n").filter(Boolean).length;
  return { stat: stat.trim(), diff, files };
}

const who = async (cwd: string) => {
  const name = await git(cwd, ["config", "user.name"]).then((x) => x.trim(), () => "");
  const email = await git(cwd, ["config", "user.email"]).then((x) => x.trim(), () => "");
  return [...(name ? [] : ["-c", "user.name=BitPull"]), ...(email ? [] : ["-c", "user.email=agent@bitpull.local"])];
};

/** What is in the copy, committed on its branch (nothing happens when nothing changed). */
export async function commitWorktree(w: Worktree, message: string): Promise<void> {
  await git(w.path, ["add", "-A"]);
  const pending = (await git(w.path, ["status", "--porcelain"])).trim();
  if (pending) await git(w.path, [...(await who(w.path)), "commit", "-m", message.slice(0, 200) || "BitPull agent"]);
}

/**
 * The agent's work into the project: committed on its branch, then merged into the project's current
 * branch. On a conflict nothing is left half done: the merge is undone and the files are named.
 */
export async function mergeWorktree(folder: string, w: Worktree, message: string): Promise<{ merged: boolean; conflicts?: string[] }> {
  await commitWorktree(w, message);
  try {
    await git(folder, [...(await who(folder)), "merge", "--no-ff", "--no-edit", "-m", `Merge ${w.branch}: ${message.slice(0, 150)}`, w.branch]);
  } catch (err) {
    const conflicts = (await git(folder, ["diff", "--name-only", "--diff-filter=U"]).catch(() => "")).split("\n").filter(Boolean);
    await git(folder, ["merge", "--abort"]).catch(() => undefined);
    if (conflicts.length) return { merged: false, conflicts };
    throw err;
  }
  await removeWorktree(folder, w);
  return { merged: true };
}

/** The copy and its branch go away; the project's folder is not touched. */
export async function removeWorktree(folder: string, w: Worktree): Promise<void> {
  await git(folder, ["worktree", "remove", "--force", w.path]).catch(() => rm(w.path, { recursive: true, force: true }));
  await git(folder, ["worktree", "prune"]).catch(() => undefined);
  await git(folder, ["branch", "-D", w.branch]).catch(() => undefined);
}

/** Whether the copy has work in it (changed or new files, or commits of its own). */
export async function worktreeHasWork(w: Worktree): Promise<boolean> {
  const dirty = (await git(w.path, ["status", "--porcelain"]).catch(() => "")).trim();
  if (dirty) return true;
  const ahead = await git(w.path, ["rev-list", "--count", "HEAD@{upstream}..HEAD"]).catch(() => null);
  if (ahead !== null) return Number(ahead) > 0;
  // No upstream: commits on the branch that its starting point does not have.
  const base = await git(w.path, ["reflog", "show", "--format=%H", w.branch]).then((x) => x.trim().split("\n").pop() ?? "", () => "");
  return !!base && (await git(w.path, ["rev-parse", "HEAD"]).then((x) => x.trim(), () => base)) !== base;
}
