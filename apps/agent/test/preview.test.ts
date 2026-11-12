import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { injectScript, localTarget, PreviewHub, urlInOutput } from "../src/preview.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

/** A tiny "site under development". */
async function site(): Promise<number> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/api") return void res.writeHead(500, { "content-type": "application/json" }).end("{}");
    if (req.url === "/go") return void res.writeHead(302, { location: `http://localhost:${port}/` }).end();
    res.writeHead(200, { "content-type": "text/html", "x-frame-options": "DENY", "content-security-policy": "script-src 'none'" });
    res.end(`<!doctype html><html><head><title>Shop</title></head><body><h1>Hello ${req.headers.host}</h1></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  closers.push(() => server.close());
  return port;
}

function get(url: string, host?: string): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: u.port, path: u.pathname, headers: host ? { host } : {} }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("preview", () => {
  it("only previews sites on this computer", () => {
    expect(localTarget("localhost:5173").href).toBe("http://localhost:5173/");
    expect(localTarget("http://0.0.0.0:3000/x").hostname).toBe("127.0.0.1");
    expect(() => localTarget("https://example.com")).toThrow("preview_not_local");
    expect(() => localTarget("file:///etc/passwd")).toThrow("preview_bad_url");
    expect(() => localTarget("http://192.168.1.5:3000")).toThrow("preview_not_local");
  });

  it("finds the address a dev server prints", () => {
    expect(urlInOutput("\u001b[32m  ➜  Local:   \u001b[1mhttp://localhost:5173/\u001b[22m")).toBe("http://localhost:5173/");
    expect(urlInOutput("Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...")).toBe("http://0.0.0.0:8000/");
    expect(urlInOutput("ready - started server on http://127.0.0.1:3000.")).toBe("http://127.0.0.1:3000");
    expect(urlInOutput("compiling…")).toBeNull();
  });

  it("puts the control script at the top of the page", () => {
    expect(injectScript("<html><head><title>x</title></head></html>", "K")).toMatch(/^<html><head><script>window.__BITPULL_PREVIEW__=\{"key":"K"\};<\/script><script src="\/__bitpull__\/inject.js"><\/script><title>/);
    expect(injectScript("<p>bare</p>", "K")).toMatch(/inject\.js"><\/script><p>bare/);
  });

  it("shows the site through the proxy, with the script, without its framing rules", async () => {
    const port = await site();
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const shown = await hub.open(`http://localhost:${port}/`);
    expect(shown.url).toMatch(/^http:\/\/localhost:\d+\/$/);
    const r = await get(shown.url, new URL(shown.url).host);
    expect(r.status).toBe(200);
    expect(r.body).toContain("/__bitpull__/inject.js");
    // The site sees its own address, not the proxy's.
    expect(r.body).toContain(`Hello localhost:${port}`);
    expect(r.headers["x-frame-options"]).toBeUndefined();
    expect(r.headers["content-security-policy"]).toBeUndefined();
    // Redirects to the site stay inside the preview.
    const go = await get(`${shown.url}go`, new URL(shown.url).host);
    expect(go.headers.location).toBe(`${new URL(shown.url).origin}/`);
    // Failed requests are noted for the AI.
    await get(`${shown.url}api`, new URL(shown.url).host);
    expect(hub.logsAfter(0).some((l) => l.level === "network" && l.text.includes("500"))).toBe(true);
  });

  it("answers only to its own address (no DNS rebinding)", async () => {
    const port = await site();
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const shown = await hub.open(`http://127.0.0.1:${port}/`);
    const r = await get(shown.url, "evil.example:80");
    expect(r.status).toBe(403);
  });

  it("lets the page's script answer commands only with the page's key", async () => {
    const port = await site();
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const shown = await hub.open(`http://localhost:${port}/`);
    const origin = new URL(shown.url).origin;
    const html = (await get(shown.url, new URL(shown.url).host)).body;
    const key = /"key":"([^"]+)"/.exec(html)![1]!;

    // Without the key, or from another site, nothing connects.
    const bad = new WebSocket(`${origin.replace("http", "ws")}/__bitpull__/ws?k=wrong`, { origin });
    await new Promise((r) => bad.on("error", r));
    const foreign = new WebSocket(`${origin.replace("http", "ws")}/__bitpull__/ws?k=${key}`, { origin: "http://evil.example" });
    await new Promise((r) => foreign.on("error", r));
    expect(await hub.waitForPage(300)).toBe(false);
    await expect(hub.command("look")).rejects.toThrow("preview_not_open");

    // The real page.
    const page = new WebSocket(`${origin.replace("http", "ws")}/__bitpull__/ws?k=${key}`, { origin });
    closers.push(() => page.close());
    page.on("message", (data) => {
      const m = JSON.parse(String(data));
      if (m.cmd === "look") page.send(JSON.stringify({ type: "reply", id: m.id, ok: true, result: { url: "/", text: "# Hello" } }));
      if (m.cmd === "click") page.send(JSON.stringify({ type: "reply", id: m.id, ok: false, error: "element_not_found" }));
    });
    await new Promise((r) => page.on("open", r));
    page.send(JSON.stringify({ type: "hello", url: "/", title: "Shop" }));
    page.send(JSON.stringify({ type: "log", level: "error", text: "TypeError: x is undefined token=sk-abcdefghijklmnopqrstuvwxyz123456" }));
    expect(await hub.waitForPage(2000)).toBe(true);
    expect(await hub.command("look")).toEqual({ url: "/", text: "# Hello" });
    await expect(hub.command("click", { ref: 9 })).rejects.toThrow("element_not_found");
    await new Promise((r) => setTimeout(r, 50));
    const errors = hub.logsAfter(0, ["error"]);
    expect(errors[0]!.text).toContain("TypeError");
    expect(errors[0]!.text).not.toContain("abcdefghijklmnopqrstuvwxyz123456");
    expect(hub.state().page).toEqual({ url: "/", title: "Shop" });
  });

  it("shows a page written in the chat on its own address, only to its own host", async () => {
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const { url } = await hub.snippet("<!doctype html><h1>Ciao</h1><script>document.title='x'</script>");
    expect(url).toMatch(/^http:\/\/localhost:\d+\/s\/[A-Za-z0-9_-]{20,}$/);
    const u = new URL(url);
    const r = await get(url, u.host);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toContain("text/html");
    expect(r.body).toContain("<h1>Ciao</h1>");
    expect((await get(url, "evil.example")).status).toBe(403);
    expect((await get(`${u.origin}/s/notarealidnotarealid123`, u.host)).status).toBe(404);
    const svg = await hub.snippet('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect((await get(svg.url, u.host)).headers["content-type"]).toBe("image/svg+xml");
    await expect(hub.snippet("   ")).rejects.toThrow("snippet_invalid");
  });

  it("starts a dev server, finds its address and stops it", async () => {
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const script = `require("http").createServer((q,s)=>s.end("<p>ok</p>")).listen(0,"127.0.0.1",function(){console.log("Local: http://localhost:"+this.address().port+"/")})`;
    const s = await hub.startServer(`node -e '${script}'`, process.cwd(), process.env, 20_000);
    expect(s.running).toBe(true);
    expect(s.url).toMatch(/^http:\/\/localhost:\d+\/$/);
    const again = await hub.startServer(`node -e '${script}'`, process.cwd(), process.env, 20_000);
    expect(again.id).toBe(s.id);
    expect(hub.stopServer(s.id)).toBe(true);
    expect(hub.state().servers).toEqual([]);
  });
});
