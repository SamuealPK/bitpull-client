// The whole way of the app's terminal, as the desktop app runs it: the built agent started hidden with
// its output in a file, its dashboard server, the page's WebSocket with the page's key and address,
// a shell opened in an authorised folder, a command typed and its answer read back.
// Usage: node apps/agent/scripts/terminal-e2e.mjs <built agent executable>
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const exe = process.argv[2];
const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-term-")));
const home = join(root, "home");
// A folder with a space in its name, as people's folders often have.
const project = join(root, "Il mio progetto");
mkdirSync(home);
mkdirSync(project);
const port = 47000 + Math.floor(Math.random() * 1000);
const token = "terminal-e2e-token-0123456789";
writeFileSync(
  join(home, "config.json"),
  JSON.stringify({ token: "ci", coordinatorUrl: "http://127.0.0.1:9", controlPort: port, controlToken: token, folders: [realpathSync(project)], terminal: { enabled: true }, lending: { enabled: false } }),
);
const logFile = join(root, "agent.log");
const log = openSync(logFile, "w");
const agent = spawn(exe, ["start"], { env: { ...process.env, BITPULL_HOME: home }, detached: true, windowsHide: true, stdio: ["ignore", log, log] });
const fail = (why) => {
  console.log(`FAIL: ${why}`);
  console.log("--- agent.log ---");
  console.log(readFileSync(logFile, "utf8").slice(-3000));
  agent.kill();
  process.exit(1);
};
const open = () => new Promise((r) => net.connect(port, "127.0.0.1").on("connect", function () { this.destroy(); r(true); }).on("error", () => r(false)));
for (let i = 0; !(await open()); i++) {
  if (i > 120) fail("the dashboard server never started");
  await new Promise((r) => setTimeout(r, 500));
}

const command = process.platform === "win32" ? 'Write-Output ("BITPULL" + "_OK")' : "printf '%s_%s\\n' BITPULL OK";
// With --ui, the page itself in Microsoft Edge (the engine of the app's window on Windows): Projects,
// the terminal tab, keys pressed on the keyboard, and the text read from the screen.
if (process.argv.includes("--ui")) {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: process.platform === "win32" ? "msedge" : "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => console.log(`page ${m.type()}: ${m.text()}`));
  page.on("response", (r) => r.status() >= 400 && console.log(`page ${r.status()} ${r.url()}`));
  page.on("websocket", (w) => {
    console.log(`page websocket ${w.url()}`);
    w.on("framesent", (f) => console.log(`  sent ${String(f.payload).slice(0, 160)}`));
    w.on("framereceived", (f) => console.log(`  got ${JSON.stringify(String(f.payload)).slice(0, 700)}`));
    w.on("close", () => console.log("  closed"));
  });
  const shot = async (name) => page.screenshot({ path: join(process.env.RUNNER_TEMP ?? root, name) }).catch(() => {});
  const dump = async () => {
    await shot("terminal-fail.png");
    console.log("rows text: " + JSON.stringify(await page.evaluate(() => document.querySelector("#terminal-host .xterm-rows")?.textContent ?? "no rows")));
    console.log("rows html: " + (await page.evaluate(() => (document.querySelector("#terminal-host .xterm-rows")?.outerHTML ?? "no rows").slice(0, 1500))));
  };
  try {
    await page.goto(`http://127.0.0.1:${port}/ide#token=${token}&lang=en`);
    await page.locator('[data-bottom="terminal"]').click({ timeout: 30_000 });
    const rows = page.locator("#terminal-host .xterm-rows");
    await rows.first().waitFor({ timeout: 30_000 });
    // Whether the prompt shows by itself: reported, and then typing is tried anyway.
    // Read from outside the page: its security rules forbid scripts written on the fly.
    const screen = async () => (await rows.first().textContent()) ?? "";
    const until = async (ok, ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(250)) if (ok(await screen())) return true;
      return false;
    };
    const prompt = await until((t) => /\S/.test(t), 15_000);
    console.log(prompt ? "prompt shown by itself" : "NO PROMPT after 15 s: typing anyway");
    await page.locator("#terminal-host .xterm").first().click();
    await page.keyboard.type(command, { delay: 20 });
    await page.keyboard.press("Enter");
    if (!(await until((t) => t.includes("BITPULL_OK"), 30_000))) {
      await dump();
      fail(`typed, but no answer on the screen: ${JSON.stringify((await screen()).slice(-400))}`);
    }
    console.log("OK: in the page, the terminal showed the shell, took the keys and showed the answer.");
    console.log(JSON.stringify((await rows.first().textContent())?.replace(/\s+/g, " ").slice(-300)));
    await shot("terminal-ok.png");
  } finally {
    await browser.close();
  }
  agent.kill();
  process.exit(0);
}

const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal`, { origin: `http://127.0.0.1:${port}` });
let out = "";
let id = null;
const timer = setTimeout(() => fail(`no answer from the shell; it printed: ${JSON.stringify(out.slice(-400))}`), 40_000);
ws.on("open", () => ws.send(JSON.stringify({ t: "auth", token })));
ws.on("close", (code, reason) => fail(`connection closed: ${code} ${reason}`));
ws.on("error", (err) => fail(`connection error: ${err.message}`));
ws.on("message", (raw) => {
  const m = JSON.parse(String(raw));
  if (m.t === "ready") ws.send(JSON.stringify({ t: "open", ref: 1, cwd: project, cols: Number(process.env.E2E_COLS ?? 100), rows: Number(process.env.E2E_ROWS ?? 30) }));
  else if (m.t === "error") fail(`the agent said: ${m.error}`);
  else if (m.t === "opened") {
    id = m.id;
    console.log(`shell opened in ${m.cwd} (pid ${m.pid})`);
    // What the page also sends at once: its size again, and "the window has the focus".
    const mimic = process.env.E2E_MIMIC ?? "";
    if (/resize/.test(mimic)) ws.send(JSON.stringify({ t: "resize", id, cols: 79, rows: 11 }));
    if (/focus/.test(mimic)) ws.send(JSON.stringify({ t: "in", id, d: "\u001b[I" }));
    // Typed a key at a time, as a person does.
    let i = 0;
    const type = () => {
      if (i < command.length) ws.send(JSON.stringify({ t: "in", id, d: command[i++] }));
      else return ws.send(JSON.stringify({ t: "in", id, d: "\r" }));
      setTimeout(type, 15);
    };
    setTimeout(type, 1500);
  } else if (m.t === "out") {
    out += m.d;
    if (out.includes("BITPULL_OK")) {
      clearTimeout(timer);
      console.log("OK: the shell printed its prompt, received what was typed and answered.");
      console.log(JSON.stringify(out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").slice(-300)));
      ws.removeAllListeners("close");
      ws.close();
      agent.kill();
      process.exit(0);
    }
  }
});
