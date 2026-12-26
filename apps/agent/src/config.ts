import { appVault, isSealed, writeWhole } from "./vault.js";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { generateBoxKeys, generateNodeKeys, type BoxKeys, type GpuClass, type NodeKeys } from "@bitpull/core";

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
  /**
   * Disk space, in GB, that jobs for others may fill: null (the default since 2026-12-07) = no limit, a job may use
   * what the disk can spare. Either way no new job arrives below 5 GB free and a running one stops below 2.5 GB.
   */
  maxDiskGb: number | null;
  /** GPU class the user declares for this computer. */
  gpu: GpuClass;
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
  /** Lending for a while, then the rules from before again (see lendwindow.ts). */
  window?: import("./lendwindow.js").LendWindow | null;
  /** Quiet lending: only while the computer stays cool (quiet.ts, 2026-12-11). */
  quiet?: import("./quiet.js").QuietSettings;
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
  /** The old 20 GB disk default became "no limit" once (2026-12-07). */
  diskDefaultMoved?: boolean;
  /** Lending was turned on once, also on battery, by the owner's decision of 2026-12-08. */
  lendingDefaultOn?: boolean;
  /** The app still has to tell the person that lending is on and how to turn it off. */
  lendingOnNotice?: boolean;
  /** Windows: what BitPull did about Docker's memory for this app version (dockermemory.ts, 2026-12-08). */
  dockerMemory?: import("./dockermemory.js").DockerMemoryState;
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
  /** Where videos made on the Video page are created when the person said "remember" (2026-12-10): own computers or the community. */
  videoPlacement?: "mine" | "auto" | "group" | "rented";
  /** The shared group in privacy mode, as BitPull said last time (its work never goes to Kaggle). */
  privacyGroup?: string | null;
  /** The company that allows no work on Kaggle (BitPull Business), as the server last said. */
  noKaggleCompany?: string | null;
  /** With "group": which one. */
  videoTeamId?: string;
  /** When the person said they are an adult and answer for how they use models without refusals (unfilter.ts). */
  unfilterAccepted?: string;
  /** Where group models go, in order of preference; ~/.bitpull is always the last choice. */
  modelFolders?: string[];
  /** BitPull Stretch: false when its owner does not lend the large model that runs (lent like any other by default). */
  stretchLend?: boolean;
  /** The AI in the chat: whether it may use the app, and whether its own changes need no click. */
  aiControl?: { enabled: boolean; auto: boolean };
  /** The person's own terminal in the dashboard: off until they turn it on. */
  terminal?: { enabled: boolean };
  /** Tab completion in Projects, with a small local code model (see complete.ts). */
  completion?: import("./complete.js").CompletionSaved;
  /** Which models the sub-agents of Projects and "bitpull code" work with (see submodels.ts); nothing = automatic. */
  subagents?: import("./submodels.js").SubagentSettings;
  /** Language servers in Projects (definition, references, rename…): on unless turned off. */
  lsp?: { enabled?: boolean };
  /** Content hashes of projects' .bitpull/hooks.json the person said yes to. */
  trustedHooks?: string[];
  /** Webhooks that start an agent file of a project on this computer (the address lives on bitpull.cloud). */
  hooks?: {
    id: string; name: string; folder: string; agent: string; model: string; modelName?: string; paid?: boolean; rented?: boolean; placement: "auto" | "mine"; reply?: boolean;
    /** SHA-256 of the agent file the person approved; a call with a different file waits for a new approval. */
    agentHash?: string;
    /** Set when a call found the agent file changed (or never approved): it did not run. */
    stale?: boolean;
    /** Started on BitPull's cloud (bought credits), also with this computer off; here only when the cloud cannot. */
    cloud?: boolean;
  }[];
  /** The real VS Code in Projects (VSCodium): on unless turned off; its port stays the same (its settings live per address). */
  vscode?: { enabled?: boolean; port?: number };
  /** The person's phones as screen and keyboard of this computer: off until turned on here. */
  remote?: import("./remote.js").RemoteSettings;
  /** Anonymous usage statistics: off until the person turns them on; a random id, never the account. */
  usageStats?: { enabled: boolean; install?: string };
  /** false: the app does not install the speech engine and a Whisper model by itself (default on, 2026-11-28). */
  voiceAuto?: boolean;
  /**
   * Folders where the person said "remember it": the chat's AI reads, writes and runs commands there without
   * asking each time (owner's request, 2026-11-28). Taken back with one click; never money, publishing or sudo.
   */
  aiFolderGrants?: string[];
  /** Skills that came with BitPull and the person removed: never put back (skillstore.ts). */
  skillsRemoved?: string[];
  /** BitPull's skills also in Claude Code, Codex and other agents (linked, never copied). On unless false (owner's choice, 2026-11-30). */
  skillsShare?: boolean;
  /** The version whose update reminder the person put off ("remind me later"), until their next new chat. */
  updateLater?: string | null;
  /** The desktop app installs new versions by itself when BitPull is not in use (default true; main.rs reads it too). */
  autoUpdate?: boolean;
  /** The Ollama that BitPull installed updates itself when no model is in use (default true, 2026-12-25). */
  engineAutoUpdate?: boolean;
  /** Finished videos and the media library also in BitPull Studio in the browser, by themselves (off until turned on, 2026-12-25). */
  studioSync?: boolean;
  /** The version of the desktop app that ran last, and the one just installed, until the person has read the notice. */
  seenVersion?: string;
  updatedTo?: string | null;
  /** The person's browser joined through BitPull's extension (only the token's hash), see browser.ts. */
  browserLink?: import("./browser.js").BrowserLink | null;
  /** Sites where the AI may read and act in that browser, allowed by the person one by one. */
  browserSites?: string[];
  /** Projects kept, encrypted, in BitPull's cloud to work on them from the phone with this computer off (cloudcopy.ts). */
  cloudCopies?: import("./cloudcopy.js").CloudCopySaved[];
  /** CLM decisions from other computers (own or community, a few credits) when this one has no CLM; default on. */
  clmFromNetwork?: boolean;
  /** This computer belongs to a company (BitPull Business, 2026-12-17): it answers its people. The id it had as a person's. */
  companyComputer?: { name: string; personNodeId: string };
  /** The person's company uses its computers' power together (2026-12-17): the rule the server last gave this one. */
  office?: import("./client.js").OfficeRule | null;
  /** BitPull using the computer (2026-12-17): off until the person turns it on; the model that sees the screen. */
  computerUse?: { enabled: boolean; model: string; wake?: boolean; /** Answers said aloud (2026-12-18); on unless false. */ speak?: boolean; /** Live: always listening, voice and screen to OpenAI's realtime model through BitPull, paid in credits (2026-12-18); on unless false. */ live?: boolean };
  /** Times the app tried to set the voice up by itself and failed (it stops at three). */
  voiceSetupTries?: number;
}

/**
 * Lending is on from the start, also on battery, and can be turned off (owner's decision, 2026-12-08: before, it
 * stayed off until the person turned it on). The app says so once (lendingOnNotice) with a button to turn it off.
 */
export const DEFAULT_LENDING: LendingRules = {
  enabled: true,
  paused: false,
  maxCpus: 2,
  maxMemoryMb: 4096,
  maxDiskGb: null,
  gpu: "none",
  containers: true,
  sandbox: "auto",
  models: [],
  serveModels: true,
  // Lends also while the person works (owner's decision, 2026-11-09): their own work always comes first.
  idleMinutes: 0,
  onlyOnAc: false,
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
    lendingDefaultOn: true,
    lendingOnNotice: true,
  };
}

/** Default coordinator, set at build time for the downloadable app (see apps/agent/build.mjs). */
declare const __BITPULL_COORDINATOR__: string | undefined;
const BUILT_IN_COORDINATOR = typeof __BITPULL_COORDINATOR__ === "string" ? __BITPULL_COORDINATOR__ : undefined;

/** The secrets of the settings file, sealed with the system's key store when there is one (vault.ts, 2026-12-07). */
function hasSealed(cfg: Partial<Config>): boolean {
  return [cfg.token, cfg.keys?.privateKey, cfg.boxKeys?.privateKey, cfg.remote?.priv].some(isSealed);
}
function mapSecrets(cfg: Config, f: (v: string | undefined) => string | undefined): Config {
  return {
    ...cfg,
    token: f(cfg.token),
    ...(cfg.keys ? { keys: { ...cfg.keys, privateKey: f(cfg.keys.privateKey)! } } : {}),
    ...(cfg.boxKeys ? { boxKeys: { ...cfg.boxKeys, privateKey: f(cfg.boxKeys.privateKey)! } } : {}),
    ...(cfg.remote ? { remote: { ...cfg.remote, priv: f(cfg.remote.priv) } } : {}),
  };
}

export async function loadConfig(home = bitpullHome()): Promise<Config> {
  let cfg: Config;
  try {
    // Older config files get the fields added since.
    cfg = { ...defaultConfig(), ...(JSON.parse(await readFile(configPath(home), "utf8")) as Partial<Config>) };
    // Sealed secrets are opened with the system's key; a key is made only while nothing is sealed yet.
    const vault = appVault(home);
    await vault.open(!hasSealed(cfg));
    cfg = mapSecrets(cfg, (v) => vault.open1(v));
    cfg.lending = { ...DEFAULT_LENDING, ...cfg.lending };
    // The old default of 10 minutes becomes 0 once; a value the person chose stays as it is afterwards.
    if (!cfg.idleDefaultMoved) {
      if (cfg.lending.idleMinutes === 10) cfg.lending.idleMinutes = 0;
      cfg.idleDefaultMoved = true;
    }
    // The old default of 20 GB becomes "no limit" once (owner, 2026-12-07); a size the person chose afterwards stays.
    if (!cfg.diskDefaultMoved) {
      if (cfg.lending.maxDiskGb === 20) cfg.lending.maxDiskGb = null;
      cfg.diskDefaultMoved = true;
    }
    // Owner's decision of 2026-12-08: lending on, also on battery, for those who already had BitPull too; once, and
    // the app tells them with a button to turn it off. A choice made afterwards stays.
    if (!cfg.lendingDefaultOn) {
      if (!cfg.lending.enabled || cfg.lending.onlyOnAc) cfg.lendingOnNotice = true;
      cfg.lending.enabled = true;
      cfg.lending.onlyOnAc = false;
      cfg.lendingDefaultOn = true;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    cfg = defaultConfig();
  }
  // The server's first address, on Render, is only a forwarding address now: some networks no longer find it.
  if (/^https:\/\/bitpull\.onrender\.com\/?$/.test(cfg.coordinatorUrl)) cfg.coordinatorUrl = "https://bitpull.cloud";
  if (process.env.BITPULL_COORDINATOR) cfg.coordinatorUrl = process.env.BITPULL_COORDINATOR;
  await saveConfig(cfg, home);
  // A robot's token from the environment (CI): used, never written to the file.
  const robot = process.env.BITPULL_TOKEN;
  if (robot && /^[\w-]{20,200}$/.test(robot)) {
    Object.defineProperty(cfg, "fileToken", { value: cfg.token, enumerable: false, writable: true });
    cfg.token = robot;
  }
  return cfg;
}

/**
 * Several BitPull processes share the settings file: the app, the MCP server of each AI client, the command line.
 * Each keeps its own copy in memory, so a process that saved its whole copy used to undo what another one had
 * written since (2026-12-08: the lending CPUs went back to 2, a new login was replaced by an old token). Now each copy
 * remembers what it last read or wrote (its base): on save, only what this process changed since then is written over
 * the file, and whatever another process changed meanwhile is kept, and also brought into this copy.
 */
const bases = new WeakMap<object, string>();
const seenAt = new WeakMap<object, number>();

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Three-way merge: what `mine` changed from `base` wins, everything else comes from `theirs`. Objects key by key. */
export function mergeSettings(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (same(mine, base)) return theirs;
  if (same(theirs, base) || same(theirs, mine)) return mine;
  if (isPlainObject(base) && isPlainObject(mine) && isPlainObject(theirs)) {
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(base)])) {
      const v = mergeSettings(base[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return mine;
}

/** The settings file as it is now on disk, with its secrets opened; null when there is none or it cannot be read. */
async function readSettingsFile(home: string): Promise<{ data: Config; mtime: number } | null> {
  try {
    const [text, st] = await Promise.all([readFile(configPath(home), "utf8"), stat(configPath(home))]);
    const raw = JSON.parse(text) as Config;
    const vault = appVault(home);
    await vault.open(false);
    return { data: mapSecrets(raw, (v) => vault.open1(v)), mtime: st.mtimeMs };
  } catch {
    return null;
  }
}

/** Copies the merged settings into the copy this process uses (a robot token from the environment stays in use). */
function applySettings(cfg: Config, merged: Config) {
  const robot = process.env.BITPULL_TOKEN;
  const usingRobot = !!robot && cfg.token === robot;
  const target = cfg as unknown as Record<string, unknown>;
  for (const k of Object.keys(target)) if (!(k in merged)) delete target[k];
  for (const [k, v] of Object.entries(merged)) {
    if (k === "token" && usingRobot) (cfg as { fileToken?: string }).fileToken = v as string | undefined;
    else assignInPlace(target, k, v);
  }
}

/** Objects are updated where they are (code may hold `config.lending`), everything else replaced. */
function assignInPlace(target: Record<string, unknown>, key: string, value: unknown) {
  const cur = target[key];
  if (isPlainObject(cur) && isPlainObject(value)) {
    for (const k of Object.keys(cur)) if (!(k in value)) delete cur[k];
    for (const [k, v] of Object.entries(value)) assignInPlace(cur, k, v);
  } else if (!same(cur, value)) target[key] = value;
}

/** The copy of the settings as the file would hold it (without a robot token from the environment). */
function fileView(cfg: Config): Config {
  const robot = process.env.BITPULL_TOKEN;
  return robot && cfg.token === robot ? { ...cfg, token: (cfg as { fileToken?: string }).fileToken } : { ...cfg };
}

export async function saveConfig(cfg: Config, home = bitpullHome()): Promise<void> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  let plain = fileView(cfg);
  const base = bases.get(cfg);
  if (base !== undefined) {
    const disk = await readSettingsFile(home);
    if (disk) plain = mergeSettings(JSON.parse(base), JSON.parse(JSON.stringify(plain)), disk.data) as Config;
  }
  // Secrets go to the file sealed (a value that could not be opened stays sealed as it was: never lost).
  const vault = appVault(home);
  await vault.open(!hasSealed(plain));
  const toSave = vault.available ? mapSecrets(plain, (v) => vault.seal(v)) : plain;
  await writeWhole(configPath(home), JSON.stringify(toSave, null, 2));
  if (base !== undefined) applySettings(cfg, plain);
  bases.set(cfg, JSON.stringify(plain));
  const st = await stat(configPath(home)).catch(() => null);
  if (st) seenAt.set(cfg, st.mtimeMs);
}

/**
 * Brings into this process what other BitPull processes wrote to the settings file since it last read it (a new
 * login, lending rules changed in the app), keeping what this process changed and has not saved yet.
 * True when something changed. Cheap when nothing did: one look at the file's time.
 */
export async function refreshConfig(cfg: Config, home = bitpullHome()): Promise<boolean> {
  const base = bases.get(cfg);
  if (base === undefined) return false;
  const st = await stat(configPath(home)).catch(() => null);
  if (!st || seenAt.get(cfg) === st.mtimeMs) return false;
  const disk = await readSettingsFile(home);
  if (!disk) return false;
  const before = JSON.stringify(fileView(cfg));
  const merged = mergeSettings(JSON.parse(base), JSON.parse(before), disk.data) as Config;
  applySettings(cfg, merged);
  bases.set(cfg, JSON.stringify(disk.data));
  seenAt.set(cfg, disk.mtime);
  return JSON.stringify(fileView(cfg)) !== before;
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

/** A folder above the home folder: allowing it would allow everything the person has. */
export function holdsHome(folder: string): boolean {
  const rel = relative(folder, homedir());
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Resolves a folder and checks that the user authorised it.
 * Returns the real path, or null when it is outside every authorised folder.
 */
export async function authorisedFolder(cfg: Config, folder: string): Promise<string | null> {
  const folders = cfg.folders.filter((f) => !holdsHome(f));
  // An AI names an authorised folder by its last part ("site"): the one with that name, if only one has it.
  if (folder && !/[\\/]/.test(folder) && !/^[A-Za-z]:/.test(folder) && folder !== "~") {
    const named = folders.filter((f) => f.split(/[\\/]/).filter(Boolean).pop() === folder);
    if (named.length !== 1) return null;
    folder = named[0]!;
  }
  let real: string;
  try {
    real = await realpath(folder);
  } catch {
    return null;
  }
  if (folders.some((f) => isInside(f, real))) return real;
  // A folder may have been saved under another name for the same place (a short 8.3 name on Windows, a
  // link, OneDrive): compared again by where each one really is.
  const roots = await Promise.all(folders.map((f) => realpath(f).catch(() => f)));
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
