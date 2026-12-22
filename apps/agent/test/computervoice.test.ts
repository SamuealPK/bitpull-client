import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { ComputerVoice, frame, Frames, LinuxSound, VOICE_PATH, type Sound } from "../src/computervoice.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const c of closers.splice(0)) c(); vi.useRealTimers(); });
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/** The client's process, as the agent sees it. */
function fakeClient() {
  const got: { kind: string; data: Buffer }[] = [];
  const cut = new Frames();
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false, kill() { child.killed = true; } });
  child.stdin.on("data", (d: Buffer) => got.push(...cut.push(d)));
  const say = (type: string, data?: unknown) => child.stdout.write(frame("j", JSON.stringify({ type, data })));
  return { child, got, say, kinds: () => got.map((m) => m.kind).join("") };
}
class FakeSound implements Sound {
  mic: ((pcm: Buffer) => void) | null = null;
  has = true;
  played: Buffer[] = [];
  hushed = 0;
  stopped = 0;
  async start(f: (pcm: Buffer) => void) { this.mic = f; return this.has; }
  play(b: Buffer) { this.played.push(b); }
  hush() { this.hushed++; }
  stop() { this.stopped++; }
}
function talk(over: { speak?: boolean; sound?: FakeSound } = {}) {
  const clients: ReturnType<typeof fakeClient>[] = [];
  const sound = over.sound ?? new FakeSound();
  const v = new ComputerVoice({ start: () => { const c = fakeClient(); clients.push(c); return c.child as never; }, speak: over.speak ?? true, token: "tok", sound, retryMs: () => 15 });
  closers.push(() => v.close());
  return { v, sound, clients };
}

/** Volo's conversation on Windows and Linux (owner's decision, 2026-12-22: as on the Mac). */
describe("the spoken conversation", () => {
  it("cuts messages that arrive in pieces", () => {
    const all = Buffer.concat([frame("v", Buffer.from([1, 2])), frame("j", "è")]);
    const f = new Frames();
    const got = [...all].flatMap((b) => f.push(Buffer.from([b])));
    expect(got.map((m) => [m.kind, m.data.toString("hex")])).toEqual([["v", "0102"], ["j", "c3a8"]]);
  });

  it("starts by itself, carries the voice both ways and stops talking when the person speaks", async () => {
    const { v, sound, clients } = talk();
    clients[0]!.say("ready");
    await tick();
    expect(clients[0]!.got).toEqual([{ kind: "l", data: Buffer.from("1") }]);
    clients[0]!.say("live.state", { on: true });
    await tick();
    expect(v.view).toEqual({ state: "listening", wanted: true });
    sound.mic!(Buffer.from([5, 0]));
    clients[0]!.child.stdout.write(frame("v", Buffer.from([7, 0])));
    clients[0]!.say("live.activity", { who: "user", active: true });
    await tick();
    expect(clients[0]!.kinds()).toBe("la");
    expect(sound.played).toEqual([Buffer.from([7, 0])]);
    expect(sound.hushed).toBe(1);
  });

  it("pauses with nothing heard or paid, and hears again after a quick pause and resume", async () => {
    const { v, sound, clients } = talk({ speak: false });
    clients[0]!.say("ready");
    clients[0]!.say("live.state", { on: true });
    await tick();
    v.pause();
    sound.mic!(Buffer.from([5, 0]));
    await tick();
    expect(clients[0]!.kinds()).toBe("lp");
    expect(sound.stopped).toBe(1);
    v.resume();
    await tick();
    // The pause's own end arrives after the new start.
    clients[0]!.say("live.state", { on: false });
    clients[0]!.say("live.state", { on: true });
    await tick(40);
    expect(v.view).toEqual({ state: "listening", wanted: true });
    sound.mic!(Buffer.from([6, 0]));
    await tick();
    expect(clients[0]!.kinds()).toBe("lpla");
  });

  it("starts again by itself when Live, the client or the microphone go away, and says why it cannot when credits end", async () => {
    const sound = new FakeSound();
    sound.has = false;
    const { v, clients } = talk({ sound });
    clients[0]!.say("ready");
    await vi.waitFor(() => expect(v.view).toEqual({ state: "error", wanted: true, problem: "no_mic" }));
    sound.has = true; // plugged in: nobody presses anything
    await vi.waitFor(() => expect(clients[0]!.kinds()).toBe("l"));
    clients[0]!.say("live.state", { on: true });
    await tick();
    expect(v.view).toEqual({ state: "listening", wanted: true });
    clients[0]!.say("live.state", { on: false, error: "live session closed" });
    await vi.waitFor(() => expect(clients[0]!.kinds()).toBe("ll"));
    clients[0]!.child.emit("exit", 1);
    await vi.waitFor(() => expect(clients).toHaveLength(2));
    clients[1]!.say("ready");
    await vi.waitFor(() => expect(clients[1]!.kinds()).toBe("l"));
    clients[1]!.say("live.state", { on: false, error: "server rejected WebSocket connection: HTTP 402" });
    await tick(40);
    expect(v.view).toEqual({ state: "error", wanted: false, problem: "live_needs_credits" });
    expect(clients[1]!.kinds()).toBe("l");
  });

  it("does not take Volo's own click for the person's", async () => {
    const { v, clients } = talk();
    clients[0]!.say("ready");
    clients[0]!.say("acted");
    await v.toggle();
    expect(v.view.wanted).toBe(true);
    await tick(600);
    await v.toggle();
    expect(v.view.wanted).toBe(false);
  });

  it("does a written request with the same client, one at a time, and stops it", async () => {
    const { v, clients } = talk();
    const said: string[] = [], ends: boolean[] = [];
    const task = { onSay: (t: string) => said.push(t), onEnd: (ok: boolean) => ends.push(ok) };
    expect(() => v.request("x", task)).toThrow("computer_brain_stopped");
    clients[0]!.say("ready");
    await tick();
    v.request("apri Word", task);
    expect(() => v.request("altro", task)).toThrow("computer_busy");
    clients[0]!.say("say", { text: "Fatto" });
    clients[0]!.say("task.updated", { task_id: 1, state: "done", title: "apri Word" });
    await tick();
    expect([said, ends]).toEqual([["Fatto"], [true]]);
    v.request("altro", task);
    v.stopTask();
    await vi.waitFor(() => expect(clients[0]!.kinds()).toBe("lttsl"));
    expect(ends).toEqual([true, false]);
  });

  it("lets only this dashboard's page, with its token, be the microphone", async () => {
    const clients: ReturnType<typeof fakeClient>[] = [];
    const v = new ComputerVoice({ start: () => { const c = fakeClient(); clients.push(c); return c.child as never; }, speak: true, token: "tok", platform: "win32", retryMs: () => 15 });
    const http = createServer();
    let port = 0;
    http.on("upgrade", (q, s, h) => v.handleUpgrade(q, s, h, port) || s.destroy());
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    port = (http.address() as AddressInfo).port;
    closers.push(() => (v.close(), http.close()));
    const dial = (k: string, origin: string) => new Promise<WebSocket | number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}${VOICE_PATH}?k=${k}`, { origin });
      ws.on("open", () => resolve(ws));
      ws.on("unexpected-response", (_q, r) => resolve(r.statusCode!));
      ws.on("error", () => undefined);
    });
    expect(await dial("tok", "https://evil.example")).toBe(401);
    expect(await dial("no", `http://127.0.0.1:${port}`)).toBe(401);
    const page = (await dial("tok", `http://127.0.0.1:${port}`)) as WebSocket;
    const heard: Buffer[] = [];
    page.on("message", (d, binary) => binary && heard.push(d as Buffer));
    clients[0]!.say("ready");
    await tick(30);
    expect(clients[0]!.kinds()).toBe(""); // no microphone yet: nothing starts, nothing is paid
    page.send(JSON.stringify({ type: "mic", ok: true }));
    await vi.waitFor(() => expect(clients[0]!.kinds()).toBe("l"));
    page.send(Buffer.from([3, 0]));
    clients[0]!.child.stdout.write(frame("v", Buffer.from([7, 0])));
    await vi.waitFor(() => expect(clients[0]!.kinds()).toBe("la"));
    await vi.waitFor(() => expect(heard).toEqual([Buffer.from([7, 0])]));
    page.close();
    await vi.waitFor(() => expect(clients[0]!.kinds()).toBe("lap"));
  });
});

describe("the sound on Linux", () => {
  function system(o: { echo: boolean; pulse: boolean }) {
    const ran: string[] = [], written: Buffer[] = [], mics: PassThrough[] = [];
    const run = ((cmd: string, args: string[]) => {
      ran.push([cmd, ...args].join(" "));
      const p = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
      p.stdin.on("data", (d: Buffer) => written.push(d));
      const missing = !o.pulse && ["pactl", "parec", "pacat"].includes(cmd);
      setImmediate(() => {
        if (missing) return p.emit("error", new Error("ENOENT"));
        if (cmd === "pactl") { if (args[0] === "load-module" && o.echo) p.stdout.write("42\n"); setImmediate(() => p.emit("close", args[0] === "load-module" && !o.echo ? 1 : 0)); }
      });
      if (cmd === "parec" || cmd === "arecord") mics.push(p.stdout);
      return p;
    }) as never;
    return { ran, written, mics, run };
  }

  it("uses the sound server's echo canceller, and takes it away at the end", async () => {
    const s = system({ echo: true, pulse: true });
    const sound = new LinuxSound(s.run);
    const heard: Buffer[] = [];
    expect(await sound.start((d) => heard.push(d))).toBe(true);
    expect(s.ran.find((r) => r.startsWith("parec"))).toContain("--device=bitpull_mic");
    expect(s.ran.find((r) => r.startsWith("pacat"))).toContain("--device=bitpull_voice");
    sound.play(Buffer.alloc(48_000)); // one second of voice
    s.mics[0]!.write(Buffer.from([1, 0, 2]));
    s.mics[0]!.write(Buffer.from([0]));
    await tick();
    expect(Buffer.concat(heard)).toEqual(Buffer.from([1, 0, 2, 0])); // heard while it speaks, whole samples only
    expect(Buffer.concat(s.written).length).toBeLessThan(15_000); // the rest can still be dropped
    sound.hush();
    const before = Buffer.concat(s.written).length;
    await tick(120);
    expect(Buffer.concat(s.written).length).toBe(before);
    sound.stop();
    expect(s.ran.at(-1)).toBe("pactl unload-module 42");
  });

  it("without the canceller does not listen while BitPull speaks, and works with ALSA's programs", async () => {
    let now = 1000;
    const s = system({ echo: false, pulse: false });
    const sound = new LinuxSound(s.run, () => now);
    const heard: Buffer[] = [];
    expect(await sound.start((d) => heard.push(d))).toBe(true);
    expect(s.ran.some((r) => r.startsWith("arecord")) && s.ran.some((r) => r.startsWith("aplay"))).toBe(true);
    sound.play(Buffer.alloc(4800)); // 100 ms
    s.mics.at(-1)!.write(Buffer.from([1, 0]));
    await tick();
    expect(heard).toEqual([]);
    now += 1000;
    s.mics.at(-1)!.write(Buffer.from([2, 0]));
    await tick();
    expect(heard).toEqual([Buffer.from([2, 0])]);
    sound.stop();
  });
});
