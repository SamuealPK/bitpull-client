import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { MANIFEST_FILE, normalizeRepoPath, verifyRelease } from "@bitpull/core";
import { isGitHubRepo } from "./client.js";
import type { PublishedRepo } from "./config.js";
import { checkRepoAuthor, downloadFile, type AgentContext } from "./tools.js";

const VERSION_FILE = ".bitpull-version";
/** Repos larger than this are not cached. */
export const MAX_CACHED_REPO_BYTES = 50_000_000;

export const cacheDir = (home: string) => join(home, "cache");

/** Cached repos on disk, to serve them like the user's own. */
export async function cachedRepos(home: string): Promise<PublishedRepo[]> {
  const dir = cacheDir(home);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: PublishedRepo[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const version = await readFile(join(dir, e.name, VERSION_FILE), "utf8").catch(() => null);
    if (version) out.push({ id: e.name, name: e.name, path: join(dir, e.name), version: version.trim() });
  }
  return out;
}

/**
 * Brings the local cache in line with what the coordinator assigned:
 * downloads new or updated repos (verifying signature and hashes), announces them,
 * and deletes copies no longer assigned.
 */
export async function syncCache(ctx: AgentContext, home: string, assigned: { repoId: string; version: string }[]): Promise<void> {
  const dir = cacheDir(home);
  await mkdir(dir, { recursive: true });
  const local = new Map((await cachedRepos(home)).map((r) => [r.id, r.version]));
  const wanted = new Set(assigned.map((a) => a.repoId));

  for (const id of local.keys()) if (!wanted.has(id)) await rm(join(dir, id), { recursive: true, force: true });

  for (const a of assigned) {
    if (!/^[0-9a-f-]{36}$/.test(a.repoId)) continue;
    if (local.get(a.repoId) === a.version) continue;
    try {
      await copyRepo(ctx, dir, a.repoId);
    } catch (err) {
      console.error(`Cache: could not copy ${a.repoId}: ${(err as Error).message}`);
    }
  }
}

async function copyRepo(ctx: AgentContext, dir: string, repoId: string) {
  const found = await ctx.client.getRepo(repoId);
  // Copies are kept only of repos shared by BitPull users: GitHub keeps its own.
  if (isGitHubRepo(found)) return;
  const repo = found;
  if (!verifyRelease(repo.release)) throw new Error("invalid signature");
  await checkRepoAuthor(repoId, repo.release.publicKey);
  const total = repo.release.files.reduce((s, f) => s + f.size, 0);
  if (total > MAX_CACHED_REPO_BYTES) throw new Error("repo too large to cache");
  const hosts = repo.hosts.filter((h) => h.nodeId !== ctx.config.nodeId);
  if (!hosts.length) throw new Error("no host online");

  const tmp = join(dir, `.tmp-${repoId}`);
  await rm(tmp, { recursive: true, force: true });
  for (const f of repo.release.files) {
    const rel = normalizeRepoPath(f.path);
    if (!rel || rel !== f.path) throw new Error(`bad path ${f.path}`);
    let content: Buffer | null = null;
    for (const h of hosts) {
      const r = await downloadFile(ctx, repo, h, f.path);
      if ("content" in r) {
        content = r.content;
        break;
      }
    }
    if (!content) throw new Error(`could not download ${f.path}`);
    await mkdir(dirname(join(tmp, rel)), { recursive: true });
    await writeFile(join(tmp, rel), content);
  }
  await writeFile(join(tmp, MANIFEST_FILE), JSON.stringify(repo.release.manifest, null, 2));
  await writeFile(join(tmp, VERSION_FILE), repo.release.version);
  await rm(join(dir, repoId), { recursive: true, force: true });
  await rename(tmp, join(dir, repoId));
  await ctx.client.registerHost(repoId, ctx.config.nodeId, repo.release.version);
}
