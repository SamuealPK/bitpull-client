import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { restore, runWorkspace, save } from "../src/cloudworkspace.js";

/** A place to put and get one file, like the object store's signed links. */
async function store() {
  let kept: Buffer | null = null;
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
  return { url, close: () => server.close() };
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
    expect(await save(s.url, one)).toBeGreaterThan(0);
    const two = await mkdtemp(join(tmpdir(), "bp-ws2-"));
    expect(await restore(s.url, two)).toBe(true);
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
});
