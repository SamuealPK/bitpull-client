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
  /** The site's server stopped answering (said once in the log, until it answers again). */
  down?: boolean;
}

/**
 * The page shown in the preview while the site's server does not answer (it stopped, or BitPull restarted
 * and is starting it again): in the app's language, and it tries again by itself.
 */
const WAITING: Record<string, [string, string]> = {
  en: ["The site is not answering yet", "BitPull tries again by itself every few seconds. If it stays like this, press “Start preview” in the app."],
  it: ["Il sito non risponde ancora", "BitPull riprova da solo ogni pochi secondi. Se resta così, premi «Avvia anteprima» nell'app."],
  es: ["El sitio todavía no responde", "BitPull vuelve a intentarlo solo cada pocos segundos. Si sigue así, pulsa «Iniciar vista previa» en la app."],
  fr: ["Le site ne répond pas encore", "BitPull réessaie tout seul toutes les quelques secondes. Si rien ne change, appuyez sur « Lancer l'aperçu » dans l'app."],
  de: ["Die Website antwortet noch nicht", "BitPull versucht es alle paar Sekunden selbst erneut. Wenn es so bleibt, drücke in der App auf „Vorschau starten“."],
  pt: ["O site ainda não responde", "O BitPull tenta de novo sozinho a cada poucos segundos. Se continuar assim, toque em «Iniciar pré-visualização» no app."],
  ru: ["Сайт пока не отвечает", "BitPull сам повторяет попытку каждые несколько секунд. Если ничего не меняется, нажмите «Запустить предпросмотр» в приложении."],
  zh: ["网站还没有响应", "BitPull 每隔几秒会自动重试。如果一直这样，请在应用中点击“启动预览”。"],
  hi: ["साइट अभी जवाब नहीं दे रही", "BitPull हर कुछ सेकंड में खुद फिर कोशिश करता है। अगर ऐसा ही रहे, तो ऐप में “प्रीव्यू शुरू करें” दबाएँ।"],
  bn: ["সাইট এখনও সাড়া দিচ্ছে না", "BitPull কয়েক সেকেন্ড পরপর নিজেই আবার চেষ্টা করে। এমনই থাকলে অ্যাপে “প্রিভিউ শুরু করুন” চাপুন।"],
  ar: ["الموقع لا يستجيب بعد", "يعيد BitPull المحاولة تلقائيًا كل بضع ثوانٍ. إذا بقي الأمر كذلك، اضغط «بدء المعاينة» في التطبيق."],
  id: ["Situs belum merespons", "BitPull mencoba lagi sendiri setiap beberapa detik. Jika tetap begini, tekan “Mulai pratinjau” di aplikasi."],
};
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export function waitingPage(lang: string | undefined, origin: string): string {
  const [title, text] = WAITING[lang ?? ""] ?? WAITING.en!;
  const rtl = lang === "ar" ? ' dir="rtl"' : "";
  return `<!doctype html><html${rtl}><meta charset="utf-8"><title>${esc(title)}</title><body style="font:15px system-ui;padding:32px;color:#555;background:#fff"><h3 style="margin:0 0 8px;color:#333">${esc(title)}</h3><p style="margin:0 0 6px">${esc(text)}</p><p style="margin:0;color:#999;font-size:13px">${esc(origin)}</p><script>setTimeout(function(){location.reload()},3000)</script></body></html>`;
}

interface Page {
  id: string;
  ws: WebSocket;
  /** The site's proxy; null for a page written in the chat (`snippet` is then its id). */
  proxy: Proxy | null;
  snippet?: string;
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
  /** The program serving the site; none for BitPull's own server of a static folder. */
  child?: ChildProcess;
  stop?: () => void;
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
  // After a doctype, never before it: the page would lose its standards mode.
  const type = /^\s*<!doctype[^>]*>/i.exec(html);
  if (type) return type[0] + tag + html.slice(type[0].length);
  return tag + html;
}

export class PreviewHub {
  private proxies = new Map<string, Proxy>();
  private pages = new Map<string, Page>();
  private logs: PreviewLog[] = [];
  private nextLog = 1;
  /** Each command waits for the one page it was sent to: another page cannot answer for it. */
  private waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; page: string }>();
  private servers = new Map<string, DevServer>();
  private listeners = new Set<(e: { kind: "open"; url: string; target: string } | { kind: "page" }) => void>();
  /** The address the person or the AI opened last. */
  current: { url: string; target: string } | null = null;
  /** Pages written by an AI in the chat (an HTML or SVG block), shown on their own address, each with its own key. */
  private snippets = new Map<string, { html: string; type: string; key: string }>();
  private snippetServer: { server: Server; port: number; wss: WebSocketServer } | null = null;
  /** What the chat's pages printed (console, errors): apart from the sites' log, which MCP tools read. */
  private chatLogs: PreviewLog[] = [];
  /** The page the chat's AI asked to show last (chat_page_show): the chat's preview follows it. */
  chatShown: { url: string; n: number } | null = null;
  /** When the app's page last asked for the state: an AI waits for a chat page only when someone shows it. */
  private watched = 0;
  /** How many times a preview was opened: a page sees that someone (the AI, an MCP tool) opened one. */
  opened = 0;
  /** Changes when BitPull starts: a page still showing an old preview sees that it must open it again. */
  readonly epoch = randomBytes(6).toString("hex");
  /** The app's language, for the page shown while a site does not answer. */
  language: () => string | undefined = () => undefined;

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
      if (proxy.down) {
        proxy.down = false;
        this.log("info", `the site at ${proxy.target.origin} answers again`);
      }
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
      const code = (err as NodeJS.ErrnoException).code ?? "";
      // The server is not there (stopped, or BitPull restarted): said once, not once for every file.
      if (/^(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|EPIPE)$/.test(code)) {
        if (!proxy.down) this.log("network", `the site's server at ${proxy.target.origin} is not answering (${code}): it is stopped or still starting`);
        proxy.down = true;
      } else this.log("network", `${req.method} ${req.url}: ${err.message}`);
      if (res.headersSent) return void res.end();
      // A page: one that says so and tries again by itself. Anything else (a script, an image): just the code.
      if (String(req.headers.accept ?? "").includes("text/html")) {
        res.writeHead(503, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(waitingPage(this.language(), proxy.target.origin));
      } else res.writeHead(502, { "cache-control": "no-store" }).end();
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

  private attach(proxy: Proxy | null, ws: WebSocket, snippet?: string) {
    const page: Page = { id: randomUUID(), ws, proxy, ...(snippet ? { snippet } : {}), url: "", title: "", seen: Date.now() };
    // A chat page's messages go to the chat's own log: never mixed with a site's, read by other AIs.
    const into = proxy ? this.logs : this.chatLogs;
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
        if (m.type === "hello") this.log("page", `opened ${page.url}`, into);
        for (const fn of this.listeners) fn({ kind: "page" });
      } else if (m.type === "log") {
        const level = (["log", "info", "warn", "error", "network"] as const).find((l) => l === m.level) ?? "log";
        this.log(level, String(m.text ?? ""), into);
      } else if (m.type === "reply" && m.id) {
        const w = this.waiting.get(m.id);
        if (!w || w.page !== page.id) return;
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

  private log(level: PreviewLog["level"], text: string, into = this.logs) {
    // The proxy and the page may both notice the same failed request.
    const last = into[into.length - 1];
    if (last && last.level === level && last.text === maskSecrets(text.slice(0, 2000)) && Date.now() - last.at < 2000) return;
    into.push({ n: this.nextLog++, at: Date.now(), level, text: maskSecrets(text.slice(0, 2000)) });
    if (into.length > LOG_LIMIT) into.splice(0, into.length - LOG_LIMIT);
  }

  /** The newest page of a site (`chat` false) or of the chat (`chat` true): the two never answer for each other. */
  private newestPage(chat = false): Page | null {
    let best: Page | null = null;
    for (const p of this.pages.values()) if (!p.proxy === chat && (!best || p.seen > best.seen)) best = p;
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
    return this.ask(page, cmd, args, ms);
  }

  private ask(page: Page, cmd: string, args: Record<string, unknown>, ms: number): Promise<unknown> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new ToolError("preview_timeout"));
      }, ms);
      this.waiting.set(id, { resolve, reject, timer, page: page.id });
      page.ws.send(JSON.stringify({ ...args, id, cmd }));
    });
  }

  /** Messages of the page after `after`: console, errors, failed requests. */
  logsAfter(after = 0, levels?: PreviewLog["level"][]) {
    return this.logs.filter((l) => l.n > after && (!levels || levels.includes(l.level)));
  }

  get lastLog() {
    return this.nextLog - 1;
  }

  /** The port of the preview open now (its proxy), for a phone's requests (remote.ts "/__pv/"), or null. */
  currentPort(): number | null {
    if (!this.current) return null;
    const m = /^http:\/\/localhost:(\d+)\//.exec(this.current.url);
    return m ? Number(m[1]) : null;
  }

  /** Whether a site on this computer answers now (any answer counts), without opening it. */
  async alive(value: string): Promise<boolean> {
    const target = localTarget(value);
    return new Promise((resolve) => {
      const r = httpRequest({ host: target.hostname.replace(/^\[|\]$/g, ""), port: target.port || 80, method: "HEAD", path: "/", timeout: 1500 }, (res) => {
        res.resume();
        resolve(true);
      });
      r.on("timeout", () => r.destroy());
      r.on("error", () => resolve(false));
      r.end();
    });
  }

  state() {
    const page = this.newestPage();
    return {
      epoch: this.epoch,
      current: this.current,
      opened: this.opened,
      page: page ? { url: page.url, title: page.title } : null,
      pages: [...this.pages.values()].filter((p) => p.proxy).length,
      servers: [...this.servers.values()].map(({ child: _c, stop: _s, output, ...s }) => ({ ...s, output: output.slice(-4000) })),
      logs: this.logs.slice(-50),
      // The page the chat's AI wants shown: the chat's preview opens it (its address only, never its code).
      chat: this.chatShown,
    };
  }

  /** The app's page asked for the state: someone is there to show a chat page. */
  watching() {
    this.watched = Date.now();
  }

  // ---- pages written in the chat ---------------------------------------------------------------------

  /**
   * Keeps an HTML (or SVG) page an AI wrote in the chat and returns its address on "localhost": another
   * host and port than the dashboard, and shown in a frame without its origin (sandbox without
   * allow-same-origin; the response's own CSP sandbox keeps it so even if opened in a tab), so its scripts
   * reach nothing of the app. The id is random; the newest 50 pages are kept, in memory.
   *
   * An HTML page gets the preview's script, so that the chat's AI can look at it, click and type in it and
   * read its errors (2026-11-30). Its channel answers only to that page's own key, and only commands go
   * to it: look, click, type, scroll. Nothing it sends is more than data for the model.
   */
  async snippet(code: string): Promise<{ url: string; id: string }> {
    if (!code.trim() || code.length > 2_000_000) throw new ToolError("snippet_invalid");
    const svg = /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(code);
    const id = randomBytes(18).toString("base64url");
    const key = randomBytes(24).toString("base64url");
    this.snippets.set(id, { html: svg ? code : injectScript(code, key), type: svg ? "image/svg+xml" : "text/html; charset=utf-8", key });
    while (this.snippets.size > 50) this.snippets.delete(this.snippets.keys().next().value!);
    if (!this.snippetServer) {
      const own = (host: string | undefined) => {
        const port = this.snippetServer?.port ?? 0;
        return host === `localhost:${port}` || host === `127.0.0.1:${port}` || host === `[::1]:${port}`;
      };
      const handle = async (req: IncomingMessage, res: ServerResponse) => {
        if (!own(req.headers.host)) return void res.writeHead(403).end();
        if (req.method === "GET" && (req.url === `${CONTROL_PATH}inject.js` || req.url === `${CONTROL_PATH}html-to-image.js`)) {
          const js = await uiAsset(req.url === `${CONTROL_PATH}inject.js` ? "preview-inject.js" : "vendor/html-to-image.js");
          return void res.writeHead(js ? 200 : 404, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(js ?? "");
        }
        const m = /^\/s\/([A-Za-z0-9_-]{20,})$/.exec(req.url ?? "");
        const page = m ? this.snippets.get(m[1]!) : undefined;
        if (!page || req.method !== "GET") return void res.writeHead(404).end();
        res.writeHead(200, {
          "content-type": page.type,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          // Without an origin wherever it is opened: no storage or cookies of its own, nothing shared with others.
          "content-security-policy": "sandbox allow-scripts allow-forms allow-modals allow-popups",
        });
        res.end(page.html);
      };
      const wss = new WebSocketServer({ noServer: true, maxPayload: 8_000_000 });
      const upgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        const url = new URL(req.url ?? "/", "http://x");
        const k = url.searchParams.get("k") ?? "";
        const entry = [...this.snippets.entries()].find(([, v]) => v.key === k);
        // The page is without origin ("null"): its key, which only that page carries, is what lets it in.
        if (!own(req.headers.host) || url.pathname !== `${CONTROL_PATH}ws` || !entry || String(req.headers.origin ?? "") !== "null") return socket.destroy();
        wss.handleUpgrade(req, socket, head, (ws) => this.attach(null, ws, entry[0]));
      };
      const server = createServer((req, res) => void handle(req, res));
      server.on("upgrade", upgrade);
      const port = await new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
      });
      const v6 = createServer((req, res) => void handle(req, res));
      v6.on("upgrade", upgrade);
      v6.on("error", () => undefined);
      v6.listen(port, "::1");
      server.on("close", () => v6.close());
      this.snippetServer = { server, port, wss };
    }
    return { url: `http://localhost:${this.snippetServer.port}/s/${id}`, id };
  }

  /** The chat's AI shows a page it wrote: the chat's preview opens it, and the AI waits for it to be there. */
  async showChatPage(code: string, ms = 25_000): Promise<{ url: string; id: string; open: boolean }> {
    const shown = await this.snippet(code);
    this.chatShown = { url: shown.url, n: (this.chatShown?.n ?? 0) + 1 };
    // Nobody is looking at the chat (a phone, the app closed): no reason to wait.
    if (Date.now() - this.watched > 15_000) return { ...shown, open: false };
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if ([...this.pages.values()].some((p) => p.snippet === shown.id)) return { ...shown, open: true };
      await new Promise((r) => setTimeout(r, 200));
    }
    return { ...shown, open: false };
  }

  /** Asks the chat's page open now to look, click, type or scroll. */
  async chatCommand(cmd: "look" | "click" | "type" | "scroll", args: Record<string, unknown> = {}): Promise<unknown> {
    const page = this.newestPage(true);
    if (!page) throw new ToolError("chat_page_not_open");
    return this.ask(page, cmd, args, COMMAND_MS);
  }

  /** What the chat's pages printed after `after`. */
  chatLogsAfter(after = 0) {
    return this.chatLogs.filter((l) => l.n > after);
  }

  /** The chat's page open now, if any. */
  chatPage() {
    const page = this.newestPage(true);
    return page ? { url: page.url, title: page.title } : null;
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
      ? // shell: cmd.exe /d /s /c "command" word for word, so quoted paths with spaces survive.
        spawn(command, { shell: true, cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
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

  /** BitPull's own server for a folder of HTML, CSS and JavaScript: nothing to install. */
  async startStatic(root: string): Promise<DevServer> {
    for (const s of this.servers.values()) if (s.running && s.cwd === root && !s.child) return s;
    const { serveStatic } = await import("./siteauto.js");
    const srv = await serveStatic(root);
    const s: DevServer = { id: randomUUID(), command: "BitPull", cwd: root, url: srv.url, started: Date.now(), running: true, output: "", stop: srv.close };
    this.servers.set(s.id, s);
    return s;
  }

  stopServer(id: string) {
    const s = this.servers.get(id);
    if (!s) return false;
    if (s.child) killTree(s.child);
    s.stop?.();
    s.running = false;
    this.servers.delete(id);
    return true;
  }

  /** Stops everything: servers, proxies, pages. */
  close() {
    for (const s of this.servers.values()) {
      if (s.child) killTree(s.child);
      s.stop?.();
    }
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
    this.snippetServer?.wss.close();
    this.snippetServer?.server.close();
    this.snippetServer?.server.closeAllConnections?.();
    this.snippetServer = null;
    this.snippets.clear();
    this.chatLogs = [];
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
