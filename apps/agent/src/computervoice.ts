/**
 * BitPull Volo's spoken conversation (Live) on Windows and Linux (owner's decision, 2026-12-22: as on the Mac).
 *
 * One client (apps/computer/clients, `--live`) stays connected to the brain while the person's switch is on: it sees the
 * screen, moves the mouse and types. The voice goes through here, never through the client:
 *  - Windows: the circle's page (ui/circle.html, a small window of the desktop app) opens the microphone and plays the
 *    answers, so the browser engine takes BitPull's own voice out of what it hears;
 *  - Linux: the windows' engine has no microphone, so the system's own sound programs do it (LinuxSound).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

/** One message of the client's stdin and stdout: kind, length, payload (clients/core/src/live.rs). */
export function frame(kind: string, data: Buffer | string = ""): Buffer {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");
  const head = Buffer.alloc(5);
  head.write(kind, 0, "latin1");
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}

/** Cuts what arrives into whole messages. */
export class Frames {
  private left: Buffer = Buffer.alloc(0);
  push(data: Buffer): { kind: string; data: Buffer }[] {
    this.left = this.left.length ? Buffer.concat([this.left, data]) : data;
    const out: { kind: string; data: Buffer }[] = [];
    while (this.left.length >= 5) {
      const n = this.left.readUInt32BE(1);
      if (this.left.length < 5 + n) break;
      out.push({ kind: String.fromCharCode(this.left[0]!), data: this.left.subarray(5, 5 + n) });
      this.left = this.left.subarray(5 + n);
    }
    return out;
  }
}

/** PCM16 24 kHz mono: 48 bytes a millisecond. */
const BYTES_MS = 48;

/** What hears and speaks. `start` answers whether there is a microphone. */
export interface Sound {
  start(onPcm: (pcm: Buffer) => void): Promise<boolean>;
  play(pcm: Buffer): void;
  /** The person speaks over BitPull: what was still to be said is dropped. */
  hush(): void;
  stop(): void;
}

type Run = typeof spawn;

/**
 * Linux: PulseAudio's or PipeWire's programs (parec, pacat), with the sound server's echo canceller so BitPull does not
 * hear itself; where it cannot be loaded, or with ALSA's programs, the microphone is not listened to while BitPull speaks.
 */
export class LinuxSound implements Sound {
  private mic: ChildProcess | null = null;
  private speaker: ChildProcess | null = null;
  private echoModule: string | null = null;
  private queue: Buffer[] = [];
  private timer: NodeJS.Timeout | null = null;
  private playedUntil = 0;
  constructor(private run: Run = spawn, private now: () => number = Date.now) {}

  private text(cmd: string, args: string[]): Promise<string | null> {
    return new Promise((resolve) => {
      let out = "";
      const p = this.run(cmd, args, { stdio: ["ignore", "pipe", "ignore"] });
      p.stdout?.on("data", (d: Buffer) => (out += d));
      p.on("error", () => resolve(null));
      p.on("close", (code) => resolve(code === 0 ? out.trim() : null));
    });
  }

  /** The program, or null when it is not there or ends at once. */
  private open(cmd: string, args: string[], stdio: ("pipe" | "ignore")[]): Promise<ChildProcess | null> {
    return new Promise((resolve) => {
      const p = this.run(cmd, args, { stdio });
      const t = setTimeout(() => resolve(p), 400);
      const no = () => { clearTimeout(t); resolve(null); };
      p.on("error", no);
      p.on("exit", no);
      p.stdin?.on("error", () => undefined);
    });
  }

  async start(onPcm: (pcm: Buffer) => void): Promise<boolean> {
    this.stop();
    // One left by a crash would pile up.
    const modules = (await this.text("pactl", ["list", "short", "modules"])) ?? "";
    for (const line of modules.split("\n")) if (line.includes("bitpull_mic")) await this.text("pactl", ["unload-module", line.split("\t")[0]!]);
    const id = await this.text("pactl", ["load-module", "module-echo-cancel", "aec_method=webrtc", "source_name=bitpull_mic", "sink_name=bitpull_voice"]);
    this.echoModule = id && /^\d+$/.test(id) ? id : null;
    const raw = ["--raw", "--format=s16le", "--rate=24000", "--channels=1"];
    const pulse = (dev: string | null) => this.open("parec", [...raw, "--latency-msec=40", ...(dev ? [`--device=${dev}`] : [])], ["ignore", "pipe", "ignore"]);
    this.mic = await pulse(this.echoModule ? "bitpull_mic" : null);
    if (this.mic) this.speaker = await this.open("pacat", ["--playback", ...raw, "--latency-msec=80", ...(this.echoModule ? ["--device=bitpull_voice"] : [])], ["pipe", "ignore", "ignore"]);
    else {
      const alsa = ["-q", "-t", "raw", "-f", "S16_LE", "-r", "24000", "-c", "1"];
      this.mic = await this.open("arecord", alsa, ["ignore", "pipe", "ignore"]);
      if (this.mic) this.speaker = await this.open("aplay", alsa, ["pipe", "ignore", "ignore"]);
    }
    if (!this.mic) return this.stop(), false;
    let half: Buffer = Buffer.alloc(0);
    this.mic.stdout?.on("data", (d: Buffer) => {
      const all = half.length ? Buffer.concat([half, d]) : d;
      const even = all.length - (all.length % 2);
      half = all.subarray(even);
      if (!this.echoModule && this.now() < this.playedUntil + 300) return;
      if (even) onPcm(all.subarray(0, even));
    });
    return true;
  }

  /** The voice comes faster than it is said: it is handed over little by little, so it can be stopped at once. */
  play(pcm: Buffer) {
    this.queue.push(pcm);
    if (!this.timer) this.timer = setInterval(() => this.feed(), 40);
    this.feed();
  }

  private feed() {
    const now = this.now();
    this.playedUntil = Math.max(this.playedUntil, now);
    while (this.queue.length && this.playedUntil - now < 160) {
      const next = this.queue[0]!;
      const part = next.subarray(0, 40 * BYTES_MS);
      if (part.length === next.length) this.queue.shift();
      else this.queue[0] = next.subarray(part.length);
      this.speaker?.stdin?.write(part);
      this.playedUntil += part.length / BYTES_MS;
    }
    if (!this.queue.length && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  hush() {
    this.queue = [];
  }

  stop() {
    this.queue = [];
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.mic?.kill();
    this.speaker?.kill();
    this.mic = this.speaker = null;
    if (this.echoModule) void this.text("pactl", ["unload-module", this.echoModule]);
    this.echoModule = null;
  }
}

/** Windows: the circle's page hears and speaks; it is connected or not. */
export class PageSound implements Sound {
  private onPcm: ((pcm: Buffer) => void) | null = null;
  /** The page says whether its microphone is open; asked again when it connects. */
  open = false;
  constructor(private send: (data: Buffer | string) => void) {}
  heard(pcm: Buffer) {
    if (pcm.length && pcm.length % 2 === 0) this.onPcm?.(pcm);
  }
  async start(onPcm: (pcm: Buffer) => void) {
    this.onPcm = onPcm;
    return this.open;
  }
  play(pcm: Buffer) {
    this.send(pcm);
  }
  hush() {
    this.send(JSON.stringify({ type: "hush" }));
  }
  stop() {
    this.onPcm = null;
    this.hush();
  }
}

export type VoiceState = "off" | "starting" | "listening" | "thinking" | "working" | "speaking" | "paused" | "error";
export interface VoiceView {
  state: VoiceState;
  /** The person has not paused it. */
  wanted: boolean;
  /** Why it is not listening ("no_mic", "live_needs_credits", "live_not_available", "live_failed", "client_stopped"). */
  problem?: string;
}
export interface VoiceTask {
  onSay(text: string): void;
  onEnd(ok: boolean): void;
}

/** Why Live cannot go on by itself: the same rules as the Mac's circle (Controller.liveBlocked). */
export function liveBlocked(error: string): string | null {
  if (/402|4002|credits/.test(error)) return "live_needs_credits";
  if (/404|403/.test(error)) return "live_not_available";
  return null;
}

export const VOICE_PATH = "/api/computer/voice";

export class ComputerVoice {
  private client: ChildProcess | null = null;
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  private page: WebSocket | null = null;
  private sound: Sound;
  private ready = false;
  /** Live was asked of the brain (it hears, or is about to). */
  private asked = false;
  private on = false;
  private micOpen = false;
  private starting = false;
  private failures = 0;
  private retry: NodeJS.Timeout | null = null;
  private actedAt = 0;
  private closed = false;
  private task: VoiceTask | null = null;
  private view_: VoiceView = { state: "starting", wanted: true };

  constructor(
    private o: {
      /** Starts the client; called again when it stopped by itself. */
      start: () => ChildProcess;
      speak: boolean;
      token: string;
      platform?: NodeJS.Platform;
      sound?: Sound;
      retryMs?: (failures: number) => number;
    },
  ) {
    this.sound = o.sound ?? ((o.platform ?? process.platform) === "linux" ? new LinuxSound() : new PageSound((d) => this.toPage(d)));
    this.spawn();
  }

  get view(): VoiceView {
    return this.view_;
  }
  /** A written request can go through the conversation's own client. */
  get connected() {
    return this.ready && !!this.client;
  }

  private set(v: Partial<VoiceView>) {
    this.view_ = { ...this.view_, ...v };
    if (v.problem === undefined && "problem" in v) delete this.view_.problem;
    this.toPage(JSON.stringify({ type: "state", ...this.view_ }));
  }

  private toPage(data: Buffer | string) {
    if (this.page?.readyState === WebSocket.OPEN) this.page.send(data);
  }

  private tell(kind: string, data: Buffer | string = "") {
    const s = this.client?.stdin;
    if (s?.writable) s.write(frame(kind, data));
  }

  private spawn() {
    const c = (this.client = this.o.start());
    const frames = new Frames();
    c.stdin?.on("error", () => undefined);
    c.stdout?.on("data", (d: Buffer) => {
      if (this.client !== c) return;
      for (const m of frames.push(d)) m.kind === "v" ? this.sound.play(m.data) : m.kind === "j" ? this.event(m.data.toString("utf8")) : undefined;
    });
    // Kept only to say why it stopped.
    c.stderr?.on("data", () => undefined);
    const gone = () => {
      if (this.client !== c) return;
      this.client = null;
      this.ready = this.asked = this.on = false;
      this.endTask(false);
      if (this.closed) return;
      this.again("client_stopped", () => this.spawn());
    };
    c.on("exit", gone);
    c.on("error", gone);
  }

  /** Tries again by itself, later each time; after a while it says so and keeps trying every minute: a person who
   * cannot use their hands could not press anything to start it. */
  private again(problem: string, what: () => void) {
    this.failures++;
    this.set({ state: "starting", ...(this.failures > 3 ? { state: "error", problem } : {}) });
    if (this.retry) clearTimeout(this.retry);
    const wait = this.o.retryMs?.(this.failures) ?? Math.min(60_000, 1000 * 2 ** this.failures);
    this.retry = setTimeout(() => ((this.retry = null), this.closed || what()), wait);
    this.retry.unref?.();
  }

  private event(text: string) {
    let m: { type?: string; data?: Record<string, unknown> };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    const d = m.data ?? {};
    switch (m.type) {
      case "ready":
        this.ready = true;
        void this.listen();
        break;
      case "acted":
        this.actedAt = Date.now();
        break;
      case "stopped": // Esc twice: everything stops until the person asks again
        this.asked = this.on = false;
        this.sound.hush();
        this.endTask(false);
        this.set({ state: "paused", wanted: false });
        break;
      case "live.state":
        this.liveChanged(d.on === true, String(d.error ?? ""));
        break;
      case "live.activity":
        if (d.who === "user" && d.active === true) {
          this.sound.hush();
          if (this.on) this.set({ state: "listening" });
        } else if (d.who === "agent") {
          if (d.interrupted === true) this.sound.hush();
          if (this.on) this.set({ state: d.active === true ? "speaking" : "listening" });
        }
        break;
      case "computer.label.updated": {
        if (!this.on && !this.task) break;
        const label = String(d.label ?? "");
        this.set({ state: /^(Listening|Paused|Done|Stopped|)$/.test(label) ? (this.on ? "listening" : "paused") : /think/i.test(label) ? "thinking" : "working" });
        break;
      }
      case "say":
        this.task?.onSay(String(d.text ?? ""));
        break;
      case "error":
        this.task?.onSay(String(d.message ?? ""));
        break;
      case "task.updated":
        if (["done", "stopped", "failed"].includes(String(d.state))) this.endTask(d.state === "done");
        break;
    }
  }

  private liveChanged(on: boolean, error: string) {
    if (on) {
      this.failures = 0;
      // Also after a quick pause and resume, when the pause's own end came in between.
      if (!this.view_.wanted) return;
      this.on = this.asked = true;
      return this.set({ state: "listening", problem: undefined });
    }
    // The answer to a pause, or an end already dealt with.
    if (!this.asked) return;
    this.asked = this.on = false;
    const blocked = liveBlocked(error);
    if (blocked) return this.set({ state: "error", wanted: false, problem: blocked });
    if (this.view_.wanted) this.again("live_failed", () => void this.listen());
  }

  /** Starts listening if everything is there: the client, the microphone and the person's wish. */
  private async listen() {
    if (this.closed || this.starting || this.asked || !this.ready || !this.view_.wanted) return;
    this.starting = true;
    try {
      if (!this.micOpen) this.micOpen = await this.sound.start((pcm) => this.asked && this.tell("a", pcm)).catch(() => false);
    } finally {
      this.starting = false;
    }
    if (this.closed || !this.ready || !this.view_.wanted) return;
    if (!this.micOpen) return this.again("no_mic", () => void this.listen());
    this.asked = true;
    this.set({ state: "starting" });
    this.tell("l", this.o.speak ? "1" : "0");
  }

  resume() {
    this.failures = 0;
    this.set({ wanted: true, problem: undefined });
    void this.listen();
  }

  /** Nothing is heard or paid while paused. */
  pause() {
    if (this.retry && this.client) clearTimeout(this.retry), (this.retry = null);
    if (this.asked) this.tell("p");
    this.asked = this.on = false;
    this.sound.stop();
    this.micOpen = false;
    this.set({ state: "paused", wanted: false, problem: undefined });
  }

  /** A click on the circle. One made by Volo itself, clicking what is under it, does not count. */
  async toggle() {
    await new Promise((r) => setTimeout(r, 120));
    if (Date.now() - this.actedAt < 600) return;
    this.view_.wanted ? this.pause() : this.resume();
  }

  /** A request written in the panel, while the conversation goes on. */
  request(text: string, task: VoiceTask) {
    if (!this.connected) throw new Error("computer_brain_stopped");
    if (this.task) throw new Error("computer_busy");
    this.task = task;
    this.tell("t", text);
  }

  stopTask() {
    this.tell("s");
    this.sound.hush();
    this.endTask(false);
    // The brain ends the conversation with it (as Esc twice): the person goes on talking.
    this.asked = this.on = false;
    if (this.view_.wanted) this.again("live_failed", () => void this.listen());
  }

  private endTask(ok: boolean) {
    const t = this.task;
    this.task = null;
    t?.onEnd(ok);
  }

  /** The circle's page (Windows: also microphone and voice). Only this computer, this dashboard and its token. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, port: number): boolean {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== VOICE_PATH) return false;
    const a = Buffer.from(url.searchParams.get("k") ?? "");
    const b = Buffer.from(this.o.token);
    const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
    if (!local || req.headers.origin !== `http://127.0.0.1:${port}` || a.length !== b.length || !timingSafeEqual(a, b)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return true;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.page?.close(4001, "replaced");
      this.page = ws;
      const page = this.sound instanceof PageSound ? this.sound : null;
      ws.send(JSON.stringify({ type: "hello", sound: !!page }));
      this.set({});
      ws.on("message", (data, binary) => {
        if (this.page !== ws) return;
        if (binary) return page?.heard(data as Buffer);
        let m: { type?: string; ok?: boolean };
        try {
          m = JSON.parse(String(data));
        } catch {
          return;
        }
        if (m.type === "toggle") void this.toggle();
        if (m.type === "mic" && page) {
          page.open = m.ok === true;
          if (!page.open) this.micLost();
          else void this.listen();
        }
      });
      ws.on("error", () => undefined);
      ws.on("close", () => {
        if (this.page !== ws) return;
        this.page = null;
        if (page) {
          page.open = false;
          this.micLost();
        }
      });
    });
    return true;
  }

  /** The page's microphone went away: nothing is paid while nobody can be heard. */
  private micLost() {
    this.micOpen = false;
    if (this.asked) this.tell("p");
    this.asked = this.on = false;
    if (this.view_.wanted && this.ready && !this.closed) this.again("no_mic", () => void this.listen());
  }

  close() {
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.sound.stop();
    this.endTask(false);
    const c = this.client;
    this.client = null;
    c?.stdin?.end();
    c?.kill();
    this.page?.close(1000, "off");
    this.page = null;
  }
}
