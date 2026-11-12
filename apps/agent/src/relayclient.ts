import WebSocket from "ws";
import type { PublishedRepo } from "./config.js";
import { handleRequest } from "./fileserver.js";

/**
 * Keeps an outgoing connection to the coordinator relay, so other users can read
 * this computer's published repos without opening ports on the router.
 * Every request goes through the same checks as the direct file server.
 */
export function startRelayClient(opts: {
  coordinatorUrl: string;
  token: string;
  nodeId: string;
  repos: () => PublishedRepo[];
  onStatus?: (connected: boolean) => void;
  keepaliveMs?: number;
}): { stop: () => void } {
  let ws: WebSocket | null = null;
  let stopped = false;
  let delay = 1000;
  let timer: NodeJS.Timeout | null = null;

  const connect = () => {
    const url = new URL(`/v1/relay?nodeId=${encodeURIComponent(opts.nodeId)}`, opts.coordinatorUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url, { headers: { authorization: `Bearer ${opts.token}` }, maxPayload: 64_000 });
    ws = socket;
    // Without this a dead connection looks alive, and other people silently stop reaching this computer.
    let answered = true;
    const keepalive = setInterval(() => {
      if (!answered) return socket.terminate();
      answered = false;
      if (socket.readyState === socket.OPEN) socket.ping();
    }, opts.keepaliveMs ?? 25_000);
    socket.on("pong", () => (answered = true));
    socket.on("open", () => {
      delay = 1000;
      opts.onStatus?.(true);
    });
    socket.on("message", async (data) => {
      let id = "";
      try {
        const msg = JSON.parse(String(data)) as { id: string; path: string };
        id = msg.id;
        const r = await handleRequest(opts.repos(), new URL(msg.path, "http://relay.local"));
        ws?.send(JSON.stringify({ id, ...r }));
      } catch {
        if (id) ws?.send(JSON.stringify({ id, status: 500, type: "application/json", body: '{"error":"internal"}' }));
      }
    });
    socket.on("close", () => {
      clearInterval(keepalive);
      opts.onStatus?.(false);
      if (stopped) return;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    });
    socket.on("error", () => {
      /* close follows */
    });
  };
  connect();
  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    },
  };
}
