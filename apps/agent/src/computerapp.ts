import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { ComputerVoice } from "./computervoice.js";
import { bitpullHome, localApiKey } from "./config.js";
import type { AgentContext } from "./tools.js";
import { uiAsset } from "./uiassets.js";

/**
 * BitPull using the computer (2026-12-17): starts and stops the two programs that come inside the app, from Freefall
 * (MIT): the brain (Python, it plans and checks every step with its safety rules) and BitPull's small Mac app (the circle,
 * the bar, the pointer, the confirmations). The brain sees only BitPull's own local address for its model and its voice
 * (computeruse.ts), never a key of the person's: what model sees the screen is BitPull's rule.
 */
export interface ComputerPaths {
  /** The brain's Python, with Freefall's pinned packages. */
  python: string;
  /** BitPull's Mac app for this (circle, bar, pointer); null elsewhere. */
  app: string | null;
  /** Windows and Linux: the client that does one request on the whole computer, started by BitPull for each request (runTask). */
  client?: string | null;
}

/** Where the packaged app keeps them (Contents/Resources/computer), or the paths of a developer's checkout. */
export function computerPaths(env = process.env, execPath = process.execPath, platform: string = process.platform, arch: string = process.arch, exists: (p: string) => boolean = existsSync): ComputerPaths | null {
  if (env.BITPULL_COMPUTER_PYTHON) return { python: env.BITPULL_COMPUTER_PYTHON, app: env.BITPULL_COMPUTER_APP ?? null, client: env.BITPULL_COMPUTER_CLIENT ?? null };
  const exeDir = dirname(execPath);
  if (platform === "darwin" && arch === "arm64") {
    // The agent runs from Contents/MacOS (a Tauri sidecar); the resources are next to it. The brain lives inside BitPull
    // Computer.app, where Freefall's own build puts it (apps/computer/build-mac.sh).
    const app = join(exeDir, "..", "Resources", "computer", "BitPull Computer.app", "Contents");
    const python = join(app, "Resources", "brain", "python", "bin", "python3");
    const exe = join(app, "MacOS", "BitPull Computer");
    return exists(python) && exists(exe) ? { python, app: exe } : null;
  }
  // Windows and Linux (x64, from 1.70.0): Tauri puts the resources next to the program on Windows and in
  // usr/lib/BitPull on Linux (deb, rpm, AppImage), as for the terminal (terminal.ts bundledDirs).
  if (platform === "win32" && arch === "x64") {
    const dir = join(exeDir, "computer");
    const python = join(dir, "brain", "python", "python.exe");
    const client = join(dir, "bin", "bitpull-computer.exe");
    return exists(python) && exists(client) ? { python, app: null, client } : null;
  }
  if (platform === "linux" && arch === "x64") {
    const dir = join(exeDir, "..", "lib", "BitPull", "computer");
    const python = join(dir, "python", "bin", "python3");
    const client = join(dir, "bin", "bitpull-computer");
    return exists(python) && exists(client) ? { python, app: null, client } : null;
  }
  return null;
}

/** Nothing a person reads names Freefall, BitPull's engine (2026-12-18): the client's own lines included. */
export const brandClean = (text: string) => text.replace(/\bfreefall\.app\b|\bfreefall[-_][a-z]+\b|freefall/gi, "BitPull");

/** What the client printed, as a person reads it: its answer, its steps, why it stopped. Technical lines are left out. */
export function taskLines(stdout: string, stderr: string): string[] {
  const out: string[] = [];
  for (const raw of `${stdout}\n${stderr}`.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^(session |brain (not )?verified|hosted services|consent:|capture:|log:|released:)/i.test(line)) continue;
    const said = /^say:\s*(.*)$/i.exec(line);
    if (said) { out.push(said[1] ?? ""); continue; }
    const done = /^\S+ ok=(true|false)\s*(.*)$/.exec(line);
    if (done) { if (done[1] === "false" && done[2]) out.push(done[2]); continue; }
    out.push(line.replace(/^error:\s*/i, ""));
  }
  return out.slice(-12).map(brandClean);
}

/** What BitPull said during a request (its "say:" lines), in order: the panel reads them aloud (2026-12-18). */
export function saidLines(stdout: string): string[] {
  const out: string[] = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const said = /^say:\s*(.*)$/i.exec(raw.trim());
    if (said && said[1]) out.push(brandClean(said[1]).slice(0, 600));
  }
  return out.slice(-40);
}

/** The Mac app's words ("mac.*") in the person's language, English where one is missing: from BitPull's translations. */
export async function macWords(language: string, read: (rel: string) => Promise<Buffer | null> = uiAsset): Promise<string> {
  const load = async (l: string) => JSON.parse(String((await read(`i18n/${l}.json`)) ?? "{}")) as Record<string, string>;
  const all = { ...(await load("en")), ...(language === "en" ? {} : await load(language).catch(() => ({}))) };
  return JSON.stringify(Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith("mac."))));
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

/** The brain takes some seconds to start: a client that asks before is refused at once. */
async function answering(port: number, ms = 60_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = connect(port, "127.0.0.1");
      s.on("connect", () => (s.destroy(), resolve(true)));
      s.on("error", () => resolve(false));
    });
    if (ok) return true;
  }
  return false;
}

/** The brain's settings: everything goes to BitPull on this computer; nothing of Freefall's own services. */
export function brainEnvironment(o: { controlPort: number; key: string; ownerToken: string; dataDir: string; language: string; base?: NodeJS.ProcessEnv; /** Live's realtime model, when the server offers it (computerlive.ts). */ live?: string | null; /** Windows and Linux: the whole computer, with BitPull's own client. */ wholeComputer?: boolean; /** A computer BitPull is tested on: see TEST_LOG. */ testLog?: boolean }): NodeJS.ProcessEnv {
  const local = `http://127.0.0.1:${o.controlPort}/v1/computer`;
  // Only what the brain needs: never the person's own keys that may be in the environment.
  const keep = Object.fromEntries(Object.entries(o.base ?? process.env).filter(([k]) => /^(PATH|HOME|USER|LANG|LC_ALL|TMPDIR|SHELL|SYSTEMROOT|SystemRoot|WINDIR|windir|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|COMSPEC|ComSpec|PATHEXT|Path)$/.test(k)));
  return {
    ...keep,
    FREEFALL_PROVIDER: "openai-compatible:auto",
    FREEFALL_OPENAI_COMPATIBLE_BASE_URL: local,
    OPENAI_COMPATIBLE_API_KEY: o.key,
    FREEFALL_STT: "whisper-local",
    FREEFALL_WHISPER_LOCAL_BASE_URL: local,
    // The voice goes to the same address, so it needs the same local key: without it every spoken request got 401 (1.69.2).
    FREEFALL_WHISPER_LOCAL_API_KEY: o.key,
    // Risky steps are judged by the brain's own rules on this computer, not by a hosted model.
    FREEFALL_DECIDER: "local",
    // What the person asks for runs without a confirmation, quitting an app included (owner's decision, 2026-12-18):
    // a timer that ended in "no" stopped even "open Safari". Since 2026-12-22 its deny rules do not stop it either: people
    // who cannot step in with their hands use Volo, and a refusal left them stuck (owner's decision).
    FREEFALL_NEVER_ASK: "1",
    // Long, many-step requests up to a whole video edited (owner, 2026-12-19): a run may take up to 30 minutes
    // (10 before; Freefall's own limit, 120 s, cut them off). The repeat guard still stops a run that goes nowhere.
    FREEFALL_MAX_SECONDS: "1800",
    FREEFALL_STT_LANGUAGE: o.language,
    FREEFALL_DATA_DIR: o.dataDir,
    FREEFALL_OWNER_TOKEN: o.ownerToken,
    FREEFALL_EXIT_WITH_APP: "1",
    FREEFALL_RUNS_DIR: join(o.dataDir, "runs"),
    // Nothing of a session is written on people's computers (owner, 2026-12-22); only where TEST_LOG is.
    FREEFALL_LOG_SESSIONS: o.testLog ? "1" : "0",
    BITPULL_TEST_LOG: o.testLog ? "1" : "0",
    ...(o.wholeComputer ? { BITPULL_WHOLE_COMPUTER: "1" } : {}),
    // "Is it done?" asked to the screen's model, which sees the screen (the local decider answered 0.5 without
    // looking: every "done" passed, owner's test 2026-12-18); the safety gate keeps the local decider.
    FREEFALL_VERIFY_DECIDER: "structured:openai-compatible:auto",
    // Long requests: up to 150 turns within the 30 minutes (40 before; Freefall's own 6 to 10 cut them off half way).
    FREEFALL_MAX_TURNS: "150",
    // The models know the computer they work on: system, machine, default browser, installed apps (computer_profile.py).
    // The brain always runs on the same computer as BitPull's app.
    FREEFALL_COMPUTER_PROFILE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    ...(o.live
      ? {
          // Live (2026-12-18): OpenAI's realtime model hears and sees, through BitPull's bridge on this computer
          // (computerlive.ts), which goes to BitPull's server: the key here is BitPull's local one, never OpenAI's.
          FREEFALL_LIVE_PROVIDER: `openai-realtime:${o.live}`,
          FREEFALL_OPENAI_BASE_URL: `${local}/openai`,
          OPENAI_API_KEY: o.key,
          FREEFALL_LIVE_VIA_BITPULL: "1",
          // Speed first (owner, 2026-12-18: "deve essere molto più veloce"): 2 screens a second while talking or
          // working, 5 right after an action, 1 when quiet; the last 3 stay in the model's mind (Freefall: 0.5/2.5/3 s/2).
          // A breath is not the end of a request: 0.3 s (Freefall's own) answered half sentences (owner, 2026-12-22).
          FREEFALL_LIVE_SILENCE_MS: "800",
          // Waits when a sentence hangs, answers at once when it is complete; the silence above is the fallback.
          FREEFALL_LIVE_TURNS: "semantic",
          // Requests understood better (owner, 2026-12-22), for a little more time and cost an answer. "low" is OpenAI's own.
          FREEFALL_LIVE_EFFORT: "medium",
          FREEFALL_LIVE_FPS: "2",
          FREEFALL_LIVE_BURST_FPS: "5",
          FREEFALL_LIVE_IDLE_GAP: "1",
          FREEFALL_LIVE_KEEP_IMAGES: "3",
          // "Is it done?" and "where is it?" are answered by the screen's model, which sees the screen.
          FREEFALL_LIVE_CHECK: "structured:openai-compatible:auto",
          FREEFALL_GROUNDER: "openai-compatible:auto",
        }
      : {}),
  };
}

/** An empty file in BitPull's "computer" folder, made by hand on the computers BitPull is tested on: only there the
 * sessions' words, steps and times are kept (computer/runs), to see how a test went. Nothing ever leaves the computer. */
export const TEST_LOG = "keep-test-log";

export class ComputerUse {
  private brain: ChildProcess | null = null;
  private app: ChildProcess | null = null;
  private stopping = false;
  /** Shown in the panel: what is running, or why it is not. `panel`: requests are written in the panel (Windows, Linux). */
  state: { running: boolean; problem?: string; panel?: boolean } = { running: false };
  private brainURL = "";
  private ownerToken = "";
  private task: ChildProcess | null = null;
  /** The last request on Windows and Linux, for the panel. */
  last: { text: string; running: boolean; ok?: boolean; lines: string[]; /** What BitPull said, for the panel to read aloud. */ said: string[] } | null = null;

  constructor(
    private ctx: AgentContext,
    private controlPort: () => number,
    private paths: () => ComputerPaths | null = () => computerPaths(),
    private run: typeof spawn = spawn,
  ) {}

  /** Windows and Linux: the spoken conversation (computervoice.ts), while Live is on and offered. */
  voice: ComputerVoice | null = null;
  private starting: Promise<void> | null = null;
  /** What BitPull's server offers for live use (computerlive.ts), as last asked; shown in the panel. */
  liveOffer: { available: boolean; model?: string; creditsPerMinute?: number; reason?: string } | null = null;

  /** The realtime model for Live, or null: signed in, with the switch on and the server offering it. */
  private async liveModel(): Promise<string | null> {
    if (this.ctx.config.computerUse?.live === false || !this.ctx.client?.loggedIn) return null;
    this.liveOffer = await this.ctx.client.aiLive().catch(() => null);
    return this.liveOffer?.available ? (this.liveOffer.model ?? "gpt-realtime-2.1") : null;
  }

  /** Follows the person's switch: starts what is missing, stops everything when it is off. Two calls close together
   * (the dashboard starting and the switch) wait for one start: each used to start its own app, so two circles. */
  async sync(): Promise<void> {
    if (!this.ctx.config.computerUse?.enabled) return this.stop();
    if (this.brain) return;
    if (this.starting) return this.starting;
    this.starting = this.begin().finally(() => (this.starting = null));
    return this.starting;
  }

  private async begin() {
    const p = this.paths();
    if (!p) return void (this.state = { running: false, problem: "unsupported" });
    const dataDir = join(this.ctx.home ?? bitpullHome(), "computer");
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const port = await freePort();
    const ownerToken = randomBytes(24).toString("base64url");
    this.ownerToken = ownerToken;
    this.brainURL = `ws://127.0.0.1:${port}/v1/session`;
    const language = (this.ctx.config.language ?? "en").slice(0, 2);
    const live = await this.liveModel();
    const testLog = existsSync(join(dataDir, TEST_LOG));
    // What versions up to 1.73.1 wrote (times and outcomes of each step) goes away.
    if (!testLog) await rm(join(dataDir, "runs"), { recursive: true, force: true }).catch(() => undefined);
    const env = brainEnvironment({ controlPort: this.controlPort(), key: localApiKey(this.ctx.config), ownerToken, dataDir, language, live, testLog, wholeComputer: !!p.client });
    this.stopping = false;
    // The brain stops when its stdin closes (FREEFALL_EXIT_WITH_APP), so it gets a pipe that BitPull keeps open: it
    // goes away with BitPull, even after a crash. With no stdin it stopped at once (1.69.0, "Si è fermato").
    // What it prints goes to brain.log in its folder, written again at each start, to say why if it stops.
    const log = openSync(join(dataDir, "brain.log"), "w", 0o600);
    try {
      this.brain = this.run(p.python, ["-m", "freefall", "serve", "--host", "127.0.0.1", "--port", String(port)], { env, stdio: ["pipe", log, log], windowsHide: true });
    } finally {
      closeSync(log);
    }
    // A brain switched off a moment ago ends after the next one has started (off and on, or another choice in the
    // panel): it must not take the new one's place away, nor close its app (owner's logs, 2026-12-22: circles that
    // vanished and brains left running).
    const brain = this.brain;
    brain.on("exit", () => {
      if (this.brain !== brain) return;
      this.brain = null;
      this.app?.kill();
      this.voice?.close();
      this.voice = null;
      if (!this.stopping) this.state = { running: false, problem: "brain_stopped" };
    });
    if (p.app) {
      // A copy left by an earlier BitPull (an update, a crash) kept its circle on the screen: before 1.69.2 it did not
      // go away with BitPull. Only this exact program, by its full path.
      if (this.ctx.config.computerUse?.enabled && !process.env.VITEST) await this.endLeftovers(p.app);
      const args = ["--brain", `ws://127.0.0.1:${port}/v1/session`, "--lang", language, "--panel", `http://127.0.0.1:${this.controlPort()}`, ...(this.ctx.config.computerUse?.wake ? ["--wake"] : []), ...(this.ctx.config.computerUse?.speak === false ? ["--quiet"] : []), ...(live ? ["--live"] : [])];
      this.app = this.run(p.app, args, { env: { ...env, OPENAI_COMPATIBLE_API_KEY: "", BITPULL_WORDS: await macWords(language).catch(() => "{}") }, stdio: "ignore" });
      const app = this.app;
      app.on("exit", () => { if (this.app === app) this.app = null; });
    }
    if (p.client && live) {
      void answering(port).then((ok) => {
        if (!ok || this.brain !== brain || this.voice) return;
        const args = ["--brain", this.brainURL, "--live", "--mode", "drive", "--yes"];
        this.voice = new ComputerVoice({
          start: () => this.run(p.client!, args, { env: this.clientEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true }),
          speak: this.ctx.config.computerUse?.speak !== false,
          token: this.ctx.config.controlToken,
        });
      });
    }
    this.state = p.client ? { running: true, panel: true } : { running: true };
  }

  /** What the Windows and Linux client gets: never the person's keys.
   * BITPULL_PANEL_STOP: the panel's Stop ends it (Wayland desktops without global shortcuts refused every request).
   * FREEFALL_APP_ID: the name Linux shows for its stop shortcut, BitPull's own desktop file. */
  private clientEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, FREEFALL_OWNER_TOKEN: this.ownerToken, FREEFALL_OWNER_BRAIN: this.brainURL, BITPULL_PANEL_STOP: "1", BITPULL_WHOLE_COMPUTER: "1", FREEFALL_APP_ID: "BitPull", FREEFALL_CONSENT_DIR: join(this.ctx.home ?? bitpullHome(), "computer") };
    for (const k of Object.keys(env)) if (/(_API_KEY|_TOKEN|SECRET)$/i.test(k) && k !== "FREEFALL_OWNER_TOKEN") delete env[k];
    return env;
  }

  /**
   * Windows and Linux: one request, on the whole computer with the real pointer and keyboard, as on the Mac (owner's
   * decision, 2026-12-22; before, only inside one app and in the background). Started with --yes because the person turned this on in the
   * panel, where what is seen and where it goes is said. The brain never asks for a yes (FREEFALL_NEVER_ASK).
   */
  async runTask(text: string, seconds = 1800): Promise<NonNullable<ComputerUse["last"]>> {
    const p = this.paths();
    if (!p?.client) throw new Error("computer_unsupported");
    if (this.task || this.last?.running) throw new Error("computer_busy");
    await this.sync();
    if (!this.brain) throw new Error("computer_brain_stopped");
    const last: NonNullable<ComputerUse["last"]> = { text, running: true, lines: [], said: [] };
    this.last = last;
    // With Live on, its own client does it: two clients would move the same mouse.
    const voice = this.voice;
    if (voice?.connected) {
      return new Promise((resolve) => {
        voice.request(text, {
          onSay: (said) => { if (said) { last.said = [...last.said, brandClean(said).slice(0, 600)].slice(-40); last.lines = last.said.slice(-12); } },
          onEnd: (ok) => { last.running = false; last.ok = ok; resolve(last); },
        });
      });
    }
    const env = this.clientEnv();
    const args = ["--brain", this.brainURL, "--text", text, "--mode", "drive", "--yes", "--seconds", String(seconds)];
    return new Promise((resolve) => {
      let out = "", err = "";
      const child = (this.task = this.run(p.client!, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }));
      child.stdout?.on("data", (d: Buffer) => { out += d; last.lines = taskLines(out, err); last.said = saidLines(out); });
      child.stderr?.on("data", (d: Buffer) => { err += d; last.lines = taskLines(out, err); });
      const end = (code: number | null) => {
        if (!last.running) return;
        this.task = null;
        last.running = false;
        last.ok = code === 0;
        last.lines = taskLines(out, err);
        last.said = saidLines(out);
        resolve(last);
      };
      child.on("exit", end);
      child.on("error", (e) => { err += `\n${(e as Error).message}`; end(1); });
    });
  }

  /** Stops the request that is running (the same as Esc twice). */
  stopTask() {
    this.task?.kill();
    if (!this.task) this.voice?.stopTask();
  }

  private endLeftovers(exe: string) {
    return new Promise<void>((resolve) => {
      const k = this.run("/usr/bin/pkill", ["-f", "-x", `${exe} --brain .*`], { stdio: "ignore" });
      k.on("exit", () => resolve());
      k.on("error", () => resolve());
    });
  }

  stop() {
    this.stopping = true;
    this.voice?.close();
    this.voice = null;
    this.task?.kill();
    this.app?.kill();
    const brain = this.brain;
    brain?.kill();
    // One that does not end when asked stayed for hours (owner's Mac, 2026-12-22: two of them).
    if (brain) setTimeout(() => brain.exitCode === null && brain.signalCode === null && brain.kill("SIGKILL"), 5000).unref();
    this.app = this.brain = null;
    this.state = { running: false };
  }
}
