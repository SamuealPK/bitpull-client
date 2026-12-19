/**
 * BitPull using the computer, live (2026-12-18, owner's choice): the brain's OpenAI realtime session goes through
 * BitPull. The brain connects here, on this computer only, with BitPull's local key (`/v1/computer/openai/realtime`);
 * this bridge opens `/v1/computer/live` on BitPull's server with the person's session, and the server talks to OpenAI
 * with the platform's own key and charges credits (services/coordinator/src/ai/live.ts). No key of OpenAI is ever here.
 */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { localApiKey } from "./config.js";
import type { AgentContext } from "./tools.js";

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export const LIVE_BRIDGE_PATH = "/v1/computer/openai/realtime";

/** What the server says a credit-paid live session needs and costs (GET /v1/ai/live). */
export interface LiveOffer {
  available: boolean;
  model?: string;
  creditsPerMinute?: number;
  reason?: string;
}

/** The address of the live session on BitPull's server, for the model the brain asked for. */
export function serverLiveUrl(coordinatorUrl: string, model: string | null): string {
  const u = new URL("/v1/computer/live", coordinatorUrl.replace(/^http/, "ws"));
  if (model) u.searchParams.set("model", model);
  return u.toString();
}

export class LiveBridge {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 16 << 20 });
  /** Credits left, as the server last said (shown in the panel). */
  creditsLeft: number | null = null;
  /** Why the last session could not start or ended early (shown in the panel). */
  problem: string | null = null;

  constructor(
    private ctx: AgentContext,
    private connect: (url: string, headers: Record<string, string>) => WebSocket = (url, headers) => new WebSocket(url, { headers, maxPayload: 16 << 20 }),
  ) {}

  /** True when the request was this bridge's (accepted or refused). */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== LIVE_BRIDGE_PATH) return false;
    const refuse = (code: number, why: string) => {
      socket.write(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return true;
    };
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
    const key = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    if (!local || !safeEqual(key, localApiKey(this.ctx.config))) return refuse(401, "Unauthorized");
    if (!this.ctx.config.computerUse?.enabled || this.ctx.config.computerUse.live === false) return refuse(403, "Forbidden");
    const token = this.ctx.client.sessionToken;
    if (!token) return refuse(401, "Not signed in");
    this.wss.handleUpgrade(req, socket, head, (brain) => this.join(brain, serverLiveUrl(this.ctx.config.coordinatorUrl, url.searchParams.get("model")), token));
    return true;
  }

  private join(brain: WebSocket, target: string, token: string) {
    const server = this.connect(target, { authorization: `Bearer ${token}` });
    const waiting: string[] = [];
    let done = false;
    const end = (code: number, reason: string) => {
      if (done) return;
      done = true;
      for (const ws of [brain, server]) {
        try {
          if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close(code >= 4000 || code === 1000 ? code : 1011, reason.slice(0, 120));
        } catch {}
      }
    };
    brain.on("message", (data, binary) => {
      if (binary) return;
      if (server.readyState === server.OPEN) server.send(String(data));
      else if (waiting.length < 200) waiting.push(String(data));
    });
    server.on("open", () => {
      this.problem = null;
      for (const m of waiting.splice(0)) server.send(m);
    });
    server.on("message", (data, binary) => {
      if (binary) return;
      const text = String(data);
      if (text.includes('"bitpull.credits"')) {
        try {
          this.creditsLeft = Number((JSON.parse(text) as { left?: number }).left ?? this.creditsLeft);
        } catch {}
      }
      if (brain.readyState === brain.OPEN) brain.send(text);
    });
    // Refused by the server: no credits (402), not offered yet (404), a group's privacy mode (403).
    server.on("unexpected-response", (_req, res) => {
      this.problem = res.statusCode === 402 ? "live_needs_credits" : res.statusCode === 404 ? "live_not_available" : res.statusCode === 403 ? "live_forbidden" : "live_failed";
      end(1011, this.problem);
    });
    server.on("close", (code) => {
      if (code === 4002) this.problem = "live_needs_credits";
      end(code, "server closed");
    });
    server.on("error", () => end(1011, "server not reachable"));
    brain.on("close", () => end(1000, "brain closed"));
    brain.on("error", () => end(1011, "brain error"));
  }
}
