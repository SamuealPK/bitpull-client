import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, type ECDH, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { hostname } from "node:os";
import WebSocket from "ws";
import qrcode from "qrcode-generator";
import type { Config } from "./config.js";

/**
 * The person's phone as screen and keyboard of this computer: Projects, terminal, chat, settings.
 *
 * Everything still runs here, on this computer: the phone only shows the app's own pages and types into
 * them. It is kept narrow on purpose:
 * - off until the person turns it on, on this computer;
 * - a phone is added only by scanning a code shown here (it carries a one-time secret that never
 *   reaches the server), and can be removed here at any moment;
 * - phone and computer talk with a key only they can compute (ECDH P-256, AES-256-GCM, a new key for
 *   each connection): the BitPull server passes the bytes and cannot read or change them. A stolen
 *   BitPull session alone cannot control this computer;
 * - only the person's own phones and computers: never someone else's, never the community.
 */

export interface RemotePhone {
  id: string;
  name: string;
  /** The phone's P-256 public key, raw, base64. */
  pub: string;
  added: string;
  /** It has connected with one-use keys once: from then on it is never served without them (2026-12-16). */
  oneUse?: boolean;
}

export interface RemoteSettings {
  enabled: boolean;
  /** This computer's P-256 key pair for phones, raw, base64. */
  pub?: string;
  priv?: string;
  phones: RemotePhone[];
}

const PAIR_MINUTES = 10;
const INFO = Buffer.from("bitpull-remote-v1");
const INFO_ONE_USE = Buffer.from("bitpull-remote-v2");
/** Most one response may carry in one message, before it is split. */
const CHUNK = 512 * 1024;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function ensureRemoteKeys(r: RemoteSettings): RemoteSettings {
  if (r.pub && r.priv) return r;
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { ...r, pub: ecdh.getPublicKey().toString("base64"), priv: ecdh.getPrivateKey().toString("base64") };
}

/** Keys of one connection, one per direction, from both sides' keys and two fresh random values. */
export function sessionKeys(myPriv: string, theirPub: string, phoneNonce: Buffer, computerNonce: Buffer) {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(myPriv, "base64"));
  const shared = ecdh.computeSecret(Buffer.from(theirPub, "base64"));
  const okm = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([phoneNonce, computerNonce]), INFO, 64));
  return { toComputer: okm.subarray(0, 32), toPhone: okm.subarray(32, 64) };
}

/**
 * The same, with one more pair of keys on each side that live only as long as the connection (2026-12-16): a key
 * stolen from a computer or a phone later does not open what they said before. The fixed keys still say who is who,
 * and the one-use public keys are part of the salt, so nobody in between can put in their own.
 */
export function oneUseSessionKeys(o: { myPriv: string; theirPub: string; myEph: ECDH; theirEph: string; phoneNonce: Buffer; computerNonce: Buffer; phoneEph: string; computerEph: string }) {
  const fixed = createECDH("prime256v1");
  fixed.setPrivateKey(Buffer.from(o.myPriv, "base64"));
  const secret = Buffer.concat([fixed.computeSecret(Buffer.from(o.theirPub, "base64")), o.myEph.computeSecret(Buffer.from(o.theirEph, "base64"))]);
  const salt = Buffer.concat([o.phoneNonce, o.computerNonce, Buffer.from(o.phoneEph, "base64"), Buffer.from(o.computerEph, "base64")]);
  const okm = Buffer.from(hkdfSync("sha256", secret, salt, INFO_ONE_USE, 64));
  return { toComputer: okm.subarray(0, 32), toPhone: okm.subarray(32, 64) };
}

/** One direction of an encrypted connection: each message numbered, so none can be replayed, dropped or reordered. */
export class Sealer {
  private n = 0n;
  constructor(
    private key: Buffer,
    private dir: number,
  ) {}
  private iv(n: bigint) {
    const iv = Buffer.alloc(12);
    iv.writeUInt32BE(this.dir, 0);
    iv.writeBigUInt64BE(n, 4);
    return iv;
  }
  seal(plain: Buffer): Buffer {
    const c = createCipheriv("aes-256-gcm", this.key, this.iv(this.n++));
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
  }
  open(box: Buffer): Buffer {
    if (box.length < 16) throw new Error("short");
    const d = createDecipheriv("aes-256-gcm", this.key, this.iv(this.n++));
    d.setAuthTag(box.subarray(box.length - 16));
    return Buffer.concat([d.update(box.subarray(0, box.length - 16)), d.final()]);
  }
}

/** The link a phone opens to pair: everything after "#" stays on the phone, the server never sees it. */
export function pairingLink(site: string, nodeId: string, computerPub: string, secret: Buffer, name: string) {
  const data = Buffer.from(JSON.stringify({ n: nodeId, k: computerPub, s: secret.toString("base64"), name }));
  return `${site.replace(/\/$/, "")}/app#pair=${b64url(data)}`;
}

/**
 * The short code a browser's request shows on both sides (the browser's page and this computer's prompt):
 * made from the browser's public key, so the person can see that the key this computer adds is that browser's.
 */
export function pairCode(pub: string): string {
  const n = createHash("sha256").update(Buffer.from(pub, "base64")).digest().readUInt32BE(0) % 1_000_000;
  const s = String(n).padStart(6, "0");
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

/** A browser of the same account asking to use this computer, waiting for the person's answer here. */
export interface RemoteRequest {
  id: string;
  pub: string;
  device: string;
  at: string;
  until: string;
}

/** The link as a QR code, in SVG. */
export function qrSvg(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}

/** Paths a phone may never reach: pairing and phone settings are changed only on the computer itself. */
// What is dropped on the computer's window is the person at that computer: a phone cannot tell it.
// The check runs on the path as the local server will read it ("/./api/remote", "/%2e/api/drop"…).
export const remoteBlocked = (path: string) => {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return true;
  let clean: string;
  try {
    clean = decodeURIComponent(new URL(path, "http://127.0.0.1").pathname);
  } catch {
    return true;
  }
  return /(^|\/)\.\.?(\/|$)/.test(clean) || /^\/+api\/+(remote|drop)(\/|$)/i.test(clean);
};

type FromPhone =
  | { t: "http"; id: number; method: string; path: string; body?: string; ct?: string }
  | { t: "ws-open"; id: number; path: string }
  | { t: "ws-msg"; id: number; data: string }
  | { t: "ws-close"; id: number };

export interface RemoteOptions {
  config: () => Config;
  save: () => Promise<void>;
  /** The dashboard's own port and token: the phone's requests go to it, as the local page's do. */
  port: () => number;
  /** The preview open now, for the phone's "/__pv/" requests (its proxy's port), or null. */
  previewPort?: () => number | null;
    /** A browser of the same account asks to use this computer (its name). */
    asked?: (device: string) => void;
  /** Where the BitPull server's relay is. */
  wsUrl?: () => string;
  /** How often a silent connection is checked (tests use less). */
  keepaliveMs?: number;
  /** The server's requests are fetched with this (tests). */
  fetch?: typeof fetch;
}

/** Keeps a connection to the server while phone control is on, and serves the phone on it. */
export class RemoteControl {
  private ws: WebSocket | null = null;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private pairing: { secret: Buffer; until: number; name: string } | null = null;
  /** The phone connected now, if any. */
  connected: string | null = null;
  /** Browsers of the same account asking to use this computer, as the server listed them last. */
  private requests: RemoteRequest[] = [];
  private watching: AbortController | null = null;

  constructor(private o: RemoteOptions) {}

  private get settings(): RemoteSettings {
    return this.o.config().remote ?? { enabled: false, phones: [] };
  }

  status() {
    const r = this.settings;
    // Each phone's code, made from its key: the phone showed the same when it was added (2026-12-07).
    return { enabled: r.enabled, phones: r.phones.map(({ id, name, added, pub }) => ({ id, name, added, code: pairCode(pub) })), connected: this.connected };
  }

  async setEnabled(enabled: boolean) {
    const cfg = this.o.config();
    cfg.remote = ensureRemoteKeys({ ...(cfg.remote ?? { phones: [] }), enabled });
    await this.o.save();
    if (enabled) this.start();
    else this.stop();
    return this.status();
  }

  /** A code to add a phone, valid for a few minutes and once. */
  async pair(name: string) {
    const r = this.settings;
    if (!r.enabled || !r.pub) throw new Error("remote_off");
    const secret = randomBytes(16);
    this.pairing = { secret, until: Date.now() + PAIR_MINUTES * 60_000, name: name.slice(0, 60) || "Phone" };
    // The phone shows this computer under its own name.
    const link = pairingLink(this.o.config().coordinatorUrl, this.o.config().nodeId, r.pub, secret, hostname().slice(0, 60));
    return { link, svg: qrSvg(link), minutes: PAIR_MINUTES };
  }

  async removePhone(id: string) {
    const cfg = this.o.config();
    if (!cfg.remote) return this.status();
    cfg.remote.phones = cfg.remote.phones.filter((p) => p.id !== id);
    await this.o.save();
    // A removed phone that is connected now is cut off at once.
    if (this.connected === id) this.ws?.close(4003, "removed");
    return this.status();
  }

  /**
   * Browsers logged in with the same account ask to use this computer ("Use this computer" on
   * app.bitpull.cloud/computers): the server keeps the request two minutes and this computer waits for it
   * with one long request at a time. Nothing is added until the person answers here (answerRequest).
   * It runs whether phone access is on or off: the prompt can turn it on with the same click.
   */
  watchRequests(opts: { retryMs?: number; waitS?: number } = {}) {
    if (this.watching) return;
    const ctl = new AbortController();
    this.watching = ctl;
    const doFetch = this.o.fetch ?? fetch;
    void (async () => {
      while (!ctl.signal.aborted) {
        const cfg = this.o.config();
        if (!cfg.token || !cfg.nodeId) {
          this.requests = [];
          await pause(opts.retryMs ?? 30_000, ctl.signal);
          continue;
        }
        try {
          const seen = this.requests.map((r) => r.id).join(",");
          const timer = AbortSignal.timeout(((opts.waitS ?? 25) + 15) * 1000);
          const res = await doFetch(`${cfg.coordinatorUrl.replace(/\/$/, "")}/v1/nodes/${encodeURIComponent(cfg.nodeId)}/remote-requests?wait=${opts.waitS ?? 25}&seen=${encodeURIComponent(seen)}`, {
            headers: { authorization: `Bearer ${cfg.token}` },
            signal: AbortSignal.any([ctl.signal, timer]),
          });
          if (!res.ok) throw new Error(String(res.status));
          const list = ((await res.json()) as { requests?: RemoteRequest[] }).requests ?? [];
          const before = new Set(this.requests.map((r) => r.id));
          this.requests = list.filter((r) => typeof r.id === "string" && typeof r.pub === "string").slice(0, 5);
          // The window may be closed (only the icon near the clock): the system says it, once for each request.
          for (const r of this.requests) if (!before.has(r.id)) this.o.asked?.(r.device.slice(0, 60) || "Browser");
        } catch {
          // An older server without these routes, no network, a logout: tried again later.
          await pause(opts.retryMs ?? 30_000, ctl.signal);
        }
      }
    })();
  }

  stopWatching() {
    this.watching?.abort();
    this.watching = null;
    this.requests = [];
  }

  /** What the prompt on this computer shows: which browser, when, its code, and whether phone access is on. */
  pendingRequests() {
    const now = Date.now();
    return {
      enabled: this.settings.enabled,
      requests: this.requests.filter((r) => Date.parse(r.until) > now).map((r) => ({ id: r.id, device: r.device, at: r.at, until: r.until, code: pairCode(r.pub) })),
    };
  }

  /**
   * The person's answer, given on this computer. Allowed: the browser's key is added as a phone (what a
   * scanned code adds), phone access is turned on if it was off, and the browser gets this computer's public
   * key and name (what the code carries; its secret is not needed, the person approved here).
   */
  async answerRequest(id: string, allow: boolean) {
    const r = this.requests.find((x) => x.id === id);
    if (!r) throw new Error("request_not_found");
    const cfg = this.o.config();
    let body: Record<string, unknown> = { allow: false };
    const phoneId = randomUUID();
    if (allow) {
      if (Buffer.from(r.pub, "base64").length !== 65) throw new Error("invalid_key");
      if (!this.settings.enabled) await this.setEnabled(true);
      const remote = cfg.remote!;
      remote.phones = [...remote.phones.filter((p) => p.pub !== r.pub), { id: phoneId, name: r.device.slice(0, 60) || "Browser", pub: r.pub, added: new Date().toISOString() }].slice(-10);
      await this.o.save();
      body = { allow: true, pub: remote.pub, name: hostname().slice(0, 60) };
    }
    this.requests = this.requests.filter((x) => x.id !== id);
    const res = await (this.o.fetch ?? fetch)(`${cfg.coordinatorUrl.replace(/\/$/, "")}/v1/nodes/${encodeURIComponent(cfg.nodeId)}/remote-requests/${encodeURIComponent(id)}`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);
    // The browser gave up meanwhile (or the two minutes passed): the key it never learned is taken off again.
    if (!res?.ok) {
      if (allow && cfg.remote) {
        cfg.remote.phones = cfg.remote.phones.filter((p) => p.id !== phoneId);
        await this.o.save();
      }
      return { ok: false, delivered: false, ...this.status() };
    }
    return { ok: true, delivered: true, ...this.status() };
  }

  start() {
    this.stopped = false;
    if (this.ws || !this.settings.enabled || !this.o.config().token) return;
    const base = this.o.wsUrl?.() ?? this.o.config().coordinatorUrl.replace(/^http/, "ws");
    const ws = new WebSocket(`${base}/v1/remote?nodeId=${encodeURIComponent(this.o.config().nodeId)}&side=computer`, { headers: { authorization: `Bearer ${this.o.config().token}` }, maxPayload: 4 * 1024 * 1024 });
    this.ws = ws;
    this.serve(ws);
    const again = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = null;
      if (!this.stopped && this.settings.enabled) this.timer = setTimeout(() => this.start(), 2000);
    };
    // Without this a connection the server dropped (a restart, a network change) looks alive forever,
    // and the phone finds the computer "not answering" until BitPull is restarted.
    let answered = true;
    const keepalive = setInterval(() => {
      if (!answered) return ws.terminate();
      answered = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, this.o.keepaliveMs ?? 25_000);
    ws.on("pong", () => (answered = true));
    ws.on("close", () => clearInterval(keepalive));
    ws.on("close", again);
    ws.on("error", () => ws.terminate());
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    this.connected = null;
  }

  private serve(ws: WebSocket) {
    let send: Sealer | null = null;
    let recv: Sealer | null = null;
    let phone: RemotePhone | null = null;
    let oneUse = false;
    const cookies = new Map<string, string>();
    const sockets = new Map<number, WebSocket>();
    const out = (m: unknown) => {
      if (send && ws.readyState === WebSocket.OPEN) ws.send(send.seal(Buffer.from(JSON.stringify(m))));
    };
    ws.on("close", () => {
      for (const s of sockets.values()) s.close();
    });

    ws.on("message", async (raw, isBinary) => {
      try {
        if (!isBinary) {
          const m = JSON.parse(String(raw)) as { t: string; pub?: string; mac?: string; nonce?: string; name?: string; eph?: string };
          // Pairing: the phone proves it read the code shown on this computer.
          if (m.t === "pair" && typeof m.pub === "string" && typeof m.mac === "string" && this.pairing && Date.now() < this.pairing.until) {
            const want = createHmac("sha256", this.pairing.secret).update(m.pub).digest();
            const got = Buffer.from(m.mac, "hex");
            if (got.length === want.length && timingSafeEqual(got, want) && Buffer.from(m.pub, "base64").length === 65) {
              const cfg = this.o.config();
              const id = randomUUID();
              cfg.remote!.phones = [...cfg.remote!.phones.filter((p) => p.pub !== m.pub), { id, name: String(m.name ?? this.pairing.name).slice(0, 60), pub: m.pub, added: new Date().toISOString() }].slice(-10);
              this.pairing = null;
              await this.o.save();
              ws.send(JSON.stringify({ t: "paired" }));
            } else ws.send(JSON.stringify({ t: "pair-refused" }));
            return;
          }
          if (m.t === "hello" && typeof m.pub === "string" && typeof m.nonce === "string") {
            const known = this.settings.phones.find((p) => p.pub === m.pub);
            if (!known) return ws.send(JSON.stringify({ t: "unknown-phone" }));
            const mine = randomBytes(16);
            const phoneNonce = Buffer.from(m.nonce, "base64");
            // Someone in between took the one-use key out of the greeting: better no connection than a weaker one.
            if (!m.eph && known.oneUse) return ws.send(JSON.stringify({ t: "one-use-keys" }));
            let eph: ECDH | null = null;
            if (m.eph) {
              eph = createECDH("prime256v1");
              eph.generateKeys();
            }
            const myEph = eph?.getPublicKey().toString("base64");
            const keys = eph
              ? oneUseSessionKeys({ myPriv: this.settings.priv!, theirPub: known.pub, myEph: eph, theirEph: m.eph!, phoneNonce, computerNonce: mine, phoneEph: m.eph!, computerEph: myEph! })
              : sessionKeys(this.settings.priv!, known.pub, phoneNonce, mine);
            send = new Sealer(keys.toPhone, 2);
            recv = new Sealer(keys.toComputer, 1);
            phone = known;
            oneUse = !!eph;
            for (const s of sockets.values()) s.close();
            sockets.clear();
            ws.send(JSON.stringify({ t: "hello", nonce: mine.toString("base64"), ...(myEph ? { eph: myEph } : {}) }));
          }
          return;
        }
        if (!recv || !phone) return;
        // Anything that does not decrypt with this connection's key ends it: nobody else can speak here.
        let m: FromPhone;
        try {
          m = JSON.parse(recv.open(raw as Buffer).toString("utf8")) as FromPhone;
        } catch {
          return ws.close(4002, "bad message");
        }
        // The first message that opens with one-use keys proves that this phone has them.
        if (oneUse && !phone.oneUse) {
          const p = this.settings.phones.find((x) => x.id === phone!.id);
          if (p) {
            p.oneUse = true;
            void this.o.save().catch(() => undefined);
          }
          phone.oneUse = true;
        }
        // A phone removed meanwhile has nothing more to say.
        if (!this.settings.enabled || !this.settings.phones.some((p) => p.id === phone!.id)) return ws.close(4003, "removed");
        this.connected = phone.id;
        if (m.t === "http") return this.http(m, out, cookies);
        if (m.t === "ws-open") return this.openSocket(m, out, sockets, phone.id);
        if (m.t === "ws-msg") return sockets.get(m.id)?.send(this.withToken(m.data, phone.id));
        if (m.t === "ws-close") {
          sockets.get(m.id)?.close();
          sockets.delete(m.id);
        }
      } catch {
        /* one bad request must not end the others */
      }
    });
  }

  /** A request of the phone, made to this computer's own dashboard as its local page would. */
  private async http(m: Extract<FromPhone, { t: "http" }>, out: (m: unknown) => void, cookies: Map<string, string>) {
    if (m.path.startsWith("/__pv/")) return this.previewHttp(m, out);
    if (remoteBlocked(m.path) || !/^(GET|POST|PUT|DELETE)$/.test(m.method)) return out({ t: "http", id: m.id, status: 403, headers: { "content-type": "application/json" }, body: Buffer.from('{"error":"not_from_phone"}').toString("base64"), last: true });
    const cfg = this.o.config();
    const headers: Record<string, string> = { "x-bitpull-token": cfg.controlToken, host: `127.0.0.1:${this.o.port()}` };
    if (m.body !== undefined) headers["content-type"] = "application/json";
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    // The phone's page carries a placeholder token: the real one is added here and never leaves this computer.
    const path = m.path;
    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${this.o.port()}${path}`, { method: m.method, headers, body: m.body !== undefined ? Buffer.from(m.body, "base64") : undefined, redirect: "manual" });
    } catch {
      return out({ t: "http", id: m.id, status: 502, headers: {}, body: "", last: true });
    }
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(";");
      const [k, ...v] = pair!.split("=");
      if (k) cookies.set(k.trim(), v.join("="));
    }
    const keep: Record<string, string> = {};
    for (const h of ["content-type", "content-security-policy", "cache-control", "location", "x-content-type-options"]) {
      const v = res.headers.get(h);
      if (v) keep[h] = v;
    }
    // Answers that arrive in pieces (chat, long lists) are passed on piece by piece.
    const reader = res.body?.getReader();
    let first = true;
    let pending = Buffer.alloc(0);
    const flush = (last: boolean) => {
      out({ t: "http", id: m.id, ...(first ? { status: res.status, headers: keep } : {}), body: pending.toString("base64"), last });
      first = false;
      pending = Buffer.alloc(0);
    };
    if (!reader) return flush(true);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending = Buffer.concat([pending, Buffer.from(value)]);
      while (pending.length >= CHUNK) {
        const rest = pending.subarray(CHUNK);
        pending = pending.subarray(0, CHUNK);
        flush(false);
        pending = rest;
      }
      if (pending.length && keep["content-type"]?.includes("ndjson")) flush(false);
    }
    flush(true);
  }

  /**
   * The preview of a site being built here, shown on the phone (owner's request, 2026-11-29): "/__pv/…" goes to
   * the preview's own proxy and nowhere else, without the dashboard's token, as the frame on this computer
   * does. The phone shows it from another address than the app's pages (pv-bridge.js), so the site cannot
   * reach them; here it cannot reach the dashboard either.
   */
  private async previewHttp(m: Extract<FromPhone, { t: "http" }>, out: (m: unknown) => void) {
    const fail = (status: number, text: string) => out({ t: "http", id: m.id, status, headers: { "content-type": "text/plain; charset=utf-8" }, body: Buffer.from(text).toString("base64"), last: true });
    const port = this.o.previewPort?.() ?? null;
    if (!port) return fail(404, "No preview is open on the computer.");
    if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(m.method)) return fail(405, "");
    const path = m.path.slice("/__pv".length);
    if (!path.startsWith("/") || path.startsWith("//")) return fail(400, "");
    const headers: Record<string, string> = { host: `localhost:${port}` };
    if (m.ct) headers["content-type"] = m.ct.slice(0, 200);
    let res: Response;
    try {
      res = await fetch(`http://127.0.0.1:${port}${path}`, { method: m.method, headers, body: m.body !== undefined ? Buffer.from(m.body, "base64") : undefined, redirect: "manual" });
    } catch {
      return fail(502, "The preview did not answer.");
    }
    const keep: Record<string, string> = {};
    for (const h of ["content-type", "cache-control", "location", "x-content-type-options", "content-disposition"]) {
      const v = res.headers.get(h);
      if (v) keep[h] = h === "location" ? v.replace(new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${port}`), "") : v;
    }
    const reader = res.body?.getReader();
    let first = true;
    let pending = Buffer.alloc(0);
    const flush = (last: boolean) => {
      out({ t: "http", id: m.id, ...(first ? { status: res.status, headers: keep } : {}), body: pending.toString("base64"), last });
      first = false;
      pending = Buffer.alloc(0);
    };
    if (!reader) return flush(true);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending = Buffer.concat([pending, Buffer.from(value)]);
      while (pending.length >= CHUNK) {
        const rest = pending.subarray(CHUNK);
        pending = pending.subarray(0, CHUNK);
        flush(false);
        pending = rest;
      }
    }
    flush(true);
  }

  /**
   * The terminal's first message carries the page's placeholder token: the real one is put in here.
   * The page's name for its shells gets this phone's id in front, so no other phone can take them.
   */
  private withToken(data: string, phoneId: string): string {
    if (!data.startsWith('{"t":"auth"')) return data;
    try {
      const m = JSON.parse(data) as { t: string; keep?: unknown };
      const keep = typeof m.keep === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(m.keep) ? `${phoneId}.${m.keep}` : undefined;
      return m.t === "auth" ? JSON.stringify({ t: "auth", token: this.o.config().controlToken, ...(keep ? { keep } : {}) }) : data;
    } catch {
      return data;
    }
  }

  /** The terminal's connection, opened on this computer as the local page opens it, marked as the phone's. */
  private openSocket(m: Extract<FromPhone, { t: "ws-open" }>, out: (m: unknown) => void, sockets: Map<number, WebSocket>, phoneId: string) {
    if (remoteBlocked(m.path) || m.path.split("?")[0] !== "/api/terminal") return out({ t: "ws-close", id: m.id, code: 4403 });
    const port = this.o.port();
    const s = new WebSocket(`ws://127.0.0.1:${port}${m.path}`, { headers: { origin: `http://127.0.0.1:${port}`, "x-bitpull-phone": phoneId } });
    sockets.set(m.id, s);
    s.on("open", () => out({ t: "ws-open", id: m.id }));
    s.on("message", (d) => out({ t: "ws-msg", id: m.id, data: String(d) }));
    s.on("close", (code) => {
      sockets.delete(m.id);
      out({ t: "ws-close", id: m.id, code });
    });
    s.on("error", () => s.close());
  }
}
