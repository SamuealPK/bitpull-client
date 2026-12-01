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

  it("when the site's server is gone (stopped, BitPull restarted): a page in the app's language that tries again, said once in the log", async () => {
    const port = await site();
    const hub = new PreviewHub();
    hub.language = () => "it";
    closers.push(() => hub.close());
    expect(await hub.alive(`http://localhost:${port}/`)).toBe(true);
    const shown = await hub.open(`http://localhost:${port}/`);
    // The site's server stops.
    for (const c of closers.splice(0, 1)) c();
    await new Promise((r) => setTimeout(r, 50));
    const page = (path: string, accept: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const u = new URL(shown.url);
        const req = request({ host: "127.0.0.1", port: u.port, path, headers: { host: u.host, accept } }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on("error", reject);
        req.end();
      });
    const p1 = await page("/", "text/html,*/*");
    expect(p1.status).toBe(503);
    expect(p1.body).toContain("Il sito non risponde ancora");
    expect(p1.body).toContain("location.reload()");
    expect((await page("/app.js", "*/*")).status).toBe(502);
    await page("/other", "text/html");
    expect(hub.logsAfter(0).filter((l) => l.level === "network").length).toBe(1);
    expect(await hub.alive(`http://localhost:${port}/`)).toBe(false);
    expect(hub.state().epoch).toMatch(/^[0-9a-f]{12}$/);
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

  it("a page written in the chat carries the script and its own key, and stays without origin", async () => {
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const { url, id } = await hub.snippet("<!doctype html><button onclick=\"x()\">Go</button>");
    const u = new URL(url);
    const r = await get(url, u.host);
    // After the doctype, so the page keeps its standards mode.
    expect(r.body).toMatch(/^<!doctype html><script>window.__BITPULL_PREVIEW__=\{"key":"[A-Za-z0-9_-]{30,}"\};<\/script><script src="\/__bitpull__\/inject.js">/);
    expect(r.headers["content-security-policy"]).toBe("sandbox allow-scripts allow-forms allow-modals allow-popups");
    expect((await get(`${u.origin}/__bitpull__/inject.js`, u.host)).status).toBe(200);
    // The dashboard's API is not here, whatever the path.
    for (const p of ["/api/status", "/api/chat", "/v1/models", "/"]) expect((await get(`${u.origin}${p}`, u.host)).status).toBe(404);
    // Two pages, two keys: one page cannot pass for the other.
    const other = await hub.snippet("<p>other</p>");
    const k1 = /"key":"([^"]+)"/.exec(r.body)![1]!;
    const k2 = /"key":"([^"]+)"/.exec((await get(other.url, u.host)).body)![1]!;
    expect(k1).not.toBe(k2);
    expect(id).not.toBe(other.id);
    // An SVG gets nothing added.
    const svg = await hub.snippet('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect((await get(svg.url, u.host)).body).not.toContain("__BITPULL_PREVIEW__");
  });

  it("the chat's AI drives only the chat's page, and only with that page's key and without origin", async () => {
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const { url } = await hub.snippet("<h1>Counter</h1>");
    const u = new URL(url);
    const key = /"key":"([^"]+)"/.exec((await get(url, u.host)).body)![1]!;
    const ws = `ws://${u.host}/__bitpull__/ws?k=`;
    // A wrong key, or a page with an origin (another site, or the dashboard's own), is refused.
    for (const [k, origin] of [["wrong", "null"], [key, "http://evil.example"], [key, `http://${u.host}`], [key, "http://127.0.0.1:1"]] as const) {
      const bad = new WebSocket(ws + encodeURIComponent(k), { origin });
      await new Promise((r) => bad.on("error", r));
    }
    await expect(hub.chatCommand("look")).rejects.toThrow("chat_page_not_open");

    const page = new WebSocket(ws + key, { origin: "null" });
    closers.push(() => page.close());
    page.on("message", (data) => {
      const m = JSON.parse(String(data));
      if (m.cmd === "look") page.send(JSON.stringify({ type: "reply", id: m.id, ok: true, result: { text: "# Counter\n[1] button \"+1\"" } }));
      if (m.cmd === "click") {
        page.send(JSON.stringify({ type: "log", level: "error", text: "ReferenceError: x is not defined" }));
        page.send(JSON.stringify({ type: "reply", id: m.id, ok: true, result: { text: "# Counter", ref: m.ref } }));
      }
    });
    await new Promise((r) => page.on("open", r));
    page.send(JSON.stringify({ type: "hello", url: "/s/x", title: "Counter" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(await hub.chatCommand("look")).toEqual({ text: '# Counter\n[1] button "+1"' });
    expect(await hub.chatCommand("click", { ref: 1 })).toEqual({ text: "# Counter", ref: 1 });
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.chatLogsAfter(0).some((l) => l.level === "error" && l.text.includes("ReferenceError"))).toBe(true);
    // Apart from the sites: the MCP tools and the agents see neither the chat's page nor what it printed.
    await expect(hub.command("look")).rejects.toThrow("preview_not_open");
    expect(hub.logsAfter(0)).toEqual([]);
    expect(hub.state().pages).toBe(0);
    expect(hub.chatPage()).toEqual({ url: "/s/x", title: "Counter" });
  });

  it("a page cannot answer a command sent to another page", async () => {
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const a = await hub.snippet("<p>a</p>");
    const u = new URL(a.url);
    const keyA = /"key":"([^"]+)"/.exec((await get(a.url, u.host)).body)![1]!;
    const pageA = new WebSocket(`ws://${u.host}/__bitpull__/ws?k=${keyA}`, { origin: "null" });
    closers.push(() => pageA.close());
    const sent: string[] = [];
    pageA.on("message", (d) => sent.push(JSON.parse(String(d)).id));
    await new Promise((r) => pageA.on("open", r));
    pageA.send("{}");
    await new Promise((r) => setTimeout(r, 30));
    const b = await hub.snippet("<p>b</p>");
    const keyB = /"key":"([^"]+)"/.exec((await get(b.url, u.host)).body)![1]!;
    const pageB = new WebSocket(`ws://${u.host}/__bitpull__/ws?k=${keyB}`, { origin: "null" });
    closers.push(() => pageB.close());
    const got: string[] = [];
    pageB.on("message", (d) => got.push(JSON.parse(String(d)).id));
    await new Promise((r) => pageB.on("open", r));
    pageB.send("{}");
    await new Promise((r) => setTimeout(r, 30));
    // B is the newest: the command goes to B; A cannot answer it even with its id.
    const asked = hub.chatCommand("look");
    await new Promise((r) => setTimeout(r, 50));
    expect(got).toHaveLength(1);
    expect(sent).toHaveLength(0);
    pageA.send(JSON.stringify({ type: "reply", id: got[0], ok: true, result: { text: "forged" } }));
    await new Promise((r) => setTimeout(r, 50));
    pageB.send(JSON.stringify({ type: "reply", id: got[0], ok: true, result: { text: "real" } }));
    expect(await asked).toEqual({ text: "real" });
  });

  it("shows the AI's page to the chat only when someone is looking", async () => {
    const hub = new PreviewHub();
    closers.push(() => hub.close());
    const before = Date.now();
    const away = await hub.showChatPage("<p>x</p>", 2000);
    expect(away.open).toBe(false);
    expect(Date.now() - before).toBeLessThan(1000);
    expect(hub.chatShown).toEqual({ url: away.url, n: 1 });
    hub.watching();
    const shown = hub.showChatPage("<p>y</p>", 5000);
    await new Promise((r) => setTimeout(r, 50));
    const u = new URL(hub.chatShown!.url);
    expect(hub.chatShown!.n).toBe(2);
    const key = /"key":"([^"]+)"/.exec((await get(hub.chatShown!.url, u.host)).body)![1]!;
    const page = new WebSocket(`ws://${u.host}/__bitpull__/ws?k=${key}`, { origin: "null" });
    closers.push(() => page.close());
    expect((await shown).open).toBe(true);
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
