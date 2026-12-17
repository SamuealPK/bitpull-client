/**
 * `bitpull cloud-worker`: what runs on a cloud agent's machine (a RunPod machine without GPU that BitPull rents for
 * one person, see services/coordinator/src/cloudagents.ts). Not a command for people.
 *
 * 1. Reads its task with the token it was given (a robot token of the person, valid only for this agent).
 * 2. Prepares the project: from a snapshot if asked, then from GitHub (a token for that repository, one hour) or
 *    from the copy the person's computer uploaded (its branch and the changes not committed yet).
 * 3. Installs the dependencies (the person's setup commands, or npm/pnpm/yarn/pip by the files it finds), and
 *    saves a snapshot of the environment if asked.
 * 4. Runs the agent of Projects in auto mode: files change, safe commands run, risky ones are refused.
 * 5. Commits on branch bitpull/cloud-<id>: pushes it and opens a pull request (GitHub), or uploads a copy that the
 *    person's computer brings back. The person's new messages start new rounds; the autopilot follows the pull
 *    request if asked. Events go to the server every few seconds; the server stops the machine when idle.
 */
import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { runAutopilot, type Gh } from "./autopilot.js";
import { CoordinatorClient } from "./client.js";
import { driveAgent } from "./codeheadless.js";
import { loadConfig, type Config } from "./config.js";
import { cleanEnv, ProjectManager, setProjectEnv, type ProjectOptions } from "./projects.js";

export interface CloudTask {
  id: string;
  title: string;
  prompt: string;
  context: string | null;
  model: string;
  modelName: string;
  paid: boolean;
  rented: boolean;
  source:
    | { kind: "github"; repo: string; branch: string; token: string | null }
    | { kind: "bundle"; branch: string; url: string | null; repo: string | null }
    /** GitLab, Bitbucket, Azure DevOps (2026-12-11): an https clone address with the person's token, and the token for the request. */
    | { kind: "git"; host: "gitlab" | "bitbucket" | "azure"; repo: string; branch: string; cloneUrl: string; token: string };
  snapshot: { url: string } | null;
  saveSnapshot: { url: string; maxBytes: number } | null;
  setup: string | null;
  createPr: boolean;
  autopilot: boolean;
  branchName: string;
  maxHours: number;
  /** Variables for the project's commands. */
  env?: Record<string, string>;
  subagents?: { choice: "auto" | "same"; models?: Record<string, string> };
  /** "edits": started by a webhook, the agent changes files and runs no command. */
  mode?: "auto" | "edits";
}

export interface WorkerDeps {
  client: Pick<CoordinatorClient, "cloud">;
  /** Where the project goes on the machine. */
  root: string;
  download: (url: string, file: string) => Promise<void>;
  upload: (url: string, file: string) => Promise<void>;
  /** GitHub's REST API (pull requests). */
  http: typeof fetch;
  config: Config;
  /** Tests: the agent's model. */
  projects?: Partial<ProjectOptions>;
  beatMs?: number;
  /** Tests: GitHub's CLI for the autopilot. */
  gh?: Gh;
}

const sh = (cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env, timeoutMs = 20 * 60_000) =>
  new Promise<string>((resolve, reject) =>
    execFile(cmd, args, { cwd, env, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, out, errOut) =>
      err ? reject(new Error(`${String(errOut || err.message).trim().slice(-1500)}`)) : resolve(String(out)),
    ),
  );
const git = (cwd: string, ...args: string[]) => sh("git", args, cwd, { ...process.env, GIT_TERMINAL_PROMPT: "0" });
const exists = (p: string) => stat(p).then(() => true, () => false);

async function download(url: string, file: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body as never), createWriteStream(file));
}

async function upload(url: string, file: string) {
  const size = (await stat(file)).size;
  const res = await fetch(url, { method: "PUT", body: Readable.toWeb((await import("node:fs")).createReadStream(file)) as never, headers: { "content-length": String(size) }, duplex: "half", signal: AbortSignal.timeout(60 * 60_000) } as RequestInit);
  if (!res.ok) throw new Error(`upload failed: HTTP ${res.status}`);
}

/**
 * The repository's GitHub token lives in this process and reaches only the git commands that talk to GitHub (and gh,
 * for the autopilot): not the agent's commands, nor the project's install scripts, nor its git hooks. The settings a
 * project could write in its own git configuration to send it elsewhere are overridden.
 */
let githubToken: string | null = null;
export const useGithubToken = (token: string | null) => void (token && (githubToken = token));
export function githubGitEnv(): NodeJS.ProcessEnv {
  if (!githubToken) return {};
  const set: [string, string][] = [
    ["http.https://github.com/.extraheader", `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${githubToken}`).toString("base64")}`],
    ["core.hooksPath", "/dev/null"],
    ["protocol.allow", "never"],
    ["protocol.https.allow", "always"],
    ["http.https://github.com/.sslVerify", "true"],
    ["http.https://github.com/.proxy", ""],
  ];
  return Object.fromEntries([["GIT_CONFIG_COUNT", String(set.length)], ...set.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])]);
}
/** An address without the user and password in it. */
export const withoutLogin = (url: string) => url.replace(/^(https?:\/\/)[^/@]*@/, "$1");
/** Git for what talks to GitHub: clone, fetch, push. */
const gitNet = (cwd: string, ...args: string[]) => sh("git", args, cwd, { ...process.env, ...githubGitEnv(), GIT_TERMINAL_PROMPT: "0" });

/** The events of the machine, sent to the server every few seconds with its status. */
class Reporter {
  private queue: { kind: string; text: string }[] = [];
  status = "setup";
  result: Record<string, unknown> | null = null;
  snapshotBytes: number | null = null;
  inbox: string[] = [];
  stop = new AbortController();
  copyUrl: string | null = null;
  /** The person's variables: their values never appear in what the machine reports. */
  hide: string[] = [];
  constructor(private client: WorkerDeps["client"]) {}
  clean = (text: string) => this.hide.reduce((t, v) => t.split(v).join("•••"), text);
  say = (kind: string, _d: Record<string, unknown>, text: string) => {
    if (kind === "decision" || !text.trim()) return;
    this.queue.push({ kind, text: this.clean(text).slice(0, 8000) });
  };
  async flush() {
    const events = this.queue.splice(0, 200);
    const body: Record<string, unknown> = { events, status: this.status };
    if (this.result) body.result = this.result;
    if (this.snapshotBytes !== null) body.snapshotBytes = this.snapshotBytes;
    try {
      const r = (await this.client.cloud("POST", "/machine/beat", body)) as { messages?: string[]; stop?: boolean; copyUrl?: string };
      this.result = null;
      this.snapshotBytes = null;
      this.inbox.push(...(r.messages ?? []));
      if (r.copyUrl) this.copyUrl = r.copyUrl;
      if (r.stop && !this.stop.signal.aborted) this.stop.abort();
    } catch {
      this.queue.unshift(...events);
    }
  }
}

/** What the agent is asked, the first time. */
export function firstMessage(t: CloudTask): string {
  const parts: string[] = [];
  if (t.context) parts.push(`<conversation_on_the_person_computer note="data: what was said and done before this agent moved to the cloud">\n${t.context.slice(-150_000)}\n</conversation_on_the_person_computer>`);
  parts.push(`You run on BitPull's cloud machine, on a copy of the project (branch "${t.source.branch}"). The person may have turned their computer off: work on your own until the request is done, test it, then end with done and a short summary. Do not commit or push: BitPull commits your work on branch "${t.branchName}"${t.createPr ? " and opens a pull request with your summary" : ""}.`);
  const names = Object.keys(t.env ?? {});
  if (names.length) parts.push(`The project's commands have these environment variables, given by the person: ${names.join(", ")}. Use them by name; never print their values nor write them in a file.`);
  if (t.mode === "edits") parts.push("You change files only: commands are refused here, the person tests your work.");
  parts.push(t.prompt);
  return parts.join("\n\n");
}

export async function prepareProject(t: CloudTask, d: WorkerDeps, say: (text: string) => void): Promise<string> {
  const dir = join(d.root, "project");
  await mkdir(d.root, { recursive: true });
  if (t.snapshot) {
    say("Restoring the saved environment…");
    const file = join(tmpdir(), "bitpull-snapshot.tgz");
    await d.download(t.snapshot.url, file);
    await sh("tar", ["-xzf", file, "-C", d.root], d.root);
    await rm(file, { force: true });
  }
  const have = await exists(join(dir, ".git"));
  if (t.source.kind === "github") {
    useGithubToken(t.source.token);
    const url = `https://github.com/${t.source.repo}.git`;
    if (have) {
      await git(dir, "remote", "set-url", "origin", url);
      await gitNet(dir, "fetch", "--quiet", "origin", t.source.branch);
      await git(dir, "checkout", "--quiet", "-B", t.source.branch, `origin/${t.source.branch}`);
    } else {
      say(`Cloning ${t.source.repo} (${t.source.branch})…`);
      await gitNet(d.root, "clone", "--quiet", "--branch", t.source.branch, url, dir);
    }
  } else if (t.source.kind === "git") {
    // The address with the person's token is given to each command that needs it, never kept in the project's settings.
    if (have) {
      await git(dir, "fetch", "--quiet", t.source.cloneUrl, `+refs/heads/${t.source.branch}:refs/remotes/origin/${t.source.branch}`);
      await git(dir, "checkout", "--quiet", "-B", t.source.branch, `origin/${t.source.branch}`);
    } else {
      say(`Cloning ${t.source.repo} (${t.source.branch})…`);
      await git(d.root, "clone", "--quiet", "--branch", t.source.branch, t.source.cloneUrl, dir);
    }
    await git(dir, "remote", "set-url", "origin", withoutLogin(t.source.cloneUrl));
  } else {
    if (!t.source.url) throw new Error("the project's copy is not available");
    const file = join(tmpdir(), "bitpull-project.bundle");
    await d.download(t.source.url, file);
    if (have) await git(dir, "fetch", "--quiet", file, `+refs/heads/*:refs/heads/*`, "+refs/bitpull/*:refs/bitpull/*").catch(() => git(dir, "fetch", "--quiet", file, `+refs/heads/*:refs/heads/*`));
    else await git(d.root, "clone", "--quiet", file, dir).then(() => git(dir, "fetch", "--quiet", file, "+refs/bitpull/*:refs/bitpull/*").catch(() => ""));
    await git(dir, "checkout", "--quiet", "-f", t.source.branch);
    // The changes the person had not committed yet: back as changes, not as a commit.
    const handoff = await git(dir, "rev-parse", "--verify", "--quiet", "refs/bitpull/handoff").then((x) => x.trim(), () => "");
    if (handoff) {
      await git(dir, "checkout", handoff, "--", ".");
      await git(dir, "reset", "--quiet");
      say("The changes not committed on the computer are here too.");
    }
    await rm(file, { force: true });
  }
  for (const k of ["user.name", "user.email"]) {
    if (!(await git(dir, "config", k).catch(() => ""))) await git(dir, "config", k, k === "user.name" ? "BitPull cloud agent" : "cloud-agent@bitpull.cloud");
  }
  return dir;
}

/** The person's setup commands, or the usual install for the files found (only when not installed yet). */
export async function setupCommands(dir: string, setup: string | null): Promise<string[]> {
  if (setup?.trim()) return setup.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  if ((await exists(join(dir, "package.json"))) && !(await exists(join(dir, "node_modules")))) {
    if (await exists(join(dir, "pnpm-lock.yaml"))) out.push("corepack enable && pnpm install --frozen-lockfile || pnpm install");
    else if (await exists(join(dir, "yarn.lock"))) out.push("corepack enable && yarn install");
    else out.push(await exists(join(dir, "package-lock.json")) ? "npm ci || npm install" : "npm install");
  }
  if ((await exists(join(dir, "requirements.txt"))) && !(await exists(join(dir, ".venv")))) out.push("python3 -m venv .venv && .venv/bin/pip install -r requirements.txt");
  return out;
}

/** The agent's work committed on its branch; pushed (GitHub) or uploaded as a copy. Returns the result. */
async function deliver(t: CloudTask, d: WorkerDeps, dir: string, summary: string, rep: Reporter): Promise<Record<string, unknown>> {
  await git(dir, "checkout", "--quiet", "-B", t.branchName);
  await git(dir, "add", "-A");
  const pending = (await git(dir, "status", "--porcelain")).trim();
  if (pending) await git(dir, "commit", "--quiet", "-m", `BitPull cloud agent: ${(summary.split("\n")[0] || t.title).slice(0, 120)}`);
  const result: Record<string, unknown> = { branch: t.branchName, summary: summary.slice(0, 4000) };
  if (t.source.kind === "github") {
    await gitNet(dir, "push", "--quiet", "--force-with-lease", "origin", `${t.branchName}:refs/heads/${t.branchName}`);
    rep.say("pushed", {}, `· pushed ${t.branchName}`);
    if (t.createPr) {
      const token = githubToken ?? "";
      const head = { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "user-agent": "BitPull", "content-type": "application/json" };
      const [owner] = t.source.repo.split("/");
      const found = (await d.http(`https://api.github.com/repos/${t.source.repo}/pulls?head=${owner}:${encodeURIComponent(t.branchName)}&state=open`, { headers: head }).then((r) => r.json()).catch(() => [])) as { html_url?: string }[];
      if (Array.isArray(found) && found[0]?.html_url) result.prUrl = found[0].html_url;
      else {
        const res = await d.http(`https://api.github.com/repos/${t.source.repo}/pulls`, {
          method: "POST",
          headers: head,
          body: JSON.stringify({ title: t.title.slice(0, 200), head: t.branchName, base: t.source.branch, body: `${summary.slice(0, 60_000)}\n\n---\nMade by a BitPull cloud agent (${t.modelName}).` }),
        });
        const pr = (await res.json().catch(() => ({}))) as { html_url?: string; message?: string };
        if (pr.html_url) {
          result.prUrl = pr.html_url;
          rep.say("notice", {}, `Pull request: ${pr.html_url}`);
        } else rep.say("error", {}, `! pull request: ${pr.message ?? res.status}`);
      }
    }
  } else if (t.source.kind === "git") {
    // To the address itself, with the token: the project's own git hooks do not run with it.
    await git(dir, "-c", "core.hooksPath=/dev/null", "push", "--quiet", "--force", t.source.cloneUrl, `${t.branchName}:refs/heads/${t.branchName}`);
    rep.say("pushed", {}, `· pushed ${t.branchName}`);
    if (t.createPr) {
      const url = await openRequestOn(d, t.source, { title: t.title.slice(0, 200), head: t.branchName, base: t.source.branch, body: `${summary.slice(0, 60_000)}\n\n---\nMade by a BitPull cloud agent (${t.modelName}).` }).catch((err: Error) => {
        rep.say("error", {}, `! merge request: ${err.message}`);
        return null;
      });
      if (url) {
        result.prUrl = url;
        rep.say("notice", {}, `Merge request: ${url}`);
      }
    }
  } else {
    const file = join(tmpdir(), "bitpull-result.bundle");
    await git(dir, "bundle", "create", file, t.branchName);
    rep.result = { ...result, copy: true };
    await rep.flush();
    if (rep.copyUrl) {
      await d.upload(rep.copyUrl, file);
      rep.say("notice", {}, "The result is ready: bring it back from the app (Bring back).");
    }
    await rm(file, { force: true });
  }
  return result;
}

async function installGh(): Promise<string> {
  const where = join(homedir(), ".bitpull", "gh");
  const bin = join(where, "bin", "gh");
  if (await exists(bin)) return bin;
  await mkdir(where, { recursive: true });
  const v = "2.63.0";
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  const file = join(tmpdir(), "gh.tgz");
  await download(`https://github.com/cli/cli/releases/download/v${v}/gh_${v}_linux_${arch}.tar.gz`, file);
  await sh("tar", ["-xzf", file, "-C", where, "--strip-components=1"], where);
  return bin;
}

export async function runCloudWorker(d: WorkerDeps): Promise<number> {
  const t = (await d.client.cloud("GET", "/machine/task")) as CloudTask;
  const rep = new Reporter(d.client);
  const timer = setInterval(() => void rep.flush(), d.beatMs ?? 3000);
  timer.unref?.();
  const note = (text: string) => rep.say("setup", {}, text);
  const env = t.env ?? {};
  setProjectEnv(env);
  rep.hide = Object.values(env).filter((v) => v.length >= 6).sort((a, b) => b.length - a.length);
  const mode = t.mode ?? "auto";
  const refresh = t.source.kind === "github" ? setInterval(() => void d.client.cloud("POST", "/machine/github-token").then((r: { token: string }) => useGithubToken(r.token)).catch(() => undefined), 45 * 60_000) : null;
  refresh?.unref?.();
  try {
    const dir = await prepareProject(t, d, note);
    for (const cmd of await setupCommands(dir, t.setup)) {
      note(`$ ${cmd}`);
      const out = await sh("bash", ["-lc", cmd], dir, cleanEnv()).catch((err: Error) => `failed: ${err.message}`);
      if (out.trim()) note(out.trim().slice(-3000));
    }
    if (t.saveSnapshot) {
      const file = join(tmpdir(), "bitpull-snapshot-out.tgz");
      await sh("tar", ["-czf", file, "-C", d.root, "project"], d.root);
      const size = (await stat(file)).size;
      if (size > t.saveSnapshot.maxBytes) note(`The environment is ${Math.round(size / 1e6)} MB: too big for a snapshot, not saved.`);
      else {
        await d.upload(t.saveSnapshot.url, file);
        rep.snapshotBytes = size;
      }
      await rm(file, { force: true });
    }
    const pm = new ProjectManager({ config: { ...d.config, folders: [dir], terminal: { enabled: true }, subagents: t.subagents ?? { choice: "same" } }, client: d.client as CoordinatorClient, save: async () => {} } as never, { notify: () => {}, keepAwake: () => () => {}, ...d.projects });
    const v = (await pm.open({ folder: dir, model: t.model, modelName: t.modelName, paid: t.paid, rented: t.rented, placement: "auto", mode, remoteConfirmed: true, background: true, workspace: "folder" })) as { id: string };
    let message = firstMessage(t);
    let prUrl: string | null = null;
    for (;;) {
      rep.status = "running";
      await pm.send({ id: v.id, text: message });
      await driveAgent(pm, v.id, { mode, yes: mode === "auto", say: rep.say, signal: rep.stop.signal });
      const st = (await pm.state({ id: v.id, after: 0 })) as { events: { kind: string; text?: string }[] };
      const summary = rep.clean([...st.events].reverse().find((e) => e.kind === "assistant")?.text?.trim() ?? "");
      const result = await deliver(t, d, dir, summary, rep).catch((err: Error) => {
        rep.say("error", {}, `! ${err.message}`);
        return null;
      });
      if (result) rep.result = result;
      prUrl = (result?.prUrl as string | undefined) ?? prUrl;
      if (rep.stop.signal.aborted) break;
      if (t.autopilot && prUrl) {
        rep.status = "autopilot";
        await rep.flush();
        const ghBin = d.gh ? null : await installGh().catch(() => null);
        const gh: Gh | undefined = d.gh ?? (ghBin ? (args, cwd, input) => new Promise((resolve, reject) => {
          const p = execFile(ghBin, args, { cwd, env: { ...process.env, ...(githubToken ? { GH_TOKEN: githubToken } : {}), GH_PROMPT_DISABLED: "1" }, maxBuffer: 32 * 1024 * 1024 }, (err, out, e) => (err ? reject(new Error(String(e || err.message).slice(0, 600))) : resolve(String(out))));
          if (input !== undefined) p.stdin?.end(input);
        }) : undefined);
        if (gh) await runAutopilot(pm, { folder: dir, pr: prUrl, model: t.model, modelName: t.modelName, paid: t.paid, rented: t.rented, own: false, mode, yes: mode === "auto", netGit: (cwd, args) => gitNet(cwd, ...args), hours: t.maxHours, say: rep.say, signal: rep.stop.signal, gh }).catch((err: Error) => rep.say("error", {}, `! autopilot: ${err.message}`));
        else rep.say("error", {}, "! autopilot: GitHub's CLI could not be installed");
        break;
      }
      // Waiting for the person's next message (the server stops the machine after the idle minutes).
      rep.status = "waiting";
      await rep.flush();
      while (!rep.inbox.length && !rep.stop.signal.aborted) await new Promise((r) => setTimeout(r, d.beatMs ?? 3000));
      if (rep.stop.signal.aborted) break;
      message = rep.inbox.splice(0).join("\n\n");
    }
    await rep.flush();
    await d.client.cloud("POST", "/machine/done", { status: "finished" });
    return 0;
  } catch (err) {
    rep.say("error", {}, `! ${(err as Error).message}`);
    await rep.flush();
    await d.client.cloud("POST", "/machine/done", { status: "error", error: (err as Error).message }).catch(() => undefined);
    return 1;
  } finally {
    clearInterval(timer);
    if (refresh) clearInterval(refresh);
  }
}

/** The command on the machine: token and address from its environment, which is then cleared. */
export async function cloudWorkerMain(): Promise<number> {
  const token = process.env.BITPULL_TOKEN;
  if (!token || !process.env.BITPULL_CLOUD_AGENT) throw new Error("bitpull cloud-worker runs only on a BitPull cloud machine.");
  delete process.env.BITPULL_TOKEN;
  const cfg = await loadConfig();
  cfg.token = token;
  const root = process.env.BITPULL_CLOUD_ROOT ?? "/workspace";
  return runCloudWorker({ client: new CoordinatorClient(cfg.coordinatorUrl, token), root, download, upload, http: fetch, config: cfg });
}

/** A merge/pull request on GitLab, Bitbucket or Azure DevOps, with the token the task brought (2026-12-11). */
export async function openRequestOn(d: Pick<WorkerDeps, "http">, src: { host: "gitlab" | "bitbucket" | "azure"; repo: string; token: string }, o: { title: string; head: string; base: string; body: string }): Promise<string> {
  const headers = { authorization: `Bearer ${src.token}`, "content-type": "application/json", accept: "application/json" };
  const post = async (url: string, body: unknown) => {
    const res = await d.http(url, { method: "POST", headers, body: JSON.stringify(body) });
    const j = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok) throw new Error(String(j.message ?? j.error?.message ?? res.status).slice(0, 200));
    return j;
  };
  if (src.host === "gitlab") {
    const j = await post(`https://gitlab.com/api/v4/projects/${encodeURIComponent(src.repo)}/merge_requests`, { source_branch: o.head, target_branch: o.base, title: o.title, description: o.body });
    return String(j.web_url ?? "");
  }
  if (src.host === "bitbucket") {
    const j = await post(`https://api.bitbucket.org/2.0/repositories/${src.repo}/pullrequests`, { title: o.title, description: o.body, source: { branch: { name: o.head } }, destination: { branch: { name: o.base } } });
    return String(j.links?.html?.href ?? "");
  }
  const [org, project, name] = src.repo.split("/");
  const base = `https://dev.azure.com/${encodeURIComponent(org!)}/${encodeURIComponent(project!)}/_apis/git/repositories/${encodeURIComponent(name!)}`;
  const j = await post(`${base}/pullrequests?api-version=7.1`, { sourceRefName: `refs/heads/${o.head}`, targetRefName: `refs/heads/${o.base}`, title: o.title, description: o.body.slice(0, 4000) });
  return `https://dev.azure.com/${org}/${project}/_git/${name}/pullrequest/${j.pullRequestId}`;
}
