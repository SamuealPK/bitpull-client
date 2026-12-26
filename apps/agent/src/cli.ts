#!/usr/bin/env -S npx tsx
import { countUse, startUsageReports } from "./usage.js";
import { spawn } from "node:child_process";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { arch, platform } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { GPU_CLASSES, isGpuClass, MANIFEST_FILE } from "@bitpull/core";
import { ApiError, CoordinatorClient } from "./client.js";
import { authorisedFolder, bitpullHome, loadConfig, localApiKey, saveConfig, type Config } from "./config.js";
import { downloadWebProject } from "./webprojects.js";
import { WebSyncManager } from "./websync.js";
import { startControlServer } from "./control.js";
import { autoSetupCompletion } from "./complete.js";
import { runMcpStdio } from "./mcp.js";
import { startNode } from "./node.js";
import { catalogModel, requirementsFor, type Os } from "@bitpull/core";
import { logoutComputer, restartRunningAgent, startDeviceLogin, waitDeviceLogin } from "./devicelogin.js";
import { doctor } from "./doctor.js";
import { connectAider, connectTool, IntegrationError, openaiEnv, toolStatus } from "./integrations.js";
import { runChat, termModels, pickModel, modelLine } from "./termchat.js";
import { runCode } from "./termcode.js";
import { installLemonade, lemonade } from "./lemonade.js";
import { extendPath, pullModel, listTasks } from "./setup.js";
import { askOpenModel, computersText, rentedQuote, DRAFT_INSTRUCTIONS, myNetwork, prepareDraft, publishRepo, runJob, setInNetwork, type AgentContext } from "./tools.js";
import { startupPrinter } from "./startbars.js";
import { gbText } from "./jobfiles.js";
import { SCHEDULE_HELP, scheduleCommand } from "./schedulecli.js";
import { selfUpdate } from "./selfupdate.js";
import { resolve as resolvePath } from "node:path";

const HELP = `BitPull agent

Account
  bitpull login --device          log in by approving a code on the website (no password typed here)
  bitpull register <email>        create an account
  bitpull login --device --via github|google|apple|microsoft   the same, going straight to that login
  bitpull login <email>           log in with email and password
  bitpull logout                  log this computer out (to log in again with another account)
  bitpull balance                 credits, plan and recent movements
  bitpull company-computer <code> this computer belongs to a company (BitPull Business): it answers its people's questions

Shared knowledge
  bitpull allow <folder>          authorise BitPull to read a folder
  bitpull folders                 authorised folders and published repos
  bitpull draft <folder>          write a bitpull.json draft to complete
  bitpull publish <folder>        publish a folder with its bitpull.json
  bitpull unpublish <repo-id>     withdraw a published repo

Set up this computer (works with or without the app open; add --json for machine-readable output)
  bitpull doctor                  what is installed, required vs optional, and the next commands to run
  bitpull status                  login, lending state and what this computer offers now
  bitpull install <component>     lemonade (images/speech/music engine, installed inside BitPull);
                                  docker, ollama, apple-container, gvisor: prints the official commands, --run runs them
  bitpull pull <model>            download an open model to lend (see "bitpull doctor" for the catalogue)
  bitpull set <rule>=<value>…     lending rules: enabled, maxCpus, maxMemoryMb, gpu, containers, serveModels,
                                  idleMinutes, onlyOnAc, hours (e.g. hours=22-8 or hours=any), keepAwake, cacheMax,
                                  waitMinutes (how long to wait for AI answers, default 10)
  bitpull limits <p>.<k>=<n>…     AI work for others, p = day|week|month, k = requests|tokens, n or "none"
  bitpull connect <tool>|--list   connect an AI tool (claude-code, codex, cursor, windsurf, gemini, vscode, claude-desktop)
  bitpull version                 version of this BitPull

This computer on the network
  bitpull start                   share repos, keep cache copies, lend resources, dashboard
  bitpull ui                      open the dashboard (needs "bitpull start" running)
  bitpull lend on|off             turn lending on or off (details in the dashboard)

AI in the terminal (the BitPull app or "bitpull start" not needed, except for env and aider)
  bitpull chat [model]            talk to a model: your own computers first, then the network's;
                                  "bitpull chat kimi", -p "question" for one answer, --mine for your computers only,
                                  or pipe text in: cat log.txt | bitpull chat -p "what went wrong?"
  bitpull remote ssh user@host:/path   a server's folder for Projects (sshfs); "remote devcontainer on|off" for dev containers
  bitpull ai-mark <file>          Whether a picture or video carries BitPull's AI mark (metadata, invisible watermark)
  bitpull blender [--sandbox] …   Blender for a video's folder (in the sandbox when it uses resources made by others)
  bitpull acp                     the agent of Projects inside JetBrains IDEs, Zed and other editors
                                  (Agent Client Protocol; BITPULL_ACP_MODEL, BITPULL_ACP_MODE)
  bitpull code [request]          the agent of Projects on the folder you are in (--model <name>,
                                  --mode ask|edits|auto|plan); it asks you before changing files or running commands
  bitpull code -p "request"       the same without a terminal (scripts, CI): files change with --mode edits/auto,
                                  only safe commands run and only in auto, the rest is refused; --yes for a model
                                  outside this computer and for tools, --json for JSON lines, --allow-folder;
                                  exit code 0 when it finished
  bitpull review                  a code review of this branch's changes by the model you choose (--model <name>);
                                  --pr <n> reviews a GitHub pull request (needs "gh"), --post comments on it with
                                  your GitHub account (comments on the lines), --security looks for security
                                  problems, --base <branch>; --init-ci writes a GitHub Actions workflow that
                                  reviews every pull request (needs a robot token, BITPULL_TOKEN); --fix proposes
                                  a fix for each finding, applied and committed after a yes (--no-commit);
                                  --describe writes the pull request's title and description, --create opens it
  bitpull cloud "request"         a cloud agent: the agent on a machine BitPull rents, with this computer off (bought
                                  credits per hour); --copy sends what is here (uncommitted changes too) instead of
                                  the pushed GitHub branch, --pr opens a pull request, --autopilot follows it until
                                  merged, --model <name>, --snapshot <id>, --save-snapshot <name>, --setup "<cmd>"
  bitpull cloud list | logs <id> | send <id> "text" | stop <id> | pull <id>   follow it, write to it, stop it,
                                  bring its result here as branch bitpull/cloud-<id>
  bitpull autopilot [pr]          keeps a GitHub pull request under control until it is merged: failed checks,
                                  conflicts and new comments are fixed by the agent in a copy of the branch, pushed
                                  and answered on the pull request (needs "gh"); --model <name>, --mode edits|auto,
                                  --every <seconds> (120), --rounds <n> (10), --hours <n> (24), --yes, --json
  bitpull agent list|new|run      agents written as files of the project (.bitpull/agents/<name>.md): list them,
                                  write a first one, or run one here (--model <name>); webhooks that start them
                                  on this computer are added in Projects
  bitpull models                  the models you can use now
  bitpull env                     variables for programs that speak the OpenAI API: eval "$(bitpull env)"
  bitpull connect aider [model]   set up aider (a coding assistant for the terminal) with BitPull's models

Made in the browser (Crea con BitPull, app.bitpull.cloud)
  bitpull web-projects            your projects made in the browser or on the phone; --workspace <name|id> for a
                                  shared workspace's (the list of workspaces is shown at the end)
  bitpull web-projects open <id>  bring one here as a folder in ~/BitPull Sites; it stays in sync with the browser (--in code or --in cursor opens it there)
                                  both ways while BitPull runs (the app or "bitpull start")
  bitpull web-projects sync [<folder>] [on|off]   sync now, or turn "Sync with the browser" on or off for a folder

Shared compute
  bitpull run <image> -- <cmd…>   run a command in a sandbox on another computer
  bitpull trust-repo <id>        accept a repo's new signing key (its author moved to another computer)
  bitpull render <scene.blend>    render a Blender scene: on your own computers for free (Macs too), or on others' for credits [--frames 1-250] [--mine] [--place mine|group|community|cloud] [--gpu high] [--max-credits N] [--yes]
  bitpull video resources|render|status|wait|stop|check|make [--shots s1,s2] [--place mine|group|community|cloud]   in a BitPull video folder: render the shots on your computers (free) or where you say, see how it goes in a few lines, wait for it, stop it, put it together (--allow-incomplete)
  bitpull job status <id> [--save <folder>]   where a job runs, why it waits, its last output, what went wrong
  bitpull job cancel <id>…        stop jobs (waiting ones never start, running ones stop within 30 s)
                                  (--mine: only on the computers of your network)
  bitpull network                 your computers; add/remove <computer> changes your network
  bitpull ask "<prompt>"          ask an open model on the network
        [--model <id>] [--rented]   --rented: a GPU BitPull rents may answer (bought credits, time + tokens)

Your own Kaggle account (free graphics cards for your personal, non-commercial work; the app must be open)
  bitpull kaggle                  the free hours left this week and your work there
  bitpull kaggle connect          paste your Kaggle token (kaggle.com/settings/api)
  bitpull kaggle run <script.py> [files…] [--packages "a b"] [--tpu|--cpu] [--hours n]
  bitpull kaggle ask <questions.txt> [--model owner/name]   ·   transcribe <files…>   ·   images <descriptions.txt>
  bitpull kaggle stop <id>        stop one and remove it from Kaggle

Scheduled tasks (reminders, and prompts a model answers at a time; they run while the app is open)
  bitpull schedule                list them; add, edit, on, off, run, rm: see "bitpull schedule help"

Tools
  bitpull mcp                     MCP server for Claude Code, Cursor and others

Password: read from BITPULL_PASSWORD, otherwise asked.`;

function askPassword(): Promise<string> {
  if (process.env.BITPULL_PASSWORD) return Promise.resolve(process.env.BITPULL_PASSWORD);
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const rlAny = rl as unknown as { _writeToOutput: (s: string) => void };
  return new Promise((resolve) => {
    rl.question("Password: ", (pw) => {
      rl.close();
      process.stderr.write("\n");
      resolve(pw);
    });
    rlAny._writeToOutput = () => {}; // hide typed characters
  });
}

function context(cfg: Config): AgentContext {
  return { config: cfg, client: new CoordinatorClient(cfg.coordinatorUrl, cfg.token), save: () => saveConfig(cfg) };
}

/** In a log file every line says when it was written (2026-12-25): an error could not be matched with what was happening. */
function timedLog() {
  for (const k of ["log", "info", "warn", "error"] as const) {
    const write = console[k].bind(console);
    console[k] = (...a: unknown[]) => write(new Date().toISOString(), ...a);
  }
}

function requireLogin(cfg: Config): void {
  if (!cfg.token) throw new Error('Not logged in on this computer. Run "bitpull login --device" and approve the code on the website (or open the BitPull app and log in there).');
}

function openBrowser(url: string) {
  const cmd = platform() === "darwin" ? "open" : platform() === "win32" ? "cmd" : "xdg-open";
  const args = platform() === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
}

declare const __BITPULL_VERSION__: string | undefined;
const agentVersion = () => (typeof __BITPULL_VERSION__ === "string" ? __BITPULL_VERSION__ : "dev");

const dashboardUrl = (cfg: Config) => `http://127.0.0.1:${cfg.controlPort}/#token=${cfg.controlToken}`;

// ---- talking to the BitPull app when it is open, so changes apply immediately -----------------
class AppNotRunning extends Error {
  override name = "AppNotRunning";
}

async function appApi(cfg: Config, path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${cfg.controlPort}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-bitpull-token": cfg.controlToken },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new AppNotRunning();
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `error ${res.status}`);
  return data;
}

/** The same, for a chat answer, which can take minutes. */
async function appApiLong(cfg: Config, path: string, body?: unknown): Promise<any> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${cfg.controlPort}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-bitpull-token": cfg.controlToken },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15 * 60_000),
    });
  } catch (err) {
    if ((err as Error).name === "TimeoutError") throw err;
    throw new AppNotRunning();
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) throw new Error(data.message ?? data.error ?? `error ${res.status}`);
  return data;
}

/** --place mine|group|community|cloud: where a render runs. */
function placeFlag(rest: string[]): "mine" | "group" | "auto" | "rented" | undefined {
  const i = rest.indexOf("--place");
  if (i < 0) return undefined;
  const place = ({ mine: "mine", group: "group", community: "auto", cloud: "rented" } as const)[rest[i + 1] ?? ""  as never];
  if (!place) throw new Error("--place is one of: mine, group, community, cloud");
  return place;
}

const flag = (args: string[], name: string) => args.includes(name);
const print = (value: unknown, json: boolean, human: () => void) => (json ? console.log(JSON.stringify(value, null, 2)) : human());

/** Lending rules from "key=value" words, checked like the dashboard does. */
function parseRules(words: string[]) {
  const lending: Record<string, unknown> = {};
  let cacheMax: number | undefined;
  let waitMinutes: number | undefined;
  for (const w of words) {
    const [k, v] = w.split("=", 2);
    if (!k || v === undefined) throw new Error(`Expected key=value, got "${w}"`);
    const bool = () => {
      if (!/^(true|false|on|off|yes|no|1|0)$/i.test(v)) throw new Error(`${k} must be on or off`);
      return /^(true|on|yes|1)$/i.test(v);
    };
    const num = () => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new Error(`${k} must be a number`);
      return n;
    };
    switch (k) {
      case "enabled": case "containers": case "serveModels": case "onlyOnAc": case "paused": case "keepAwake":
        lending[k] = bool(); break;
      case "maxCpus": case "maxMemoryMb": case "idleMinutes":
        lending[k] = num(); break;
      case "gpu":
        if (!isGpuClass(v)) throw new Error(`gpu must be one of: ${GPU_CLASSES.join(", ")}`);
        lending.gpu = v; break;
      case "hours": {
        if (/^(any|none|always)$/i.test(v)) { lending.hours = null; break; }
        const m = /^(\d{1,2})-(\d{1,2})$/.exec(v);
        if (!m) throw new Error("hours must look like 22-8, or any");
        lending.hours = [Number(m[1]), Number(m[2])]; break;
      }
      case "cacheMax":
        cacheMax = num(); break;
      case "waitMinutes":
        waitMinutes = Math.min(120, Math.max(1, Math.round(num()))); break;
      default:
        throw new Error(`Unknown rule "${k}". Rules: enabled, maxCpus, maxMemoryMb, gpu, containers, serveModels, idleMinutes, onlyOnAc, hours, keepAwake, cacheMax, waitMinutes`);
    }
  }
  return { lending, cacheMax, waitMinutes };
}

/** Waits for a download started in this process, printing its progress. */
async function waitTask(id: string) {
  let last = "";
  for (;;) {
    const task = listTasks().find((x) => x.id === id);
    if (!task) throw new Error("task lost");
    const line = `${task.label}: ${task.progress ?? 0}% ${task.detail ?? ""}`;
    if (line !== last) console.error(line);
    last = line;
    if (task.state === "done") return;
    if (task.state === "failed") throw new Error(task.detail ?? "failed");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Login without a password on this computer: the person approves a code on the website. */
async function deviceLogin(cfg: Config, via?: string) {
  const start = await startDeviceLogin(cfg, (["github", "google", "apple", "microsoft"] as const).find((x) => x === via));
  console.log(`To log in, open this link and approve the code ${start.userCode}:\n  ${start.verificationUrl}`);
  console.log("(If an AI assistant is running this: show the link to the person; only they can approve it.)");
  if (!process.env.BITPULL_NO_BROWSER) openBrowser(start.verificationUrl);
  cfg.token = await waitDeviceLogin(cfg, start);
  await saveConfig(cfg);
  await restartRunningAgent();
  console.log("Logged in. If the BitPull app is open it picks up the login within 30 seconds.");
}

/** "1.2.3" > "1.2.0"? Anything that is not three numbers is older. */
const newerVersion = (a: string, b: string) => {
  const p = (v: string) => (/^\d+\.\d+\.\d+/.test(v) ? v.split(".").slice(0, 3).map((x) => Number.parseInt(x, 10)) : [-1, -1, -1]);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
};

/**
 * One BitPull per computer (2026-12-09, owner): the copy installed with npm hands every command to the app's own
 * when the app is newer (second video test: "bitpull" ran npm's 0.1.61 without `video` while the app had 0.1.62).
 * Returns true when the command ran there.
 */
async function handToApp(argv: string[]): Promise<boolean> {
  if (process.env.BITPULL_DELEGATED || !/node_modules|npm-dist/.test(process.argv[1] ?? "")) return false;
  try {
    const app = (JSON.parse(await readFile(join(bitpullHome(), "agent.json"), "utf8")) as { version?: string }).version ?? "";
    const shim = join(bitpullHome(), "bin", platform() === "win32" ? "bitpull.cmd" : "bitpull");
    const { existsSync } = await import("node:fs");
    if (!newerVersion(app, agentVersion()) || !existsSync(shim)) return false;
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync(shim, argv, { stdio: "inherit", env: { ...process.env, BITPULL_DELEGATED: "1" }, shell: platform() === "win32" });
    if (r.error) return false;
    process.exitCode = r.status ?? 1;
    return true;
  } catch {
    return false;
  }
}

async function main(argv: string[]): Promise<void> {
  if (await handToApp(argv)) return;
  extendPath();
  const [first, arg, ...rest] = argv;
  // The usual spellings of other programs: --version, -v, --help, -h.
  const alias: Record<string, string> = { "--version": "version", "-v": "version", "-V": "version", "--help": "help", "-h": "help", model: "models", "--models": "models" };
  let cmd = (first && alias[first]) || first;
  const cfg = await loadConfig();
  // "bitpull" alone in a terminal, logged in: the conversation starts, as "claude" does. Scripts and AI
  // assistants (no terminal) still get the list of commands.
  if (cmd === undefined && process.stdin.isTTY && process.stdout.isTTY && cfg.token) cmd = "chat";
  const ctx = context(cfg);
  // The npm command keeps itself up to date: only in the commands that stay open, so a quick one
  // ("bitpull version", "bitpull status") never waits for npm.
  if (["chat", "code", "start", "serve", "mcp"].includes(String(cmd))) void selfUpdate(agentVersion()).catch(() => {});
  // Opened from the Dock, a menu or by an AI app, the PATH lacks what the person's shell adds (Homebrew,
  // nvm, Volta…): it is asked once, in the background, before any command of the person runs.
  if (["code", "start", "serve", "mcp"].includes(String(cmd))) void import("./toolpath.js").then((m) => m.ensureUserPath()).catch(() => {});

  if (typeof cmd === "string" && /^[a-z-]{1,30}$/.test(cmd)) countUse(ctx, `cli:${cmd}`);
  if (["chat", "code"].includes(String(cmd))) startUsageReports(ctx);
  switch (cmd) {
    case "version": {
      console.log(agentVersion());
      return;
    }
    case "terminal-check": {
      // Opens a real shell, types into it and waits for the answer: the terminal works, or where it stops.
      const { terminalSelfTest } = await import("./terminal.js");
      const r = await terminalSelfTest();
      console.log(JSON.stringify(r, null, 2));
      if (!r.ok) process.exitCode = 1;
      return;
    }
    case "doctor": {
      const json = flag(argv, "--json");
      // The open app knows what is running (engine, models); otherwise check from here.
      const d = (await appApi(cfg, "/api/doctor").catch(() => null)) ?? (await doctor(cfg));
      print(d, json, () => {
        console.log(`BitPull ${agentVersion()} · ${d.computer.os} ${d.computer.arch} · ${d.computer.ramGb} GB RAM`);
        for (const i of d.items) {
          const mark = i.status === "ok" ? "✓" : i.status === "not_available" ? "–" : i.level === "required" ? "✗" : "○";
          console.log(`${mark} ${i.name} [${i.level}] ${i.status === "ok" ? "" : i.status.replace("_", " ")}`);
          if (i.status !== "ok" && i.status !== "not_available") {
            console.log(`    enables: ${i.enables}`);
            if (i.problem) console.log(`    problem: ${i.problem}`);
            for (const c of i.install) console.log(`    $ ${c}`);
          }
        }
        console.log(`\nLending: ${d.lending.enabled ? (d.lending.paused ? "paused" : "on") : "off"} · models installed: ${[...d.installedModels.ollama, ...d.installedModels.lemonade].join(", ") || "none"}`);
        console.log(d.ready ? "Ready. Optional parts above add more ways to lend." : "Not ready: run the required steps above.");
      });
      return;
    }
    case "status": {
      const json = flag(argv, "--json");
      let app: any = null;
      try {
        app = await appApi(cfg, "/api/status");
      } catch (err) {
        if (!(err instanceof AppNotRunning)) throw err;
      }
      const out = app
        ? { loggedIn: !!app.me, email: app.me?.email ?? null, balance: app.me?.balance ?? null, appRunning: true, online: app.node.online, lending: app.lending, lendingNow: app.lendingNow, offers: app.capacity }
        : { loggedIn: !!cfg.token, appRunning: false, lending: cfg.lending };
      print(out, json, () => {
        console.log(out.loggedIn ? `Logged in${app?.me ? ` as ${app.me.email} · ${app.me.balance} credits` : ""}` : 'Not logged in: run "bitpull login --device"');
        if (!app) return console.log('The BitPull app is not running: open it, or run "bitpull start".');
        console.log(`Network: ${app.node.online ? "online" : "offline"} · lending ${app.lending.enabled ? (app.lendingNow.ok ? "active" : `waiting (${app.lendingNow.reason})`) : "off"}`);
        console.log(`Offers: ${app.capacity.cpus} CPU, ${(app.capacity.memoryMb / 1024).toFixed(1)} GB, models: ${app.capacity.models.join(", ") || "none"}, containers: ${app.capacity.containers ? "yes" : "no"}`);
      });
      return;
    }
    case "install": {
      const what = arg;
      if (what === "lemonade") {
        try {
          await appApi(cfg, "/api/setup/download", { id: "lemonade" });
          console.log("Installing in the BitPull app; follow the progress in the dashboard or with \"bitpull doctor\".");
        } catch (err) {
          if (!(err instanceof AppNotRunning)) throw err;
          await installLemonade((p) => console.error(`Lemonade: ${p.progress ?? ""}${p.progress !== undefined ? "% " : ""}${p.detail ?? ""}`));
          console.log(`Installed. It starts with BitPull. ${(await lemonade.start()) ? "Engine check: OK." : `Engine check failed: ${lemonade.lastError ?? "unknown"}`}`);
          lemonade.stop();
        }
        return;
      }
      const req = requirementsFor(platform() as Os, arch() === "arm64" ? "arm64" : "x64").find((r) => r.id === what);
      if (!req || !["docker", "ollama", "apple-container", "gvisor", "nvidia-driver"].includes(req.id)) throw new Error("Usage: bitpull install lemonade|docker|ollama|apple-container|gvisor|nvidia-driver");
      console.log(`${req.name} (${req.level}): ${req.enables}\nTerms: ${req.terms}${req.needsAdmin ? "\nNeeds administrator rights: the system will ask for confirmation." : ""}${req.notes ? `\nNote: ${req.notes}` : ""}\nOfficial guide: ${req.docs}\n`);
      for (const c of req.install) console.log(`$ ${c}`);
      if (flag(argv, "--run")) {
        for (const c of req.install.filter((c) => !c.startsWith("#"))) {
          console.error(`\n> ${c}`);
          const code = await new Promise<number>((resolve) => {
            const p = spawn(c, { shell: true, stdio: "inherit" });
            p.on("exit", (n) => resolve(n ?? 1));
            p.on("error", () => resolve(1));
          });
          if (code !== 0) throw new Error(`"${c}" failed (exit ${code}). See ${req.docs}`);
        }
        console.log('\nDone. Check with "bitpull doctor".');
        await appApi(cfg, "/api/setup/recheck", {}).catch(() => undefined);
      } else console.log('\nAdd --run to run these commands now.');
      return;
    }
    case "pull": {
      if (!arg) throw new Error('Usage: bitpull pull <model>   (catalogue: "bitpull doctor")');
      const entry = catalogModel(arg);
      try {
        await appApi(cfg, "/api/setup/pull", { model: arg });
        console.log(`Downloading ${arg} in the BitPull app; it is offered to the network when done.`);
        for (;;) {
          await new Promise((r) => setTimeout(r, 2000));
          const st = await appApi(cfg, "/api/setup");
          const task = (st.tasks as { id: string; state: string; progress?: number; detail?: string }[]).find((x) => x.id === `model-${arg}`);
          if (!task) break;
          console.error(`${task.progress ?? 0}% ${task.detail ?? ""}`);
          if (task.state === "done") return console.log("Done.");
          if (task.state === "failed") throw new Error(task.detail ?? "download failed");
        }
      } catch (err) {
        if (!(err instanceof AppNotRunning)) throw err;
        if (entry?.runtime === "lemonade") {
          if (!(await lemonade.start())) throw new Error('Install the engine first: "bitpull install lemonade"');
          await lemonade.pull(arg, (p) => console.error(`${p.progress ?? ""}${p.progress !== undefined ? "% " : ""}${p.detail ?? ""}`));
          lemonade.stop();
        } else {
          await waitTask(pullModel(cfg.ollamaUrl, arg).id);
        }
        console.log("Done.");
      }
      return;
    }
    case "set": {
      const { lending, cacheMax, waitMinutes } = parseRules([arg, ...rest].filter(Boolean) as string[]);
      try {
        const r = await appApi(cfg, "/api/settings", { ...(Object.keys(lending).length ? { lending } : {}), ...(cacheMax !== undefined ? { cacheMax } : {}), ...(waitMinutes !== undefined ? { answerWaitMinutes: waitMinutes } : {}) });
        console.log(JSON.stringify({ ...r.lending, answerWaitMinutes: r.answerWaitMinutes }, null, 2));
      } catch (err) {
        if (!(err instanceof AppNotRunning)) throw err;
        cfg.lending = { ...cfg.lending, ...(lending as Partial<Config["lending"]>) };
        if (cacheMax !== undefined) cfg.cacheMax = cacheMax;
        if (waitMinutes !== undefined) cfg.answerWaitMinutes = waitMinutes;
        await saveConfig(cfg);
        console.log("Saved. The app applies it when it starts.");
      }
      return;
    }
    case "limits": {
      const limits = structuredClone(cfg.lending.aiLimits);
      for (const w of [arg, ...rest].filter(Boolean) as string[]) {
        const m = /^(day|week|month)\.(requests|tokens)=(none|\d+)$/.exec(w);
        if (!m) throw new Error("Usage: bitpull limits day.requests=50 week.tokens=none …");
        limits[m[1] as "day"][m[2] as "requests"] = m[3] === "none" ? null : Number(m[3]);
      }
      try {
        await appApi(cfg, "/api/settings", { lending: { aiLimits: limits } });
      } catch (err) {
        if (!(err instanceof AppNotRunning)) throw err;
        cfg.lending.aiLimits = limits;
        await saveConfig(cfg);
      }
      console.log(JSON.stringify(limits, null, 2));
      return;
    }
    case "connect": {
      if (!arg || arg === "--list") {
        for (const t of await toolStatus()) console.log(`${t.connected ? "✓" : t.installed ? "○" : "–"} ${t.id.padEnd(15)} ${t.name}${t.installed ? (t.connected ? " (connected)" : " (installed)") : " (not found)"}`);
        console.log(`  ${"aider".padEnd(15)} aider, with BitPull's models (bitpull connect aider)`);
        return;
      }
      if (arg === "aider") {
        // aider talks to the models, not to BitPull's tools: it uses the app's OpenAI-compatible address.
        requireLogin(cfg);
        const chosen = pickModel(await termModels(ctx), rest.find((x) => !x.startsWith("-")));
        if (!chosen) throw new Error("No model you can use right now. Install one in the app, start a group, or add credits.");
        try {
          const r = await connectAider(cfg.controlPort, localApiKey(cfg), chosen.model);
          console.log(`aider now uses ${chosen.name} through BitPull (${r.file}). Keep the BitPull app open, then run: aider`);
        } catch (err) {
          if (err instanceof IntegrationError) throw new Error(err.message);
          throw err;
        }
        return;
      }
      const r = await connectTool(arg);
      console.log(`Connected ${arg}.${r.restart ? " Restart it to load BitPull." : ""}`);
      return;
    }
    case "env": {
      // For any program that speaks the OpenAI API: eval "$(bitpull env)" (PowerShell: bitpull env | iex).
      console.log(openaiEnv(cfg.controlPort, localApiKey(cfg)));
      if (process.stdout.isTTY) console.error(`\nUse them with: ${platform() === "win32" ? "bitpull env | Invoke-Expression" : 'eval "$(bitpull env)"'}  (the BitPull app must be open)`);
      return;
    }
    case "chat": {
      requireLogin(cfg);
      // bitpull chat [model…] [-p "question"] [--mine]: the words before the options name the model.
      const words = [arg, ...rest].filter((x): x is string => x !== undefined);
      const p = words.indexOf("-p");
      const promptText = p >= 0 ? words.slice(p + 1).filter((x) => x !== "--mine").join(" ") : undefined;
      const modelWords = (p >= 0 ? words.slice(0, p) : words).filter((x) => !x.startsWith("--")).join(" ");
      await runChat(ctx, {
        model: modelWords || undefined,
        mine: words.includes("--mine"),
        prompt: promptText,
        // The open app's assistant, so the AI can act on this computer (answers may take minutes).
        app: (path, body) => appApiLong(cfg, path, body),
      });
      process.exit(0);
    }
    case "acp": {
      // BitPull's agent in JetBrains IDEs, Zed and other editors (Agent Client Protocol, 2026-12-11).
      requireLogin(cfg);
      const { runAcp } = await import("./acp.js");
      await runAcp(cfg, ctx);
      process.exit(0);
    }
    case "code": {
      requireLogin(cfg);
      const words = [arg, ...rest].filter((x): x is string => x !== undefined);
      const opt = (n: string) => ((i) => (i >= 0 ? words[i + 1] : undefined))(words.indexOf(n));
      const used = new Set<number>();
      for (const n of ["--model", "--mode"]) {
        const i = words.indexOf(n);
        if (i >= 0) used.add(i).add(i + 1);
      }
      // -p "request": without a terminal to answer it (scripts, CI); the rules are in codeheadless.ts.
      const pi = words.indexOf("-p");
      if (pi >= 0) {
        const flags = new Set(["--yes", "--json", "--allow-folder"]);
        const request = words.slice(pi + 1).filter((x, i) => !flags.has(x) && !used.has(pi + 1 + i)).join(" ").trim();
        if (!request) throw new Error('Usage: bitpull code -p "what to do" [--model <name>] [--mode edits|auto|plan] [--yes] [--json] [--allow-folder]');
        const { runCodeHeadless } = await import("./codeheadless.js");
        process.exit(await runCodeHeadless(cfg, ctx, { prompt: request, model: opt("--model"), mode: opt("--mode"), yes: words.includes("--yes"), json: words.includes("--json"), allowFolder: words.includes("--allow-folder") }));
      }
      const promptText = words.filter((_, i) => !used.has(i)).join(" ").trim();
      await runCode(cfg, ctx, { model: opt("--model"), mode: opt("--mode"), prompt: promptText || undefined });
      process.exit(0);
    }
    case "agent": {
      // Agents written as files of the project: .bitpull/agents/<name>.md
      const { agentMessage, listAgentFiles, newAgentFile, readAgentFile } = await import("./agentfiles.js");
      const here = process.cwd();
      if (!arg || arg === "list") {
        const list = await listAgentFiles(here);
        console.log(list.length ? list.map((a) => `${a.name}  (${a.mode})  ${a.description}`).join("\n") : 'No agent files here. Make one with "bitpull agent new <name>".');
        return;
      }
      if (arg === "new") {
        if (!rest[0]) throw new Error("Usage: bitpull agent new <name>");
        console.log(`Written ${await newAgentFile(here, rest[0])}: edit it, then "bitpull agent run ${rest[0]}".`);
        return;
      }
      if (arg === "run") {
        requireLogin(cfg);
        const words = rest.filter((x): x is string => x !== undefined);
        if (!words[0]) throw new Error("Usage: bitpull agent run <name> [what to add] [--model <name>]");
        const a = await readAgentFile(here, words[0]);
        const mi = words.indexOf("--model");
        const extra = words.slice(1).filter((_, i) => i + 1 !== mi && i + 1 !== mi + 1).join(" ").trim();
        await runCode(cfg, ctx, { model: mi >= 0 ? words[mi + 1] : undefined, mode: a.mode, prompt: agentMessage(a, { text: extra || undefined }) });
        process.exit(0);
      }
      throw new Error("Usage: bitpull agent list | new <name> | run <name>");
    }
    case "review": {
      requireLogin(cfg);
      // bitpull review [--pr <n>] [--base <branch>] [--model <name>] [--security] [--post] [--yes]
      const words = [arg, ...rest].filter((x): x is string => x !== undefined);
      const opt = (n: string) => ((i) => (i >= 0 ? words[i + 1] : undefined))(words.indexOf(n));
      const { runReview, CI_WORKFLOW } = await import("./review.js");
      if (words.includes("--init-ci")) {
        // The workflow that reviews every pull request on GitHub Actions.
        const file = join(process.cwd(), ".github", "workflows", "bitpull-review.yml");
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, CI_WORKFLOW, { flag: "wx" }).catch(() => {
          throw new Error(`${file} exists already.`);
        });
        console.log(`Written ${file}.\nThen: a robot token on https://bitpull.cloud/account (Robots) as the secret BITPULL_TOKEN of the repository, commit and push.`);
        return;
      }
      await runReview(ctx, { pr: opt("--pr"), base: opt("--base"), model: opt("--model"), security: words.includes("--security"), post: words.includes("--post"), yes: words.includes("--yes"), fix: words.includes("--fix"), commit: !words.includes("--no-commit"), describe: words.includes("--describe") || words.includes("--create"), create: words.includes("--create") });
      process.exit(0);
    }
    case "cloud-workspace": {
      // Only on a BitPull cloud machine for "BitPull in the browser" (cloudworkspace.ts).
      const { cloudWorkspaceMain } = await import("./cloudworkspace.js");
      process.exit(await cloudWorkspaceMain());
    }
    case "cloud-editor": {
      // Only on a BitPull cloud machine for VS Code or Cursor (cloudeditor.ts).
      const { cloudEditorMain } = await import("./cloudeditor.js");
      process.exit(await cloudEditorMain());
    }
    case "cloud-worker": {
      // Only on a BitPull cloud machine (cloudworker.ts): its token and agent come from its environment.
      const { cloudWorkerMain } = await import("./cloudworker.js");
      process.exit(await cloudWorkerMain());
    }
    case "cloud": {
      requireLogin(cfg);
      const words = [arg, ...rest].filter((x): x is string => x !== undefined);
      const opt = (n: string) => ((i) => (i >= 0 ? words[i + 1] : undefined))(words.indexOf(n));
      const sub = words[0];
      const c = ctx.client;
      if (!sub || sub === "list") {
        const { agents } = await c.cloud("GET", "");
        console.log(agents.length ? agents.map((a: any) => `${a.id}  ${a.status.padEnd(9)}  ${a.repo ?? "copy"}  ${a.result?.prUrl ?? a.result?.branch ?? ""}  ${a.title}`).join("\n") : 'No cloud agents. Start one with: bitpull cloud "what to do"');
        return;
      }
      if (sub === "logs") {
        let after = 0;
        for (;;) {
          const r = await c.cloud("GET", `/${encodeURIComponent(words[1] ?? "")}?after=${after}`);
          for (const e of r.events) { console.log(e.kind === "user" ? `> ${e.text}` : e.text); after = e.seq; }
          if (r.agent.endedAt || !words.includes("--follow")) return;
          await new Promise((res) => setTimeout(res, 3000));
        }
      }
      if (sub === "send") { await c.cloud("POST", `/${encodeURIComponent(words[1] ?? "")}/message`, { text: words.slice(2).join(" ") }); console.log("Sent."); return; }
      if (sub === "stop") { await c.cloud("POST", `/${encodeURIComponent(words[1] ?? "")}/stop`, {}); console.log("Stopping: the agent saves its work and the machine shuts down."); return; }
      if (sub === "pull") {
        const { bringBack } = await import("./cloud.js");
        const r = await bringBack(c, process.cwd(), words[1] ?? "");
        console.log(`The work is here as branch ${r.branch}${r.prUrl ? ` (pull request ${r.prUrl})` : ""}. Look at it, then: git merge ${r.branch}`);
        return;
      }
      const valued = new Set(["--model", "--snapshot", "--save-snapshot", "--setup"]);
      const prompt = words.filter((w, i) => !w.startsWith("--") && !valued.has(words[i - 1] ?? "")).join(" ").trim();
      if (!prompt) throw new Error('Usage: bitpull cloud "what to do" [--copy] [--pr] [--autopilot] [--model <name>] [--snapshot <id>] [--save-snapshot <name>] [--setup "<cmd>"]');
      const folder = await authorisedFolder(cfg, process.cwd());
      if (!folder) throw new Error(`This folder is not authorised for BitPull: ${process.cwd()}. Run "bitpull allow ." first.`);
      const { pickModel, termModels } = await import("./termchat.js");
      const m = pickModel(await termModels(ctx), opt("--model"));
      if (!m) throw new Error("No model you can use right now.");
      const { startCloudAgent } = await import("./cloud.js");
      const r = await startCloudAgent(c, { folder, prompt, from: words.includes("--copy") ? "copy" : "github", model: m.model, modelName: m.name, paid: m.paid, rented: !!m.rented, createPr: words.includes("--pr"), autopilot: words.includes("--autopilot"), snapshotId: opt("--snapshot"), saveSnapshot: opt("--save-snapshot"), setup: opt("--setup") });
      console.log(`Cloud agent ${r.id} started (${r.from === "copy" ? "copy of this folder" : r.repo}). Follow it: bitpull cloud logs ${r.id} --follow`);
      return;
    }
    case "autopilot": {
      requireLogin(cfg);
      // bitpull autopilot [pr] [--model <name>] [--mode edits|auto] [--every <s>] [--rounds <n>] [--hours <n>] [--yes] [--json] [--allow-folder]
      const words = [arg, ...rest].filter((x): x is string => x !== undefined);
      const opt = (n: string) => ((i) => (i >= 0 ? words[i + 1] : undefined))(words.indexOf(n));
      const valued = new Set(["--model", "--mode", "--every", "--rounds", "--hours"]);
      const pr = words.find((w, i) => !w.startsWith("--") && !valued.has(words[i - 1] ?? ""));
      const mode = opt("--mode") ?? "edits";
      if (mode !== "edits" && mode !== "auto") throw new Error("--mode is edits or auto");
      const { runAutopilotCli } = await import("./autopilot.js");
      process.exit(await runAutopilotCli(cfg, ctx, { pr, model: opt("--model"), mode, everySec: Number(opt("--every") ?? 120), maxRounds: Number(opt("--rounds") ?? 10), hours: Number(opt("--hours") ?? 24), yes: words.includes("--yes"), json: words.includes("--json"), allowFolder: words.includes("--allow-folder") }));
    }
    case "register":
    case "login": {
      if (cmd === "login" && (!arg || arg === "--device")) return deviceLogin(cfg, rest[0] === "--via" ? rest[1] : undefined);
      if (!arg) throw new Error(`Usage: bitpull ${cmd} <email>`);
      const pw = await askPassword();
      let token: string;
      try {
        ({ token } = cmd === "register" ? await ctx.client.register(arg, pw) : await ctx.client.login(arg, pw));
      } catch (err) {
        // Two-step verification is on: the code is asked on the website, which then approves this computer.
        if (!/second_factor_required/.test(String((err as Error).message))) throw err;
        if (process.env.BITPULL_PASSWORD) throw new Error("second_factor_required: this account uses two-step verification. Sign in with the browser.");
        console.log("This account uses two-step verification: finish the login in the browser.");
        return deviceLogin(cfg);
      }
      cfg.token = token;
      await saveConfig(cfg);
      console.log(cmd === "register" ? "Account created, logged in. You received 10 welcome credits." : "Logged in.");
      return;
    }
    // The one-time code comes from the company's dashboard: no account and no password on this computer (2026-12-17).
    case "company-computer": {
      if (!arg) throw new Error("Usage: bitpull company-computer <code from your company's BitPull dashboard>");
      const { company } = await (await import("./company.js")).joinCompany(cfg, arg);
      await restartRunningAgent();
      console.log(`This computer now works for ${company}. Keep BitPull running (the app, or "bitpull start"): the AI models are chosen in the company's dashboard.`);
      return;
    }
    case "logout": {
      const { wasLoggedIn } = await logoutComputer(cfg);
      // The background agent stops; the app shows its login page and does not restart it.
      await restartRunningAgent();
      console.log(wasLoggedIn ? "Logged out. Lending on this computer stops until you log in again (bitpull login --device)." : "This computer was not logged in.");
      return;
    }
    case "balance": {
      requireLogin(cfg);
      const me = await ctx.client.me();
      console.log(`${me.email} · plan ${me.plan} · balance ${me.balance} credits`);
      for (const e of (await ctx.client.ledger()).entries.slice(0, 10)) {
        console.log(`  ${new Date(e.created_at).toLocaleString()}  ${e.delta > 0 ? "+" : ""}${e.delta}  ${e.reason}`);
      }
      return;
    }
    case "allow": {
      if (!arg) throw new Error("Usage: bitpull allow <folder>");
      const real = await realpath(arg);
      if (!(await stat(real)).isDirectory()) throw new Error(`${arg} is not a folder`);
      if (!cfg.folders.includes(real)) cfg.folders.push(real);
      await saveConfig(cfg);
      console.log(`Authorised: ${real}`);
      return;
    }
    case "folders": {
      console.log("Authorised folders:");
      for (const f of cfg.folders) console.log(`  ${f}`);
      console.log("Published repos:");
      for (const r of cfg.repos) console.log(`  ${r.name}  ${r.id}  ${r.path}`);
      return;
    }
    case "draft": {
      if (!arg) throw new Error("Usage: bitpull draft <folder>");
      const draft = await prepareDraft(ctx, arg);
      const out = join(await realpath(arg), MANIFEST_FILE);
      try {
        await writeFile(out, JSON.stringify(draft, null, 2) + "\n", { flag: "wx" });
        console.log(`Draft written to ${out}\n\n${DRAFT_INSTRUCTIONS.replace(/call publish_repo.*/, 'run "bitpull publish <folder>".')}`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${out} already exists; edit it or delete it first.`);
        throw err;
      }
      return;
    }
    case "publish": {
      if (!arg) throw new Error("Usage: bitpull publish <folder>");
      requireLogin(cfg);
      const manifest = JSON.parse(await readFile(join(await realpath(arg), MANIFEST_FILE), "utf8"));
      const r = await publishRepo(ctx, arg, manifest);
      if (r.ok) {
        console.log(`Published ${r.repo.name} (${r.repo.id}) with ${r.files} files. Keep "bitpull start" running to share it.`);
        return;
      }
      for (const e of r.errors) console.error(`✗ ${e}`);
      for (const s of r.secrets ?? []) console.error(`  ${s.file}:${s.line}  ${s.rule}  ${s.preview}`);
      process.exitCode = 1;
      return;
    }
    case "unpublish": {
      if (!arg) throw new Error("Usage: bitpull unpublish <repo-id>");
      requireLogin(cfg);
      await ctx.client.deleteRepo(arg);
      cfg.repos = cfg.repos.filter((r) => r.id !== arg);
      await saveConfig(cfg);
      console.log("Withdrawn.");
      return;
    }
    case "start":
    case "serve": {
      requireLogin(cfg);
      if (!process.stdout.isTTY) timedLog();
      const node = await startNode(ctx, bitpullHome());
      const control = await startControlServer(ctx, node, undefined, { onLogout: () => setTimeout(() => void stop(), 300) });
      // Lets the desktop app tell whether the running agent matches its own version (after an update).
      await writeFile(join(bitpullHome(), "agent.json"), JSON.stringify({ pid: process.pid, version: agentVersion() }));
      // The "bitpull" launcher of the app, always there: an older copy from npm hands its commands to it.
      void import("./clishim.js").then((m) => m.ensureCliShim()).catch(() => undefined);
      // Tab completion ready by itself after an install or an update: Ollama and the code model, if missing.
      void autoSetupCompletion(ctx.config, () => ctx.save(), agentVersion()).catch(() => undefined);
      // A log file never gets the panel's token.
      console.log(`BitPull is running. Dashboard: ${process.stdout.isTTY ? dashboardUrl(cfg) : dashboardUrl(cfg).split("#")[0]}`);
      console.log("Connecting to the network in the background (see the dashboard or \"bitpull status\").");
      const stop = async () => {
        control.close();
        await node.stop();
        process.exit(0);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      return;
    }
    case "ui": {
      openBrowser(dashboardUrl(cfg));
      console.log(`Opening ${dashboardUrl(cfg)}`);
      return;
    }
    case "lend": {
      if (arg !== "on" && arg !== "off") throw new Error("Usage: bitpull lend on|off");
      cfg.lending.enabled = arg === "on";
      cfg.lending.paused = false;
      await saveConfig(cfg);
      console.log(`Lending ${arg}. Restart "bitpull start" if it is running, or change it from the dashboard.`);
      return;
    }
    case "run": {
      requireLogin(cfg);
      const sep = rest.indexOf("--");
      const command = sep >= 0 ? rest.slice(sep + 1) : rest;
      if (!arg || !command.length) throw new Error("Usage: bitpull run <image> [--mine] [--file <job-path>=<local-file>]… [--out <folder>] -- <command…>");
      const opts = sep >= 0 ? rest.slice(0, sep) : [];
      const placement = flag(opts, "--mine") ? "mine" : "auto";
      // Large files: --file data/video.mp4=/Users/me/video.mp4 (any size the computers online can hold).
      const files: Record<string, string> = {};
      opts.forEach((o, i) => {
        if (o !== "--file") return;
        const [path, ...local] = String(opts[i + 1] ?? "").split("=");
        if (!path || !local.length) throw new Error("--file needs <job-path>=<local-file>");
        files[path] = resolvePath(local.join("="));
      });
      const outAt = opts.indexOf("--out");
      const outputFolder = outAt >= 0 && opts[outAt + 1] ? resolvePath(opts[outAt + 1]!) : undefined;
      if (Object.keys(files).length) {
        const limits = await ctx.client.fileLimits(placement);
        console.error(`One job can carry up to ${gbText(limits.maxBytes)} right now. Tip: split big work into several jobs, the result is the same and they run in parallel.`);
      }
      console.error("Submitted, waiting for a computer…");
      const job = await runJob(ctx, { image: arg, command, placement, ...(Object.keys(files).length ? { files } : {}), ...(outputFolder ? { outputFolder } : {}) }, Object.keys(files).length ? 6 * 3600_000 : 30 * 60_000);
      const result = job.result as { exitCode?: number; stdout?: string; stderr?: string } | null;
      if (result?.stdout) process.stdout.write(result.stdout);
      if (result?.stderr) process.stderr.write(result.stderr);
      console.error(`\nJob ${job.status} · ${job.cost ?? 0} credits${job.error ? ` · ${job.error}` : ""}`);
      process.exitCode = job.status === "done" ? (result?.exitCode ?? 0) : 1;
      return;
    }
    case "trust-repo": {
      // The person accepts a repo's new signing key (its author moved to another computer, 2026-12-07).
      if (!arg) throw new Error("Usage: bitpull trust-repo <repo id>");
      const { forgetKey } = await import("./knownkeys.js");
      console.log((await forgetKey("repo", arg)) ? `The next key of ${arg} will be remembered.` : `No key remembered for ${arg}.`);
      return;
    }
    case "video": {
      // A BitPull video from a terminal (2026-12-08): for any AI opened in the video's folder, connected or not.
      requireLogin(cfg);
      const films = await import("./films.js");
      const folder = resolvePath(((i) => (i >= 0 ? rest[i + 1] : undefined))(rest.indexOf("--folder")) ?? ".");
      await films.readFilm(folder);
      if (arg === "status") {
        console.log(flag(rest, "--json") ? JSON.stringify((await films.filmStatus(folder)).run, null, 2) : await films.filmStatusText(folder));
        return;
      }
      if (arg === "wait") {
        const m = Number(((i) => (i >= 0 ? rest[i + 1] : undefined))(rest.indexOf("--minutes")) ?? 30);
        console.log(await films.waitFilm(folder, Number.isFinite(m) ? m : 30));
        return;
      }
      if (arg === "resources") {
        console.log(await films.videoResources(ctx, folder));
        return;
      }
      if (arg === "check") {
        console.log(await films.checkVideo(folder));
        return;
      }
      // Resources (2026-12-09): reuse a character or a place instead of writing it again.
      if (arg === "assets") {
        const a = await import("./assets.js");
        const fi = rest.indexOf("--folder");
        const [what, ...words] = rest.filter((x, i) => !x.startsWith("--") && !(fi >= 0 && i === fi + 1));
        if (what === "search") {
          const r = await a.searchShared(ctx, { q: words.join(" ") });
          console.log(r.assets.map(a.assetLine).join("\n") || "Nothing found.");
        } else if (what === "free") console.log((await a.searchLibraries(ctx, { q: words.join(" ") })).items.map((i) => `${i.provider} ${i.id} · ${i.title} (${i.kind})`).join("\n") || "Nothing found.");
        else if (what === "mine") console.log((await a.listAssets()).map((x) => `${x.name} · ${x.title} (${x.category}, ${x.from})`).join("\n") || "No resources yet.");
        else if (what === "get" && words[0]) console.log(JSON.stringify(await a.getAsset(ctx, words[0])));
        else if (what === "take" && words[1]) console.log(JSON.stringify(await a.takeFromLibrary(words[0]!, words[1])));
        else if (what === "use" && words[0]) console.log((await a.useAssetInVideo(folder, words[0])).code);
        else if (what === "save" && words[0]) console.log(JSON.stringify(await a.saveAssetFromVideo(folder, words[0])));
        else throw new Error("Usage: bitpull video assets search <words> · free <words> · mine · get <id> · take <polyhaven|ambientcg> <id> · use <name> · save <name>");
        return;
      }
      if (arg === "stop") {
        console.log((await films.stopFilm(ctx, folder)) ? "Render stopped; the frames already made stay." : "No render of this video is running.");
        return;
      }
      if (arg === "make") {
        console.log(`Video ready: ${(await films.makeVideos(folder, { allowIncomplete: flag(rest, "--allow-incomplete") })).video}`);
        return;
      }
      if (arg === "render") {
        const shots = ((i) => (i >= 0 ? rest[i + 1] : undefined))(rest.indexOf("--shots"))?.split(",").map((x) => x.trim()).filter(Boolean);
        const place = placeFlag(rest) ?? (flag(rest, "--auto") ? "auto" : "mine");
        const engineAt = rest.indexOf("--engine");
        const engine = engineAt >= 0 ? rest[engineAt + 1] : undefined;
        if (engineAt >= 0 && engine !== "eevee" && engine !== "cycles") throw new Error("--engine is eevee (quick) or cycles (best picture).");
        let maxCredits: number | undefined;
        if (place === "auto" || place === "rented") {
          const c = await films.renderCost(ctx, folder, place, shots);
          console.error(`${c.scenes} scene(s) ${place === "rented" ? "on a graphics card BitPull rents for you" : "on other people's computers"}: at most ${c.credits} credits; you pay only the time used.`);
          if (!flag(rest, "--yes")) {
            const rl = createInterface({ input: process.stdin, output: process.stderr });
            const yes = await new Promise<boolean>((resolve) => rl.question("Render it? [y/N] ", (a) => (rl.close(), resolve(/^(y|yes|s|si|sì)$/i.test(a.trim())))));
            if (!yes) return;
          }
          maxCredits = c.each;
        }
        const run = await films.renderFilm(ctx, folder, { shots, placement: place, ...(engine ? { engine: engine as "eevee" | "cycles" } : {}), ...(maxCredits ? { maxCredits } : {}) });
        let last = "";
        while (run.state === "rendering" || run.state === "assembling") {
          // The same short status as video_status, with why a part waits, printed only when it changes.
          const text = await films.filmStatusText(folder).catch(() => `${run.state} · ${run.shots.map((x) => `${x.id} ${x.framesDone}/${x.frames || "?"}`).join(" · ")}`);
          if (text !== last) console.error((last = text));
          await new Promise((r) => setTimeout(r, 5000));
        }
        console.error(run.state === "done" ? `Video ready: ${run.video}` : `Render ${run.state}: ${run.error ?? ""}`);
        process.exitCode = run.state === "done" ? 0 : 1;
        return;
      }
      throw new Error("Usage, in a BitPull video folder: bitpull video resources · bitpull video render [--shots s1,s2] [--place mine|group|community|cloud] [--engine eevee|cycles] · bitpull video status · bitpull video wait [--minutes 30] · bitpull video stop · bitpull video check · bitpull video make [--allow-incomplete] · bitpull video assets search|free|mine|get|take|use|save");
    }
    case "job": {
      requireLogin(cfg);
      const { jobStatus, cancelJobs } = await import("./tools.js");
      if (arg === "cancel" && rest.length) {
        for (const r of await cancelJobs(ctx, rest)) console.log(`${r.jobId}: ${r.stopped ? "stopped" : `not stopped (${r.why})`}`);
        return;
      }
      if (arg === "status" && rest[0]) {
        const save = ((i) => (i >= 0 ? rest[i + 1] : undefined))(rest.indexOf("--save"));
        console.log(JSON.stringify(await jobStatus(ctx, rest[0], save ? resolvePath(save) : undefined), null, 2));
        return;
      }
      throw new Error("Usage: bitpull job status <id> [--save <folder>]   ·   bitpull job cancel <id>…");
    }
    case "remote": {
      // Remote development (2026-12-11): bitpull remote ssh user@host:/path · bitpull remote devcontainer on|off
      const rd = await import("./remotedev.js");
      if (arg === "ssh" && rest[0]) {
        const local = await rd.mountSsh(rest[0]);
        console.log(`Mounted at ${local}. Open this folder in Projects: the agent's commands run on the server.`);
        return;
      }
      if (arg === "devcontainer" && (rest[0] === "on" || rest[0] === "off")) {
        await rd.setDevcontainer(process.cwd(), rest[0] === "on");
        console.log(rest[0] === "on" ? "Commands of this project now run in its dev container." : "Commands of this project run on this computer again.");
        return;
      }
      throw new Error("Usage: bitpull remote ssh user@host:/path   ·   bitpull remote devcontainer on|off (inside the project). WSL folders (\\\\wsl$\\…) need nothing.");
    }
    case "ai-mark": {
      // Whether a picture or video carries BitPull's AI mark (metadata and invisible watermark, 2026-12-12).
      if (!arg) throw new Error("Usage: bitpull ai-mark <picture or video>");
      const { checkFile } = await import("./aimark.js");
      const r = await checkFile(resolvePath(arg));
      console.log(r.verdict === "ai" ? "Made with AI by BitPull: the mark is there." : r.verdict === "likely" ? "Probably made with AI by BitPull: a weak mark (a heavily changed copy)." : "No BitPull mark found. This does not prove that no AI made it.");
      console.log(`metadata: ${r.metadata ? "yes" : "no"} · watermark: ${r.watermark === null ? "not readable (Blender is needed for this kind of file)" : r.watermark}`);
      return;
    }
    case "blender": {
      // Blender for a video's folder; inside the sandbox when it uses resources made by others (2026-12-11).
      const all = [arg, ...rest].filter((x): x is string => typeof x === "string");
      const sandbox = all[0] === "--sandbox";
      const args = (sandbox ? all.slice(1) : all).filter((x, i, a) => !(i === 0 && x === "--" && a.length > 1));
      const { runBlender } = await import("./blenderbox.js");
      process.exitCode = await runBlender(args, { sandbox });
      return;
    }
    case "render": {
      const positiveNumber = (v: string, name: string) => {
        const n = Number(v);
        if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} needs a number of credits greater than 0.`);
        return n;
      };
      // A Blender scene rendered on other computers' graphics cards (render.ts, 2026-12-06).
      requireLogin(cfg);
      if (!arg) throw new Error("Usage: bitpull render <scene.blend> [--mine] [--frames 1-250] [--gpu high] [--max-credits 50] [--yes]");
      const opt = (n: string) => ((i) => (i >= 0 ? rest[i + 1] : undefined))(rest.indexOf(n));
      const { planRender, planText, startRender } = await import("./render.js");
      console.error("Reading the scene…");
      const plan = await planRender(ctx, { file: resolvePath(arg), frames: opt("--frames"), ...(flag(rest, "--mine") ? { placement: "mine" as const } : placeFlag(rest) ? { placement: placeFlag(rest) } : {}), ...(opt("--gpu") ? { gpu: opt("--gpu") as never } : {}), ...(opt("--max-credits") ? { maxCredits: positiveNumber(opt("--max-credits")!, "--max-credits") } : {}) }, { typedByPerson: true });
      console.error(planText(plan));
      if (!flag(rest, "--yes")) {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        const yes = await new Promise<boolean>((resolve) => rl.question("Render it? [y/N] ", (a) => (rl.close(), resolve(/^(y|yes|s|si|sì)$/i.test(a.trim())))));
        if (!yes) return;
      }
      let last = "";
      const done = new Promise<import("./render.js").RenderState>((resolve) => {
        void startRender(ctx, plan, (s) => {
          const line = `${s.state} · ${s.framesDone}/${s.frames} frames · ${s.parts.filter((p) => p.status === "done").length}/${s.parts.length} parts · ${s.spent} credits`;
          if (line !== last) console.error((last = line));
          if (["done", "failed", "stopped"].includes(s.state)) resolve(s);
        });
      });
      const s = await done;
      console.error(s.state === "done" ? `Done: ${s.outputDir}${s.video ? `\nVideo: ${s.video}` : ""}` : `Render ${s.state}: ${s.error ?? ""}`);
      process.exitCode = s.state === "done" ? 0 : 1;
      return;
    }
    case "network": {
      requireLogin(cfg);
      const change = arg === "add" || arg === "remove";
      if (arg && !change) throw new Error("Usage: bitpull network [add|remove <computer>]   (<computer>: this, a name or an id)");
      if (change && !rest[0]) throw new Error(`Usage: bitpull network ${arg} <computer>   (<computer>: this, a name or an id)`);
      const list = change ? await setInNetwork(ctx, rest[0]!, arg === "add") : await myNetwork(ctx);
      for (const line of computersText(list)) console.log(line);
      console.log('\n✓ = in your network: it runs your jobs first, for free. Add one with "bitpull network add <computer>".');
      return;
    }
    case "kaggle": {
      const { kaggleCommand } = await import("./kagglecli.js");
      const { kaggleHelp } = await import("./kaggle.js");
      return kaggleCommand([arg, ...rest].filter((x): x is string => !!x), (path, body) =>
        appApi(cfg, path, body).catch(async (err: Error) => {
          const help = await kaggleHelp(err.message);
          throw help ? new Error(`${help}\n(${err.message})`) : err;
        }),
      );
    }
    case "ask": {
      requireLogin(cfg);
      if (!arg) throw new Error('Usage: bitpull ask "<prompt>"');
      const at = rest.indexOf("--model");
      const model = at >= 0 ? rest[at + 1] : undefined;
      const rented = flag(rest, "--rented");
      if (rented && !model) throw new Error('With --rented, name the model: bitpull ask "<prompt>" --model llama3.3:70b --rented');
      if (rented) {
        const q = await rentedQuote(ctx, model!);
        if (!q.available) throw new Error(q.explanation ?? q.reason ?? "Not available on a rented GPU.");
        console.error(`Rented GPU: ${q.gpu?.count && q.gpu.count > 1 ? `${q.gpu.count}× ` : ""}${q.gpu?.id} · ${q.inside ? "you are inside: " : `entry ${q.entryCredits ?? 0} credits (${q.entryMinutes ?? 0} min to start and stop the machine), then `}${q.creditsPerMinute} credits/min while you use it${q.machine === "ready" ? "" : ` · starting takes about ${q.startMinutes} min`}`);
      }
      const bars = rented ? startupPrinter() : null;
      const r = await askOpenModel(ctx, { messages: [{ role: "user", content: arg }], placement: flag(rest, "--mine") ? "mine" : "auto", model, rented, onStartup: (st) => bars?.update(st) });
      console.log(r.content);
      console.error(`\n— ${r.model} · ${r.cost} credits`);
      return;
    }
    case "models": {
      requireLogin(cfg);
      // Every model this person can talk to now, numbered as "bitpull chat" and /model take them.
      const list = await termModels(ctx);
      if (!list.length) console.log("No model you can use right now. Install one in the app (Control panel › Models), start a group, or add credits to use the network's.");
      list.forEach((m, i) => console.log(modelLine(m, i)));
      if (list.length) console.log('\nTalk to one: bitpull chat <name or number>   ·   work on this folder: bitpull code --model <name>');
      return;
    }
    case "schedule": {
      if (arg === "help" || arg === "--help") return console.log(SCHEDULE_HELP);
      await scheduleCommand(cfg, [arg, ...rest].filter((x) => x !== undefined) as string[]);
      return;
    }
    case "mcp": {
      // Starts even before login: the AI can then log in with the bitpull_login tool.
      await runMcpStdio(ctx);
      return;
    }
    case "web-projects": {
      requireLogin(cfg);
      const words = [arg, ...rest].filter((w): w is string => typeof w === "string");
      if (arg === "open") {
        const id = rest[0];
        if (!id) throw new Error("Usage: bitpull web-projects open <id> [--in code|cursor]");
        const inAt = rest.indexOf("--in");
        const editor = inAt >= 0 ? rest[inAt + 1] : undefined;
        if (inAt >= 0 && !["code", "cursor"].includes(editor ?? "")) throw new Error("--in takes code (VS Code) or cursor.");
        const r = await downloadWebProject(ctx.client, id);
        const real = await realpath(r.folder);
        if (!cfg.folders.includes(real)) cfg.folders.push(real);
        await saveConfig(cfg);
        console.log(`"${r.name}" is now in ${real} (${r.files} files). It stays in sync with the browser while BitPull runs ("bitpull start" or the app).`);
        if (editor) {
          const { openInEditor } = await import("./cloudeditor.js");
          if (!(await openInEditor(editor as "code" | "cursor", real))) console.log(`The command "${editor}" is not here: open the folder from ${editor === "code" ? "VS Code" : "Cursor"} (File > Open Folder).`);
        }
        return;
      }
      if (arg === "sync") {
        const onOff = rest.find((w) => w === "on" || w === "off");
        const given = rest.find((w) => w !== "on" && w !== "off");
        const folders = given ? [await authorisedFolder(cfg, given)] : cfg.folders;
        if (given && !folders[0]) throw new Error(`${given} is not an authorised folder (bitpull allow <folder>).`);
        const manager = new WebSyncManager({ folders: () => folders.filter((f): f is string => !!f), client: () => ctx.client, watch: false });
        if (onOff && folders[0]) {
          const st = await manager.setSync(folders[0], onOff === "on");
          console.log(`Sync with the browser ${st?.sync ? "on" : "off"}: ${folders[0]}`);
          return;
        }
        await manager.syncAll();
        const all = await manager.status();
        if (!all.length) console.log("No folder here was opened from the browser (bitpull web-projects open <id>).");
        for (const f of all) {
          const what = !f.sync ? "off" : f.last?.state === "error" ? `error: ${f.last.error}` : f.last?.state ?? "same";
          console.log(`${f.name}  ${what}  ${f.folder}`);
          if (f.conflict) console.log(`  Both sides changed ${f.conflict.files.join(", ")}: the browser's files stay; this computer's are in ${join(f.folder, f.conflict.backup)} and in the browser's Versions ("From the computer").`);
          if (f.last?.skipped?.length) console.log(`  Not sent (over 2 MB): ${f.last.skipped.join(", ")}`);
        }
        return;
      }
      const opt = (n: string) => ((i) => (i >= 0 ? words[i + 1] : undefined))(words.indexOf(n));
      const want = opt("--workspace");
      const { workspaces } = await ctx.client.webWorkspaces().catch(() => ({ workspaces: [] as { id: string; name: string; role: string }[] }));
      const ws = want ? workspaces.find((w) => w.id === want || w.name.toLowerCase() === want.toLowerCase()) : null;
      if (want && !ws) throw new Error(`No workspace "${want}". Yours: ${workspaces.map((w) => w.name).join(", ") || "none"}.`);
      const { projects } = await ctx.client.webProjects(ws?.id ?? null);
      const list = projects.filter((p) => (p.kind as string) !== "chat");
      if (words.includes("--json")) {
        console.log(JSON.stringify({ workspace: ws ?? null, workspaces, projects: list }, null, 2));
        return;
      }
      console.log(ws ? `Workspace "${ws.name}" (${ws.role}):` : "Personal projects:");
      if (!list.length) console.log("  none yet (make one at https://app.bitpull.cloud)");
      for (const p of list) console.log(`  ${p.id}  ${p.kind === "app" ? "app " : "site"}  ${new Date(p.updatedAt).toLocaleDateString()}  ${p.name}`);
      if (workspaces.length) console.log(`Shared workspaces: ${workspaces.map((w) => `${w.name} (${w.role})`).join(", ")}. Use --workspace <name>.`);
      console.log("Bring one here: bitpull web-projects open <id>");
      return;
    }
    case undefined:
    case "help":
      console.log(HELP);
      return;
    default: {
      // A typing mistake: the nearest commands, not the whole list.
      const near = COMMANDS.filter((c) => c.startsWith(cmd.slice(0, 2)) || editDistance(c, cmd) <= 2);
      console.error(`Unknown command: ${cmd}.${near.length ? ` Did you mean: ${near.map((c) => `bitpull ${c}`).join(", ")}?` : ""}\nAll commands: bitpull help`);
      process.exitCode = 1;
    }
  }
}

const COMMANDS = ["acp", "ai-mark", "allow", "ask", "balance", "blender", "remote", "web-projects", "chat", "code", "company-computer", "connect", "doctor", "draft", "env", "folders", "help", "install", "lend", "limits", "login", "logout", "mcp", "models", "network", "publish", "pull", "register", "run", "schedule", "set", "start", "status", "ui", "unpublish", "version", "video", "job", "render", "trust-repo"];

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

// On Windows the terminal component asks a helper, started with fork(), which programs run in a shell,
// so that closing a terminal ends them too. In the packaged app fork() starts this program again: the
// helper is run here instead of the command line.
const ptyHelper = process.argv.findIndex((a, i) => i > 0 && /[\\/]conpty_console_list_agent(\.js)?$/.test(a));
if (ptyHelper > 0) {
  const script = process.argv[ptyHelper]!;
  process.argv = [process.argv[0]!, script, ...process.argv.slice(ptyHelper + 1)];
  createRequire(script)(script);
} else {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof ApiError || err instanceof Error ? `Error: ${err.message}` : err);
    process.exit(1);
  });
}
