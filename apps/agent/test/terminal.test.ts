import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startControlServer } from "../src/control.js";
import { loadPty, newlineInput, terminalSocket } from "../src/terminal.js";
import { RemoteControl } from "../src/remote.js";

const TOKEN = "local-control-token-1234567890";
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(enabled = true) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-term-folder-")));
  const config: any = {
    controlToken: TOKEN,
    controlPort: 0,
    nodeId: "node-1",
    coordinatorUrl: "https://example.test",
    folders: [folder],
    repos: [],
    cacheMax: 0,
    language: "en",
    terminal: { enabled },
    lending: { enabled: false, paused: false, containers: false, sandbox: "auto", maxCpus: 1, maxMemoryMb: 1024, gpu: "none", models: [], serveModels: false, idleMinutes: 0, onlyOnAc: false, hours: null, keepAwake: false, aiLimits: { day: {}, week: {}, month: {} } },
  };
  const ctx: any = { config, save: async () => undefined, client: { me: async () => ({ nodes: [] }) } };
  const node: any = { status: { online: true }, tick: async () => undefined };
  const server = await startControlServer(ctx, node, 0);
  servers.push(server);
  const port = (server.address() as AddressInfo).port;
  return { config, folder, port, origin: `http://127.0.0.1:${port}` };
}

/** Opens the terminal socket as a page would, and collects what comes back. */
function connect(port: number, headers: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal`, { headers });
  const got: any[] = [];
  let closed: number | null = null;
  let refused: number | null = null;
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  ws.on("close", (code) => (closed = code));
  ws.on("unexpected-response", (_req, res) => (refused = res.statusCode ?? 0));
  ws.on("error", () => undefined);
  const opened = new Promise<boolean>((r) => {
    ws.on("open", () => r(true));
    ws.on("unexpected-response", () => r(false));
    ws.on("error", () => r(false));
  });
  return { ws, got, opened, closed: () => closed, refused: () => refused, send: (m: unknown) => ws.send(JSON.stringify(m)) };
}

const until = async (ok: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !ok()) await new Promise((r) => setTimeout(r, 25));
  expect(ok()).toBe(true);
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const ptyHere = !!loadPty();

describe("the person's terminal", () => {
  it.runIf(ptyHere)("runs a real shell in the authorised folder, and ends it with the page", async () => {
    const s = await start();
    const c = connect(s.port, { origin: s.origin });
    expect(await c.opened).toBe(true);
    c.send({ t: "auth", token: TOKEN });
    await until(() => c.got.some((m) => m.t === "ready"));
    c.send({ t: "open", ref: 1, cwd: s.folder, cols: 100, rows: 30 });
    await until(() => c.got.some((m) => m.t === "opened"));
    const { id, pid } = c.got.find((m) => m.t === "opened");
    c.send({ t: "in", id, d: "echo BITPULL_$((6*7)) && pwd\r" });
    await until(() => c.got.filter((m) => m.t === "out").map((m) => m.d).join("").includes("BITPULL_42"));
    expect(c.got.filter((m) => m.t === "out").map((m) => m.d).join("")).toContain(s.folder);
    c.send({ t: "resize", id, cols: 120, rows: 40 });
    // A program still running in the shell ends with it.
    c.send({ t: "in", id, d: "sleep 300 & echo SLEEP=$!\r" });
    await until(() => /SLEEP=\d+/.test(c.got.filter((m) => m.t === "out").map((m) => m.d).join("")));
    const sleeper = Number(/SLEEP=(\d+)/.exec(c.got.filter((m) => m.t === "out").map((m) => m.d).join(""))![1]);
    expect(alive(pid) && alive(sleeper)).toBe(true);
    c.ws.close();
    await until(() => !alive(pid) && !alive(sleeper), 6000);
  });

  it.runIf(ptyHere && process.platform !== "win32")("leaves no shell behind when the app is killed abruptly", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", join(__dirname, "kit", "terminal-child.ts"), tmpdir()], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    await until(() => out.includes("bg"), 15_000);
    const { shell, bg } = JSON.parse(out.trim().split("\n").pop()!);
    expect(alive(shell) && alive(bg)).toBe(true);
    child.kill("SIGKILL");
    await until(() => !alive(shell) && !alive(bg), 8000);
  }, 30_000);

  it("refuses another website open in the same browser, and a missing origin", async () => {
    const s = await start();
    const foreign = connect(s.port, { origin: "https://evil.example" });
    expect(await foreign.opened).toBe(false);
    expect(foreign.refused()).toBe(403);
    const none = connect(s.port, {});
    expect(await none.opened).toBe(false);
    expect(none.refused()).toBe(403);
    const otherPort = connect(s.port, { origin: "http://127.0.0.1:1" });
    expect(await otherPort.opened).toBe(false);
  });

  it("closes at once without the dashboard's token, and never starts a shell", async () => {
    const s = await start();
    const c = connect(s.port, { origin: s.origin });
    expect(await c.opened).toBe(true);
    c.send({ t: "auth", token: "wrong-token-wrong-token-wrong-t" });
    await until(() => c.closed() !== null);
    expect(c.closed()).toBe(4401);
    const late = connect(s.port, { origin: s.origin });
    expect(await late.opened).toBe(true);
    late.send({ t: "open", ref: 1, cwd: s.folder });
    await until(() => late.closed() !== null);
    expect(late.closed()).toBe(4401);
    expect(late.got.some((m) => m.t === "opened")).toBe(false);
  });

  it("stays off until the person turns it on, and turning it off ends every shell", async () => {
    const s = await start(false);
    const off = connect(s.port, { origin: s.origin });
    expect(await off.opened).toBe(false);
    expect(off.refused()).toBe(409);
    const api = (path: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${s.port}${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": TOKEN }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
    expect(await api("/api/terminal")).toMatchObject({ enabled: false });
    expect((await fetch(`http://127.0.0.1:${s.port}/api/terminal/settings`, { method: "POST", body: JSON.stringify({ enabled: true }) })).status).toBe(401);
    expect(await api("/api/terminal/settings", { enabled: true })).toEqual({ enabled: true });
    if (!ptyHere) return;
    const c = connect(s.port, { origin: s.origin });
    await c.opened;
    c.send({ t: "auth", token: TOKEN });
    await until(() => c.got.some((m) => m.t === "ready"));
    c.send({ t: "open", ref: 1, cwd: s.folder });
    await until(() => c.got.some((m) => m.t === "opened"));
    const { pid } = c.got.find((m) => m.t === "opened");
    await api("/api/terminal/settings", { enabled: false });
    await until(() => !alive(pid), 6000);
    // Typing after it was turned off reaches nothing.
    c.send({ t: "in", id: 1, d: "echo again\r" });
    await until(() => c.closed() !== null);
  });

  it.runIf(ptyHere)("starts only in a folder the person authorised, and ignores what is sent after a shell ended", async () => {
    const s = await start();
    const c = connect(s.port, { origin: s.origin });
    await c.opened;
    c.send({ t: "auth", token: TOKEN });
    await until(() => c.got.some((m) => m.t === "ready"));
    for (const cwd of ["/", tmpdir(), join(s.folder, "..")]) c.send({ t: "open", ref: 9, cwd });
    await until(() => c.got.filter((m) => m.t === "error").length === 3);
    expect(c.got.filter((m) => m.t === "error").every((m) => m.error === "folder_not_authorised")).toBe(true);
    c.send({ t: "open", ref: 1, cwd: s.folder });
    await until(() => c.got.some((m) => m.t === "opened"));
    const { id } = c.got.find((m) => m.t === "opened");
    c.send({ t: "close", id });
    c.send({ t: "in", id, d: "touch should-not-exist\r" });
    await until(() => c.got.some((m) => m.t === "error" && m.error === "no_terminal"));
    expect(execFileSync("ls", ["-A", s.folder], { encoding: "utf8" }).trim()).toBe("");
    c.ws.close();
  });

  it("refuses messages larger than the limit", async () => {
    const s = await start();
    const c = connect(s.port, { origin: s.origin });
    await c.opened;
    c.send({ t: "auth", token: TOKEN });
    await until(() => c.got.some((m) => m.t === "ready"));
    c.ws.send("x".repeat(300 * 1024));
    await until(() => c.closed() !== null);
    expect([1006, 1009]).toContain(c.closed());
  });

  it("takes a file picked for the terminal only with the app's token and with the terminal on", async () => {
    const post = (port: number, token: string) =>
      fetch(`http://127.0.0.1:${port}/api/terminal/file`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": token }, body: JSON.stringify({ name: "a.txt", data: Buffer.from("hi").toString("base64"), done: true }) });
    const on = await start(true);
    expect((await post(on.port, "wrong-token")).status).toBe(401);
    const r = await post(on.port, TOKEN);
    expect(r.status).toBe(200);
    const { path } = (await r.json()) as { path: string };
    expect(path.startsWith(process.env.BITPULL_HOME!)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("hi");
    const off = await start(false);
    expect((await post(off.port, TOKEN)).status).not.toBe(200);
  });

  it("serves the terminal and its component only to the app's own page, and nothing else under /ui", async () => {
    const s = await start();
    const base = `http://127.0.0.1:${s.port}`;
    const cookie = (await fetch(`${base}/api/ui/session`, { method: "POST", headers: { "x-bitpull-token": TOKEN } })).headers.get("set-cookie")!.split(";")[0]!;
    for (const p of ["/ui/terminal.js", "/ui/ide-terminal.js", "/ui/vendor/xterm.mjs", "/ui/vendor/xterm.css", "/ui/vendor/addon-fit.mjs", "/ui/vendor/addon-webgl.mjs"]) {
      // Like the editor's files: a page that never showed the app's token gets nothing.
      expect((await fetch(`${base}${p}`)).status).toBe(401);
      const r = await fetch(`${base}${p}`, { headers: { cookie } });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toMatch(p.endsWith(".css") ? /text\/css/ : /text\/javascript/);
    }
    expect((await fetch(`${base}/ui/../src/control.ts`, { headers: { cookie } })).status).not.toBe(200);
    expect((await fetch(`${base}/ui/other.js`, { headers: { cookie } })).status).toBe(404);
  });
});

describe("a phone's shells", () => {
  /** The terminal socket alone, with a short wait for phones that went away. */
  async function phoneServer(keepMs: number) {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-term-phone-")));
    const config: any = { controlToken: TOKEN, folders: [folder], repos: [], terminal: { enabled: true } };
    let port = 0;
    const sock = terminalSocket({ config: () => config, port: () => port, keepMs });
    const server = createServer((_q, r) => r.end());
    server.on("upgrade", (req, socket, head) => sock.handleUpgrade(req, socket, head) || socket.destroy());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as AddressInfo).port;
    servers.push(server);
    const stop = () => sock.close();
    stopping.push(stop);
    return { folder, port, origin: `http://127.0.0.1:${port}` };
  }
  const stopping: (() => void)[] = [];
  afterEach(() => {
    for (const s of stopping.splice(0)) s();
  });
  const PHONE = "1b2c3d4e-0000-4000-8000-000000000001.abcdefghijklmnop1234";

  it.runIf(ptyHere)("keep running when the phone goes away, and show what they printed when it is back", async () => {
    const s = await phoneServer(60_000);
    const a = connect(s.port, { origin: s.origin });
    expect(await a.opened).toBe(true);
    a.send({ t: "auth", token: TOKEN, keep: PHONE });
    await until(() => a.got.some((m) => m.t === "ready"));
    a.send({ t: "open", ref: 1, cwd: s.folder });
    await until(() => a.got.some((m) => m.t === "opened"));
    const { id, pid } = a.got.find((m) => m.t === "opened");
    // Something that prints after the phone is gone.
    a.send({ t: "in", id, d: "sleep 1; echo LATER_$((6*7))\r" });
    a.ws.close();
    await new Promise((r) => setTimeout(r, 1800));
    expect(alive(pid)).toBe(true);

    // Another phone, or a page without the name, sees nothing of it.
    const other = connect(s.port, { origin: s.origin });
    expect(await other.opened).toBe(true);
    other.send({ t: "auth", token: TOKEN, keep: "1b2c3d4e-0000-4000-8000-000000000002.abcdefghijklmnop1234" });
    await until(() => other.got.some((m) => m.t === "ready"));
    expect(other.got.find((m) => m.t === "ready").kept).toEqual([]);
    other.send({ t: "attach", id });
    await until(() => other.got.some((m) => m.t === "error"));
    other.send({ t: "in", id, d: "echo NOT_YOURS\r" });

    const b = connect(s.port, { origin: s.origin });
    expect(await b.opened).toBe(true);
    b.send({ t: "auth", token: TOKEN, keep: PHONE });
    await until(() => b.got.some((m) => m.t === "ready"));
    expect(b.got.find((m) => m.t === "ready").kept).toEqual([{ id, cwd: s.folder }]);
    b.send({ t: "attach", id, cols: 90, rows: 30 });
    const text = () => b.got.filter((m) => m.t === "out").map((m) => m.d).join("");
    await until(() => text().includes("LATER_42"));
    b.send({ t: "in", id, d: "echo AGAIN_$((2*3))\r" });
    await until(() => text().includes("AGAIN_6"));
    expect(text()).not.toContain("NOT_YOURS");
    // Closing it on purpose ends it at once.
    b.send({ t: "close", id });
    await until(() => !alive(pid), 6000);
  });

  it.runIf(ptyHere)("are closed when the phone does not come back in time", async () => {
    const s = await phoneServer(300);
    const a = connect(s.port, { origin: s.origin });
    expect(await a.opened).toBe(true);
    a.send({ t: "auth", token: TOKEN, keep: PHONE });
    await until(() => a.got.some((m) => m.t === "ready"));
    a.send({ t: "open", ref: 1, cwd: s.folder });
    await until(() => a.got.some((m) => m.t === "opened"));
    const { pid } = a.got.find((m) => m.t === "opened");
    a.ws.close();
    await until(() => !alive(pid), 6000);
    const b = connect(s.port, { origin: s.origin });
    expect(await b.opened).toBe(true);
    b.send({ t: "auth", token: TOKEN, keep: PHONE });
    await until(() => b.got.some((m) => m.t === "ready"));
    expect(b.got.find((m) => m.t === "ready").kept).toEqual([]);
  });

  it.runIf(ptyHere)("end at once when the phone is removed from the computer", async () => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-term-phone-")));
    const config: any = { controlToken: TOKEN, folders: [folder], repos: [], terminal: { enabled: true } };
    let port = 0;
    const sock = terminalSocket({ config: () => config, port: () => port, keepMs: 60_000 });
    stopping.push(() => sock.close());
    const server = createServer((_q, r) => r.end());
    server.on("upgrade", (req, socket, head) => sock.handleUpgrade(req, socket, head) || socket.destroy());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as AddressInfo).port;
    servers.push(server);
    const pids: number[] = [];
    for (const name of [PHONE, "1b2c3d4e-0000-4000-8000-000000000002.abcdefghijklmnop1234"]) {
      const a = connect(port, { origin: `http://127.0.0.1:${port}` });
      expect(await a.opened).toBe(true);
      a.send({ t: "auth", token: TOKEN, keep: name });
      await until(() => a.got.some((m) => m.t === "ready"));
      a.send({ t: "open", ref: 1, cwd: folder });
      await until(() => a.got.some((m) => m.t === "opened"));
      pids.push(a.got.find((m) => m.t === "opened").pid);
      a.ws.close();
    }
    await new Promise((r) => setTimeout(r, 300));
    sock.forgetPhones(PHONE.split(".")[0]);
    await until(() => !alive(pids[0]!), 6000);
    expect(alive(pids[1]!)).toBe(true);
    sock.forgetPhones();
    await until(() => !alive(pids[1]!), 6000);
  });

  it.runIf(ptyHere)("the computer's own page finds its shells again after going to the chats or the panel", async () => {
    const s = await phoneServer(60_000);
    const LOCAL = "abcdefghijklmnop5678";
    const a = connect(s.port, { origin: s.origin });
    expect(await a.opened).toBe(true);
    a.send({ t: "auth", token: TOKEN, keep: LOCAL });
    await until(() => a.got.some((m) => m.t === "ready"));
    a.send({ t: "open", ref: 1, cwd: s.folder });
    await until(() => a.got.some((m) => m.t === "opened"));
    const { id, pid } = a.got.find((m) => m.t === "opened");
    a.ws.close();
    await new Promise((r) => setTimeout(r, 500));
    expect(alive(pid)).toBe(true);
    // A phone cannot take the computer's shells by sending the same plain name.
    const phone = connect(s.port, { origin: s.origin, "x-bitpull-phone": "phone-id-1" });
    expect(await phone.opened).toBe(true);
    phone.send({ t: "auth", token: TOKEN, keep: LOCAL });
    await until(() => phone.got.some((m) => m.t === "ready"));
    expect(phone.got.find((m) => m.t === "ready").kept).toEqual([]);
    const b = connect(s.port, { origin: s.origin });
    expect(await b.opened).toBe(true);
    b.send({ t: "auth", token: TOKEN, keep: LOCAL });
    await until(() => b.got.some((m) => m.t === "ready"));
    expect(b.got.find((m) => m.t === "ready").kept).toEqual([{ id, cwd: s.folder }]);
    b.send({ t: "attach", id });
    b.send({ t: "close", id });
    await until(() => !alive(pid), 6000);
  });

  it.runIf(ptyHere)("what a phone runs is shown live on the computer, read-only", async () => {
    const s = await phoneServer(60_000);
    const watcher = connect(s.port, { origin: s.origin });
    expect(await watcher.opened).toBe(true);
    watcher.send({ t: "auth", token: TOKEN });
    await until(() => watcher.got.some((m) => m.t === "ready"));
    watcher.send({ t: "watch" });
    const phone = connect(s.port, { origin: s.origin, "x-bitpull-phone": "phone-id-1" });
    expect(await phone.opened).toBe(true);
    phone.send({ t: "auth", token: TOKEN, keep: "phone-id-1.abcdefghijklmnop1234" });
    await until(() => phone.got.some((m) => m.t === "ready"));
    // A phone cannot watch: only the computer's own page.
    phone.send({ t: "watch" });
    await until(() => phone.got.some((m) => m.t === "error" && m.error === "not_allowed"));
    phone.send({ t: "open", ref: 1, cwd: s.folder, cols: 50, rows: 20 });
    await until(() => phone.got.some((m) => m.t === "opened"));
    const { id } = phone.got.find((m) => m.t === "opened");
    await until(() => watcher.got.some((m) => m.t === "wopen" && m.id === id));
    expect(watcher.got.find((m) => m.t === "wopen")).toMatchObject({ cols: 50, rows: 20, cwd: s.folder });
    phone.send({ t: "in", id, d: "echo FROM_PHONE_$((3*3))\r" });
    await until(() => watcher.got.filter((m) => m.t === "wout").map((m) => m.d).join("").includes("FROM_PHONE_9"));
    // Typing from the computer's page does not reach the phone's shell.
    watcher.send({ t: "in", id, d: "echo FROM_PC\r" });
    await until(() => watcher.got.some((m) => m.t === "error" && m.error === "no_terminal"));
    phone.send({ t: "close", id });
    await until(() => watcher.got.some((m) => m.t === "wend" && m.id === id));
    expect(phone.got.filter((m) => m.t === "out").map((m) => m.d).join("")).not.toContain("FROM_PC");
  });

  it("only the phone link names a phone's shells: the page's own name gets the phone's id in front", () => {
    const r = new RemoteControl({ config: () => ({ controlToken: "real-token" }) as any, save: async () => undefined, port: () => 1 } as any);
    const out = JSON.parse((r as any).withToken(JSON.stringify({ t: "auth", token: "phone", keep: "abcdefghijklmnop1234" }), "phone-id-1"));
    expect(out).toEqual({ t: "auth", token: "real-token", keep: "phone-id-1.abcdefghijklmnop1234" });
    // A name that tries to pass for another phone's is dropped.
    const forged = JSON.parse((r as any).withToken(JSON.stringify({ t: "auth", token: "phone", keep: "other-phone.abcdefghijklmnop1234" }), "phone-id-1"));
    expect(forged).toEqual({ t: "auth", token: "real-token" });
  });
});

describe("Shift+Enter in the app's terminal", () => {
  it("types what the program in front reads as a new line", () => {
    expect(newlineInput("bash", "darwin")).toBe("\x16\n");
    expect(newlineInput("-bash", "linux")).toBe("\x16\n");
    expect(newlineInput("/bin/sh", "linux")).toBe("\x16\n");
    expect(newlineInput("zsh", "darwin")).toBe("\x1b\r");
    expect(newlineInput("claude", "darwin")).toBe("\x1b\r");
    expect(newlineInput("node", "linux")).toBe("\x1b\r");
    expect(newlineInput("powershell.exe", "win32")).toBe("\x1b\r");
    expect(newlineInput(undefined, "darwin")).toBe("\x1b\r");
  });
});
