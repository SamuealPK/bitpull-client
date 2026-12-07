import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { Config } from "./config.js";
import { ToolError } from "./tools.js";

/**
 * The person's own browser, joined to BitPull through its extension (owner's request, 2026-11-28: "like
 * Claude in Chrome: it can go in and see the browser once it was authorised"). What keeps it safe:
 *   - Joined once, by a code the extension shows and the person confirms in the app. Only a token's hash is
 *     kept here; the socket accepts only a browser extension's origin with that token.
 *   - The AI reads or acts on a site only after the person allowed that site (in the chat, with a click).
 *   - The extension itself refuses passwords and card numbers, and stops before a click or a key that could
 *     send, buy or publish something unless the person confirmed that very step.
 * Everything stays on this computer: the extension speaks only to 127.0.0.1.
 */

const PAIR_MS = 5 * 60_000;
const COMMAND_MS = 45_000;

export interface BrowserLink {
  tokenHash: string;
  at: string;
  name: string;
}

interface Pairing {
  id: string;
  code: string;
  name: string;
  at: number;
  token?: string;
  denied?: boolean;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** "https://shop.example.com/a?b" → "https://shop.example.com"; null for what is not a web page. */
export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** Whether a site was allowed: the very origin, or a parent domain the person allowed ("example.com" covers "shop.example.com"). */
export function siteAllowed(sites: string[], url: string): boolean {
  const origin = originOf(url);
  if (!origin) return false;
  const host = new URL(origin).hostname;
  return sites.some((s) => {
    const o = originOf(s.includes("://") ? s : `https://${s}`);
    if (!o) return false;
    const h = new URL(o).hostname;
    return o === origin || host === h || host.endsWith(`.${h}`);
  });
}

export class BrowserBridge {
  private pairings = new Map<string, Pairing>();
  private socket: WebSocket | null = null;
  private browserName = "";
  private waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  constructor(private o: { config: () => Config; save: () => Promise<void> }) {}

  private get cfg() {
    return this.o.config();
  }

  // ---- joining -------------------------------------------------------------------------------------
  /** Asked by the extension, without a token: a code to show, that the person confirms in the app. */
  pairRequest(b: { name?: unknown }) {
    const now = Date.now();
    for (const [id, p] of this.pairings) if (now - p.at > PAIR_MS) this.pairings.delete(id);
    // A page or program asking again and again cannot fill the app with requests.
    if ([...this.pairings.values()].filter((p) => !p.token && !p.denied).length >= 3) throw new ToolError("browser_pair_busy");
    const p: Pairing = { id: randomUUID(), code: `${randomInt(100, 1000)}-${randomInt(100, 1000)}`, name: String(b.name ?? "Browser").replace(/[^\p{L}\p{N} ._()-]/gu, "").slice(0, 40) || "Browser", at: now };
    this.pairings.set(p.id, p);
    return { pair: p.id, code: p.code };
  }

  /** Polled by the extension: the token once, right after the person confirmed. */
  pairStatus(b: { pair?: unknown }) {
    const p = this.pairings.get(String(b.pair ?? ""));
    if (!p || Date.now() - p.at > PAIR_MS) return { state: "gone" };
    if (p.denied) {
      this.pairings.delete(p.id);
      return { state: "denied" };
    }
    if (!p.token) return { state: "waiting" };
    this.pairings.delete(p.id);
    return { state: "approved", token: p.token };
  }

  /** The person's click in the app, after comparing the code. */
  async approve(b: { pair?: unknown; code?: unknown }) {
    const p = this.pairings.get(String(b.pair ?? ""));
    if (!p || Date.now() - p.at > PAIR_MS || p.denied) throw new ToolError("browser_pair_gone");
    // The person types the code the extension shows: a request nobody here made can never be joined by one click.
    const typed = String(b.code ?? "").replace(/\D/g, "");
    if (typed !== p.code.replace(/\D/g, "")) throw new ToolError("browser_pair_wrong_code");
    p.token = randomBytes(32).toString("base64url");
    // One browser at a time: joining a new one ends the old link.
    this.cfg.browserLink = { tokenHash: hash(p.token), at: new Date().toISOString(), name: p.name };
    this.socket?.close(4001, "replaced");
    await this.o.save();
    return this.view();
  }

  deny(b: { pair?: unknown }) {
    const p = this.pairings.get(String(b.pair ?? ""));
    if (p) p.denied = true;
    return this.view();
  }

  async unlink() {
    this.cfg.browserLink = null;
    this.socket?.close(4002, "unlinked");
    this.socket = null;
    await this.o.save();
    return this.view();
  }

  async allowSite(b: { site?: unknown }) {
    const site = originOf(String(b.site ?? "").includes("://") ? String(b.site) : `https://${String(b.site ?? "")}`);
    if (!site) throw new ToolError("browser_bad_site");
    const sites = this.cfg.browserSites ?? [];
    if (!sites.includes(site)) this.cfg.browserSites = [...sites, site];
    await this.o.save();
    return this.view();
  }

  async removeSite(b: { site?: unknown }) {
    this.cfg.browserSites = (this.cfg.browserSites ?? []).filter((s) => s !== b.site);
    await this.o.save();
    return this.view();
  }

  view() {
    const now = Date.now();
    return {
      linked: !!this.cfg.browserLink,
      name: this.cfg.browserLink?.name ?? null,
      since: this.cfg.browserLink?.at ?? null,
      connected: !!this.socket,
      browser: this.browserName || null,
      sites: this.cfg.browserSites ?? [],
      pending: [...this.pairings.values()].filter((p) => !p.token && !p.denied && now - p.at < PAIR_MS).map((p) => ({ pair: p.id, code: p.code, name: p.name })),
    };
  }

  // ---- the extension's socket ----------------------------------------------------------------------
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/api/browser/ws") return false;
    const origin = String(req.headers.origin ?? "");
    const link = this.cfg.browserLink;
    const token = url.searchParams.get("k") ?? "";
    // Only a browser extension (never a web page) with the token the person gave it.
    if (!/^(chrome|moz|safari-web)-extension:\/\//.test(origin) || !link || !token || hash(token) !== link.tokenHash) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return true;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.socket?.close(4001, "replaced");
      this.socket = ws;
      ws.on("message", (data) => this.onMessage(String(data)));
      ws.on("close", () => {
        if (this.socket === ws) this.socket = null;
        for (const [id, w] of this.waiting) {
          clearTimeout(w.timer);
          w.reject(new ToolError("browser_disconnected"));
          this.waiting.delete(id);
        }
      });
    });
    return true;
  }

  private onMessage(text: string) {
    let m: { id?: string; type?: string; ok?: boolean; result?: unknown; error?: string; browser?: string };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.type === "hello") this.browserName = String(m.browser ?? "").slice(0, 60);
    if (!m.id) return;
    const w = this.waiting.get(m.id);
    if (!w) return;
    this.waiting.delete(m.id);
    clearTimeout(w.timer);
    if (m.ok) w.resolve(m.result);
    else w.reject(new ToolError(String(m.error ?? "browser_error").slice(0, 300)));
  }

  private send(cmd: string, args: Record<string, unknown>): Promise<unknown> {
    const ws = this.socket;
    if (!ws) throw new ToolError(this.cfg.browserLink ? "browser_not_connected" : "browser_not_linked");
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new ToolError("browser_timeout"));
      }, COMMAND_MS);
      this.waiting.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, cmd, args }));
    });
  }

  /**
   * A command for the extension. Anything that reads or acts on a page is refused, before it reaches the
   * browser, unless the person allowed that site. `person` is true only on the person's own click.
   */
  async command(b: { cmd?: unknown; tab?: unknown; url?: unknown; ref?: unknown; text?: unknown; key?: unknown; dy?: unknown; submit?: unknown; person?: unknown; dry?: unknown }) {
    const cmd = String(b.cmd ?? "");
    const tab = typeof b.tab === "number" ? b.tab : undefined;
    const sites = this.cfg.browserSites ?? [];
    const needSite = (url: string) => {
      if (!siteAllowed(sites, url)) throw new ToolError(`browser_site_not_allowed: ${originOf(url) ?? url.slice(0, 80)}`);
    };
    switch (cmd) {
      case "tabs":
        return this.send("tabs", {});
      case "open": {
        const url = String(b.url ?? "");
        if (!originOf(url)) throw new ToolError("browser_bad_url");
        needSite(url);
        return this.send("open", { url, tab });
      }
      case "read":
      case "click":
      case "type":
      case "key":
      case "scroll":
      case "back": {
        const info = (await this.send("info", { tab })) as { url?: string };
        needSite(String(info?.url ?? ""));
        return this.send(cmd, { tab, ref: b.ref, text: b.text, key: b.key, dy: b.dy, submit: b.submit === true, person: b.person === true, dry: b.dry === true });
      }
      default:
        throw new ToolError("browser_unknown_command");
    }
  }

  close() {
    this.socket?.close();
    this.wss.close();
  }
}
