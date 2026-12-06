import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadWebProject } from "../src/webprojects.js";
import { readLink, syncable, syncFolder, WebSyncManager, type WebSyncClient } from "../src/websync.js";

/** BitPull's server as far as sync goes: files, a revision that moves on every change, refusal on a stale base. */
function fakeServer() {
  const id = "11111111-2222-3333-4444-555555555555";
  const files = new Map<string, { data: string; binary: boolean }>([
    ["index.html", { data: "<h1>Hi</h1>", binary: false }],
    ["style.css", { data: "body{}", binary: false }],
  ]);
  let rev = 5;
  const versions: { label: string; files: Map<string, { data: string; binary: boolean }> }[] = [];
  const pushes: { path: string; data: string | null }[][] = [];
  let conflict: { version: number } | null = null;
  const client: WebSyncClient = {
    webProjects: async () => ({ projects: [] }),
    webProject: async () => ({ id, name: "Bakery", kind: "site", site: null, siteUrl: null, chat: [], files: [...files].map(([path, f]) => ({ path, ...f })) }),
    webSyncState: async () => ({ rev, computerRev: null, conflict }),
    webSyncPush: async (_id, base, sent) => {
      pushes.push(sent.map((f) => ({ path: f.path, data: f.data })));
      if (base !== rev) {
        const copy = new Map(files);
        for (const f of sent) f.data === null ? copy.delete(f.path) : copy.set(f.path, { data: f.data, binary: f.binary });
        versions.push({ label: "From the computer", files: copy });
        conflict = { version: versions.length };
        rev += 3;
        throw Object.assign(new Error("sync_conflict"), { status: 409, code: "sync_conflict" });
      }
      for (const f of sent) f.data === null ? files.delete(f.path) : files.set(f.path, { data: f.data, binary: f.binary });
      rev += sent.length;
      return { ok: true, rev };
    },
    webSyncClearConflict: async () => (conflict = null),
  };
  return { id, client, files, versions, pushes, browserWrites: (path: string, data: string | null) => (data === null ? files.delete(path) : files.set(path, { data, binary: false }), rev++) };
}

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function opened() {
  const parent = await mkdtemp(join(tmpdir(), "bp-websync-"));
  dirs.push(parent);
  const server = fakeServer();
  const r = await downloadWebProject(server.client, server.id, parent);
  return { server, folder: r.folder };
}

describe("two-way sync with the browser", () => {
  it("opens a project with a link file, sync on, and sends changes made here", async () => {
    const { server, folder } = await opened();
    const link = (await readLink(folder))!;
    expect(link).toMatchObject({ id: server.id, sync: true, rev: 5 });
    expect(Object.keys(link.files!).sort()).toEqual(["index.html", "style.css"]);
    expect(await syncFolder(server.client, folder)).toMatchObject({ state: "same" });

    await writeFile(join(folder, "index.html"), "<h1>From here</h1>");
    await writeFile(join(folder, "about.html"), "about");
    await rm(join(folder, "style.css"));
    expect(await syncFolder(server.client, folder)).toMatchObject({ state: "sent", sent: 3 });
    expect(server.files.get("index.html")!.data).toBe("<h1>From here</h1>");
    expect(server.files.has("about.html")).toBe(true);
    expect(server.files.has("style.css")).toBe(false);
    expect(await syncFolder(server.client, folder)).toMatchObject({ state: "same" });
  });

  it("never sends secret files, hidden files, dependencies, build output or the link itself", async () => {
    const { server, folder } = await opened();
    for (const [p, data] of [
      [".env", "STRIPE_KEY=sk_live_x"], [".env.local", "A=1"], [".dev.vars", "B=2"], ["server/.env.production", "C=3"],
      ["id_rsa", "key"], ["certs/site.pem", "pem"], ["secrets.json", "{}"], [".git/config", "x"], ["node_modules/a/index.js", "x"],
      ["dist/index.html", "x"], [".wrangler/state.json", "x"], [".hidden.html", "x"], ["ok.html", "fine"],
    ] as const) {
      await mkdir(join(folder, p, ".."), { recursive: true });
      await writeFile(join(folder, p), data);
    }
    await syncFolder(server.client, folder);
    const sent = server.pushes.flat().map((f) => f.path);
    expect(sent).toEqual(["ok.html"]);
    expect(JSON.stringify(server.pushes)).not.toContain("sk_live_x");
    for (const p of [".env", ".dev.vars", ".bitpull/web-project.json", "node_modules/x.js", "secrets.json"]) expect(syncable(p)).toBe(false);
    expect(syncable(".bitpull/seo.json")).toBe(true);
    expect(syncable(".well-known/security.txt")).toBe(true);
  });

  it("takes the browser's changes, and sends its own on top when they touch other files", async () => {
    const { server, folder } = await opened();
    server.browserWrites("index.html", "<h1>Browser</h1>");
    server.browserWrites("new.html", "new");
    expect(await syncFolder(server.client, folder)).toMatchObject({ state: "received", received: 2 });
    expect(await readFile(join(folder, "index.html"), "utf8")).toBe("<h1>Browser</h1>");
    expect(await readFile(join(folder, "new.html"), "utf8")).toBe("new");

    server.browserWrites("style.css", "body{color:red}");
    await writeFile(join(folder, "index.html"), "<h1>Computer</h1>");
    expect(await syncFolder(server.client, folder)).toMatchObject({ state: "both", sent: 1, received: 1 });
    expect(server.files.get("index.html")!.data).toBe("<h1>Computer</h1>");
    expect(await readFile(join(folder, "style.css"), "utf8")).toBe("body{color:red}");
  });

  it("keeps both copies when both sides changed the same file", async () => {
    const { server, folder } = await opened();
    server.browserWrites("index.html", "<h1>Browser</h1>");
    await writeFile(join(folder, "index.html"), "<h1>Computer</h1>");
    const seen: string[] = [];
    const m = new WebSyncManager({ folders: () => [folder], client: () => server.client, watch: false, onConflict: (f) => seen.push(f) });
    expect(await m.sync(folder)).toMatchObject({ state: "conflict" });
    // The browser keeps its files; the computer's copy is a version there and a copy here; the person is told.
    expect(server.files.get("index.html")!.data).toBe("<h1>Browser</h1>");
    expect(server.versions[0]!.files.get("index.html")!.data).toBe("<h1>Computer</h1>");
    expect(await readFile(join(folder, "index.html"), "utf8")).toBe("<h1>Browser</h1>");
    const link = (await readLink(folder))!;
    expect(link.conflict).toMatchObject({ version: 1, files: ["index.html"] });
    expect(await readFile(join(folder, link.conflict!.backup, "index.html"), "utf8")).toBe("<h1>Computer</h1>");
    expect(seen).toEqual([folder]);
    // In step again: nothing more to send; closing the notice closes it in the browser too.
    expect(await syncFolder(server.client, folder)).toMatchObject({ state: "same" });
    expect((await m.status())[0]!.conflict).not.toBeNull();
    await m.clearConflict(folder);
    expect((await m.status())[0]!.conflict).toBeNull();
    expect(await server.client.webSyncState(server.id)).toMatchObject({ conflict: null });
  });

  it("stops when turned off, and leaves files over the limit out without deleting them", async () => {
    const { server, folder } = await opened();
    const m = new WebSyncManager({ folders: () => [folder], client: () => server.client, watch: false });
    await m.setSync(folder, false);
    await writeFile(join(folder, "index.html"), "<h1>Not sent</h1>");
    expect(await syncFolder(server.client, folder)).toEqual({ state: "off" });
    expect(server.pushes).toEqual([]);
    await m.setSync(folder, true);
    expect(server.files.get("index.html")!.data).toBe("<h1>Not sent</h1>");
    // A file grown over 2 MB is skipped and stays as it is on BitPull.
    await writeFile(join(folder, "style.css"), "x".repeat(2 * 1024 * 1024 + 1));
    const r = await syncFolder(server.client, folder);
    expect(r.skipped).toEqual(["style.css"]);
    expect(server.files.get("style.css")!.data).toBe("body{}");
  });
});
