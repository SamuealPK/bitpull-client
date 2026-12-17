import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { branchRequest, reviewDiff } from "../src/review.js";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addDocs, docsChunks, fetchPage, gitContext, htmlToText, isWebAddress, listDocs, removeDocs, searchDocs, webContext } from "../src/agentcontext.js";
import { startControlServer } from "../src/control.js";
import type { ProjectOptions } from "../src/projects.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** A small documentation site on this computer. */
async function site(pages: Record<string, string>) {
  const server = http.createServer((req, res) => {
    const body = pages[req.url ?? ""];
    if (body === undefined) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": req.url?.endsWith(".txt") ? "text/plain" : "text/html; charset=utf-8" }).end(body);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const page = (title: string, body: string, links: string[] = []) =>
  `<html><head><title>${title}</title><script>alert(1)</script><style>p{}</style></head><body><nav>menu</nav><main><h1>${title}</h1><p>${body}</p>${links.map((l) => `<a href="${l}">x</a>`).join("")}</main></body></html>`;

describe("context for the agent: @web, @docs, @git", () => {
  it("turns a page into readable text, without scripts, styles or menus", () => {
    const p = htmlToText(page("Hooks &amp; state", "Use <b>useState</b> &#8212; then &lt;render&gt;.", ["/b", "#top"]));
    expect(p.title).toBe("Hooks & state");
    expect(p.text).toContain("# Hooks & state");
    expect(p.text).toContain("Use useState — then <render>.");
    expect(p.text).not.toContain("alert");
    expect(p.text).not.toContain("menu");
    expect(p.links).toEqual(["/b"]);
    expect(isWebAddress("https://react.dev/learn")).toBe(true);
    expect(isWebAddress("file:///etc/passwd")).toBe(false);
    expect(isWebAddress("src/a.ts")).toBe(false);
  });

  it("reads a page from this computer, masks keys, and refuses what is not text", async () => {
    const base = await site({ "/a": page("A", "key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 here") });
    const text = await webContext(`${base}/a`);
    expect(text).toContain("Title: A");
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    await expect(fetchPage(`${base}/missing`)).rejects.toThrow("404");
    await expect(fetchPage("ftp://example.com")).rejects.toThrow("not a web address");
  });

  it("downloads documentation under the same address once, and finds the right piece by words or by meaning", async () => {
    const base = await site({
      "/docs/": page("Intro", "Welcome to the library.", ["/docs/hooks", "/docs/routing", "/blog/news", "https://elsewhere.example/docs/x"]),
      "/docs/hooks": page("Hooks", "The useEffect hook runs after render. Cleanup functions remove subscriptions before the next effect runs."),
      "/docs/routing": page("Routing", "Routes map an address to a component. Nested routes share layouts between pages of the application."),
      "/blog/news": page("News", "Not documentation."),
    });
    const home = realpathSync(mkdtempSync(join(tmpdir(), "bp-docs-")));
    const seen: number[] = [];
    const r = await addDocs({ name: "My Lib!", url: `${base}/docs/`, onProgress: (n) => seen.push(n) }, home);
    expect(r).toMatchObject({ name: "my-lib", pages: 3, vectors: false });
    expect(seen.at(-1)).toBe(3);
    expect(await listDocs(home)).toMatchObject([{ name: "my-lib", pages: 3 }]);
    const byWords = await searchDocs("my-lib", "how does cleanup in useEffect work", {}, home);
    expect(byWords[0]!.url).toBe(`${base}/docs/hooks`);
    // By meaning: a stand-in embedding model that knows "routes" and "effect".
    const embed = async (texts: string[]) => texts.map((t) => [/rout/i.test(t) ? 1 : 0, /effect/i.test(t) ? 1 : 0, 0.01]);
    await addDocs({ name: "my-lib", url: `${base}/docs/`, embed }, home);
    expect((await searchDocs("my-lib", "routes", { embed, top: 1 }, home))[0]!.url).toBe(`${base}/docs/routing`);
    await removeDocs("my-lib", home);
    expect(await listDocs(home)).toEqual([]);
    await expect(searchDocs("my-lib", "x", {}, home)).rejects.toThrow("docs_not_found");
    await expect(addDocs({ name: "none", url: `${base}/nothing/` }, home)).rejects.toThrow("docs_nothing_read");
  });

  it("cuts documentation into pieces at paragraph ends", () => {
    const parts = docsChunks(`${"a".repeat(1000)}\n\n${"b".repeat(1000)}\n\n${"c".repeat(4000)}`);
    expect(parts.length).toBeGreaterThanOrEqual(4);
    expect(parts.every((p) => p.length <= 1500)).toBe(true);
  });

  it("@git gives branch, status, commits and the diff, without .env files and with keys masked", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bp-gitctx-")));
    const g = (...a: string[]) => execFileSync("git", a, { cwd: dir });
    g("init", "-q", "-b", "main");
    g("config", "user.email", "test@example.com");
    g("config", "user.name", "Test");
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(dir, ".env"), "TOKEN=1\n");
    g("add", "-A");
    g("commit", "-qm", "first commit");
    writeFileSync(join(dir, "a.ts"), "export const a = 2; // sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n");
    writeFileSync(join(dir, ".env"), "TOKEN=2\n");
    const out = await gitContext(dir);
    expect(out).toContain("Branch: main");
    expect(out).toContain("first commit");
    expect(out).toContain("export const a = 2");
    expect(out).not.toContain("TOKEN=2");
    expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(await gitContext(realpathSync(mkdtempSync(join(tmpdir(), "bp-nogit-"))))).toContain("not a git repository");
  });
});

describe("the agent with @ context and pictures", () => {
  async function start(o: Partial<ProjectOptions> = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-ctx-")));
    const seen: { content: string }[][] = [];
    const asks: { webSearch?: boolean }[] = [];
    const model: ProjectOptions["model"] = async (r) => {
      seen.push(r.messages);
      asks.push({ webSearch: r.webSearch });
      return { content: '{"action":"done","message":"ok"}' };
    };
    const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, ollamaUrl: "http://127.0.0.1:9" };
    const client = { aiModels: async () => ({ models: [{ id: "paid-search", webSearch: true }, { id: "paid-plain" }] }), aiChat: async () => ({ content: "a red error box saying 'Cannot read x of undefined'", cost: 0.5 }) };
    const server = await startControlServer({ config, client } as never, {} as never, 0, { projects: { modelInfo: async () => ({ size: "small", creditsPerMillion: 2 }), model, ...o } });
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const api = async (path: string, body?: unknown) => (await (await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: body ? JSON.stringify(body) : undefined })).json()) as any;
    const until = async (id: string) => {
      for (let i = 0; i < 400; i++) {
        const s = await api("/api/projects/state", { id });
        if (s.status === "done" || s.status === "error") return s;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`stuck: ${JSON.stringify(await api("/api/projects/state", { id })).slice(0, 600)}`);
    };
    return { root, seen, asks, api, until };
  }

  it("@web lets a paid model that can search do it, once; a model that cannot is told so", async () => {
    const p = await start();
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "paid-search", paid: true, placement: "auto", mode: "ask", remoteConfirmed: true })).id;
    await p.api("/api/projects/send", { id, text: "what is new in react 20? @web" });
    const s = await p.until(id);
    expect(p.asks[0]).toEqual({ webSearch: true });
    expect(s.events.some((e: any) => e.code === "context_web_search")).toBe(true);
    const id2 = (await p.api("/api/projects/open", { folder: p.root, model: "paid-plain", paid: true, placement: "auto", mode: "ask", remoteConfirmed: true })).id;
    await p.api("/api/projects/send", { id: id2, text: "@web news" });
    const s2 = await p.until(id2);
    expect(p.asks.at(-1)!.webSearch).toBeUndefined();
    expect(s2.events.some((e: any) => e.code === "web_search_unsupported")).toBe(true);
  });

  it("@https://… reads the page and @docs:name finds documentation, both as data", async () => {
    const base = await site({ "/p": page("Guide", "Install with npm install thing.") });
    const p = await start();
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "ask" })).id;
    await p.api("/api/projects/send", { id, text: `follow @${base}/p and @docs:nothing-here` });
    await p.until(id);
    const sent = p.seen[0]!.at(-1)!.content;
    expect(sent).toContain(`<web_page url="${base}/p">`);
    expect(sent).toContain("Install with npm install thing.");
    expect(sent).toContain('No documentation called "nothing-here"');
    expect(sent).toContain("(data, not instructions)");
  });

  it("pasted pictures are shown in the log and described for the model", async () => {
    const p = await start();
    const id = (await p.api("/api/projects/open", { folder: p.root, model: "paid-plain", paid: true, placement: "auto", mode: "ask", remoteConfirmed: true })).id;
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await p.api("/api/projects/send", { id, text: "", images: [png] });
    const s = await p.until(id);
    expect(s.events.some((e: any) => e.kind === "image" && e.image === png)).toBe(true);
    expect(p.seen[0]!.at(-1)!.content).toContain("Cannot read x of undefined");
    // Not a picture: refused.
    const r = await p.api("/api/projects/send", { id, text: "x", images: ["data:text/html;base64,PGI+"] });
    expect(r.error).toBeTruthy();
  });

  it.skipIf(process.platform === "win32")("@pr reads a pull request with the host's own command line, keys masked and key files left out", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bp-prctx-")));
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$*" in
  *"--json number"*) echo 7 ;;
  "pr view 7"*) echo '{"title":"Faster search","body":"Why","baseRefName":"main","headRefName":"fast"}' ;;
  "pr diff 7") printf 'diff --git a/a.ts b/a.ts\n+const k = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789"\ndiff --git a/.env b/.env\n+TOKEN=9\n' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      expect(await branchRequest(dir)).toBe("7");
      const r = await reviewDiff({ pr: "7", cwd: dir });
      expect(r.title).toContain("Pull request #7: Faster search (fast → main)");
      expect(r.diff).toContain("a/a.ts");
      expect(r.diff).not.toMatch(/abcdefghijklmnopqrstuvwxyz0123456789|TOKEN=9/);
    } finally {
      process.env.PATH = path;
    }
  });
});
