import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { resetWorkspaceKey, restore, runWorkspace, save, workspaceUnlock } from "../src/cloudworkspace.js";

/** A place to put and get one file, like the object store's signed links. */
async function store() {
  let kept: Buffer | null = null;
  const bytes = () => kept;
  const server = createServer((req, res) => {
    if (req.method === "PUT") {
      const parts: Buffer[] = [];
      req.on("data", (c) => parts.push(c));
      req.on("end", () => {
        kept = Buffer.concat(parts);
        res.end("ok");
      });
      return;
    }
    if (!kept) return res.writeHead(404).end();
    res.end(kept);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/obj`;
  return { url, bytes, close: () => server.close() };
}

describe("BitPull in the browser: the machine", () => {
  it("keeps the person's sites and projects between sessions, never the machine's login", async () => {
    const s = await store();
    const one = await mkdtemp(join(tmpdir(), "bp-ws1-"));
    await mkdir(join(one, "BitPull Sites", "bakery", "node_modules", "x"), { recursive: true });
    await writeFile(join(one, "BitPull Sites", "bakery", "index.html"), "<h1>bakery</h1>");
    await writeFile(join(one, "BitPull Sites", "bakery", "node_modules", "x", "big.js"), "x");
    await mkdir(join(one, ".bitpull"), { recursive: true });
    await writeFile(join(one, ".bitpull", "config.json"), '{"token":"secret-login"}');
    const key = randomBytes(32);
    // Without the browser's key nothing is saved; with it, the store only gets ciphertext.
    expect(await save(s.url, one)).toBe(0);
    expect(await save(s.url, one, fetch, key, async () => ({ ok: false }))).toBe(-2);
    expect(await save(s.url, one, fetch, key, async () => ({ ok: true }))).toBeGreaterThan(0);
    expect(s.bytes()!.subarray(0, 6).toString()).toBe("BPWS1\n");
    const two = await mkdtemp(join(tmpdir(), "bp-ws2-"));
    await expect(restore(s.url, two, fetch, randomBytes(32))).rejects.toThrow("wrong_key");
    expect(await restore(s.url, two, fetch, key)).toBe(true);
    expect(await readFile(join(two, "BitPull Sites", "bakery", "index.html"), "utf8")).toBe("<h1>bakery</h1>");
    await expect(readFile(join(two, ".bitpull", "config.json"))).rejects.toThrow();
    await expect(readFile(join(two, "BitPull Sites", "bakery", "node_modules", "x", "big.js"))).rejects.toThrow();
    s.close();
  });

  it("reports its pairing link, then saves and ends when the person stops it", async () => {
    const home = await mkdtemp(join(tmpdir(), "bp-ws3-"));
    const beats: any[] = [];
    const calls: string[] = [];
    let beat = 0;
    const panel = (async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      calls.push(`${init?.method} ${path}`);
      expect((init?.headers as Record<string, string>)["x-bitpull-token"]).toBe("panel-token");
      if (path === "/api/remote/pair") return new Response(JSON.stringify({ link: "https://bitpull.test/app#pair=abc" }));
      if (path === "/api/remote") return new Response(JSON.stringify({ enabled: true, phones: [], connected: null }));
      return new Response("{}");
    }) as typeof fetch;
    let stopped = false;
    const how = await runWorkspace(
      { workspace: true, id: "w1", restore: null, save: null, idleMinutes: 15, maxHours: 12 },
      {
        client: { cloud: async (_m: string, _p: string, body?: unknown) => (beats.push(body), { stop: ++beat >= 3 }) } as never,
        home,
        panel: { port: 1, token: "panel-token" },
        http: panel,
        beatMs: 1,
        stopApp: async () => void (stopped = true),
      },
    );
    expect(how).toBe("stopped");
    expect(stopped).toBe(true);
    expect(calls.slice(0, 2)).toEqual(["POST /api/remote/settings", "POST /api/remote/pair"]);
    expect(beats[0].result.pair).toBe("https://bitpull.test/app#pair=abc");
    expect(beats.at(-1).events[0].text).toMatch(/saved|could not/);
  });

  it("another browser's key: the old work is never written over, the right key can still come, or a fresh start", async () => {
    for (const how of ["leaves", "right", "fresh"] as const) {
      resetWorkspaceKey();
      const s = await store();
      const key = randomBytes(32);
      const src = await mkdtemp(join(tmpdir(), "bp-ws6-"));
      await mkdir(join(src, "projects", "shop"), { recursive: true });
      await writeFile(join(src, "projects", "shop", "a.txt"), "old");
      await save(s.url, src, fetch, key, async () => ({ ok: true }));
      const home = await mkdtemp(join(tmpdir(), "bp-ws7-"));
      await mkdir(join(home, "projects"), { recursive: true });
      const panel = (async (url: string | URL) => new Response(new URL(String(url)).pathname === "/api/remote/pair" ? '{"link":"https://bitpull.test/app#pair=abc"}' : '{"phones":[{}],"connected":"p"}')) as typeof fetch;
      const other = randomBytes(32).toString("base64");
      let beats = 0;
      await runWorkspace({ workspace: true, id: "w3", restore: s.url, save: s.url, idleMinutes: 15, maxHours: 12 }, {
        client: { cloud: async (_m: string, p: string) => {
          if (p === "/machine/snapshot-quote") return { ok: true };
          beats++;
          if (beats === 1) {
            expect(await workspaceUnlock({ key: other })).toMatchObject({ wrongKey: true });
            if (how === "right") expect(await workspaceUnlock({ key: key.toString("base64") })).toMatchObject({ restored: true });
            if (how === "fresh") expect(await workspaceUnlock({ key: other, fresh: true })).toMatchObject({ restored: false });
            await writeFile(join(home, "projects", "new.txt"), "new");
          }
          return { stop: beats >= 2 };
        } } as never,
        home, panel: { port: 1, token: "t" }, beatMs: 1, stopApp: async () => undefined,
        http: (async (url: string | URL, init?: RequestInit) => (String(url).startsWith("http://127.0.0.1:1/") ? panel(url) : fetch(url, init))) as typeof fetch,
      });
      const back = await mkdtemp(join(tmpdir(), "bp-ws8-"));
      await restore(s.url, back, fetch, how === "fresh" ? Buffer.from(other, "base64") : key);
      const has = (f: string) => readFile(join(back, "projects", f), "utf8").catch(() => null);
      expect([await has("shop/a.txt"), await has("new.txt")]).toEqual(how === "leaves" ? ["old", null] : how === "right" ? ["old", "new"] : [null, "new"]);
      s.close();
    }
  });

  it("restores the work only when the browser gives the key, and opens a cloud copy it is given", async () => {
    resetWorkspaceKey();
    const s = await store();
    const key = randomBytes(32);
    const src = await mkdtemp(join(tmpdir(), "bp-ws4-"));
    await mkdir(join(src, "projects", "shop"), { recursive: true });
    await writeFile(join(src, "projects", "shop", "a.txt"), "kept");
    expect(await save(s.url, src, fetch, key, async () => ({ ok: true }))).toBeGreaterThan(0);
    const home = await mkdtemp(join(tmpdir(), "bp-ws5-"));
    const calls: { path: string; body: any }[] = [];
    let beats = 0;
    const panel = (async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (path === "/api/remote/pair") return new Response(JSON.stringify({ link: "https://bitpull.test/app#pair=abc" }));
      if (path === "/api/remote") return new Response(JSON.stringify({ enabled: true, phones: [{}], connected: "p" }));
      if (path === "/api/cloud-copies/adopt") return new Response(JSON.stringify({ name: "Shop", files: 3 }));
      return new Response("{}");
    }) as typeof fetch;
    const http = (async (url: string | URL, init?: RequestInit) => (String(url).startsWith("http://127.0.0.1:1/") ? panel(url, init) : fetch(url, init))) as typeof fetch;
    let unlockResult: any = null;
    const run = runWorkspace(
      { workspace: true, id: "w2", restore: s.url, save: null, idleMinutes: 15, maxHours: 12 },
      {
        client: { cloud: async () => {
          beats++;
          if (beats === 2) unlockResult = await workspaceUnlock({ key: key.toString("base64"), copy: { id: "6f1c1f0e-1111-4222-8333-944444444444", key: randomBytes(32).toString("base64"), name: "Shop/../x" } });
          return { stop: beats >= 4 };
        } } as never,
        home,
        panel: { port: 1, token: "t" },
        http,
        beatMs: 1,
        stopApp: async () => undefined,
      },
    );
    await run;
    expect(unlockResult).toMatchObject({ ok: true, restored: true, copy: { name: "Shop", files: 3 } });
    expect(await readFile(join(home, "projects", "shop", "a.txt"), "utf8")).toBe("kept");
    const adopt = calls.find((c) => c.path === "/api/cloud-copies/adopt")!;
    expect(adopt.body.folder).toBe(join(home, "cloud-copies", "Shop-..-x"));
    // Before stopping, the copy's last changes go back to the person's computer.
    expect(calls.some((c) => c.path === "/api/cloud-copies/sync-all")).toBe(true);
    await expect(workspaceUnlock({ key: key.toString("base64") })).resolves.toMatchObject({ already: true });
    resetWorkspaceKey();
    await expect(workspaceUnlock({ key: "short" })).rejects.toThrow("bad_key");
    s.close();
  });
});
