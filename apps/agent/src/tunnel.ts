import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import net from "node:net";
import { networkInterfaces } from "node:os";
import WebSocket from "ws";

/**
 * Encrypted tunnel between two computers of the same person, through the coordinator. Both sides
 * connect outwards, so no router or firewall needs changing, and the engine behind it listens only
 * on 127.0.0.1: its protocol is not safe on a network, so nothing else may reach it.
 *
 * Frames are AES-256-GCM with a key derived from the group's key and two random salts, one per side.
 * The coordinator carries bytes it cannot read, and cannot alter, replay or reorder them.
 *
 * When the two computers can reach each other on a local network, the data goes straight between
 * them. The worker offers its local addresses inside this channel, so the server never sees them, and
 * listens only for a few seconds. Each side must prove it has the group's key before anything else
 * happens, and frames are encrypted the same way, with a key of their own. If it does not work, for
 * example because of a firewall, the data simply keeps going through the coordinator.
 */

const OPEN = 1;
const DATA = 2;
const CLOSE = 3;
const PING = 4;
const OFFER = 5;
const NO_DIRECT = 6;
const CHUNK = 64 * 1024;
const PAUSE_BYTES = 4 * 1024 * 1024;
/** A connection with no traffic is checked this often, and dropped if it does not answer. */
const KEEPALIVE_MS = 25_000;
/** How long a computer waits to find out if a direct link works. */
const DIRECT_WAIT_MS = 6000;
const DIRECT_DIAL_MS = 2500;
const MAX_DIRECT_FRAME = 1_000_000;
const MAGIC = Buffer.from("BPD1");

export type TunnelRole = "host" | "worker";

/** The encrypted channel of one connection: a fresh key each time, with a counter per direction. */
export class TunnelCipher {
  private key: Buffer;
  private sent = 0n;
  private received = 0n;

  constructor(
    groupKey: Buffer,
    hostSalt: Buffer,
    workerSalt: Buffer,
    private role: TunnelRole,
  ) {
    this.key = Buffer.from(hkdfSync("sha256", groupKey, Buffer.concat([hostSalt, workerSalt]), "bitpull-group-tunnel", 32));
  }

  private nonce(from: TunnelRole, counter: bigint) {
    const n = Buffer.alloc(12);
    n[0] = from === "host" ? 1 : 2;
    n.writeBigUInt64BE(counter, 4);
    return n;
  }

  seal(plain: Buffer): Buffer {
    const c = createCipheriv("aes-256-gcm", this.key, this.nonce(this.role, this.sent++));
    const body = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([c.getAuthTag(), body]);
  }

  /** Throws if the frame was changed, repeated or moved. */
  open(frame: Buffer): Buffer {
    const from = this.role === "host" ? "worker" : "host";
    const d = createDecipheriv("aes-256-gcm", this.key, this.nonce(from, this.received++));
    d.setAuthTag(frame.subarray(0, 16));
    return Buffer.concat([d.update(frame.subarray(16)), d.final()]);
  }
}

const frame = (type: number, conn: number, data: Buffer = Buffer.alloc(0)) => {
  const head = Buffer.alloc(5);
  head[0] = type;
  head.writeUInt32BE(conn, 1);
  return Buffer.concat([head, data]);
};

export type TunnelLink = "direct" | "server";

/** Addresses of a local network, also a cable or a private VPN. Never a public one. */
/**
 * A private network address (home or office network, or a shared one such as Tailscale's 100.64/10):
 * the only kind a direct link uses. Never this computer itself (127/8), link-local (169.254/16),
 * 0.0.0.0, multicast or broadcast, so a group member cannot make the host knock on its own services.
 */
export function isLanAddress(host: string): boolean {
  if (!net.isIPv4(host)) return false;
  const [a, b] = host.split(".").map(Number) as [number, number];
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function localAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === "IPv4" && !a.internal && isLanAddress(a.address)) out.push(a.address);
    }
  }
  return out.slice(0, 8);
}

const proof = (groupKey: Buffer, who: TunnelRole, hostSalt: Buffer, workerSalt: Buffer) =>
  createHmac("sha256", Buffer.from(hkdfSync("sha256", groupKey, Buffer.alloc(0), "bitpull-group-direct", 32))).update(who).update(hostSalt).update(workerSalt).digest();

const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** Reads exact amounts from a socket during the handshake, and gives up if they do not arrive. */
function reader(socket: net.Socket) {
  let buf = Buffer.alloc(0);
  let wanted: { n: number; done: (b: Buffer) => void } | null = null;
  const pump = () => {
    if (wanted && buf.length >= wanted.n) {
      const { n, done } = wanted;
      wanted = null;
      const out = buf.subarray(0, n);
      buf = buf.subarray(n);
      done(out);
    }
  };
  const onData = (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    // Someone who has proven nothing does not get to fill this computer's memory.
    if (buf.length > MAX_DIRECT_FRAME) return socket.destroy();
    pump();
  };
  socket.on("data", onData);
  return {
    read: (n: number) =>
      new Promise<Buffer>((done) => {
        wanted = { n, done };
        pump();
      }),
    /** What arrived after the handshake: the first frames. */
    finish: () => {
      socket.off("data", onData);
      return buf;
    },
  };
}

/** A proven connection: frames of a length and encrypted data, with its own check of being alive. */
class DirectLink {
  private buf = Buffer.alloc(0);
  private seen = Date.now();
  private timer: NodeJS.Timeout;
  private closed = false;

  constructor(
    private socket: net.Socket,
    private cipher: TunnelCipher,
    first: Buffer,
    private onFrame: (plain: Buffer) => void,
    private onClose: () => void,
    keepaliveMs: number,
  ) {
    socket.setNoDelay(true);
    socket.on("data", (d: Buffer) => this.receive(d));
    socket.on("close", () => this.gone());
    socket.on("error", () => socket.destroy());
    this.timer = setInterval(() => {
      if (Date.now() - this.seen > keepaliveMs * 2) return socket.destroy();
      this.send(frame(PING, 0));
    }, keepaliveMs);
    if (first.length) this.receive(first);
  }

  private receive(d: Buffer) {
    this.seen = Date.now();
    this.buf = Buffer.concat([this.buf, d]);
    try {
      while (!this.closed && this.buf.length >= 4) {
        const n = this.buf.readUInt32BE(0);
        if (n > MAX_DIRECT_FRAME) throw new Error("frame too large");
        if (this.buf.length < 4 + n) return;
        const plain = this.cipher.open(this.buf.subarray(4, 4 + n));
        this.buf = this.buf.subarray(4 + n);
        this.onFrame(plain);
      }
    } catch {
      // Changed, repeated or moved: nothing more from this connection is believed.
      this.socket.destroy();
    }
  }

  private gone() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.onClose();
  }

  send(plain: Buffer) {
    const sealed = this.cipher.seal(plain);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(sealed.length);
    this.socket.write(Buffer.concat([len, sealed]));
  }

  buffered() {
    return this.socket.writableLength;
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.socket.destroy();
  }
}

export interface TunnelOptions {
  coordinatorUrl: string;
  token: string;
  nodeId: string;
  groupId: string;
  workerId: string;
  role: TunnelRole;
  groupKey: Buffer;
  /** Worker: the local port of the engine. */
  targetPort?: number;
  onStatus?: (connected: boolean, link?: TunnelLink) => void;
  keepaliveMs?: number;
  /** A separate relay server to use instead of the coordinator, read at each connection. */
  endpoint?: (workerId: string) => { url: string; ticket: string } | undefined;
  /** Worker: where it can be reached; by default this computer's local addresses. */
  directAddresses?: () => string[];
  /** Host: how an offered address is reached; tests put a network in between. */
  directRoute?: (to: { host: string; port: number }) => { host: string; port: number };
}

/** Starts a tunnel; on the host it resolves with the local port the engine connects to. */
export async function startTunnel(o: TunnelOptions): Promise<{ port: number; stop: () => void; connected: () => boolean; link: () => TunnelLink | null }> {
  let ws: WebSocket | null = null;
  let cipher: TunnelCipher | null = null;
  let direct: DirectLink | null = null;
  let settled = false;
  let session = 0;
  let waitTimer: NodeJS.Timeout | null = null;
  let listeners: net.Server[] = [];
  let stopped = false;
  let delay = 1000;
  let timer: NodeJS.Timeout | null = null;
  let nextConn = 1;
  const sockets = new Map<number, net.Socket>();
  const keepaliveMs = o.keepaliveMs ?? KEEPALIVE_MS;

  const closeAll = () => {
    for (const s of sockets.values()) s.destroy();
    sockets.clear();
  };
  const closeListeners = () => {
    for (const l of listeners) l.close();
    listeners = [];
  };
  /** Through the coordinator: always the way the two sides agree on things. */
  const sendServer = (plain: Buffer) => {
    try {
      if (cipher && ws?.readyState === ws?.OPEN) ws?.send(cipher.seal(plain));
    } catch {
      // A tunnel that fails must never take the whole app down with it.
      ws?.terminate();
    }
  };
  const send = (plain: Buffer) => (direct ? direct.send(plain) : sendServer(plain));
  const buffered = () => (direct ? direct.buffered() : (ws?.bufferedAmount ?? 0));
  /** The way is chosen: only now can the engine use the tunnel. */
  const settle = () => {
    if (settled) return;
    settled = true;
    if (waitTimer) clearTimeout(waitTimer);
    closeListeners();
    o.onStatus?.(true, direct ? "direct" : "server");
  };
  /** Reads a local socket into the tunnel, slowing down when the network cannot keep up. */
  const pipeSocket = (conn: number, s: net.Socket) => {
    sockets.set(conn, s);
    s.on("data", (d: Buffer) => {
      for (let i = 0; i < d.length; i += CHUNK) send(frame(DATA, conn, d.subarray(i, i + CHUNK)));
      if (buffered() > PAUSE_BYTES) {
        s.pause();
        const wait = setInterval(() => {
          if (s.destroyed || buffered() < PAUSE_BYTES / 2) {
            clearInterval(wait);
            if (!s.destroyed) s.resume();
          }
        }, 10);
      }
    });
    const end = () => {
      if (sockets.delete(conn)) send(frame(CLOSE, conn));
    };
    s.on("close", end);
    s.on("error", () => s.destroy());
  };

  const onFrame = (plain: Buffer) => {
    const type = plain[0];
    const conn = plain.readUInt32BE(1);
    if (type === OPEN && o.role === "worker") {
      pipeSocket(conn, net.connect(o.targetPort!, "127.0.0.1"));
    } else if (type === DATA) {
      sockets.get(conn)?.write(plain.subarray(5));
    } else if (type === CLOSE) {
      const s = sockets.get(conn);
      sockets.delete(conn);
      s?.destroy();
    }
  };

  /** A direct link that falls cannot be taken over: both sides start again from a new handshake. */
  const useDirect = (socket: net.Socket, c: TunnelCipher, first: Buffer) => {
    direct = new DirectLink(socket, c, first, onFrame, () => {
      direct = null;
      ws?.terminate();
    }, keepaliveMs);
  };

  const dial = (to: { host: string; port: number }, mine: number) =>
    new Promise<boolean>((resolve) => {
      const socket = net.connect(to.port, to.host);
      const fail = () => {
        clearTimeout(limit);
        socket.destroy();
        resolve(false);
      };
      const limit = setTimeout(fail, DIRECT_DIAL_MS);
      socket.on("error", fail);
      socket.on("close", fail);
      socket.on("connect", async () => {
        const hostSalt = randomBytes(32);
        const r = reader(socket);
        socket.write(Buffer.concat([MAGIC, hostSalt]));
        const answer = await r.read(64);
        const workerSalt = answer.subarray(0, 32);
        if (mine !== session || direct || !same(answer.subarray(32), proof(o.groupKey, "worker", hostSalt, workerSalt))) return fail();
        clearTimeout(limit);
        socket.off("error", fail);
        socket.off("close", fail);
        socket.write(proof(o.groupKey, "host", hostSalt, workerSalt));
        useDirect(socket, new TunnelCipher(o.groupKey, hostSalt, workerSalt, "host"), r.finish());
        settle();
        resolve(true);
      });
    });

  /** Host: tries the addresses offered. Whatever happens, it ends with a way to go on. */
  const tryDirect = async (offered: unknown, mine: number) => {
    const addresses = (Array.isArray(offered) ? (offered as { host: unknown; port: unknown }[]) : [])
      .filter((a) => typeof a?.host === "string" && net.isIPv4(a.host) && Number.isInteger(a.port) && (a.port as number) > 0 && (a.port as number) < 65536)
      // Only private network addresses. `directRoute` exists for tests, which decide the route themselves.
      .filter((a) => !!o.directRoute || isLanAddress(a.host as string))
      .slice(0, 8) as { host: string; port: number }[];
    const results = await Promise.all(addresses.map((a) => dial(o.directRoute?.(a) ?? a, mine)));
    if (mine !== session) return;
    if (!results.some(Boolean)) sendServer(frame(NO_DIRECT, 0));
    settle();
  };

  /** Worker: nothing reaches the engine from here until the other side has proven who it is. */
  const accept = (socket: net.Socket, mine: number) => {
    socket.on("error", () => socket.destroy());
    const limit = setTimeout(() => socket.destroy(), DIRECT_DIAL_MS);
    const r = reader(socket);
    void (async () => {
      const hello = await r.read(36);
      if (!same(hello.subarray(0, 4), MAGIC)) return socket.destroy();
      const hostSalt = hello.subarray(4);
      const workerSalt = randomBytes(32);
      socket.write(Buffer.concat([workerSalt, proof(o.groupKey, "worker", hostSalt, workerSalt)]));
      const answer = await r.read(32);
      if (mine !== session || direct || !same(answer, proof(o.groupKey, "host", hostSalt, workerSalt))) return socket.destroy();
      clearTimeout(limit);
      useDirect(socket, new TunnelCipher(o.groupKey, hostSalt, workerSalt, "worker"), r.finish());
      settle();
    })();
  };

  const offerDirect = async (mine: number) => {
    const offers: { host: string; port: number }[] = [];
    for (const host of (o.directAddresses ?? localAddresses)()) {
      const server = net.createServer((s) => accept(s, mine));
      server.maxConnections = 8;
      const ok = await new Promise<boolean>((resolve) => {
        server.once("error", () => resolve(false));
        server.listen(0, host, () => resolve(true));
      });
      if (!ok) continue;
      listeners.push(server);
      offers.push({ host, port: (server.address() as net.AddressInfo).port });
    }
    if (mine !== session || settled) return closeListeners();
    sendServer(frame(OFFER, 0, Buffer.from(JSON.stringify(offers))));
  };

  const connect = () => {
    const relay = o.endpoint?.(o.workerId);
    const url = new URL(`/v1/tunnel?nodeId=${encodeURIComponent(o.nodeId)}&group=${encodeURIComponent(o.groupId)}&worker=${encodeURIComponent(o.workerId)}`, relay?.url ?? o.coordinatorUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    // The person's session never reaches a relay server: it gets a ticket valid for this tunnel only.
    const socket = new WebSocket(url, { headers: relay ? { "x-bitpull-ticket": relay.ticket } : { authorization: `Bearer ${o.token}` }, maxPayload: 1_000_000 });
    ws = socket;
    cipher = null;
    settled = false;
    const mine = ++session;
    const mySalt = randomBytes(32);
    // Without this a dead connection looks alive, and the engine finds out only in the middle of an answer.
    let answered = true;
    const keepalive = setInterval(() => {
      if (!answered) return socket.terminate();
      answered = false;
      if (socket.readyState === socket.OPEN) socket.ping();
    }, keepaliveMs);
    socket.on("pong", () => (answered = true));
    socket.on("message", (data, isBinary) => {
      try {
        const buf = data as Buffer;
        if (!isBinary) {
          // The coordinator says both sides are here: each sends its salt.
          if (String(buf) === "peer") socket.send(Buffer.concat([Buffer.from("salt"), mySalt]));
          return;
        }
        if (!cipher) {
          if (buf.length !== 36 || buf.subarray(0, 4).toString() !== "salt") return socket.close();
          const theirs = buf.subarray(4);
          cipher = new TunnelCipher(o.groupKey, o.role === "host" ? mySalt : theirs, o.role === "host" ? theirs : mySalt, o.role);
          delay = 1000;
          // An older app says nothing about direct links: after a moment the data goes through the server.
          waitTimer = setTimeout(settle, DIRECT_WAIT_MS);
          if (o.role === "worker") void offerDirect(mine);
          return;
        }
        const plain = cipher.open(buf);
        if (plain[0] === OFFER && o.role === "host") {
          void tryDirect(JSON.parse(plain.subarray(5).toString()), mine);
        } else if (plain[0] === NO_DIRECT && o.role === "worker") {
          settle();
        } else {
          onFrame(plain);
        }
      } catch {
        socket.close(4002, "bad frame");
      }
    });
    socket.on("close", () => {
      clearInterval(keepalive);
      if (waitTimer) clearTimeout(waitTimer);
      closeListeners();
      session++;
      const link = direct;
      direct = null;
      link?.close();
      o.onStatus?.(false);
      cipher = null;
      settled = false;
      closeAll();
      if (stopped) return;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 30_000);
    });
    socket.on("error", () => {
      /* close follows */
    });
  };

  let server: net.Server | null = null;
  let port = 0;
  if (o.role === "host") {
    const listener = net.createServer((s) => {
      if (!cipher || !settled) return s.destroy();
      const conn = nextConn++;
      send(frame(OPEN, conn));
      pipeSocket(conn, s);
    });
    server = listener;
    await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
    port = (listener.address() as net.AddressInfo).port;
  }
  connect();
  return {
    port,
    connected: () => !!cipher && settled,
    link: () => (!!cipher && settled ? (direct ? "direct" : "server") : null),
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      closeAll();
      closeListeners();
      direct?.close();
      direct = null;
      ws?.close();
      server?.close();
    },
  };
}

// ---- a direct link for one question (the company's computers, 2026-12-17) ----------------------------------------
// The same proofs and encryption as a group's direct link, with the question's own key: only the person who asked and
// the computer that answers have it. The computer that answers listens for a few seconds, on local addresses only.

const PART = 10;
const END = 11;
/** The longest message one side may send: a long conversation with pictures. */
const MAX_MESSAGE = 24_000_000;

export interface QuestionLink {
  send(message: unknown): void;
  /** Messages in the order they were sent; null once the link is closed. */
  next(): Promise<unknown>;
  closed(): boolean;
  close(): void;
}

function questionLink(socket: net.Socket, cipher: TunnelCipher, first: Buffer): QuestionLink {
  const ready: unknown[] = [];
  const waiting: ((m: unknown) => void)[] = [];
  let parts: Buffer[] = [];
  let size = 0;
  let closed = false;
  const give = (m: unknown) => (waiting.length ? waiting.shift()!(m) : ready.push(m));
  const end = () => {
    closed = true;
    for (const w of waiting.splice(0)) w(null);
  };
  let link: DirectLink | null = null;
  const onFrame = (plain: Buffer) => {
    const type = plain[0];
    if (type !== PART && type !== END) return;
    parts.push(plain.subarray(5));
    size += plain.length - 5;
    if (size > MAX_MESSAGE) return socket.destroy() as unknown as void;
    if (type === PART) return;
    const text = Buffer.concat(parts).toString("utf8");
    parts = [];
    size = 0;
    try {
      give(JSON.parse(text));
    } catch {
      socket.destroy();
    }
  };
  link = new DirectLink(socket, cipher, first, onFrame, end, KEEPALIVE_MS);
  return {
    send(message) {
      if (closed) return;
      const data = Buffer.from(JSON.stringify(message), "utf8");
      for (let i = 0; i + CHUNK < data.length; i += CHUNK) link!.send(frame(PART, 0, data.subarray(i, i + CHUNK)));
      link!.send(frame(END, 0, data.subarray(Math.floor(Math.max(0, data.length - 1) / CHUNK) * CHUNK)));
    },
    next: () => (ready.length ? Promise.resolve(ready.shift()) : closed ? Promise.resolve(null) : new Promise((done) => waiting.push(done))),
    closed: () => closed,
    close: () => {
      link!.close();
      end();
    },
  };
}

/** The computer that answers: where it can be reached for this question, and the link once the other side proved itself. */
export async function offerLink(key: Buffer, o: { addresses?: string[]; waitMs?: number; signal?: AbortSignal } = {}): Promise<{ offers: { host: string; port: number }[]; link: Promise<QuestionLink | null>; stop: () => void }> {
  const servers: net.Server[] = [];
  const offers: { host: string; port: number }[] = [];
  let done: (l: QuestionLink | null) => void = () => undefined;
  let settled = false;
  const link = new Promise<QuestionLink | null>((resolve) => (done = resolve));
  const settle = (l: QuestionLink | null) => {
    if (settled) return l?.close();
    settled = true;
    clearTimeout(limit);
    for (const s of servers) s.close();
    done(l);
  };
  const limit = setTimeout(() => settle(null), o.waitMs ?? 10_000);
  o.signal?.addEventListener("abort", () => settle(null), { once: true });
  const accept = (socket: net.Socket) => {
    socket.on("error", () => socket.destroy());
    const slow = setTimeout(() => socket.destroy(), DIRECT_DIAL_MS);
    const r = reader(socket);
    void (async () => {
      const hello = await r.read(36);
      if (!same(hello.subarray(0, 4), MAGIC)) return socket.destroy();
      const hostSalt = Buffer.from(hello.subarray(4));
      const workerSalt = randomBytes(32);
      socket.write(Buffer.concat([workerSalt, proof(key, "worker", hostSalt, workerSalt)]));
      if (!same(await r.read(32), proof(key, "host", hostSalt, workerSalt)) || settled) return socket.destroy();
      clearTimeout(slow);
      settle(questionLink(socket, new TunnelCipher(key, hostSalt, workerSalt, "worker"), r.finish()));
    })();
  };
  for (const host of o.addresses ?? localAddresses()) {
    const server = net.createServer(accept);
    server.maxConnections = 8;
    const ok = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(0, host, () => resolve(true));
    });
    if (!ok) continue;
    servers.push(server);
    offers.push({ host, port: (server.address() as net.AddressInfo).port });
  }
  if (!offers.length) settle(null);
  return { offers, link, stop: () => settle(null) };
}

/** The person who asks: reaches the computer on the local network, or null. `anyAddress` is for tests. */
export async function reachLink(key: Buffer, offered: unknown, o: { anyAddress?: boolean } = {}): Promise<QuestionLink | null> {
  const list = (Array.isArray(offered) ? (offered as { host: unknown; port: unknown }[]) : [])
    .filter((a) => typeof a?.host === "string" && net.isIPv4(a.host) && Number.isInteger(a.port) && (a.port as number) > 0 && (a.port as number) < 65536)
    .filter((a) => o.anyAddress || isLanAddress(a.host as string))
    .slice(0, 8) as { host: string; port: number }[];
  let won = false;
  const dial = (to: { host: string; port: number }) =>
    new Promise<QuestionLink | null>((resolve) => {
      const socket = net.connect(to.port, to.host);
      const fail = () => {
        clearTimeout(limit);
        socket.destroy();
        resolve(null);
      };
      const limit = setTimeout(fail, DIRECT_DIAL_MS);
      socket.on("error", fail);
      socket.on("close", fail);
      socket.on("connect", async () => {
        const hostSalt = randomBytes(32);
        const r = reader(socket);
        socket.write(Buffer.concat([MAGIC, hostSalt]));
        const answer = await r.read(64);
        const workerSalt = Buffer.from(answer.subarray(0, 32));
        if (won || !same(answer.subarray(32), proof(key, "worker", hostSalt, workerSalt))) return fail();
        won = true;
        clearTimeout(limit);
        socket.off("error", fail);
        socket.off("close", fail);
        socket.write(proof(key, "host", hostSalt, workerSalt));
        resolve(questionLink(socket, new TunnelCipher(key, hostSalt, workerSalt, "host"), r.finish()));
      });
    });
  // The first that answers with the right proof; the others close by themselves.
  return new Promise((resolve) => {
    let left = list.length;
    if (!left) return resolve(null);
    for (const a of list) void dial(a).then((l) => (l ? resolve(l) : --left === 0 && resolve(null)));
  });
}
