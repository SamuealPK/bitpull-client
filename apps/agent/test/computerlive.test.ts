import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { localApiKey } from "../src/config.js";
import { LIVE_BRIDGE_PATH, LiveBridge, serverLiveUrl } from "../src/computerlive.js";
import type { AgentContext } from "../src/tools.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

/** BitPull using the computer, live (2026-12-18): the brain's realtime session goes through BitPull's server. */
describe("the live bridge", () => {
  it("names the server's live address", () => {
    expect(serverLiveUrl("https://bitpull.cloud", "gpt-realtime-2.1")).toBe("wss://bitpull.cloud/v1/computer/live?model=gpt-realtime-2.1");
  });

  it("takes only the brain with BitPull's local key, and passes the session to the server with the person's token", async () => {
    // A fake BitPull server: it records the token and answers each message, with the credits left.
    const fake = new WebSocketServer({ port: 0 });
    closers.push(() => fake.close());
    let auth = "";
    fake.on("connection", (ws, req) => {
      auth = String(req.headers.authorization);
      ws.on("message", (m) => {
        ws.send(JSON.stringify({ type: "echo", got: JSON.parse(String(m)).type }));
        ws.send(JSON.stringify({ type: "bitpull.credits", left: 7.5 }));
      });
    });
    const fakeUrl = `ws://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    const config = { controlToken: "ct", coordinatorUrl: "https://bitpull.cloud", computerUse: { enabled: true, model: "auto" } };
    const ctx = { config, client: { sessionToken: "session-1" } } as unknown as AgentContext;
    const bridge = new LiveBridge(ctx, (url, headers) => new WebSocket(url.replace("wss://bitpull.cloud", fakeUrl), { headers }));
    const http: Server = createServer();
    http.on("upgrade", (req, socket, head) => {
      if (!bridge.handleUpgrade(req, socket, head)) socket.destroy();
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    closers.push(() => http.close());
    const port = (http.address() as AddressInfo).port;
    const dial = (key: string) =>
      new Promise<{ ws?: WebSocket; status?: number }>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${LIVE_BRIDGE_PATH}?model=gpt-realtime-2.1`, { headers: { authorization: `Bearer ${key}` } });
        ws.on("open", () => resolve({ ws }));
        ws.on("unexpected-response", (_q, r) => resolve({ status: r.statusCode }));
        ws.on("error", () => undefined);
      });

    expect((await dial("wrong")).status).toBe(401);
    config.computerUse = { enabled: true, model: "auto", live: false } as never;
    expect((await dial(localApiKey(config))).status).toBe(403);
    config.computerUse = { enabled: true, model: "auto" };

    const { ws } = await dial(localApiKey(config));
    closers.push(() => ws!.terminate());
    const got: any[] = [];
    ws!.on("message", (m) => got.push(JSON.parse(String(m))));
    ws!.send(JSON.stringify({ type: "session.update" }));
    await new Promise((r) => setTimeout(r, 300));
    expect(auth).toBe("Bearer session-1");
    expect(got[0]).toEqual({ type: "echo", got: "session.update" });
    expect(bridge.creditsLeft).toBe(7.5);
  });
});
