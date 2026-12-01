import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlServer } from "../src/control.js";
import type { ProjectOptions } from "../src/projects.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bp-gitai-")));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString();
  g("init", "-q", "-b", "main");
  g("config", "user.email", "test@example.com");
  g("config", "user.name", "Test");
  writeFileSync(join(dir, "a.txt"), "one\n");
  g("add", "-A");
  g("commit", "-qm", "feat: first file");
  return { dir, g };
}

async function start(dir: string, replies: string[]) {
  const asked: { system: string; content: string; placement: string }[] = [];
  const model: ProjectOptions["model"] = async (r) => {
    asked.push({ system: r.system, content: r.messages.at(-1)!.content, placement: r.placement });
    return { content: replies.shift() ?? "", cost: 0.25 };
  };
  const config = { folders: [dir], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" } };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }) } });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body: unknown) => {
    const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { api, asked };
}

describe("git with the chosen model", () => {
  it("writes a commit message from the staged diff in the project's style, never with keys or .env files", async () => {
    const { dir, g } = repo();
    writeFileSync(join(dir, "a.txt"), "one\ntwo sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n");
    writeFileSync(join(dir, ".env"), "SECRET=1\n");
    g("add", "a.txt");
    const p = await start(dir, ["```\nfeat: add the second line\n```"]);
    const r = await p.api("/api/projects/commit-message", { folder: dir, model: "m", placement: "mine" });
    expect(r.body).toEqual({ message: "feat: add the second line", staged: true, cost: 0.25 });
    expect(p.asked[0]!.content).toContain("feat: first file");
    expect(p.asked[0]!.content).toContain("two");
    expect(p.asked[0]!.content).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(p.asked[0]!.content).not.toContain("SECRET");
  });

  it("with nothing staged describes every change, and says when there is nothing", async () => {
    const { dir } = repo();
    const p = await start(dir, ["fix: x"]);
    expect((await p.api("/api/projects/commit-message", { folder: dir, model: "m", placement: "mine" })).body.error).toBe("git_nothing_to_commit");
    writeFileSync(join(dir, "new.txt"), "hello\n");
    const r = await p.api("/api/projects/commit-message", { folder: dir, model: "m", placement: "mine" });
    expect(r.body).toMatchObject({ message: "fix: x", staged: false });
    expect(p.asked[0]!.content).toContain("new.txt");
  });

  it("sends code to a model outside the computer only with the person's yes, and only for authorised folders", async () => {
    const { dir } = repo();
    writeFileSync(join(dir, "a.txt"), "changed\n");
    const p = await start(dir, ["x"]);
    expect((await p.api("/api/projects/commit-message", { folder: dir, model: "paid", paid: true })).body.error).toBe("project_needs_remote_confirmation");
    expect(p.asked).toHaveLength(0);
    expect((await p.api("/api/projects/commit-message", { folder: tmpdir(), model: "m" })).body.error).toBe("project_folder_not_authorised");
    expect((await p.api("/api/projects/commit-message", { folder: dir, model: "paid", paid: true, remoteConfirmed: true })).status).toBe(200);
    expect(p.asked[0]!.placement).toBe("auto");
  });

  it("resolves a merge conflict into a proposal, which is refused if markers are left", async () => {
    const { dir, g } = repo();
    g("checkout", "-qb", "other");
    writeFileSync(join(dir, "a.txt"), "one from other\n");
    g("commit", "-qam", "other change");
    g("checkout", "-q", "main");
    writeFileSync(join(dir, "a.txt"), "one from main\n");
    g("commit", "-qam", "main change");
    try {
      g("merge", "other");
    } catch {
      /* the conflict is expected */
    }
    const conflicted = readFileSync(join(dir, "a.txt"), "utf8");
    expect(conflicted).toContain("<<<<<<<");
    const p = await start(dir, ["```\none from main and other\n```", "<<<<<<< HEAD\nstill\n=======\nx\n>>>>>>> other\n"]);
    const r = await p.api("/api/projects/resolve-conflict", { folder: dir, path: "a.txt", model: "m", placement: "mine" });
    expect(r.body).toMatchObject({ path: "a.txt", before: conflicted, after: "one from main and other\n" });
    // Nothing is written by the server: the page shows it and the person keeps it.
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe(conflicted);
    expect((await p.api("/api/projects/resolve-conflict", { folder: dir, path: "a.txt", model: "m", placement: "mine" })).body.error).toBe("git_conflict_not_resolved");
    writeFileSync(join(dir, "b.txt"), "no conflict\n");
    expect((await p.api("/api/projects/resolve-conflict", { folder: dir, path: "b.txt", model: "m", placement: "mine" })).body.error).toBe("git_no_conflict");
  });
});

describe("Cmd+K with the chosen model (VS Code)", () => {
  it("rewrites a selection of an authorised folder, keys masked, with the person's yes for a model outside", async () => {
    const { dir } = repo();
    writeFileSync(join(dir, "a.ts"), "const x = 1;\n");
    const asked: string[] = [];
    const { ProjectManager } = await import("../src/projects.js");
    const pm = new ProjectManager({ config: { folders: [dir], lending: {} }, client: {} } as never, { model: async (r) => (asked.push(r.messages[0]!.content), { content: "```ts\nconst x: number = 1;\n```", cost: 0.1 }) });
    const r = await pm.inlineEdit({ folder: dir, path: "a.ts", selection: "const x = 1; // sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", instruction: "add a type", model: "m", placement: "mine" });
    expect(r).toEqual({ path: "a.ts", replacement: "const x: number = 1;", cost: 0.1 });
    expect(asked[0]).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    await expect(pm.inlineEdit({ folder: dir, path: "a.ts", selection: "x", instruction: "y", model: "paid", paid: true })).rejects.toThrow("project_needs_remote_confirmation");
    await expect(pm.inlineEdit({ folder: tmpdir(), path: "a.ts", selection: "x", instruction: "y", model: "m" })).rejects.toThrow("project_folder_not_authorised");
  });
});
