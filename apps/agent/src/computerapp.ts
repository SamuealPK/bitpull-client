import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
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
  /** BitPull's Mac app for this, or null where it does not exist yet (Windows, Linux, Intel Macs). */
  app: string | null;
}

/** Where the packaged app keeps them (Contents/Resources/computer), or the paths of a developer's checkout. */
export function computerPaths(env = process.env, execPath = process.execPath): ComputerPaths | null {
  if (env.BITPULL_COMPUTER_PYTHON) return { python: env.BITPULL_COMPUTER_PYTHON, app: env.BITPULL_COMPUTER_APP ?? null };
  if (process.platform !== "darwin" || process.arch !== "arm64") return null;
  // The agent runs from Contents/MacOS (a Tauri sidecar); the resources are next to it. The brain lives inside BitPull
  // Computer.app, where Freefall's own build puts it (apps/computer/build-mac.sh).
  const app = join(dirname(execPath), "..", "Resources", "computer", "BitPull Computer.app", "Contents");
  const python = join(app, "Resources", "brain", "python", "bin", "python3");
  const exe = join(app, "MacOS", "BitPull Computer");
  return existsSync(python) && existsSync(exe) ? { python, app: exe } : null;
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

/** The brain's settings: everything goes to BitPull on this computer; nothing of Freefall's own services. */
export function brainEnvironment(o: { controlPort: number; key: string; ownerToken: string; dataDir: string; language: string; base?: NodeJS.ProcessEnv }): NodeJS.ProcessEnv {
  const local = `http://127.0.0.1:${o.controlPort}/v1/computer`;
  // Only what the brain needs: never the person's own keys that may be in the environment.
  const keep = Object.fromEntries(Object.entries(o.base ?? process.env).filter(([k]) => /^(PATH|HOME|USER|LANG|LC_ALL|TMPDIR|SHELL)$/.test(k)));
  return {
    ...keep,
    FREEFALL_PROVIDER: "openai-compatible:auto",
    FREEFALL_OPENAI_COMPATIBLE_BASE_URL: local,
    OPENAI_COMPATIBLE_API_KEY: o.key,
    FREEFALL_STT: "whisper-local",
    FREEFALL_WHISPER_LOCAL_BASE_URL: local,
    // Risky steps are judged by the brain's own rules on this computer, not by a hosted model.
    FREEFALL_DECIDER: "local",
    FREEFALL_STT_LANGUAGE: o.language,
    FREEFALL_DATA_DIR: o.dataDir,
    FREEFALL_OWNER_TOKEN: o.ownerToken,
    FREEFALL_EXIT_WITH_APP: "1",
    FREEFALL_RUNS_DIR: join(o.dataDir, "runs"),
    PYTHONDONTWRITEBYTECODE: "1",
  };
}

export class ComputerUse {
  private brain: ChildProcess | null = null;
  private app: ChildProcess | null = null;
  private stopping = false;
  /** Shown in the panel: what is running, or why it is not. */
  state: { running: boolean; problem?: string } = { running: false };

  constructor(
    private ctx: AgentContext,
    private controlPort: () => number,
    private paths: () => ComputerPaths | null = () => computerPaths(),
    private run: typeof spawn = spawn,
  ) {}

  private starting: Promise<void> | null = null;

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
    const language = (this.ctx.config.language ?? "en").slice(0, 2);
    const env = brainEnvironment({ controlPort: this.controlPort(), key: localApiKey(this.ctx.config), ownerToken, dataDir, language });
    this.stopping = false;
    // The brain stops when its stdin closes (FREEFALL_EXIT_WITH_APP), so it gets a pipe that BitPull keeps open: it
    // goes away with BitPull, even after a crash. With no stdin it stopped at once (1.69.0, "Si è fermato").
    // What it prints goes to brain.log in its folder, written again at each start, to say why if it stops.
    const log = openSync(join(dataDir, "brain.log"), "w", 0o600);
    try {
      this.brain = this.run(p.python, ["-m", "freefall", "serve", "--host", "127.0.0.1", "--port", String(port)], { env, stdio: ["pipe", log, log] });
    } finally {
      closeSync(log);
    }
    this.brain.on("exit", () => {
      this.brain = null;
      this.app?.kill();
      if (!this.stopping) this.state = { running: false, problem: "brain_stopped" };
    });
    if (p.app) {
      // A copy left by an earlier BitPull (an update, a crash) kept its circle on the screen: before 1.69.2 it did not
      // go away with BitPull. Only this exact program, by its full path.
      if (this.ctx.config.computerUse?.enabled && !process.env.VITEST) await this.endLeftovers(p.app);
      const args = ["--brain", `ws://127.0.0.1:${port}/v1/session`, "--lang", language, "--panel", `http://127.0.0.1:${this.controlPort()}`, ...(this.ctx.config.computerUse?.wake ? ["--wake"] : [])];
      this.app = this.run(p.app, args, { env: { ...env, OPENAI_COMPATIBLE_API_KEY: "", BITPULL_WORDS: await macWords(language).catch(() => "{}") }, stdio: "ignore" });
      this.app.on("exit", () => (this.app = null));
    }
    this.state = { running: true };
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
    this.app?.kill();
    this.brain?.kill();
    this.app = this.brain = null;
    this.state = { running: false };
  }
}
