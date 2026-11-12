import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { maskSecrets } from "@bitpull/core";
import { WebSocketServer, type WebSocket } from "ws";
import { uiAsset } from "./uiassets.js";
import { ToolError } from "./tools.js";
import { notFound, PORTABLE_NODE, prepareCommand, withPath, type Prepared } from "./toolpath.js";

/**
 * The preview of a site the person (or their AI) is building: a small proxy on this computer in front of
 * the site's own local server (npm run dev, a Python server…). It adds one script to the site's pages,
 * so that the AI can see what is on the page, read its errors, click and type, and the person sees the
 * same page in the app while it happens.
 *
 * Safety:
 * - only local servers are previewed (localhost, 127.0.0.1, ::1): never a site on the internet;
 * - the proxy listens on this computer only, and answers only to its own address (no DNS rebinding);
 * - it is served on "localhost", while the app's dashboard is on 127.0.0.1: two different hosts, so the
 *   site's code never shares cookies or storage with the dashboard;
 * - the page's control channel needs a key written into the page itself, which another site cannot read;
 * - what a page reports is the site's data: the AI receives it marked as such, masked.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);
const LOG_LIMIT = 200;
const CONTROL_PATH = "/__bitpull__/";
const COMMAND_MS = 20_000;
const SERVER_START_MS = 90_000;
const SERVER_OUTPUT = 60_000;

export interface PreviewLog {
  n: number;
  at: number;
  level: "log" | "info" | "warn" | "error" | "network" | "page";
  text: string;
}

interface Proxy {
  target: URL;
  server: Server;
  port: number;
  key: string;
  wss: WebSocketServer;
}

interface Page {
  id: string;
  ws: WebSocket;
  proxy: Proxy;
  url: string;
  title: string;
  seen: number;
}

export interface DevServer {
  id: string;
  command: string;
  cwd: string;
  url: string | null;
  started: number;
  running: boolean;
  output: string;
  child: ChildProcess;
  /** The shell could not find the program that starts the site. */
  notFound?: boolean;
}

/** The local address of a site, or an error: only http(s) on this computer. */
export function localTarget(value: string): URL {
  let url: URL;
  try {
    url = new URL(/^\w+:\/\//.test(value) ? value : `http://${value}`);
  } catch {
    throw new ToolError("preview_bad_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ToolError("preview_bad_url");
  if (!LOCAL_HOSTS.has(url.hostname)) throw new ToolError("preview_not_local");
  if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
  return url;
}

/** A local address printed by a dev server (Vite, Next, CRA, Python…). */
export function urlInOutput(text: string): string | null {
  // Colours and other terminal codes sit between the words.
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
  const m = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d{2,5}[^\s"'<>)]*/.exec(plain);
  return m ? m[0].replace(/[.,;]+$/, "") : null;
}

/** Puts the control script into an HTML page, as early as possible. */
export function injectScript(html: string, key: string): string {
  const tag = `<script>window.__BITPULL_PREVIEW__=${JSON.stringify({ key })};</script><script src="${CONTROL_PATH}inject.js"></script>`;
  const head = /<head[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const doc = /<html[^>]*>/i.exec(html);
  if (doc) return html.slice(0, doc.index + doc[0].length) + tag + html.slice(doc.index + doc[0].length);
  return tag + html;
}

export class PreviewHub {
  private proxies = new Map<string, Proxy>();
  private pages = new Map<string, Page>();
  private logs: PreviewLog[] = [];
  private nextLog = 1;
  private waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private servers = new Map<string, DevServer>();
  private listeners = new Set<(e: { kind: "open"; url: string; target: string } | { kind: "page" }) => void>();
  /** The address the person or the AI opened last. */
  current: { url: string; target: string } | null = null;
  /** Pages written by an AI in the chat (an HTML or SVG block), shown on their own address. */
  private snippets = new Map<string, { html: string; type: string }>();
  private snippetServer: { server: Server; port: number } | null = null;
  /** How many times a preview was opened: a page sees that someone (the AI, an MCP tool) opened one. */
  opened = 0;

  /** Called when a preview opens, so that a page or a terminal can show it. */
  onEvent(fn: (e: { kind: "open"; url: string; target: string } | { kind: "page" }) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Opens (or reuses) the proxy for a local site and returns the address to show. */
  async open(value: string): Promise<{ url: string; target: string }> {
    let target: URL;
    // A path alone ("/about") goes to the site already open.
    if (value.startsWith("/") && this.current) target = new URL(value, this.current.target);
    else target = localTarget(value);
    const proxy = await this.proxyFor(target);
    const url = `http://localhost:${proxy.port}${target.pathname}${target.search}${target.hash}`;
    this.current = { url, target: target.href };
    this.opened++;
    for (const fn of this.listeners) fn({ kind: "open", ...this.current });
    // A page already showing this site follows.
    const page = this.newestPage();
    if (page && page.proxy === proxy) page.ws.send(JSON.stringify({ id: "", cmd: "navigate", url: `${target.pathname}${target.search}${target.hash}` }));
    return this.current;
  }

  private async proxyFor(target: URL): Promise<Proxy> {
    const origin = target.origin;
    const known = this.proxies.get(origin);
    if (known) return known;
    const key = randomBytes(24).toString("base64url");
    const wss = new WebSocketServer({ noServer: true });
    const proxy = { target: new URL(origin), key, wss } as Proxy;
    proxy.server = createServer((req, res) => void this.serve(proxy, req, res));
    proxy.server.on("upgrade", (req, socket, head) => this.upgrade(proxy, req, socket, head));
    proxy.port = await new Promise<number>((resolve, reject) => {
      proxy.server.once("error", reject);
      proxy.server.listen(0, "127.0.0.1", () => resolve((proxy.server.address() as { port: number }).port));
    });
    // "localhost" may mean ::1 first: the same port answers there too, when the system has IPv6.
    const v6 = createServer(proxy.server.listeners("request")[0] as (req: IncomingMessage, res: ServerResponse) => void);
    v6.on("upgrade", (req, socket, head) => this.upgrade(proxy, req, socket, head));
    v6.on("error", () => undefined);
    v6.listen(proxy.port, "::1");
    proxy.server.on("close", () => v6.close());
    this.proxies.set(origin, proxy);
    return proxy;
  }

  /** Only requests addressed to the proxy itself: a page of another site renamed to localhost cannot use it. */
  private ownHost(proxy: Proxy, host: string | undefined) {
    return host === `localhost:${proxy.port}` || host === `127.0.0.1:${proxy.port}` || host === `[::1]:${proxy.port}`;
  }

  private async serve(proxy: Proxy, req: IncomingMessage, res: ServerResponse) {
    if (!this.ownHost(proxy, req.headers.host)) {
      res.writeHead(403).end();
      return;
    }
    if (req.url === `${CONTROL_PATH}inject.js`) {
      const js = await uiAsset("preview-inject.js");
      res.writeHead(js ? 200 : 404, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" }).end(js ?? "");
      return;
    }
    if (req.url === `${CONTROL_PATH}html-to-image.js`) {
      const js = await uiAsset("vendor/html-to-image.js");
      res.writeHead(js ? 200 : 404, { "content-type": "text/javascript; charset=utf-8" }).end(js ?? "");
      return;
    }
    const headers = { ...req.headers, host: proxy.target.host };
    // Pages come back uncompressed, so the script can be added.
    delete headers["accept-encoding"];
    if (headers.origin) headers.origin = proxy.target.origin;
    if (headers.referer) headers.referer = String(headers.referer).replace(/^https?:\/\/[^/]+/, proxy.target.origin);
    const upstream = httpRequest({ host: proxy.target.hostname.replace(/^\[|\]$/g, ""), port: proxy.target.port || 80, method: req.method, path: req.url, headers }, (up) => {
      const out = { ...up.headers };
      // The page is shown inside the app and controlled by its script: framing and inline-script rules of
      // a site under development are dropped here only, never on the published site.
      delete out["x-frame-options"];
      delete out["content-security-policy"];
      delete out["content-security-policy-report-only"];
      if (typeof out.location === "string") out.location = out.location.replace(proxy.target.origin, `http://localhost:${proxy.port}`);
      if ((up.statusCode ?? 0) >= 400) this.log("network", `${up.statusCode} ${req.method} ${req.url}`);
      const html = String(up.headers["content-type"] ?? "").includes("text/html") && !up.headers["content-encoding"];
      if (!html) {
        res.writeHead(up.statusCode ?? 502, out);
        up.pipe(res);
        return;
      }
      const chunks: Buffer[] = [];
      up.on("data", (c: Buffer) => chunks.push(c));
      up.on("end", () => {
        const body = Buffer.from(injectScript(Buffer.concat(chunks).toString("utf8"), proxy.key));
        delete out["content-length"];
        delete out["transfer-encoding"];
        delete out.etag;
        res.writeHead(up.statusCode ?? 200, { ...out, "content-length": body.length, "cache-control": "no-store" });
        res.end(body);
      });
    });
    upstream.on("error", (err) => {
      this.log("network", `${req.method} ${req.url}: ${err.message}`);
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;padding:32px;color:#555">The site at ${proxy.target.origin} is not answering. Is its server running?</body>`);
    });
    req.pipe(upstream);
  }

  private upgrade(proxy: Proxy, req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (!this.ownHost(proxy, req.headers.host)) return socket.destroy();
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === `${CONTROL_PATH}ws`) {
      const origin = String(req.headers.origin ?? "");
      if (url.searchParams.get("k") !== proxy.key || !this.ownHost(proxy, origin.replace(/^http:\/\//, ""))) return socket.destroy();
      proxy.wss.handleUpgrade(req, socket, head, (ws) => this.attach(proxy, ws));
      return;
    }
    // The site's own live reload (Vite, Next…) passes straight through.
    const up: Socket = connect(Number(proxy.target.port || 80), proxy.target.hostname.replace(/^\[|\]$/g, ""), () => {
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i]!;
        const value = /^host$/i.test(name) ? proxy.target.host : /^origin$/i.test(name) ? proxy.target.origin : req.rawHeaders[i + 1];
        lines.push(`${name}: ${value}`);
      }
      up.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length) up.write(head);
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on("error", () => socket.destroy());
    socket.on("error", () => up.destroy());
  }

  private attach(proxy: Proxy, ws: WebSocket) {
    const page: Page = { id: randomUUID(), ws, proxy, url: "", title: "", seen: Date.now() };
    this.pages.set(page.id, page);
    ws.on("message", (data) => {
      let m: { type?: string; id?: string; ok?: boolean; result?: unknown; error?: string; level?: string; text?: string; url?: string; title?: string };
      try {
        m = JSON.parse(String(data).slice(0, 8_000_000));
      } catch {
        return;
      }
      page.seen = Date.now();
      if (m.type === "hello" || m.type === "nav") {
        page.url = String(m.url ?? "").slice(0, 2000);
        page.title = String(m.title ?? "").slice(0, 300);
        if (m.type === "hello") this.log("page", `opened ${page.url}`);
        for (const fn of this.listeners) fn({ kind: "page" });
      } else if (m.type === "log") {
        const level = (["log", "info", "warn", "error", "network"] as const).find((l) => l === m.level) ?? "log";
        this.log(level, String(m.text ?? ""));
      } else if (m.type === "reply" && m.id) {
        const w = this.waiting.get(m.id);
        if (!w) return;
        this.waiting.delete(m.id);
        clearTimeout(w.timer);
        if (m.ok) w.resolve(m.result);
        else w.reject(new ToolError(String(m.error ?? "preview_failed").slice(0, 300)));
      }
    });
    ws.on("close", () => {
      this.pages.delete(page.id);
      for (const fn of this.listeners) fn({ kind: "page" });
    });
  }

  private log(level: PreviewLog["level"], text: string) {
    // The proxy and the page may both notice the same failed request.
    const last = this.logs[this.logs.length - 1];
    if (last && last.level === level && last.text === maskSecrets(text.slice(0, 2000)) && Date.now() - last.at < 2000) return;
    this.logs.push({ n: this.nextLog++, at: Date.now(), level, text: maskSecrets(text.slice(0, 2000)) });
    if (this.logs.length > LOG_LIMIT) this.logs.splice(0, this.logs.length - LOG_LIMIT);
  }

  private newestPage(): Page | null {
    let best: Page | null = null;
    for (const p of this.pages.values()) if (!best || p.seen > best.seen) best = p;
    return best;
  }

  /** Waits for a page of the preview to be open (in the app, or in a browser), up to `ms`. */
  async waitForPage(ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (this.newestPage()) return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return !!this.newestPage();
  }

  /** Asks the open page to do something: look, click, type, navigate, screenshot… */
  async command(cmd: string, args: Record<string, unknown> = {}, ms = COMMAND_MS): Promise<unknown> {
    const page = this.newestPage();
    if (!page) throw new ToolError("preview_not_open");
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new ToolError("preview_timeout"));
      }, ms);
      this.waiting.set(id, { resolve, reject, timer });
      page.ws.send(JSON.stringify({ id, cmd, ...args }));
    });
  }

  /** Messages of the page after `after`: console, errors, failed requests. */
  logsAfter(after = 0, levels?: PreviewLog["level"][]) {
    return this.logs.filter((l) => l.n > after && (!levels || levels.includes(l.level)));
  }

  get lastLog() {
    return this.nextLog - 1;
  }

  state() {
    const page = this.newestPage();
    return {
      current: this.current,
      opened: this.opened,
      page: page ? { url: page.url, title: page.title } : null,
      pages: this.pages.size,
      servers: [...this.servers.values()].map(({ child: _c, output, ...s }) => ({ ...s, output: output.slice(-4000) })),
      logs: this.logs.slice(-50),
    };
  }

  // ---- pages written in the chat ---------------------------------------------------------------------

  /**
   * Keeps an HTML (or SVG) page an AI wrote in the chat and returns its address on "localhost": another
   * host than the dashboard, and shown in a frame without its origin (sandbox without allow-same-origin),
   * so its scripts reach nothing of the app. The id is random; the newest 50 pages are kept, in memory.
   */
  async snippet(code: string): Promise<{ url: string }> {
    if (!code.trim() || code.length > 2_000_000) throw new ToolError("snippet_invalid");
    const svg = /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code);
    const id = randomBytes(18).toString("base64url");
    this.snippets.set(id, { html: code, type: svg ? "image/svg+xml" : "text/html; charset=utf-8" });
    while (this.snippets.size > 50) this.snippets.delete(this.snippets.keys().next().value!);
    if (!this.snippetServer) {
      const handle = (req: IncomingMessage, res: ServerResponse) => {
        const port = this.snippetServer?.port ?? 0;
        const host = req.headers.host;
        if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}` && host !== `[::1]:${port}`) return void res.writeHead(403).end();
        const m = /^\/s\/([A-Za-z0-9_-]{20,})$/.exec(req.url ?? "");
        const page = m ? this.snippets.get(m[1]!) : undefined;
        if (!page || req.method !== "GET") return void res.writeHead(404).end();
        res.writeHead(200, { "content-type": page.type, "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
        res.end(page.html);
      };
      const server = createServer(handle);
      const port = await new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
      });
      const v6 = createServer(handle);
      v6.on("error", () => undefined);
      v6.listen(port, "::1");
      server.on("close", () => v6.close());
      this.snippetServer = { server, port };
    }
    return { url: `http://localhost:${this.snippetServer.port}/s/${id}` };
  }

  // ---- dev servers ------------------------------------------------------------------------------------

  /**
   * Starts a server that keeps running (npm run dev…) in a folder, and waits until it prints its local
   * address or `ms` pass. The same command in the same folder is reused.
   */
  async startServer(command: string, cwd: string, env: NodeJS.ProcessEnv, ms = SERVER_START_MS): Promise<DevServer> {
    for (const s of this.servers.values()) if (s.running && s.command === command && s.cwd === cwd) return s;
    // npm, node, pnpm… found however the app was opened; BitPull's own Node.js when the computer has none.
    let prepared: Prepared;
    try {
      prepared = await prepareCommand(command, cwd);
    } catch (err) {
      throw new ToolError((err as Error).message === "node_unsupported_system" ? "node_unsupported_system" : "node_install_failed");
    }
    env = withPath(env);
    const windows = process.platform === "win32";
    const child = windows
      ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
      : spawn("/bin/sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const note = prepared.installedNode ? `BitPull uses its own Node.js ${PORTABLE_NODE.version}${prepared.oldNode ? ` (this computer has ${prepared.oldNode}, too old for this project)` : " (none found on this computer)"}.\n` : "";
    const s: DevServer = { id: randomUUID(), command, cwd, url: null, started: Date.now(), running: true, output: note, child };
    this.servers.set(s.id, s);
    const feed = (c: Buffer) => {
      s.output = (s.output + c.toString()).slice(-SERVER_OUTPUT);
      s.url ??= urlInOutput(s.output);
    };
    child.stdout?.on("data", feed);
    child.stderr?.on("data", feed);
    child.on("error", (err) => {
      s.output += `\n${err.message}`;
      s.running = false;
    });
    child.on("close", (code) => {
      s.running = false;
      s.output += `\n(exit code ${code ?? -1})`;
      if (notFound(s.output, code)) s.notFound = true;
    });
    const end = Date.now() + ms;
    while (Date.now() < end && s.running && !s.url) await new Promise((r) => setTimeout(r, 250));
    // Give the server a moment to answer after printing its address.
    if (s.url) await new Promise((r) => setTimeout(r, 400));
    return s;
  }

  stopServer(id: string) {
    const s = this.servers.get(id);
    if (!s) return false;
    killTree(s.child);
    s.running = false;
    this.servers.delete(id);
    return true;
  }

  /** Stops everything: servers, proxies, pages. */
  close() {
    for (const s of this.servers.values()) killTree(s.child);
    this.servers.clear();
    for (const w of this.waiting.values()) clearTimeout(w.timer);
    this.waiting.clear();
    for (const p of this.pages.values()) p.ws.terminate();
    for (const p of this.proxies.values()) {
      p.wss.close();
      p.server.close();
      p.server.closeAllConnections?.();
    }
    this.proxies.clear();
    this.snippetServer?.server.close();
    this.snippetServer = null;
    this.snippets.clear();
  }
}

function killTree(child: ChildProcess) {
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  else if (child.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
}

/** One preview for the whole app: the dashboard, the agent and the MCP tools see the same page. */
let shared: PreviewHub | null = null;
export function previewHub(): PreviewHub {
  shared ??= new PreviewHub();
  return shared;
}
