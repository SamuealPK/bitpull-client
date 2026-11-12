import { spawn } from "node:child_process";
import { openSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bitpullHome } from "./config.js";

/**
 * The "bitpull" command installed with npm keeps itself up to date, as Claude Code does: at most once a
 * day it asks npm for the latest version and, when there is a newer one, installs it in the background
 * with the same package manager. The new version is used from the next start; a line says so once.
 * When the install is refused (a global folder that needs administrator rights), it says which command
 * to run instead. The desktop app (and its terminal) updates itself in its own way and never runs this.
 *
 * Off with BITPULL_NO_AUTO_UPDATE=1.
 */

const DAY = 24 * 3600_000;
const REGISTRY = "https://registry.npmjs.org/bitpull/latest";

export interface UpdateState {
  checkedAt?: number;
  latest?: string;
  /** The version an install was started for, and when. */
  tried?: string;
  triedAt?: number;
  /** The version that was running when the install started: a different one now means it worked. */
  from?: string;
  /** The person was told about this version (installed, or failed). */
  told?: string;
}

const stateFile = () => join(bitpullHome(), "npm-update.json");
const logFile = () => join(bitpullHome(), "npm-update.log");

async function readState(): Promise<UpdateState> {
  return JSON.parse(await readFile(stateFile(), "utf8").catch(() => "{}")) as UpdateState;
}
async function writeState(s: UpdateState) {
  await mkdir(bitpullHome(), { recursive: true });
  await writeFile(stateFile(), JSON.stringify(s));
}

/** "0.1.10" > "0.1.9" */
export function newer(a: string, b: string): boolean {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

export type Manager = "npm" | "pnpm" | "yarn" | "bun";

/**
 * Which package manager installed this copy globally, from where its file is; null when it is not a
 * global install (the desktop app, the repository, a one-off npx).
 */
export function installedBy(script: string): Manager | null {
  const p = script.replace(/\\/g, "/");
  if (!/\/node_modules\/bitpull\//.test(p)) return null;
  // npx keeps its packages in a cache of its own: those it updates by itself.
  if (/\/_npx\//.test(p) || /\/\.npm\/_npx\//.test(p)) return null;
  if (/\/pnpm\//i.test(p)) return "pnpm";
  if (/\/\.bun\//.test(p)) return "bun";
  if (/\/yarn\/global\//i.test(p) || /\/\.config\/yarn\//.test(p)) return "yarn";
  return "npm";
}

export const installCommand = (m: Manager, v: string): string[] =>
  m === "pnpm" ? ["pnpm", "add", "-g", `bitpull@${v}`] : m === "yarn" ? ["yarn", "global", "add", `bitpull@${v}`] : m === "bun" ? ["bun", "add", "-g", `bitpull@${v}`] : ["npm", "install", "-g", `bitpull@${v}`];

export interface Decision {
  /** A line for the person, once. */
  say?: string;
  /** Start an install of this version. */
  install?: string;
  state: UpdateState;
}

/** What to do now, from what is known; no network and no disk here (tests call it directly). */
export function decide(current: string, s: UpdateState, now: number, manager: Manager): Decision {
  const state = { ...s };
  let say: string | undefined;
  // An install started earlier: this start tells how it went.
  if (state.tried && state.told !== state.tried) {
    if (current === state.tried || (state.from && current !== state.from && !newer(state.tried, current))) {
      say = `BitPull updated to ${current}.`;
      state.told = state.tried;
    } else if (state.triedAt && now - state.triedAt > 10 * 60_000) {
      say = `BitPull ${state.tried} is out, but it could not be installed by itself. Run: ${installCommand(manager, "latest").join(" ")}`;
      state.told = state.tried;
    }
  }
  const install = state.latest && newer(state.latest, current) && state.tried !== state.latest ? state.latest : undefined;
  if (install) {
    state.tried = install;
    state.triedAt = now;
    state.from = current;
  }
  return { say, install, state };
}

/**
 * Called at each start of the npm command. It never waits for the network: the check runs in the
 * background and its answer is used by the next start.
 */
export async function selfUpdate(current: string, script = process.argv[1] ?? "", tell: (line: string) => void = (l) => process.stderr.write(`${l}\n`)) {
  if (process.env.BITPULL_NO_AUTO_UPDATE === "1" || current === "dev") return;
  let real = script;
  try {
    real = realpathSync(script);
  } catch {
    /* as given */
  }
  const manager = installedBy(real);
  if (!manager) return;
  const now = Date.now();
  const before = await readState();
  const d = decide(current, before, now, manager);
  if (d.say) tell(d.say);
  if (d.install) {
    try {
      const out = openSync(logFile(), "a");
      const [cmd, ...args] = installCommand(manager, d.install);
      // Its own process, left running after this command ends; on Windows npm is a .cmd script.
      const child = spawn(cmd!, args, { detached: true, stdio: ["ignore", out, out], windowsHide: true, shell: process.platform === "win32" });
      child.on("error", () => {});
      child.unref();
    } catch {
      /* the next start says it could not be installed */
    }
  }
  // At most once a day, in the background.
  if (!before.checkedAt || now - before.checkedAt > DAY) {
    d.state.checkedAt = now;
    void fetch(REGISTRY, { signal: AbortSignal.timeout(4000), headers: { accept: "application/json" } })
      .then((r) => (r.ok ? (r.json() as Promise<{ version?: string }>) : null))
      .then(async (j) => {
        if (j?.version) d.state.latest = j.version;
        await writeState(d.state);
      })
      .catch(() => writeState(d.state).catch(() => {}));
  } else if (d.say || d.install) {
    await writeState(d.state).catch(() => {});
  }
}
