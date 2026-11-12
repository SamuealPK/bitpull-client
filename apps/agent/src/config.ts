import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { generateBoxKeys, generateNodeKeys, type BoxKeys, type NodeKeys } from "@bitpull/core";

export interface PublishedRepo {
  id: string;
  name: string;
  /** Absolute real path of the folder. */
  path: string;
  /** Version last published, to republish automatically when files change. */
  version?: string;
}

/** What the user lends, and when. Everything is off until the user turns it on. */
export interface LendingRules {
  enabled: boolean;
  /** Paused from the dashboard: running jobs stop and are handed to another node. */
  paused: boolean;
  maxCpus: number;
  maxMemoryMb: number;
  /** Disk space, in GB, that jobs for others may fill with their files; 5 GB always stay free on top. */
  maxDiskGb: number;
  /** GPU class the user declares for this computer. */
  gpu: "none" | "consumer" | "high" | "datacenter";
  /** Run container jobs (needs a sandbox runtime: Apple Container, Docker with Kata or gVisor, or Docker). */
  containers: boolean;
  /** Sandbox runtime: "auto" picks the strongest one that passes the isolation probe. */
  sandbox: "auto" | "apple" | "kata" | "gvisor" | "docker";
  /** Serve open models from the local Ollama. Empty list = every installed model. */
  models: string[];
  serveModels: boolean;
  /** Only lend after this many minutes without keyboard or mouse (0 = always). */
  idleMinutes: number;
  /** Only lend when plugged in. */
  onlyOnAc: boolean;
  /** Only lend between these hours, e.g. [22, 8]; null = any time. */
  hours: [number, number] | null;
  /** How much AI work this computer does for others per day, week and month. */
  aiLimits: AiLimits;
  /** Keep the computer awake while it runs a job for someone (the display can still turn off). */
  keepAwake: boolean;
}

export interface AiLimit {
  /** Requests served in the period; null = no limit. */
  requests: number | null;
  /** Tokens read and written by text models in the period; null = no limit. */
  tokens: number | null;
}

export interface AiLimits {
  day: AiLimit;
  week: AiLimit;
  month: AiLimit;
}

export const NO_AI_LIMITS: AiLimits = {
  day: { requests: null, tokens: null },
  week: { requests: null, tokens: null },
  month: { requests: null, tokens: null },
};

export interface Config {
  coordinatorUrl: string;
  token?: string;
  nodeId: string;
  keys: NodeKeys;
  /** X25519 keys for end-to-end encrypted jobs. */
  boxKeys: BoxKeys;
  /** Port of the file server other nodes read from (direct mode). */
  port: number;
  /** Port of the local dashboard and API, bound to 127.0.0.1 only. */
  controlPort: number;
  /** Secret for the local dashboard, so other local programs or web pages cannot use it. */
  controlToken: string;
  /** The default of "lend only after N idle minutes" moved from 10 to 0 once (2026-11-09). */
  idleDefaultMoved?: boolean;
  /** Address other nodes use to reach this one. Unset = through the coordinator relay. */
  publicAddress?: string;
  /** Folders the user authorised BitPull to read. Nothing outside them is touched. */
  folders: string[];
  repos: PublishedRepo[];
  /** How many other users' repos this computer keeps a copy of (0 = none). */
  cacheMax: number;
  lending: LendingRules;
  ollamaUrl: string;
  /** Language of the dashboard (en, zh, hi, es, ar, fr, bn, pt, ru, id). */
  language?: string;
  /** How long to wait for answers from the network's AI models (minutes); the person or their AI sets it. */
  answerWaitMinutes?: number;
  /** Where group models go, in order of preference; ~/.bitpull is always the last choice. */
  modelFolders?: string[];
  /** The AI in the chat: whether it may use the app, and whether its own changes need no click. */
  aiControl?: { enabled: boolean; auto: boolean };
  /** The person's own terminal in the dashboard: off until they turn it on. */
  terminal?: { enabled: boolean };
  /** The person's phones as screen and keyboard of this computer: off until turned on here. */
  remote?: import("./remote.js").RemoteSettings;
  /** Anonymous usage statistics: off until the person turns them on; a random id, never the account. */
  usageStats?: { enabled: boolean; install?: string };
}

export const DEFAULT_LENDING: LendingRules = {
  enabled: false,
  paused: false,
  maxCpus: 2,
  maxMemoryMb: 4096,
  maxDiskGb: 20,
  gpu: "none",
  containers: true,
  sandbox: "auto",
  models: [],
  serveModels: true,
  // Lends also while the person works (owner's decision, 2026-11-09): their own work always comes first.
  idleMinutes: 0,
  onlyOnAc: true,
  hours: null,
  aiLimits: NO_AI_LIMITS,
  keepAwake: true,
};

export function bitpullHome(): string {
  return process.env.BITPULL_HOME ?? join(homedir(), ".bitpull");
}

const configPath = (home: string) => join(home, "config.json");

export function defaultConfig(): Config {
  return {
    coordinatorUrl: process.env.BITPULL_COORDINATOR ?? BUILT_IN_COORDINATOR ?? "https://bitpull.cloud",
    nodeId: randomUUID(),
    keys: generateNodeKeys(),
    boxKeys: generateBoxKeys(),
    port: 47800,
    controlPort: 47801,
    controlToken: randomBytes(24).toString("base64url"),
    folders: [],
    repos: [],
    cacheMax: 0,
    lending: { ...DEFAULT_LENDING },
    ollamaUrl: "http://127.0.0.1:11434",
  };
}

/** Default coordinator, set at build time for the downloadable app (see apps/agent/build.mjs). */
declare const __BITPULL_COORDINATOR__: string | undefined;
const BUILT_IN_COORDINATOR = typeof __BITPULL_COORDINATOR__ === "string" ? __BITPULL_COORDINATOR__ : undefined;

export async function loadConfig(home = bitpullHome()): Promise<Config> {
  let cfg: Config;
  try {
    // Older config files get the fields added since.
    cfg = { ...defaultConfig(), ...(JSON.parse(await readFile(configPath(home), "utf8")) as Partial<Config>) };
    cfg.lending = { ...DEFAULT_LENDING, ...cfg.lending };
    // The old default of 10 minutes becomes 0 once; a value the person chose stays as it is afterwards.
    if (!cfg.idleDefaultMoved) {
      if (cfg.lending.idleMinutes === 10) cfg.lending.idleMinutes = 0;
      cfg.idleDefaultMoved = true;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    cfg = defaultConfig();
  }
  // The server's first address, on Render, is only a forwarding address now: some networks no longer find it.
  if (/^https:\/\/bitpull\.onrender\.com\/?$/.test(cfg.coordinatorUrl)) cfg.coordinatorUrl = "https://bitpull.cloud";
  if (process.env.BITPULL_COORDINATOR) cfg.coordinatorUrl = process.env.BITPULL_COORDINATOR;
  await saveConfig(cfg, home);
  return cfg;
}

export async function saveConfig(cfg: Config, home = bitpullHome()): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(configPath(home), JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

/** Where other nodes reach this one: its public address, or the coordinator relay. */
export function nodeAddress(cfg: Config): string {
  return cfg.publicAddress ?? new URL(`/relay/${cfg.nodeId}`, cfg.coordinatorUrl).toString();
}

/** True when `path` is inside `root` (both real, absolute paths). */
export function isInside(root: string, path: string): boolean {
  // Windows does not tell capitals from small letters in paths: "C:\\Users" and "c:\\users" are one folder.
  const [r, p] = process.platform === "win32" ? [root.toLowerCase(), path.toLowerCase()] : [root, path];
  return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
}

/**
 * Resolves a folder and checks that the user authorised it.
 * Returns the real path, or null when it is outside every authorised folder.
 */
export async function authorisedFolder(cfg: Config, folder: string): Promise<string | null> {
  let real: string;
  try {
    real = await realpath(folder);
  } catch {
    return null;
  }
  if (cfg.folders.some((f) => isInside(f, real))) return real;
  // A folder may have been saved under another name for the same place (a short 8.3 name on Windows, a
  // link, OneDrive): compared again by where each one really is.
  const roots = await Promise.all(cfg.folders.map((f) => realpath(f).catch(() => f)));
  return roots.some((f) => isInside(f, real)) ? real : null;
}

/**
 * The key other programs use for the app's OpenAI-compatible address (/v1): made from the dashboard's
 * secret, so the app and the "bitpull" command agree without storing it, and it opens only the models,
 * never the dashboard or its settings.
 */
export function localApiKey(cfg: Pick<Config, "controlToken">): string {
  return `bp-local-${createHmac("sha256", cfg.controlToken).update("bitpull local OpenAI-compatible key v1").digest("base64url").slice(0, 40)}`;
}
