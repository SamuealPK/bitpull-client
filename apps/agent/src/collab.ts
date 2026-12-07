import { createECDH, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import WebSocket from "ws";
import { SharedDoc, valid, type Op } from "./collabot.js";
import { isSecretPath } from "./projects.js";
import { Sealer, sessionKeys } from "./remote.js";
import { ToolError } from "./tools.js";

/**
 * Working together on a project, live (owner's decision, 2026-12-02): the files stay on the computer of
 * the person who invites (the host). Guests — other BitPull users, from their app or from BitPull in the
 * browser — open an invite link; the host's person approves each one by their BitPull email. After that
 * the host and that guest talk with a key only they have (the server only passes the bytes): guests can
 * list, open and edit the shared folder's text files, and see each other's cursors. Nothing else of the
 * host's computer is reachable: no terminal, no other folders, no settings, no files that hold keys.
 *
 * Both roles give the editor the same local API (control.ts, /api/collab/*), so ui/ide.js works the same.
 */

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", ".wrangler", ".bitpull", ".venv", "__pycache__"]);
const MAX_FILE = 2 * 1024 * 1024;
const b64url = (b: Buffer) => b.toString("base64url");

export interface CollabEvent {
  n: number;
  t: "op" | "ack" | "cursor" | "people" | "ended" | "approved" | "files";
  path?: string;
  op?: Op;
  version?: number;
  by?: string;
  pos?: number;
  people?: { id: string; name: string; email?: string; approved: boolean }[];
}

/** The events the editor here receives (long poll). */
class Events {
  private list: CollabEvent[] = [];
  private n = 0;
  private waiters: (() => void)[] = [];
  push(e: Omit<CollabEvent, "n">) {
    this.list.push({ ...e, n: ++this.n });
    if (this.list.length > 3000) this.list.splice(0, this.list.length - 3000);
    for (const w of this.waiters.splice(0)) w();
  }
  async after(n: number, waitMs = 25_000): Promise<{ events: CollabEvent[]; last: number }> {
    const ready = () => this.list.filter((e) => e.n > n);
    if (!ready().length) await new Promise<void>((ok) => {
      const t = setTimeout(ok, waitMs);
      this.waiters.push(() => {
        clearTimeout(t);
        ok();
      });
    });
    return { events: ready(), last: this.n };
  }
}

/**
 * Files that run on the host's computer by themselves, or that tell its AI agents what to do: the instructions of
 * Claude Code, Codex, Cursor, Gemini and BitPull, package scripts, editor tasks, git hooks, CI and dev containers.
 * Guests read them but never change or create them (2026-12-07): only the host does.
 */
const HOST_ONLY_FILES = new Set(["agents.md", "claude.md", "claude.local.md", "bitpull.md", "gemini.md", ".cursorrules", ".windsurfrules", ".clinerules", "package.json", "makefile", "justfile", "taskfile.yml", ".envrc", ".npmrc", ".yarnrc.yml", ".pre-commit-config.yaml", ".gitlab-ci.yml", "lefthook.yml"]);
const HOST_ONLY_FOLDERS = new Set([".github", ".vscode", ".husky", ".devcontainer", ".cursor", ".claude", ".codex", ".gemini", ".idea", ".windsurf", ".circleci"]);
export function hostOnly(rel: string): boolean {
  const parts = rel.toLowerCase().split("/");
  return HOST_ONLY_FILES.has(parts.at(-1)!) || parts.slice(0, -1).some((p) => HOST_ONLY_FOLDERS.has(p));
}

/** A path of the shared folder that a guest may open: inside it, a text file, never one that holds keys. */
export async function sharedPath(root: string, rel: unknown): Promise<string> {
  if (typeof rel !== "string" || !rel || rel.length > 500 || rel.startsWith("/") || rel.includes("\\") || rel.split("/").some((p) => p === ".." || p === "" || p === ".")) throw new ToolError("collab_bad_path");
  // Case ignored: on macOS and Windows ".GIT/config" is ".git/config" (a guest could otherwise set git hooks).
  if (isSecretPath(rel) || isSecretPath(rel.toLowerCase()) || rel.split("/").some((p) => SKIP.has(p.toLowerCase()))) throw new ToolError("collab_bad_path");
  const real = await realpath(join(root, rel)).catch(() => null);
  const top = await realpath(root);
  if (!real || (real !== top && !real.startsWith(top + sep))) throw new ToolError("collab_bad_path");
  // Checked again on the real path, as the disk names it.
  if (relative(top, real).split(sep).some((p) => SKIP.has(p.toLowerCase()))) throw new ToolError("collab_bad_path");
  const s = await stat(real);
  if (!s.isFile() || s.size > MAX_FILE) throw new ToolError("collab_bad_path");
  return real;
}

/** A new file a guest may create: a name inside the shared folder, not there yet, not one for keys. */
export async function newSharedPath(root: string, rel: unknown): Promise<string> {
  if (typeof rel !== "string" || !rel || rel.length > 300 || rel.startsWith("/") || rel.includes("\\") || rel.split("/").some((p) => p === ".." || p === "" || p === "." || p.startsWith(".") || SKIP.has(p.toLowerCase()))) throw new ToolError("collab_bad_path");
  if (isSecretPath(rel) || !/^[\w\-. /@()+]+$/.test(rel)) throw new ToolError("collab_bad_path");
  const top = await realpath(root);
  const abs = join(top, rel);
  if (await stat(abs).then(() => true, () => false)) throw new ToolError("collab_file_exists");
  await mkdir(dirname(abs), { recursive: true });
  const parent = await realpath(dirname(abs));
  if (parent !== top && !parent.startsWith(top + sep)) throw new ToolError("collab_bad_path");
  return abs;
}

export async function sharedFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (out.length >= 3000) return;
      if (SKIP.has(e.name)) continue;
      const abs = join(d, e.name);
      const rel = relative(root, abs).split(sep).join("/");
      if (isSecretPath(rel)) continue;
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) out.push(rel);
    }
  };
  await walk(root);
  return out.sort();
}

interface Guest {
  email: string;
  name: string;
  pub?: string;
  nonce?: Buffer;
  approved: boolean;
  send?: Sealer;
  recv?: Sealer;
}

export interface CollabClient {
  baseUrl: string;
  token: string | null;
  collabCreate(label: string): Promise<{ id: string }>;
  collabEnd(id: string): Promise<unknown>;
}

/** The person's computer sharing one folder. */
export class CollabHost {
  readonly events = new Events();
  private ws: WebSocket | null = null;
  private guests = new Map<string, Guest>();
  private docs = new Map<string, SharedDoc>();
  private writes = new Map<string, NodeJS.Timeout>();
  private ecdh = createECDH("prime256v1");
  private secret = randomBytes(16);
  private stopped = false;
  link = "";
  id = "";

  constructor(
    readonly folder: string,
    private client: CollabClient,
    private wsUrl = client.baseUrl.replace(/^http/, "ws"),
  ) {
    this.ecdh.generateKeys();
  }

  async start() {
    const { id } = await this.client.collabCreate(basename(this.folder));
    this.id = id;
    const data = Buffer.from(JSON.stringify({ i: id, k: this.ecdh.getPublicKey().toString("base64"), s: this.secret.toString("base64"), n: basename(this.folder).slice(0, 60) }));
    this.link = `${this.client.baseUrl.replace(/\/$/, "")}/collab#c=${b64url(data)}`;
    this.connect();
    return { id, link: this.link };
  }

  private connect() {
    if (this.stopped) return;
    const ws = new WebSocket(`${this.wsUrl}/v1/collab?session=${this.id}&side=host`, { headers: { authorization: `Bearer ${this.client.token}` }, maxPayload: 8 * 1024 * 1024 });
    this.ws = ws;
    ws.on("message", (raw) => void this.onServer(String(raw)).catch(() => undefined));
    ws.on("close", () => {
      if (this.ws === ws) this.ws = null;
      if (!this.stopped) setTimeout(() => this.connect(), 2000);
    });
    ws.on("error", () => ws.terminate());
  }

  async stop() {
    this.stopped = true;
    this.ws?.close();
    for (const [p, t] of this.writes) {
      clearTimeout(t);
      await this.flush(p);
    }
    await this.client.collabEnd(this.id).catch(() => undefined);
    this.events.push({ t: "ended" });
  }

  people() {
    return [...this.guests].map(([id, g]) => ({ id, name: g.name, email: g.email, approved: g.approved }));
  }

  private raw(g: string, d: string, close = false) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(close ? { g, close: true } : { g, d }));
  }
  private sealed(g: string, m: unknown) {
    const x = this.guests.get(g);
    if (x?.send) this.raw(g, x.send.seal(Buffer.from(JSON.stringify(m))).toString("base64"));
  }
  private everyone(m: unknown, except?: string) {
    for (const [g, x] of this.guests) if (x.approved && g !== except) this.sealed(g, m);
  }

  private async onServer(text: string) {
    const m = JSON.parse(text) as { g: string; t?: string; e?: string; d?: string };
    if (m.t === "join") {
      this.guests.set(m.g, { email: String(m.e ?? ""), name: String(m.e ?? "").split("@")[0] ?? "", approved: false });
      return;
    }
    if (m.t === "leave") {
      this.guests.delete(m.g);
      this.peopleChanged();
      return;
    }
    const g = this.guests.get(m.g);
    if (!g || typeof m.d !== "string") return;
    if (!g.recv) {
      // The first message: the guest proves it has the invite link, and waits for the person's yes.
      const h = JSON.parse(m.d) as { t?: string; pub?: string; mac?: string; nonce?: string; name?: string };
      const want = createHmac("sha256", this.secret).update(String(h.pub)).digest();
      const got = Buffer.from(String(h.mac ?? ""), "hex");
      if (h.t !== "hello" || typeof h.pub !== "string" || Buffer.from(h.pub, "base64").length !== 65 || got.length !== want.length || !timingSafeEqual(got, want) || typeof h.nonce !== "string") return this.raw(m.g, "", true);
      g.pub = h.pub;
      g.nonce = Buffer.from(h.nonce, "base64");
      if (typeof h.name === "string" && h.name.trim()) g.name = h.name.trim().slice(0, 40);
      this.peopleChanged();
      return;
    }
    let req: { id?: number; t: string; path?: string; base?: number; op?: Op; pos?: number };
    try {
      req = JSON.parse(g.recv.open(Buffer.from(m.d, "base64")).toString("utf8"));
    } catch {
      return this.raw(m.g, "", true);
    }
    const reply = (r: unknown) => this.sealed(m.g, { t: "reply", id: req.id, ...(r as object) });
    try {
      reply(await this.handle(m.g, g.name, req));
    } catch (err) {
      reply({ error: (err as Error).message.slice(0, 200) });
    }
  }

  private peopleChanged() {
    const people = [{ id: "host", name: "host", approved: true }, ...this.people()];
    this.events.push({ t: "people", people });
    this.everyone({ t: "people", people: people.map(({ id, name, approved }) => ({ id, name, approved })) });
  }

  /** The person here says yes (or no) to a guest. */
  approve(g: string, allow: boolean) {
    const x = this.guests.get(g);
    if (!x?.pub || !x.nonce) throw new ToolError("collab_no_guest");
    if (!allow) {
      this.guests.delete(g);
      this.raw(g, "", true);
      this.peopleChanged();
      return { ok: true };
    }
    const mine = randomBytes(16);
    const keys = sessionKeys(this.ecdh.getPrivateKey().toString("base64"), x.pub, x.nonce, mine);
    x.send = new Sealer(keys.toPhone, 2);
    x.recv = new Sealer(keys.toComputer, 1);
    x.approved = true;
    this.raw(g, JSON.stringify({ t: "hello", nonce: mine.toString("base64") }));
    this.peopleChanged();
    return { ok: true };
  }

  private async doc(rel: string) {
    let d = this.docs.get(rel);
    if (!d) {
      const abs = await sharedPath(this.folder, rel);
      d = new SharedDoc(await readFile(abs, "utf8"));
      this.docs.set(rel, d);
    }
    return d;
  }

  private async flush(rel: string) {
    this.writes.delete(rel);
    const d = this.docs.get(rel);
    if (d) await writeFile(await sharedPath(this.folder, rel), d.text).catch(() => undefined);
  }

  /** A request of a guest, or of the editor on this computer (by "host"). */
  async handle(by: string, name: string, req: { t: string; path?: string; base?: number; op?: Op; pos?: number }) {
    if (req.t === "files") return { files: await sharedFiles(this.folder), label: basename(this.folder) };
    if (req.t === "open") {
      const d = await this.doc(String(req.path));
      return { text: d.text, version: d.version, ...(by !== "host" && hostOnly(String(req.path)) ? { readOnly: true } : {}) };
    }
    if (req.t === "op") {
      if (!valid(req.op) || typeof req.base !== "number") throw new ToolError("collab_bad_change");
      const rel = String(req.path);
      if (by !== "host" && hostOnly(rel)) throw new ToolError("collab_host_only");
      const d = await this.doc(rel);
      const done = d.receive(req.base, req.op);
      if (!done) throw new ToolError("collab_out_of_date");
      clearTimeout(this.writes.get(rel));
      this.writes.set(rel, setTimeout(() => void this.flush(rel), 400));
      const ev = { t: "op" as const, path: rel, op: done.op, version: done.version, by: name };
      // Everybody gets it; the one who made it gets only the confirmation.
      for (const [g, x] of this.guests) if (x.approved) this.sealed(g, g === by ? { t: "ack", path: rel, version: done.version } : ev);
      this.events.push(by === "host" ? { t: "ack", path: rel, version: done.version } : ev);
      return { version: done.version };
    }
    if (req.t === "create") {
      const rel = String(req.path);
      if (by !== "host" && hostOnly(rel)) throw new ToolError("collab_host_only");
      await writeFile(await newSharedPath(this.folder, rel), "", { flag: "wx" });
      const ev = { t: "files" as const, path: rel, by: name };
      this.everyone(ev);
      this.events.push(ev);
      return { ok: true };
    }
    if (req.t === "cursor") {
      const ev = { t: "cursor" as const, path: String(req.path), pos: Number(req.pos) || 0, by: name };
      this.everyone(ev, by);
      if (by !== "host") this.events.push(ev);
      return { ok: true };
    }
    throw new ToolError("collab_bad_request");
  }
}

/** This computer as a guest of someone else's shared folder. */
export class CollabGuest {
  readonly events = new Events();
  private ws: WebSocket | null = null;
  private send: Sealer | null = null;
  private recv: Sealer | null = null;
  private ecdh = createECDH("prime256v1");
  private nonce = randomBytes(16);
  private next = 1;
  private pending = new Map<number, { ok: (v: any) => void; ko: (e: Error) => void }>();
  state: "waiting" | "joined" | "ended" = "waiting";
  label: string;
  private invite: { i: string; k: string; s: string; n: string };

  constructor(
    link: string,
    private client: { baseUrl: string; token: string | null },
    private myName: string,
    private wsUrl = client.baseUrl.replace(/^http/, "ws"),
  ) {
    const m = /#c=([A-Za-z0-9_-]+)$/.exec(link.trim());
    let inv: unknown = null;
    try {
      inv = m ? JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8")) : null;
    } catch {}
    const x = inv as { i?: string; k?: string; s?: string; n?: string } | null;
    if (!x || !/^[0-9a-f-]{36}$/.test(String(x.i)) || typeof x.k !== "string" || typeof x.s !== "string") throw new ToolError("collab_bad_link");
    this.invite = { i: x.i!, k: x.k, s: x.s, n: String(x.n ?? "project").slice(0, 60) };
    this.label = this.invite.n;
    this.ecdh.generateKeys();
  }

  join() {
    const ws = new WebSocket(`${this.wsUrl}/v1/collab?session=${this.invite.i}&side=guest`, { headers: { authorization: `Bearer ${this.client.token}` }, maxPayload: 8 * 1024 * 1024 });
    this.ws = ws;
    ws.on("open", () => {
      const pub = this.ecdh.getPublicKey().toString("base64");
      ws.send(JSON.stringify({ t: "hello", pub, mac: createHmac("sha256", Buffer.from(this.invite.s, "base64")).update(pub).digest("hex"), nonce: this.nonce.toString("base64"), name: this.myName }));
    });
    ws.on("message", (raw) => {
      const text = String(raw);
      if (!this.recv) {
        try {
          const h = JSON.parse(text) as { t?: string; nonce?: string };
          if (h.t !== "hello" || typeof h.nonce !== "string") return;
          const keys = sessionKeys(this.ecdh.getPrivateKey().toString("base64"), this.invite.k, this.nonce, Buffer.from(h.nonce, "base64"));
          this.send = new Sealer(keys.toComputer, 1);
          this.recv = new Sealer(keys.toPhone, 2);
          this.state = "joined";
          this.events.push({ t: "approved" });
        } catch {}
        return;
      }
      let m: any;
      try {
        m = JSON.parse(this.recv.open(Buffer.from(text, "base64")).toString("utf8"));
      } catch {
        return ws.close();
      }
      if (m.t === "reply") {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p?.ko(new ToolError(m.error));
        else p?.ok(m);
        return;
      }
      if (m.t === "op" || m.t === "ack" || m.t === "cursor" || m.t === "people" || m.t === "files") this.events.push(m);
    });
    ws.on("close", () => {
      this.state = "ended";
      for (const p of this.pending.values()) p.ko(new ToolError("collab_ended"));
      this.pending.clear();
      this.events.push({ t: "ended" });
    });
    ws.on("error", () => ws.terminate());
  }

  leave() {
    this.ws?.close();
  }

  async handle(req: { t: string; path?: string; base?: number; op?: Op; pos?: number }): Promise<any> {
    if (!this.send || this.ws?.readyState !== WebSocket.OPEN) throw new ToolError(this.state === "ended" ? "collab_ended" : "collab_waiting");
    const id = this.next++;
    const p = new Promise((ok, ko) => this.pending.set(id, { ok, ko }));
    this.ws.send(this.send.seal(Buffer.from(JSON.stringify({ ...req, id }))).toString("base64"));
    return Promise.race([p, new Promise((_, ko) => setTimeout(() => ko(new ToolError("collab_no_answer")), 30_000))]);
  }
}
