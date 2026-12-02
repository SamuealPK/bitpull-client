import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve, type ServerType } from "@hono/node-server";
import { build } from "esbuild";
import { attachRelay, createApp, migrate, openPglite, RelayHub, Store, type Db } from "@bitpull/coordinator";
// @ts-expect-error plain JavaScript module of the build
import { optionalNatives } from "../../bundle-plugins.mjs";
import { CoordinatorClient } from "../../src/client.js";

/**
 * Real coordinator, real apps in their own processes, built as they are released: only the engine
 * is a stand-in. Between each app and the server sits a proxy that can cut connections in silence.
 */

export const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 45_000) => {
  // A very busy machine is slow, not broken: FAULT_TIME_FACTOR tells the two apart.
  const end = Date.now() + ms * Number(process.env.FAULT_TIME_FACTOR ?? 1);
  while (Date.now() < end) {
    if (await Promise.resolve().then(ok).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for: ${what}`);
};

/** Sits on the way to the server. Connections of tunnels can be frozen: open, but nothing passes. */
class Proxy {
  private server!: net.Server;
  private tunnels = new Set<{ frozen: boolean }>();
  private relays = new Set<{ frozen: boolean }>();
  /** Connections to the relay opened so far. */
  relaysOpened = 0;
  port = 0;

  constructor(private target: () => number) {}

  async start() {
    this.server = net.createServer((client) => {
      const upstream = net.connect(this.target(), "127.0.0.1");
      const link = { frozen: false };
      client.once("data", (first) => {
        const line = first.toString("latin1");
        if (line.startsWith("GET /v1/tunnel")) this.tunnels.add(link);
        if (line.startsWith("GET /v1/relay")) {
          this.relays.add(link);
          this.relaysOpened++;
        }
        upstream.write(first);
        client.on("data", (d) => link.frozen || upstream.write(d));
      });
      upstream.on("data", (d) => link.frozen || client.write(d));
      const end = () => {
        this.tunnels.delete(link);
        this.relays.delete(link);
        client.destroy();
        upstream.destroy();
      };
      for (const s of [client, upstream]) {
        s.on("error", end);
        s.on("close", () => link.frozen || end());
      }
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.port = (this.server.address() as AddressInfo).port;
  }

  /** What a router does when it forgets a connection: neither side is told. */
  freezeTunnels() {
    const n = this.tunnels.size;
    for (const link of this.tunnels) link.frozen = true;
    this.tunnels.clear();
    return n;
  }

  freezeRelay() {
    const n = this.relays.size;
    for (const link of this.relays) link.frozen = true;
    this.relays.clear();
    return n;
  }

  stop() {
    this.server.close();
  }
}

export class App {
  child: ChildProcess | null = null;
  port = 0;
  token = "";
  nodeId = "";
  log = "";
  readonly proxy: Proxy;
  readonly home = mkdtempSync(join(tmpdir(), "bitpull-kit-node-"));
  private device = randomUUID().replace(/-/g, "").repeat(2);

  constructor(private cluster: Cluster) {
    this.proxy = new Proxy(() => cluster.port);
  }

  async start(keepaliveMs = this.cluster.keepaliveMs) {
    if (!this.proxy.port) await this.proxy.start();
    const child = spawn(process.execPath, [this.cluster.bundle], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        BITPULL_HOME: this.home,
        KIT_COORDINATOR: `http://127.0.0.1:${this.proxy.port}`,
        KIT_TOKEN: this.cluster.sessionToken,
        KIT_DEVICE: this.device,
        KIT_STUB: join(__dirname, "engine-stub.cjs"),
        KIT_PIDS: this.cluster.pidFile,
        KIT_KEEPALIVE_MS: String(keepaliveMs),
        KIT_DIRECT: this.cluster.direct,
        // Everything the kit starts ends with the test runner, even when the runner is killed.
        KIT_RUNNER: String(process.pid),
      },
    });
    this.child = child;
    let out = "";
    child.stderr.on("data", (d: Buffer) => (this.log = (this.log + d.toString()).slice(-4000)));
    await new Promise<void>((resolve, reject) => {
      child.on("exit", (code) => reject(new Error(`the app stopped by itself (${code}): ${this.log}`)));
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
        const line = out.split("\n").find((l) => l.startsWith("{"));
        if (!line || !out.includes("\n")) return;
        Object.assign(this, JSON.parse(line) as { port: number; token: string; nodeId: string });
        resolve();
      });
    });
  }

  alive() {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null;
  }

  kill() {
    this.child?.removeAllListeners("exit");
    this.child?.kill("SIGKILL");
  }

  async api(path: string, body?: unknown): Promise<{ status: number; body: any }> {
    const res = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-bitpull-token": this.token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  ask(prompt: string) {
    return this.api("/api/ask", { prompt, model: MODEL, placement: "mine" });
  }

  /** The APIs for other tools: they use the local key, not the dashboard's header. */
  async tool(path: string, body?: unknown, headers: Record<string, string> = { authorization: `Bearer ${this.token}` }) {
    const res = await fetch(`http://127.0.0.1:${this.port}${path}`, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* a stream */
    }
    return { status: res.status, text, json };
  }

  /** Asks word by word; `stopAfter` hangs up after that many lines. */
  async stream(prompt: string, stopAfter = Infinity) {
    const stop = new AbortController();
    const res = await fetch(`http://127.0.0.1:${this.port}/api/chat/stream`, {
      method: "POST",
      signal: stop.signal,
      headers: { "content-type": "application/json", "x-bitpull-token": this.token },
      body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content: prompt }] }),
    });
    const lines: any[] = [];
    if (!res.ok) return { status: res.status, lines };
    let rest = "";
    const decoder = new TextDecoder();
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        rest += decoder.decode(chunk, { stream: true });
        const parts = rest.split("\n");
        rest = parts.pop()!;
        lines.push(...parts.filter(Boolean).map((l) => JSON.parse(l)));
        if (lines.length >= stopAfter) stop.abort();
      }
    } catch {
      /* hung up on purpose */
    }
    return { status: res.status, lines };
  }
}

export const MODEL = "group:qwen2.5-0.5b";

export class Cluster {
  bundle = "";
  sessionToken = "";
  port = 0;
  pidFile = "";
  keepaliveMs = 300;
  apps: App[] = [];
  /** How far the server's clock is ahead: long waits take no time. */
  skewMs = 0;
  private dir = mkdtempSync(join(tmpdir(), "bitpull-kit-"));

  /** Whether computers can reach each other directly: "open", "blocked" or not at all. */
  constructor(readonly direct: "" | "open" | "blocked" = "") {}

  private db!: Db;
  private server!: ServerType;
  private relay!: RelayHub;
  private sockets = new Set<net.Socket>();

  async start() {
    this.pidFile = join(this.dir, "engines.pid");
    this.bundle = join(this.dir, "agent.cjs");
    await build({
      entryPoints: [join(__dirname, "agent-main.ts")],
      outfile: this.bundle,
      bundle: true,
      platform: "node",
      target: "node20",
      format: "cjs",
      plugins: [optionalNatives],
      define: { __BITPULL_VERSION__: '"0.1.99"', __BITPULL_UI__: '""', __BITPULL_UI_I18N__: "{}", __BITPULL_COORDINATOR__: '""' },
      logLevel: "silent",
    });
    this.db = await openPglite();
    await migrate(this.db);
    await this.startServer();
    const { token } = await new CoordinatorClient(`http://127.0.0.1:${this.port}`).register("kit@example.com", "una-password-lunga");
    this.sessionToken = token;
  }

  async startServer() {
    const store = new Store(this.db);
    this.relay = new RelayHub();
    const now = () => new Date(Date.now() + this.skewMs);
    await new Promise<void>((resolve) => {
      this.server = serve({ fetch: createApp({ store, relay: this.relay, now }).fetch, port: this.port }, (info) => {
        this.port = info.port;
        resolve();
      });
    });
    (this.server as unknown as Server).on("connection", (s: net.Socket) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    attachRelay(this.server as unknown as Server, this.relay, store, now);
  }

  /** The server goes away with no goodbye, as in a deploy or a crash, and comes back. */
  async restartServer() {
    const closed = new Promise((r) => this.server.close(r));
    for (const s of this.sockets) s.destroy();
    await closed;
    await this.startServer();
  }

  async app() {
    const a = new App(this);
    this.apps.push(a);
    await a.start();
    // The server knows the computer only after its first heartbeat: keep asking until it does.
    await until("the computer joining the network", async () => (await a.api("/api/network", { id: a.nodeId, inNetwork: true })).status === 200);
    return a;
  }

  async stop() {
    // Each app first, and only then its engines: a dying app must not leave one starting.
    for (const a of this.apps) a.kill();
    await new Promise((r) => setTimeout(r, 300));
    for (const a of this.apps) {
      a.proxy.stop();
      rmSync(a.home, { recursive: true, force: true });
    }
    // Engines left behind by apps killed in a test.
    if (existsSync(this.pidFile)) {
      for (const pid of readFileSync(this.pidFile, "utf8").split("\n").filter(Boolean)) {
        try {
          process.kill(Number(pid), "SIGKILL");
        } catch {
          /* already gone */
        }
      }
    }
    this.server.close();
    for (const s of this.sockets) s.destroy();
    await this.db.close();
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** The command line of a running engine, as the system sees it. */
  engineCommand(name: "llama-server" | "ggml-rpc-server") {
    // An engine that is restarting has a new number a moment later: read the one running now, a few times.
    for (let i = 0; i < 50; i++) {
      const pid = this.engines(name)[0];
      if (pid) {
        try {
          return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
        } catch {
          /* it ended between the two reads */
        }
      }
      execFileSync("sleep", ["0.2"]);
    }
    throw new Error(`no ${name} running`);
  }

  /** Processes of the engine that are running now, as the system sees them. */
  engines(name: "llama-server" | "ggml-rpc-server") {
    if (!existsSync(this.pidFile)) return [];
    return readFileSync(this.pidFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map(Number)
      .filter((pid) => {
        try {
          return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(name);
        } catch {
          return false;
        }
      });
  }
}
