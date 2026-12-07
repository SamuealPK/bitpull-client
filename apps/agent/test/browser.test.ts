import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { BrowserBridge, siteAllowed } from "../src/browser.js";

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

/** The bridge behind a local server, as in the app, and a fake extension that answers its commands. */
async function setup() {
  const config: any = { browserLink: null, browserSites: [] };
  let saves = 0;
  const bridge = new BrowserBridge({ config: () => config, save: async () => void saves++ });
  const server = createServer();
  server.on("upgrade", (req, socket, head) => {
    if (!bridge.handleUpgrade(req, socket, head)) socket.destroy();
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  const page = { url: "https://shop.example.com/cart", button: { needsPerson: true, what: 'button "Pay now"' } };
  const seen: { cmd: string; args: any }[] = [];
  const extension = (token: string, origin = "chrome-extension://abcdefgh") =>
    new Promise<WebSocket | null>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/browser/ws?k=${encodeURIComponent(token)}`, { origin });
      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "hello", browser: "Chrome" }));
        resolve(ws);
      });
      ws.on("error", () => resolve(null));
      ws.on("message", (d) => {
        const m = JSON.parse(String(d));
        seen.push({ cmd: m.cmd, args: m.args });
        const result =
          m.cmd === "info" ? { url: page.url } :
          m.cmd === "click" ? (m.args.person ? { done: page.button.what } : page.button) :
          m.cmd === "read" ? { text: "Cart", elements: [] } : { ok: true };
        ws.send(JSON.stringify({ id: m.id, ok: true, result }));
      });
    });
  const settle = () => new Promise((r) => setTimeout(r, 50));
  return { bridge, config, extension, seen, settle, page, saves: () => saves };
}

async function joined() {
  const t = await setup();
  const { pair, code } = t.bridge.pairRequest({ name: "Chrome" });
  expect(t.bridge.view().pending).toEqual([{ pair, code, name: "Chrome" }]);
  expect(t.bridge.pairStatus({ pair }).state).toBe("waiting");
  await t.bridge.approve({ pair, code });
  const status = t.bridge.pairStatus({ pair }) as { state: string; token: string };
  expect(status.state).toBe("approved");
  const ws = await t.extension(status.token);
  await t.settle();
  return { ...t, ws, token: status.token };
}

describe("the person's browser, through BitPull's extension", () => {
  it("is joined only by the code the person confirms, and keeps only the token's hash", async () => {
    const t = await joined();
    expect(t.ws).not.toBeNull();
    expect(t.bridge.view()).toMatchObject({ linked: true, connected: true, browser: "Chrome", pending: [] });
    expect(JSON.stringify(t.config)).not.toContain(t.token);
    // The token is handed out once.
    expect(t.bridge.pairStatus({ pair: "x" }).state).toBe("gone");
  });

  it("refuses a wrong code, a web page's socket and a wrong token", async () => {
    const t = await setup();
    const { pair } = t.bridge.pairRequest({});
    await expect(t.bridge.approve({ pair, code: "000-000" })).rejects.toThrow("browser_pair_wrong_code");
    // The code is never optional: a click alone does not join a browser.
    await expect(t.bridge.approve({ pair })).rejects.toThrow("browser_pair_wrong_code");
    const j = await joined();
    expect(await j.extension(j.token, "https://evil.example")).toBeNull();
    expect(await j.extension("not-the-token")).toBeNull();
  });

  it("does not fill the app with requests", async () => {
    const t = await setup();
    for (let i = 0; i < 3; i++) t.bridge.pairRequest({});
    expect(() => t.bridge.pairRequest({})).toThrow("browser_pair_busy");
  });

  it("reads or acts on a site only after the person allowed it", async () => {
    const t = await joined();
    await expect(t.bridge.command({ cmd: "read" })).rejects.toThrow("browser_site_not_allowed: https://shop.example.com");
    await expect(t.bridge.command({ cmd: "open", url: "https://other.example/" })).rejects.toThrow("browser_site_not_allowed");
    expect(t.seen.some((s) => s.cmd === "read" || s.cmd === "open")).toBe(false);
    await t.bridge.allowSite({ site: "example.com" });
    expect(t.config.browserSites).toEqual(["https://example.com"]);
    expect(await t.bridge.command({ cmd: "read" })).toMatchObject({ text: "Cart" });
  });

  it("a click that could pay waits for the person; their click goes through", async () => {
    const t = await joined();
    await t.bridge.allowSite({ site: "https://shop.example.com" });
    expect(await t.bridge.command({ cmd: "click", ref: "e3" })).toEqual({ needsPerson: true, what: 'button "Pay now"' });
    expect(await t.bridge.command({ cmd: "click", ref: "e3", person: true })).toEqual({ done: 'button "Pay now"' });
  });

  it("unlinking closes the socket and forgets the browser", async () => {
    const t = await joined();
    await t.bridge.unlink();
    await t.settle();
    expect(t.bridge.view()).toMatchObject({ linked: false, connected: false });
    await expect(t.bridge.command({ cmd: "tabs" })).rejects.toThrow("browser_not_linked");
  });
});

describe("which sites", () => {
  it("covers a site and its subdomains, never a look-alike", () => {
    expect(siteAllowed(["https://example.com"], "https://shop.example.com/a")).toBe(true);
    expect(siteAllowed(["https://example.com"], "https://example.com.evil.net/")).toBe(false);
    expect(siteAllowed(["https://example.com"], "https://notexample.com/")).toBe(false);
    expect(siteAllowed(["https://example.com"], "file:///etc/passwd")).toBe(false);
  });
});

describe("the extension's join request, at the app's local address", () => {
  it("is taken only as JSON and never from a web page", async () => {
    const { startControlServer } = await import("../src/control.js");
    const config: any = { folders: [], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, browserLink: null, browserSites: [] };
    const server = await startControlServer({ config, client: { teams: async () => ({ teams: [] }) }, save: async () => {} } as never, {} as never, 0, {} as never);
    servers.push(server);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/browser/pair`;
    const post = (headers: Record<string, string>) => fetch(url, { method: "POST", headers, body: JSON.stringify({ name: "Chrome" }) });
    // What a web page can send without asking first (a "simple" request): refused.
    expect((await post({ "content-type": "text/plain" })).status).toBe(403);
    expect((await post({ "content-type": "application/json", origin: "https://evil.example" })).status).toBe(403);
    const ok = await post({ "content-type": "application/json", origin: "chrome-extension://abcdefgh" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ code: expect.stringMatching(/^\d{3}-\d{3}$/) });
  });
});
