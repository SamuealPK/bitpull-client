import { execFile, spawn } from "node:child_process";
import { ToolError } from "./tools.js";

/**
 * GitLab, Bitbucket and Azure DevOps like GitHub (gap analysis, 2026-12-11), for reviews and merge requests from
 * Projects and `bitpull review`: the host is read from the repository's origin, and each one is reached with what
 * the person already uses on this computer: GitLab's CLI (glab, after "glab auth login"), Azure's CLI (az with the
 * azure-devops extension, after "az login"), and for Bitbucket (no official CLI) its API with the app password git
 * already keeps for bitbucket.org ("git credential fill"). Nothing is stored by BitPull, nothing reaches its server.
 */
export type GitHost = "github" | "gitlab" | "bitbucket" | "azure" | "other";

export interface HostRepo {
  host: GitHost;
  /** owner/repo for GitHub, GitLab (group/subgroup/project) and Bitbucket (workspace/repo); org/project/repo for Azure. */
  path: string;
  /** The server for self-managed GitLab. */
  server?: string;
}

/** The host of a remote address (https or ssh). */
export function parseRemote(url: string): HostRepo | null {
  const u = url.trim().replace(/\.git$/, "");
  let server = "";
  let path = "";
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/.exec(u);
  const https = /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(u);
  if (ssh) [server, path] = [ssh[1]!, ssh[2]!];
  else if (https) [server, path] = [https[1]!, https[2]!];
  else return null;
  if (server === "github.com") return { host: "github", path };
  if (server === "bitbucket.org") return { host: "bitbucket", path };
  if (server === "dev.azure.com" || server === "ssh.dev.azure.com" || server.endsWith(".visualstudio.com")) {
    // https: org/project/_git/repo · ssh: v3/org/project/repo · old: org.visualstudio.com/project/_git/repo
    const parts = path.replace(/^v3\//, "").split("/").filter((p) => p !== "_git");
    const org = server.endsWith(".visualstudio.com") ? server.split(".")[0]! : parts.shift()!;
    return { host: "azure", path: [org, ...parts].map(decodeURIComponent).join("/") };
  }
  if (server === "gitlab.com" || /gitlab/i.test(server)) return { host: "gitlab", path, ...(server !== "gitlab.com" ? { server } : {}) };
  return { host: "other", path };
}

const run = (cmd: string, args: string[], cwd: string, input?: string) =>
  new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const p = execFile(cmd, args, { cwd, timeout: 120_000, maxBuffer: 20_000_000, windowsHide: true, env: { ...process.env, NO_COLOR: "1", GLAB_NO_PROMPT: "1" } }, (err, out, e) => {
      const code = !err ? 0 : typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 127;
      resolve({ code, out: String(out ?? ""), err: String(e ?? "") || (err ? String(err.message) : "") });
    });
    if (input !== undefined) p.stdin?.end(input);
  });

export async function repoHost(cwd: string): Promise<HostRepo | null> {
  const r = await run("git", ["remote", "get-url", "origin"], cwd);
  return r.code === 0 ? parseRemote(r.out) : null;
}

const needs = (what: string) => new ToolError(what);

/** Bitbucket's app password, as git keeps it for bitbucket.org (never stored by BitPull). */
async function bitbucketAuth(cwd: string): Promise<string> {
  const r = await new Promise<string>((resolve) => {
    const p = spawn("git", ["credential", "fill"], { cwd, stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    let out = "";
    p.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    p.on("close", () => resolve(out));
    p.on("error", () => resolve(""));
    p.stdin.end("protocol=https\nhost=bitbucket.org\n\n");
  });
  const user = /^username=(.*)$/m.exec(r)?.[1];
  const pass = /^password=(.*)$/m.exec(r)?.[1];
  if (!user || !pass) throw needs('Bitbucket is reached with the app password git uses for bitbucket.org: push once from this computer with your Bitbucket username and an app password (Bitbucket › Personal settings › App passwords, with "Pull requests: write"), then try again.');
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

async function bitbucket(cwd: string, repo: HostRepo, path: string, init: { method?: string; body?: unknown; text?: boolean } = {}) {
  const res = await fetch(`https://api.bitbucket.org/2.0/repositories/${repo.path}${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: await bitbucketAuth(cwd), ...(init.body ? { "content-type": "application/json" } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw new ToolError(`Bitbucket: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return init.text ? res.text() : res.json();
}

const azureParts = (repo: HostRepo) => {
  const [org, project, name] = repo.path.split("/");
  return { org: `https://dev.azure.com/${org}`, project: project!, name: name ?? project! };
};

/** A merge/pull request: title, description, branches and diff. */
export async function readRequest(cwd: string, repo: HostRepo, id: string): Promise<{ title: string; body: string; head: string; base: string; diff: string }> {
  if (repo.host === "gitlab") {
    const v = await run("glab", ["mr", "view", id, "--output", "json"], cwd);
    if (v.code !== 0) throw needs(v.code === 127 ? 'A GitLab merge request is read with the GitLab CLI: install glab (https://gitlab.com/gitlab-org/cli) and run "glab auth login".' : `GitLab: ${v.err.trim().slice(0, 300)}`);
    const mr = JSON.parse(v.out) as { title: string; description?: string; source_branch: string; target_branch: string };
    return { title: mr.title, body: mr.description ?? "", head: mr.source_branch, base: mr.target_branch, diff: (await run("glab", ["mr", "diff", id, "--raw"], cwd)).out };
  }
  if (repo.host === "bitbucket") {
    const pr = (await bitbucket(cwd, repo, `/pullrequests/${id}`)) as { title: string; description?: string; source: { branch: { name: string } }; destination: { branch: { name: string } } };
    return { title: pr.title, body: pr.description ?? "", head: pr.source.branch.name, base: pr.destination.branch.name, diff: String(await bitbucket(cwd, repo, `/pullrequests/${id}/diff`, { text: true })) };
  }
  if (repo.host === "azure") {
    const a = azureParts(repo);
    const v = await run("az", ["repos", "pr", "show", "--id", id, "--org", a.org, "-o", "json"], cwd);
    if (v.code !== 0) throw needs(v.code === 127 ? 'An Azure DevOps pull request is read with the Azure CLI: install it, run "az extension add --name azure-devops" and "az login".' : `Azure DevOps: ${v.err.trim().slice(0, 300)}`);
    const pr = JSON.parse(v.out) as { title: string; description?: string; sourceRefName: string; targetRefName: string };
    const head = pr.sourceRefName.replace(/^refs\/heads\//, "");
    const base = pr.targetRefName.replace(/^refs\/heads\//, "");
    await run("git", ["fetch", "--quiet", "origin", head, base], cwd);
    return { title: pr.title, body: pr.description ?? "", head, base, diff: (await run("git", ["diff", "--no-color", `origin/${base}...origin/${head}`], cwd)).out };
  }
  throw new ToolError("This repository's host is not GitHub, GitLab, Bitbucket or Azure DevOps.");
}

/** A comment on the merge/pull request, with the person's own account. */
export async function commentRequest(cwd: string, repo: HostRepo, id: string, body: string): Promise<void> {
  if (repo.host === "gitlab") {
    const r = await run("glab", ["mr", "note", id, "--message", body], cwd);
    if (r.code !== 0) throw new ToolError(`GitLab did not take the comment: ${r.err.trim().slice(0, 200)}`);
    return;
  }
  if (repo.host === "bitbucket") {
    await bitbucket(cwd, repo, `/pullrequests/${id}/comments`, { method: "POST", body: { content: { raw: body } } });
    return;
  }
  if (repo.host === "azure") {
    const a = azureParts(repo);
    const repoId = JSON.parse((await run("az", ["repos", "show", "--repository", a.name, "--project", a.project, "--org", a.org, "-o", "json"], cwd)).out || "{}").id;
    const r = await run("az", ["devops", "invoke", "--area", "git", "--resource", "pullRequestThreads", "--org", a.org, "--route-parameters", `project=${a.project}`, `repositoryId=${repoId}`, `pullRequestId=${id}`, "--http-method", "POST", "--api-version", "7.1", "--in-file", "/dev/stdin", "-o", "json"], cwd, JSON.stringify({ comments: [{ parentCommentId: 0, content: body, commentType: 1 }], status: 1 }));
    if (r.code !== 0) throw new ToolError(`Azure DevOps did not take the comment: ${r.err.trim().slice(0, 200)}`);
    return;
  }
  throw new ToolError("This repository's host is not GitHub, GitLab, Bitbucket or Azure DevOps.");
}

/** Opens a merge/pull request from the current branch, with the person's own account; returns its address. */
export async function openRequest(cwd: string, repo: HostRepo, o: { title: string; body: string; head: string; base: string }): Promise<string> {
  if (repo.host === "gitlab") {
    const r = await run("glab", ["mr", "create", "--title", o.title, "--description", o.body, "--source-branch", o.head, "--target-branch", o.base, "--yes"], cwd);
    if (r.code !== 0) throw new ToolError(`GitLab: ${r.err.trim().slice(0, 300)}`);
    return /https?:\/\/\S+/.exec(r.out)?.[0] ?? r.out.trim();
  }
  if (repo.host === "bitbucket") {
    const pr = (await bitbucket(cwd, repo, "/pullrequests", { method: "POST", body: { title: o.title, description: o.body, source: { branch: { name: o.head } }, destination: { branch: { name: o.base } } } })) as { links?: { html?: { href?: string } } };
    return pr.links?.html?.href ?? "";
  }
  if (repo.host === "azure") {
    const a = azureParts(repo);
    const r = await run("az", ["repos", "pr", "create", "--org", a.org, "--project", a.project, "--repository", a.name, "--source-branch", o.head, "--target-branch", o.base, "--title", o.title, "--description", o.body, "-o", "json"], cwd);
    if (r.code !== 0) throw new ToolError(`Azure DevOps: ${r.err.trim().slice(0, 300)}`);
    const pr = JSON.parse(r.out) as { pullRequestId: number };
    return `${a.org}/${encodeURIComponent(a.project)}/_git/${encodeURIComponent(a.name)}/pullrequest/${pr.pullRequestId}`;
  }
  throw new ToolError("This repository's host is not GitHub, GitLab, Bitbucket or Azure DevOps.");
}
