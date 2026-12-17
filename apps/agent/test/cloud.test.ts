import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bringBack, githubRepo, makeBundle, parseEnv, startCloudAgent } from "../src/cloud.js";
import { setProjectEnv } from "../src/projects.js";
import { firstMessage, githubGitEnv, prepareProject, runCloudWorker, setupCommands, useGithubToken, withoutLogin, type CloudTask } from "../src/cloudworker.js";

const g = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" }).toString();

function project() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-cloud-")));
  g(root, "init", "-q", "-b", "main");
  g(root, "config", "user.email", "t@example.com");
  g(root, "config", "user.name", "T");
  writeFileSync(join(root, "app.txt"), "v1\n");
  g(root, "add", "-A");
  g(root, "commit", "-qm", "first");
  g(root, "checkout", "-q", "-b", "feat");
  return root;
}

/** The server, as the person's computer and the machine see it: copies in a folder, a task, beats. */
function fakeServer(over: Partial<CloudTask> = {}) {
  const store = realpathSync(mkdtempSync(join(tmpdir(), "bp-cloud-store-")));
  const beats: any[] = [];
  const started: any[] = [];
  let inbox: string[] = [];
  const control = { stop: false };
  let task: CloudTask | null = null;
  let result: any = null;
  const client = {
    cloud: async (method: string, path: string, body?: any): Promise<any> => {
      if (method === "POST" && path === "") {
        started.push(body);
        task = { id: "a1", title: "t", prompt: body.prompt, context: body.context ?? null, model: "m", modelName: "m", paid: false, rented: false, source: { kind: "bundle", branch: body.source.branch, url: "store://project", repo: null }, snapshot: null, saveSnapshot: null, setup: "", createPr: false, autopilot: false, branchName: "bitpull/cloud-a1", maxHours: 1, ...over };
        return { id: "a1", upload: "store://project" };
      }
      if (path === "/a1/uploaded") return { ok: true };
      if (path === "/machine/task") return task;
      if (path === "/machine/beat") {
        beats.push(body);
        if (body.result) result = { ...(result ?? {}), ...body.result };
        const messages = inbox;
        inbox = [];
        return { messages, stop: control.stop, ...(body.result?.copy ? { copyUrl: "store://result" } : {}) };
      }
      if (path === "/machine/done") return { ok: true };
      if (path === "/a1/result") return { branch: result?.branch ?? null, prUrl: null, bundleUrl: "store://result" };
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
  const file = (url: string) => join(store, url.replace("store://", ""));
  return {
    client, beats, started, control,
    say: (t: string) => inbox.push(t),
    put: async (url: string, f: string) => copyFileSync(f, file(url)),
    get: async (url: string, f: string) => copyFileSync(file(url), f),
  };
}

describe("cloud agents on the person's computer and on the machine", () => {
  it("reads the GitHub repository of a folder", async () => {
    const root = project();
    expect(await githubRepo(root)).toBe(null);
    g(root, "remote", "add", "origin", "git@github.com:ann/shop.git");
    expect(await githubRepo(root)).toBe("ann/shop");
  });

  it("a copy carries the branch and the changes not committed, without touching the person's files", async () => {
    const root = project();
    writeFileSync(join(root, "app.txt"), "v2 not committed\n");
    writeFileSync(join(root, "new.txt"), "untracked\n");
    const before = g(root, "status", "--porcelain");
    const b = await makeBundle(root);
    expect(b.branch).toBe("feat");
    expect(g(root, "status", "--porcelain")).toBe(before);
    expect(g(root, "for-each-ref", "refs/bitpull")).toBe("");
    expect(g(root, "bundle", "list-heads", b.file)).toContain("refs/bitpull/handoff");
    await b.cleanup();
  });

  it("handoff: the machine works on the copy with the conversation, answers a message, and the result comes back as a branch", async () => {
    const root = project();
    writeFileSync(join(root, "app.txt"), "v2 not committed\n");
    const srv = fakeServer();
    const start = await startCloudAgent(srv.client, { folder: root, prompt: "add a page", model: "m", from: "copy", context: "## You\nmake it blue" }, srv.put);
    expect(start).toMatchObject({ id: "a1", from: "copy" });
    expect(srv.started[0].source).toMatchObject({ kind: "bundle", branch: "feat" });

    const machineRoot = realpathSync(mkdtempSync(join(tmpdir(), "bp-cloud-machine-")));
    const asked: string[] = [];
    let round = 0;
    const done = runCloudWorker({
      client: srv.client, root: machineRoot, download: srv.get, upload: srv.put, http: fetch, beatMs: 20, config: { folders: [], lending: { sandbox: "auto" } } as never,
      projects: {
        model: async (r) => {
          const turns = r.messages.filter((m) => m.role === "assistant").length;
          const last = r.messages.at(-1)!.content;
          if (r.messages.filter((m) => m.role === "user").length === 1 && turns === 0) asked.push(r.messages.find((m) => m.role === "user")!.content);
          if (/also a footer/.test(last)) { round = 2; return { content: JSON.stringify({ action: "write_file", path: "footer.txt", content: "footer\n" }) }; }
          if (round === 0 && turns === 0) return { content: JSON.stringify({ action: "write_file", path: "page.txt", content: "page\n" }) };
          return { content: JSON.stringify({ action: "done", message: round === 2 ? "Footer added." : "Page added." }) };
        },
        modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }),
      },
    });
    // After the first round, the person writes again; then the machine is told to stop by the person.
    for (let i = 0; i < 400 && !srv.beats.some((b) => b.status === "waiting"); i++) await new Promise((r) => setTimeout(r, 20));
    srv.say("also a footer");
    for (let i = 0; i < 400 && srv.beats.filter((b) => b.result?.summary === "Footer added.").length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(asked[0]).toContain("make it blue");
    expect(asked[0]).toContain("add a page");
    // The machine keeps waiting for messages: the test stops here, like the server does after the idle minutes.
    const back = await bringBack(srv.client, root, "a1", srv.get);
    expect(back.branch).toBe("bitpull/cloud-a1");
    expect(g(root, "show", "bitpull/cloud-a1:page.txt")).toBe("page\n");
    expect(g(root, "show", "bitpull/cloud-a1:footer.txt")).toBe("footer\n");
    expect(g(root, "show", "bitpull/cloud-a1:app.txt")).toBe("v2 not committed\n");
    // The person's branch and files did not move.
    expect(g(root, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("feat");
    expect(readFileSync(join(root, "app.txt"), "utf8")).toBe("v2 not committed\n");
    srv.control.stop = true;
    expect(await done).toBe(0);
  }, 30_000);

  it("the person's variables reach the project's commands and no report; GitHub's token reaches only git towards GitHub", async () => {
    const root = project();
    const srv = fakeServer({ setup: "echo VAR=$TEST_KEY; env", env: { TEST_KEY: "s3cret-value" }, mode: "edits" });
    await startCloudAgent(srv.client, { folder: root, prompt: "add", model: "m", from: "copy" }, srv.put);
    useGithubToken("ghs_private");
    const turns: string[] = [];
    srv.control.stop = false;
    const done = runCloudWorker({
      client: srv.client, root: realpathSync(mkdtempSync(join(tmpdir(), "bp-cloud-env-"))), download: srv.get, upload: srv.put, http: fetch, beatMs: 20, config: { folders: [], lending: { sandbox: "auto" } } as never,
      projects: {
        model: async (r) => {
          turns.push(r.messages.at(-1)!.content);
          return { content: JSON.stringify(turns.length === 1 ? { action: "run", command: "echo hi > ran.txt" } : { action: "done", message: "the key is s3cret-value" }) };
        },
        modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }),
      },
    });
    for (let i = 0; i < 400 && !srv.beats.some((b) => b.status === "waiting"); i++) await new Promise((r) => setTimeout(r, 20));
    srv.control.stop = true;
    expect(await done).toBe(0);
    const said = JSON.stringify(srv.beats);
    expect(said).toContain("VAR=•••");
    expect(said).not.toContain("s3cret-value");
    expect(said).not.toContain("ghs_private");
    expect(Buffer.from(said).toString()).not.toContain(Buffer.from("x-access-token:ghs_private").toString("base64"));
    // Started by a webhook: its commands are refused.
    expect(turns[0]).toContain("TEST_KEY");
    expect(turns[0]).not.toContain("s3cret-value");
    expect(turns[1]).not.toContain("exit code 0");
    expect(process.env.GH_TOKEN).not.toBe("ghs_private");
    const env = githubGitEnv();
    const seen = execFileSync("git", ["config", "--get-urlmatch", "http.extraheader", "https://github.com/ann/shop.git"], { cwd: root, env: { ...process.env, ...env } }).toString();
    expect(seen).toContain("basic");
    expect(() => execFileSync("git", ["ls-remote", "ext::sh -c 'echo no'"], { cwd: root, env: { ...process.env, ...env }, stdio: "pipe" })).toThrow(/not allowed/);
    setProjectEnv({});
  }, 30_000);

  it("a token in a repository's address does not stay in the project's settings", async () => {
    expect(withoutLogin("https://oauth2:tok@gitlab.com/a/b.git")).toBe("https://gitlab.com/a/b.git");
    expect(withoutLogin("https://gitlab.com/a/b.git")).toBe("https://gitlab.com/a/b.git");
    const root = project();
    g(root, "checkout", "-q", "main");
    const at = realpathSync(mkdtempSync(join(tmpdir(), "bp-cloud-gl-")));
    const t = { source: { kind: "git", host: "gitlab", repo: "a/b", branch: "main", cloneUrl: root, token: "t" } } as CloudTask;
    const d = { root: at, download: async () => undefined } as never;
    const dir = await prepareProject(t, d, () => undefined);
    writeFileSync(join(root, "app.txt"), "v9\n");
    g(root, "commit", "-qam", "later");
    await prepareProject(t, d, () => undefined);
    expect(readFileSync(join(dir, "app.txt"), "utf8")).toBe("v9\n");
  });

  it("reads variables written as in a .env file", () => {
    expect(parseEnv('# note\nA=1\nexport B="two words"\nC=x=y\n')).toEqual({ A: "1", B: "two words", C: "x=y" });
    expect(() => parseEnv("not a line")).toThrow("not a line");
    expect(() => parseEnv("my-key=topsecret")).toThrow(/^(?!.*topsecret)/);
  });

  it("prepares the environment by the files it finds, and puts the conversation before the request", async () => {
    const root = project();
    writeFileSync(join(root, "package.json"), "{}");
    writeFileSync(join(root, "package-lock.json"), "{}");
    expect(await setupCommands(root, null)).toEqual(["npm ci || npm install"]);
    expect(await setupCommands(root, "make deps\n\n make test")).toEqual(["make deps", "make test"]);
    const t = { context: "earlier", prompt: "do it", source: { kind: "github", repo: "a/b", branch: "main", token: null }, branchName: "bitpull/cloud-x", createPr: true } as CloudTask;
    const m = firstMessage(t);
    expect(m.indexOf("earlier")).toBeLessThan(m.indexOf("do it"));
    expect(m).toContain("opens a pull request");
  });
});
