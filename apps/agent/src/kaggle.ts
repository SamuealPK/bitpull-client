import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { gzipSync } from "node:zlib";
import { bitpullHome } from "./config.js";
import { ToolError, type AgentContext } from "./tools.js";
import { readSecretJson, writeSecretJson } from "./vault.js";

/**
 * The person's own Kaggle account as one more place to work (owner's request, 2026-12-15): Kaggle gives everybody
 * graphics cards free of charge for some hours a week, and its official API runs a Python script on them and gives the
 * files back. BitPull sends the script and the files, follows the run, brings the results here and cleans up.
 *
 * Kaggle's terms (June 22, 2025) set the limits, and the code keeps to them:
 *  - one account per person. Whose accounts are connected is the person's own responsibility (owner's decision,
 *    2026-12-15: several can be saved and the person picks one, told of the rule); BitPull never moves by itself from
 *    one to another, which would be getting round Kaggle's weekly limit;
 *  - the token is typed by the person, kept sealed on this computer, sent only to Kaggle;
 *  - so it is never part of a shared group either, where other people would use it;
 *  - "your own internal, personal, non-commercial use, and not on behalf of or for the benefit of any third party":
 *    never used for other people's jobs, groups or lending, and a model trained there is never lent for credits;
 *  - runs that start, work and end. No server, no tunnel, no computer kept open: that gets accounts closed.
 * Everything sent is private on the person's account; Kaggle (Google) can read it, which the app says before.
 */

const API = "https://api.kaggle.com/v1";
/** Kaggle stops a GPU run after 12 hours at most. */
export const KAGGLE_MAX_HOURS = 12;
/** Small files travel inside the script; from here on as a private dataset, removed at the end. */
const INLINE_MAX = 30_000;
/** A script of about 430 KB is refused with an empty "499" (seen live, 2026-12-16): the code goes with the files then. */
const CODE_INLINE_MAX = 60_000;
const SCRIPT_MAX = 900_000;
const INPUT_MAX = 20_000_000_000;

export type KaggleAccelerator = "gpu" | "tpu" | "cpu";
export type KaggleKind = "script" | "train" | "ask" | "transcribe" | "images";
export type KaggleState = "preparing" | "queued" | "running" | "saving" | "done" | "failed" | "stopped";
export interface KaggleRun {
  id: string;
  /** The one-minute test of the account: only the last one of each account is kept. */
  test?: boolean;
  title: string;
  kind: KaggleKind;
  accelerator: KaggleAccelerator;
  state: KaggleState;
  user: string;
  /** The notebook and the dataset made for this run on the person's account (private), until they are removed. */
  slug: string | null;
  dataset: string | null;
  url: string | null;
  createdAt: string;
  endedAt: string | null;
  /** Where the results are saved on this computer. */
  folder: string;
  files: string[];
  error: string | null;
  /** Whether the run may reach the internet (absent in the older ones: it could). */
  internet?: boolean;
}
export interface KaggleInput {
  name: string;
  /** A file of this computer, or its content. */
  path?: string;
  data?: Buffer;
}
interface Account {
  token: string;
  user: string;
  /** When the person said they read Kaggle's limits: personal, non-commercial use. */
  accepted: string;
  /** What the last real work said: it ran, or Kaggle refused it (and why). A connected account is not yet a working one. */
  health?: { ok: boolean; at: string; error?: string };
}
interface Accounts {
  /** The one new work goes to: chosen by the person, never changed by BitPull. */
  current: string | null;
  list: Account[];
}

const accountFile = () => join(bitpullHome(), "kaggle.json");
const runsFile = () => join(bitpullHome(), "kaggle-runs.json");
export const resultsRoot = () => join(process.env.BITPULL_KAGGLE_DIR ?? join(homedir(), "BitPull Kaggle"));

let http: typeof fetch = (...a) => fetch(...a);
let every = 20_000;
/** Tests: another Kaggle, and no waiting. */
export function kaggleForTests(f: typeof fetch | null, ms = 5) {
  http = f ?? ((...a) => fetch(...a));
  every = f ? ms : 20_000;
  following.clear();
  seen = null;
}

const accounts = async (): Promise<Accounts> => ({ current: null, ...(await readSecretJson<Partial<Accounts>>(accountFile(), {}, bitpullHome())) }) as Accounts;
const saveAccounts = (a: Accounts) => {
  seen = null;
  return writeSecretJson(accountFile(), a, bitpullHome());
};
let changing: Promise<unknown> = Promise.resolve();
/** One change of the accounts at a time: a run that ends while another account is being added never loses either. */
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const next = changing.then(fn, fn);
  changing = next.catch(() => undefined);
  return next;
}
const account = async () => {
  const a = await accounts();
  return (a.list ?? []).find((x) => x.user === a.current) ?? null;
};

// ---- Kaggle's API --------------------------------------------------------------------------------------------------

/** Kaggle's no, in its own words; for an account it finds too recent, with ours (seen live, 2026-12-15). */
const REFUSALS: [RegExp, string][] = [
  [/account is too new/i, "kaggle_account_new"],
  [/phone|verif(y|ied|ication)/i, "kaggle_phone"],
  [/session count|concurrent|maximum batch/i, "kaggle_sessions"],
  [/quota|weekly limit|hours? (left|remaining)/i, "kaggle_quota"],
];
const refusal = (message: string) => new ToolError(`${REFUSALS.find(([re]) => re.test(message))?.[1] ?? "kaggle_refused"}: ${message.slice(0, 300)}`);

async function call<T>(token: string, service: string, method: string, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await http(`${API}/${service}/${method}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "user-agent": "BitPull" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new ToolError("kaggle_offline");
  }
  // Seen live (2026-12-15): {"error":{"code":401,"message":"Unauthenticated","status":"UNAUTHENTICATED"}}.
  const answer = (await res.json().catch(() => ({}))) as { code?: number; message?: string; error?: unknown };
  const j = (answer.error && typeof answer.error === "object" ? answer.error : answer) as { code?: number; message?: string };
  if (res.status === 401) throw new ToolError("kaggle_token_invalid");
  if (res.status === 404) throw new ToolError("kaggle_not_found");
  // 499 and 408: Kaggle gave up on its own side (seen live, 2026-12-16).
  if (res.status >= 500 || res.status === 429 || res.status === 499 || res.status === 408) throw new ToolError(`kaggle_unreachable: ${res.status}`);
  if (!res.ok || (j.code ?? 0) >= 400) throw refusal(String(j.message ?? res.status));
  return answer as T;
}

/** Connects the person's account: the token is checked with Kaggle, which says whose it is. */
export async function connectKaggle(token: string, accepted: boolean) {
  // What people paste by mistake, each told apart: the fix is different.
  const t = token.trim().replace(/^["']|["']$/g, "").replace(/^KAGGLE_API_TOKEN=/, "");
  if (!t) throw new ToolError("kaggle_token_empty");
  if (t.startsWith("{")) throw new ToolError("kaggle_token_json");
  if (/^[0-9a-f]{32}$/i.test(t)) throw new ToolError("kaggle_token_legacy");
  if (!/^KGAT_[\w.-]{15,400}$/.test(t)) throw new ToolError("kaggle_token_format");
  if (!accepted) throw new ToolError("kaggle_accept_first");
  const who = await call<{ active?: boolean; username?: string }>(t, "security.OAuthService", "IntrospectToken", { token: t }).catch((err: Error) => {
    // A token Kaggle does not know is "not found" for it.
    if (/^kaggle_(not_found|refused)/.test(err.message)) throw new ToolError("kaggle_token_unknown");
    throw err;
  });
  if (!who.active || !who.username || !/^[\w-]{1,80}$/.test(who.username)) throw new ToolError("kaggle_token_unknown");
  await mkdir(bitpullHome(), { recursive: true });
  // The same account again: its token is renewed. Another: added, and used from now on.
  const user = who.username;
  await oneAtATime(async () => {
    const before = (await accounts()).list ?? [];
    await saveAccounts({ current: user, list: [...before.filter((x) => x.user !== user), { token: t, user: user, accepted: new Date().toISOString(), ...(before.find((x) => x.user === user)?.health?.ok ? { health: before.find((x) => x.user === user)!.health } : {}) }] });
  });
  return { user };
}

/** A token Kaggle's own program already left on this computer: used only when the person presses the button for it. */
export async function tokenOnComputer(): Promise<string | null> {
  const dir = process.env.KAGGLE_CONFIG_DIR ?? join(homedir(), ".kaggle");
  const t = (process.env.KAGGLE_API_TOKEN ?? (await readFile(join(dir, "access_token"), "utf8").catch(() => ""))).trim();
  return /^KGAT_[\w.-]{15,400}$/.test(t) ? t : null;
}

/** An assistant asked to connect Kaggle: the app shows the guided window once, wherever the person is. */
let setupAsked = 0;
export const askSetup = () => void (setupAsked = Date.now());
export function takeSetup(): boolean {
  const on = Date.now() - setupAsked < 10 * 60_000;
  setupAsked = 0;
  return on;
}

/** What a code means and what to do, in plain English: for assistants and the terminal (the app has 12 languages). */
export async function kaggleHelp(message: string): Promise<string | null> {
  const code = /\b((?:lab_)?kaggle_[a-z_]+)/.exec(message)?.[1];
  if (!code) return null;
  const { uiAsset } = await import("./uiassets.js");
  const words = JSON.parse(((await uiAsset("i18n/en.json").catch(() => null)) ?? Buffer.from("{}")).toString()) as Record<string, string>;
  return words[`lab.err.${code}`] ?? null;
}

/** A minute of work on Kaggle's processor (no GPU hours): does this account really run work, and reach the internet? */
/** A test of the account, also one made up to 0.1.67, which had no mark of its own. */
const isTest = (r: KaggleRun) => r.test === true || (r.kind === "script" && r.title === "BitPull test");
/** Keeps the last test of each account: the older ones say nothing more (owner's request, 2026-12-16). */
export const tidyTests = () =>
  change((list) => {
    const seenUsers = new Set<string>();
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i]!;
      if (!isTest(r)) continue;
      r.test = true;
      if (seenUsers.has(r.user) && !active(r)) list.splice(i, 1);
      seenUsers.add(r.user);
    }
  });
export async function testKaggle(): Promise<KaggleRun> {
  const { user } = await connected();
  // Pressed twice: the test already under way is the answer.
  const going = (await kaggleRuns()).find((r) => isTest(r) && r.user === user && active(r));
  if (going) return going;
  const run = await startKaggle({ test: true, folder: join(bitpullHome(), "kaggle-test", user), kind: "script", title: "BitPull test", internet: true, accelerator: "cpu", maxHours: 0.2, code: 'import urllib.request\nurllib.request.urlopen("https://pypi.org/simple/pip/", timeout=30).read(100)\nopen("ok.txt", "w").write("ok")\n' });
  await tidyTests();
  return run;
}

/** Refusals that are about the account itself, not about one piece of work. */
const ACCOUNT_FAULT = /^kaggle_(account_new|phone|token_invalid|token_unknown)/;
/** Written down after each real work: what agents and the panel say about the account comes from here. */
function note(user: string, ok: boolean, error?: string): Promise<unknown> {
  return oneAtATime(async () => {
    const a = await accounts();
    const x = (a.list ?? []).find((y) => y.user === user);
    if (!x) return;
    x.health = { ok, at: new Date().toISOString(), ...(error ? { error: error.slice(0, 400) } : {}) };
    await saveAccounts(a);
    seen = null;
  }).catch(() => undefined);
}

export type KaggleAccountState = { state: "none" | "untested" | "works" | "blocked" | "unknown"; user: string | null; gpuLeft: number | null; tpuLeft: number | null; at: string | null; error: string | null };
let seen: { at: number; value: KaggleAccountState } | null = null;
let looking: Promise<KaggleAccountState> | null = null;
/** Whether there is an account that really works, and its hours; asked to Kaggle at most every 5 minutes. */
export async function kaggleState(maxAgeMs = 300_000): Promise<KaggleAccountState> {
  if (seen && Date.now() - seen.at < maxAgeMs) return seen.value;
  looking ??= (async () => {
    const s = await kaggleStatus();
    const a = await account();
    const none: KaggleAccountState = { state: "none", user: null, gpuLeft: null, tpuLeft: null, at: null, error: null };
    if (!s.connected || !a) return none;
    const base = { user: a.user, gpuLeft: s.quota?.gpu?.left ?? null, tpuLeft: s.quota?.tpu?.left ?? null, at: a.health?.at ?? null };
    const problem = "problem" in s ? (s.problem ?? null) : null;
    if (problem) return { ...base, state: ACCOUNT_FAULT.test(problem) ? "blocked" : "unknown", error: problem } satisfies KaggleAccountState;
    if (!a.health) return { ...base, state: "untested", error: null } satisfies KaggleAccountState;
    return { ...base, state: a.health.ok ? "works" : "blocked", error: a.health.error ?? null } satisfies KaggleAccountState;
  })().finally(() => (looking = null));
  const value = await looking;
  seen = { at: Date.now(), value };
  return value;
}

/** The same in a line for the agents' instructions, at every step; never waits long for Kaggle. */
/** What Kaggle's own rules leave out (kaggle.com/aup, read on 2026-12-23): said to agents wherever Kaggle is proposed. */
const KAGGLE_NOT = " Blender (bpy) or other rendering there only when the person said it is for data science or AI, such as pictures to train a model: Kaggle's rules leave out the rest, it already ended a Blender work by itself, and the account could be closed; tell them so first. Never send again a work Kaggle ended, and never propose Kaggle for an ordinary video: use their own computers, a group's, or a rented graphics card.";
export async function kaggleForAgents(): Promise<string> {
  const late = new Promise<null>((r) => setTimeout(() => r(null), 2500).unref?.());
  const k = (await Promise.race([kaggleState().catch(() => null), late])) ?? seen?.value ?? null;
  const day = (at: string | null) => (at ? ` on ${at.slice(0, 10)}` : "");
  if (!k) return "Kaggle (free graphics cards of the person's own account): its state is not known right now; check with the Kaggle actions before counting on it.";
  if (k.state === "none") return "Kaggle (free graphics cards of the person's own account): NO account connected, so kaggle_run cannot work. When free graphics cards would really help, say so once and offer kaggle_connect, which opens a guided window; never ask for the token.";
  const left = k.gpuLeft === null ? "" : ` Free hours left this week: graphics cards ${k.gpuLeft}${k.tpuLeft === null ? "" : `, TPU ${k.tpuLeft}`}.${k.gpuLeft <= 0 ? " No graphics card hours: only accelerator cpu or tpu." : ""}`;
  if (k.state === "works") return `Kaggle (free graphics cards of the person's own account): an account is connected and WORKS (last work ran${day(k.at)}).${left} Use kaggle_run for heavy Python work (training, many files, models): it starts and ends, 12 hours at most, only for the person's own non-commercial work, and they approve each time.${KAGGLE_NOT}`;
  if (k.state === "untested") return `Kaggle (free graphics cards of the person's own account): an account is connected but has NOT run any work yet, so it is not known whether Kaggle lets it.${left} Say so if you propose it; the first kaggle_run will tell.${KAGGLE_NOT}`;
  const why = `${(await kaggleHelp(k.error ?? "").catch(() => null)) ?? k.error ?? ""}`;
  if (k.state === "blocked" && /^kaggle_no_internet/.test(k.error ?? "")) return `Kaggle (free graphics cards of the person's own account): an account is connected, but its work has no internet and no graphics card until the person verifies their phone on Kaggle. ${why} Do not plan on it until then; tell the person once.`;
  if (k.state === "blocked") return `Kaggle (free graphics cards of the person's own account): an account is connected but does NOT work: Kaggle refused it${day(k.at)}. ${why} Do not plan on it; tell the person, and try again only if they ask.`;
  return `Kaggle (free graphics cards of the person's own account): an account is connected, but Kaggle does not answer now. ${why}`;
}

/** For the computer's setup list: the accounts saved and what is missing on the one in use. Never asks Kaggle: it is drawn often. */
export async function kaggleSummary(): Promise<{ users: string[]; problem: string | null }> {
  const a = await accounts();
  const now = (a.list ?? []).find((x) => x.user === a.current);
  return { users: (a.list ?? []).map((x) => x.user), problem: now?.health && !now.health.ok ? (/^kaggle_[a-z_]+/.exec(now.health.error ?? "")?.[0] ?? "kaggle_refused") : null };
}

/** Forgets the account in use; the next one saved, if any, takes its place. */
export const disconnectKaggle = () => oneAtATime(async () => {
  const a = await accounts();
  if ((await kaggleRuns()).some((r) => active(r) && r.user === a.current)) throw new ToolError("kaggle_busy");
  const list = (a.list ?? []).filter((x) => x.user !== a.current);
  seen = null;
  if (!list.length) await rm(accountFile(), { force: true });
  else await saveAccounts({ current: list[0]!.user, list });
});

/** The person picks which of their saved accounts new work goes to. Work already sent stays with its own. */
export const useKaggle = (user: string) => oneAtATime(async () => {
  const a = await accounts();
  if (!(a.list ?? []).some((x) => x.user === user)) throw new ToolError("kaggle_other_account");
  await saveAccounts({ ...a, current: user });
  return { user };
});

async function connected(): Promise<{ token: string; user: string }> {
  const a = await account();
  if (!a) throw new ToolError("kaggle_not_connected");
  return { token: a.token, user: a.user };
}
/** The account a run was sent with, also when another is in use now. */
async function accountOf(run: KaggleRun): Promise<string> {
  const a = ((await accounts()).list ?? []).find((x) => x.user === run.user);
  if (!a) throw new ToolError("kaggle_other_account");
  return a.token;
}

/** "5400s" or "5400.5s" (how Kaggle writes a length of time) in hours. */
const hours = (v: unknown) => {
  const s = typeof v === "number" ? v : Number.parseFloat(String(v ?? ""));
  return Number.isFinite(s) ? Math.round((s / 3600) * 10) / 10 : null;
};

/** Who is connected and the free hours left this week, as Kaggle counts them. */
export async function kaggleStatus() {
  const a = await account();
  if (!a) return { connected: false as const, user: null, quota: null, users: [] as string[] };
  const users = ((await accounts()).list ?? []).map((x) => x.user);
  type Quota = { timeUsed?: string; totalTimeAllowed?: string };
  const q = await call<{ gpuQuota?: Quota; tpuQuota?: Quota; quotaRefreshTime?: string }>(a.token, "kernels.KernelsApiService", "GetAcceleratorQuotaStatistics", {}).catch((err: Error) => ({ error: err.message }));
  if ("error" in q) return { connected: true as const, user: a.user, users, quota: null, problem: q.error };
  const of = (x?: Quota) => {
    const total = hours(x?.totalTimeAllowed);
    return total === null ? null : { total, left: Math.max(0, Math.round((total - (hours(x?.timeUsed) ?? 0)) * 10) / 10) };
  };
  return { connected: true as const, user: a.user, users, quota: { gpu: of(q.gpuQuota), tpu: of(q.tpuQuota), renews: q.quotaRefreshTime ?? null } };
}

// ---- the runs, kept in a file: they go on at Kaggle while BitPull is closed ------------------------------------------

const active = (r: KaggleRun) => ["preparing", "queued", "running", "saving"].includes(r.state);
/** Runs being sent by this process: never taken for interrupted ones. */
const launching = new Set<string>();
let writing: Promise<unknown> = Promise.resolve();
export async function kaggleRuns(): Promise<KaggleRun[]> {
  try {
    return JSON.parse(await readFile(runsFile(), "utf8")) as KaggleRun[];
  } catch {
    return [];
  }
}
/** One change at a time: two runs that end together never overwrite each other. */
function change<T>(fn: (list: KaggleRun[]) => T): Promise<T> {
  const next = writing.then(async () => {
    const list = await kaggleRuns();
    const out = fn(list);
    await mkdir(bitpullHome(), { recursive: true });
    await writeFile(`${runsFile()}.part`, JSON.stringify(list.slice(-100), null, 2), { mode: 0o600 });
    await rename(`${runsFile()}.part`, runsFile());
    return out;
  });
  writing = next.catch(() => undefined);
  return next;
}
const patch = (id: string, p: Partial<KaggleRun>) =>
  change((list) => {
    const r = list.find((x) => x.id === id);
    // What the person stopped stays stopped, whatever was on its way.
    if (!r || (r.state === "stopped" && p.state && p.state !== "stopped")) return r ?? null;
    return Object.assign(r, p);
  });

// ---- starting --------------------------------------------------------------------------------------------------------

export const PACKAGE = /^[A-Za-z0-9][\w.-]*(\[[\w,.-]+\])?([=<>~!]=?[\w.*+-]+)?$/;
const safeName = (s: string, taken: Set<string>) => {
  const clean = basename(s.replace(/\\/g, "/")).replace(/[^\p{L}\p{N}._ -]/gu, "_").replace(/^\.+/, "") || "file";
  let name = clean;
  for (let i = 2; taken.has(name); i++) name = `${i}-${clean}`;
  taken.add(name);
  return name;
};

/** What runs on Kaggle: it puts the files in place, installs the packages, runs the script, and fails if it fails. */
export function wrapper(spec: { code: string; packages: string[]; files: Record<string, string>; env?: Record<string, string> }): string {
  const sealed = gzipSync(Buffer.from(JSON.stringify(spec))).toString("base64");
  return `# Made by BitPull (https://bitpull.cloud) for the owner of this account. Private; removed when the results are home.
import base64, glob, gzip, json, os, subprocess, sys
spec = json.loads(gzip.decompress(base64.b64decode("${sealed}")))
work, out = "/tmp/bitpull", "/kaggle/working"
inp = os.path.join(work, "input")
os.makedirs(inp, exist_ok=True)
os.makedirs(out, exist_ok=True)
for name, data in spec["files"].items():
    with open(os.path.join(inp, name), "wb") as f:
        f.write(base64.b64decode(data))
for mark in glob.glob("/kaggle/input/**/bitpull-input.json", recursive=True):
    with open(mark) as f:
        for stored, name in json.load(f).items():
            os.symlink(os.path.join(os.path.dirname(mark), stored), os.path.join(inp, name))
if spec["packages"]:
    print("BITPULL installing", *spec["packages"], flush=True)
    subprocess.run([sys.executable, "-m", "pip", "install", "-q", *spec["packages"]], check=True)
main = os.path.join(work, "main.py")
with open(main, "w") as f:
    f.write(spec["code"])
env = dict(os.environ, BITPULL_INPUT=inp, BITPULL_OUTPUT=out, PYTHONUNBUFFERED="1", TOKENIZERS_PARALLELISM="false", **spec.get("env", {}))
print("BITPULL running", flush=True)
sys.exit(subprocess.run([sys.executable, main], cwd=out, env=env).returncode)
`;
}

/**
 * Whether a script reaches for the network (2026-12-16: internet is on only when the work needs it, so that code and
 * data sent to Kaggle cannot leave it by mistake). When in doubt it is on; the person or the agent can say it.
 */
const NETWORK = /https?:\/\/|from_pretrained|snapshot_download|hf_hub|huggingface|load_dataset|kagglehub|torch\.hub|urllib|requests|httpx|aiohttp|urlopen|socket|wget|curl|\bgit\b|\bpip\b|\buv\b|\bapt\b|gdown|boto3|ftplib|paramiko|download\s*=\s*True|\.download\(|pretrained\s*=|weights\s*=/i;
export const needsInternet = (code: string, packages: string[] = []) => packages.length > 0 || NETWORK.test(code);

/** A shared group of the person keeps its members' work on their own computers: then nothing goes to Kaggle. */
export async function kaggleAllowed(ctx: Pick<AgentContext, "config" | "client">) {
  if (!ctx.config.token) return;
  // When BitPull does not answer, what it said last time counts.
  const name = await ctx.client.teams().then(
    ({ teams }) => {
      ctx.config.noKaggleCompany = (teams ?? []).find((x) => x.rules?.noKaggle)?.name ?? null;
      return (ctx.config.privacyGroup = (teams ?? []).find((x) => x.rules?.privacy)?.name ?? null);
    },
    () => ctx.config.privacyGroup ?? null,
  );
  const t = name ? { name } : null;
  if (t) throw new ToolError(`kaggle_group_privacy: ${t.name}`);
  if (ctx.config.noKaggleCompany) throw new ToolError(`kaggle_company: ${ctx.config.noKaggleCompany}`);
}

export interface KaggleStart {
  kind: KaggleKind;
  /** Internet inside the run; by default only when the code or its packages need it. */
  internet?: boolean;
  title: string;
  /** Python. It reads the folder in BITPULL_INPUT and writes the results in BITPULL_OUTPUT (also the current folder). */
  code: string;
  inputs?: KaggleInput[];
  packages?: string[];
  env?: Record<string, string>;
  accelerator?: KaggleAccelerator;
  maxHours?: number;
  folder?: string;
  test?: boolean;
}

export async function startKaggle(o: KaggleStart): Promise<KaggleRun> {
  const { token, user } = await connected();
  const packages = o.packages ?? [];
  if (packages.length > 30 || packages.some((p) => !PACKAGE.test(p))) throw new ToolError("kaggle_bad_package");
  if (!o.code.trim()) throw new ToolError("kaggle_no_code");
  const sizes = await Promise.all((o.inputs ?? []).map(async (f) => f.data?.length ?? (await stat(f.path!).then((s) => (s.isFile() ? s.size : -1), () => -1))));
  if (sizes.some((s) => s < 0)) throw new ToolError("kaggle_file_not_found");
  const total = sizes.reduce((a, b) => a + b, 0);
  if (total > INPUT_MAX) throw new ToolError("kaggle_too_large");
  // No hours left: said now, before anything is sent (Kaggle would refuse it after the upload).
  const chip = o.accelerator ?? "gpu";
  if (chip !== "cpu") {
    const left = (await kaggleStatus().catch(() => null))?.quota?.[chip]?.left;
    if (left !== undefined && left !== null && left < 0.1) throw new ToolError("kaggle_quota");
  }
  const id = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
  const run: KaggleRun = {
    id, ...(o.test ? { test: true } : {}), kind: o.kind, title: o.title.slice(0, 120) || o.kind, accelerator: o.accelerator ?? "gpu", state: "preparing", user, slug: null, dataset: null, url: null, internet: o.internet ?? needsInternet(o.code, packages),
    createdAt: new Date().toISOString(), endedAt: null, folder: o.folder ?? join(resultsRoot(), `${new Date().toISOString().slice(0, 10)} ${o.kind} ${id.slice(-6)}`), files: [], error: null,
  };
  launching.add(id);
  await change((list) => void list.push(run));
  void launch(run, token, o, total <= INLINE_MAX, packages)
    .finally(() => launching.delete(id))
    .then(() => followKaggle(run.id))
    .catch(async (err: Error) => {
      if (ACCOUNT_FAULT.test(err.message)) await note(user, false, err.message);
      await cleanUp(token, (await kaggleRuns()).find((x) => x.id === id) ?? run);
      await patch(id, { state: "failed", error: err.message.slice(0, 400), endedAt: new Date().toISOString() });
    });
  return run;
}

async function launch(run: KaggleRun, token: string, o: KaggleStart, inline: boolean, packages: string[]) {
  const taken = new Set<string>();
  const inputs = (o.inputs ?? []).map((f) => ({ ...f, name: safeName(f.name, taken) }));
  let code = o.code;
  if (code.length > CODE_INLINE_MAX) {
    const name = safeName("bitpull-main.py", taken);
    inputs.push({ name, data: Buffer.from(code) });
    code = `import os\npath = os.path.join(os.environ["BITPULL_INPUT"], ${JSON.stringify(name)})\nexec(compile(open(path, encoding="utf-8").read(), path, "exec"))\n`;
    inline = false;
  }
  const files: Record<string, string> = {};
  if (inline) for (const f of inputs) files[f.name] = (f.data ?? (await readFile(f.path!))).toString("base64");
  const text = wrapper({ code, packages, files, env: o.env });
  if (text.length > SCRIPT_MAX) throw new ToolError("kaggle_code_too_large");
  if (!inline) {
    // Neutral names: Kaggle unpacks archives and may change names; the list gives them back inside the run.
    const slug = `bitpull-data-${run.id}`;
    const names = Object.fromEntries(inputs.map((f, i) => [`f${i}.bin`, f.name]));
    const tokens = [await upload(token, "bitpull-input.json", Buffer.from(JSON.stringify(names)))];
    for (const [i, f] of inputs.entries()) {
      await stillWanted(run.id);
      tokens.push(await upload(token, `f${i}.bin`, f.data ?? f.path!));
    }
    await patch(run.id, { dataset: slug });
    const made = await call<{ error?: string; status?: string }>(token, "datasets.DatasetApiService", "CreateDataset", { title: slug, slug, ownerSlug: run.user, licenseName: "other", isPrivate: true, files: tokens.map((t) => ({ token: t })) });
    if (made.error) throw refusal(made.error);
    for (let i = 0; ; i++) {
      await stillWanted(run.id);
      // Right after it is made Kaggle may not know it yet.
      const s = await call<{ status?: string }>(token, "datasets.DatasetApiService", "GetDatasetStatus", { ownerSlug: run.user, datasetSlug: slug }).catch((err: Error) => {
        if (/kaggle_(not_found|unreachable|offline|refused)/.test(err.message)) return { status: "" };
        throw err;
      });
      if (s.status === "READY") break;
      if (s.status === "FAILED" || s.status === "DELETED" || i > 180) throw new ToolError("kaggle_files_failed");
      await wait(Math.min(every, 10_000));
    }
  }
  await stillWanted(run.id);
  const slug = `bitpull-${o.kind}-${run.id}`;
  const timeout = Math.round(Math.min(KAGGLE_MAX_HOURS, Math.max(0.1, o.maxHours ?? KAGGLE_MAX_HOURS)) * 3600);
  // Written down before asking: if the answer is lost, the run can still be found and removed.
  await patch(run.id, { slug });
  const save = () => call<{ url?: string; error?: string; invalidDatasetSources?: string[] }>(token, "kernels.KernelsApiService", "SaveKernel", {
    slug: `${run.user}/${slug}`,
    newTitle: slug,
    text,
    language: "python",
    kernelType: "script",
    isPrivate: true,
    enableInternet: run.internet !== false,
    enableGpu: run.accelerator === "gpu",
    enableTpu: run.accelerator === "tpu",
    ...(run.accelerator === "gpu" ? { machineShape: "NvidiaTeslaT4" } : run.accelerator === "tpu" ? { machineShape: "TpuV5E8" } : {}),
    datasetDataSources: inline ? [] : [`${run.user}/bitpull-data-${run.id}`],
    sessionTimeoutSeconds: timeout,
  });
  const saved = await save().catch(async (err: Error) => {
    if (!/^kaggle_(unreachable|offline)/.test(err.message)) throw err;
    // A moment's trouble at Kaggle: once more, unless it did take the work.
    await wait(Math.min(every, 10_000));
    await stillWanted(run.id);
    const there = await call(token, "kernels.KernelsApiService", "GetKernelSessionStatus", { userName: run.user, kernelSlug: slug }).then(() => true, () => false);
    return there ? {} as Awaited<ReturnType<typeof save>> : save();
  });
  if (saved.error) throw refusal(saved.error);
  if (saved.invalidDatasetSources?.length) throw new ToolError("kaggle_files_failed");
  const url = saved.url && /^https:\/\/(www\.)?kaggle\.com\//.test(saved.url) ? saved.url : `https://www.kaggle.com/code/${run.user}/${slug}`;
  await patch(run.id, { state: "queued", url });
  await stillWanted(run.id);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function stillWanted(id: string) {
  if ((await kaggleRuns()).find((x) => x.id === id)?.state === "stopped") throw new ToolError("kaggle_stopped");
}

/** One file to Kaggle's storage; the token it answers goes in the dataset. */
async function upload(token: string, name: string, from: Buffer | string): Promise<string> {
  const size = typeof from === "string" ? (await stat(from)).size : from.length;
  const start = await call<{ token?: string; createUrl?: string }>(token, "blobs.BlobApiService", "StartBlobUpload", { type: "DATASET", name, contentLength: size, lastModifiedEpochSeconds: Math.floor(Date.now() / 1000) });
  if (!start.token || !start.createUrl || !start.createUrl.startsWith("https://")) throw new ToolError("kaggle_files_failed");
  const fh = typeof from === "string" ? await open(from) : null;
  try {
    const body = fh ? (Readable.toWeb(fh.createReadStream()) as unknown as BodyInit) : new Uint8Array(from as Buffer);
    const res = await http(start.createUrl, { method: "PUT", headers: { "content-length": String(size) }, body, ...(fh ? { duplex: "half" } : {}) } as RequestInit).catch(() => null);
    if (!res?.ok) throw new ToolError("kaggle_files_failed");
  } finally {
    await fh?.close().catch(() => undefined);
  }
  return start.token;
}

// ---- following -------------------------------------------------------------------------------------------------------

const following = new Map<string, Promise<KaggleRun>>();

/** Waits for a run to end and brings its results home; asked twice, it is the same wait. */
export function followKaggle(id: string): Promise<KaggleRun> {
  let p = following.get(id);
  if (!p) {
    p = follow(id).finally(() => following.delete(id));
    following.set(id, p);
  }
  return p;
}

async function follow(id: string): Promise<KaggleRun> {
  let refused = 0;
  for (;;) {
    const run = (await kaggleRuns()).find((x) => x.id === id);
    if (!run) throw new ToolError("kaggle_not_found");
    if (!active(run)) return run;
    if (run.state === "preparing") {
      // Its files are still going up (startKaggle moves it on).
      await wait(every);
      continue;
    }
    try {
      const token = await accountOf(run);
      const s = await call<{ status?: string; failureMessage?: string }>(token, "kernels.KernelsApiService", "GetKernelSessionStatus", { userName: run.user, kernelSlug: run.slug });
      const status = s.status ?? "QUEUED";
      if (status === "RUNNING" && run.state !== "running") await patch(id, { state: "running" });
      if (status === "COMPLETE" || status === "ERROR" || status.startsWith("CANCEL")) {
        if (status === "COMPLETE") await patch(id, { state: "saving" });
        const { files, log } = await bringHome(token, run, status === "COMPLETE");
        await patch(id, { state: status === "COMPLETE" ? "done" : "failed", files, endedAt: new Date().toISOString(), error: status === "COMPLETE" ? null : reason(s.failureMessage, log, status).replace(/^kaggle_no_internet/, run.internet === false ? "kaggle_internet_off" : "kaggle_no_internet") });
        // It ran, whatever the script did: the account works (without internet it does not, for most work).
        const ended = (await kaggleRuns()).find((x) => x.id === id);
        await note(run.user, !/^kaggle_no_internet/.test(ended?.error ?? ""), /^kaggle_no_internet/.test(ended?.error ?? "") ? ended!.error! : undefined);
        await cleanUp(token, run);
        continue;
      }
      refused = 0;
    } catch (err) {
      // Removed from the website by the person, or another account: it will never end. Anything else is tried again.
      const code = (err as Error).message;
      if (/^kaggle_(not_found|other_account|unsafe_file)/.test(code) || (/^kaggle_(refused|token_invalid|not_connected)/.test(code) && ++refused > 180)) await patch(id, { state: "failed", error: code, endedAt: new Date().toISOString() });
    }
    await wait(every);
  }
}

/** The log without what Kaggle's own machinery writes after the work ended (seen live, 2026-12-16): it hid the real error. */
export const ownLines = (log: string): string[] => {
  const lines = log.trim().split("\n");
  const end = lines.findIndex((l) => /^\[NbConvertApp\]|dist-packages\/(mistune|nbconvert)[./].*Warning/.test(l));
  return (end > 0 ? lines.slice(0, end) : lines).filter((l) => l.trim());
};

/** Why it failed, in the words of the run: Kaggle's message, then the last lines written. */
function reason(message: string | undefined, log: string, status: string): string {
  const tail = ownLines(log).slice(-6).join("\n").slice(-700);
  // The phone is not verified: nothing in the log helps the person more than our own words.
  if (/Temporary failure in name resolution|Name or service not known|Network is unreachable/i.test(log)) return "kaggle_no_internet";
  return `kaggle_run_failed: ${[message || (status.startsWith("CANCEL") ? "cancelled on Kaggle" : ""), tail].filter(Boolean).join("\n") || "no message"}`;
}

/** Kaggle's log is a list of {stream_name, data}; a plain text is taken as it is. */
export function logText(raw: string | undefined): string {
  if (!raw) return "";
  try {
    const list = JSON.parse(raw) as { data?: string }[];
    if (Array.isArray(list)) return list.map((x) => x.data ?? "").join("");
  } catch {
    /* plain text */
  }
  return raw;
}

async function bringHome(token: string, run: KaggleRun, withFiles: boolean) {
  await mkdir(run.folder, { recursive: true });
  const files: string[] = [];
  let log = "";
  let pageToken: string | undefined;
  do {
    const page = await call<{ files?: { url?: string; fileName?: string }[]; log?: string; nextPageToken?: string }>(token, "kernels.KernelsApiService", "ListKernelSessionOutput", { userName: run.user, kernelSlug: run.slug, pageSize: 100, ...(pageToken ? { pageToken } : {}) });
    log ||= logText(page.log);
    for (const f of withFiles ? (page.files ?? []) : []) {
      if (!f.url?.startsWith("https://") || !f.fileName) continue;
      // The names come from the run: they never leave the results' folder.
      const parts = f.fileName.split("/");
      if (parts.some((p) => !p || p === "." || p === ".." || /[\\:\0]/.test(p))) throw new ToolError("kaggle_unsafe_file");
      const to = join(run.folder, ...parts);
      await mkdir(join(to, ".."), { recursive: true });
      const res = await http(f.url);
      if (!res.ok || !res.body) throw new ToolError("kaggle_unreachable");
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(`${to}.part`));
      const want = Number(res.headers.get("content-length") ?? 0);
      if (want && !res.headers.get("content-encoding") && (await stat(`${to}.part`)).size !== want) throw new ToolError("kaggle_unreachable");
      await rename(`${to}.part`, to);
      files.push(f.fileName);
    }
    pageToken = page.nextPageToken || undefined;
  } while (pageToken);
  if (log) await writeFile(join(run.folder, "kaggle-log.txt"), log);
  // Pictures made by a model say so, like every picture BitPull makes.
  if (run.kind === "images") {
    const { markFile } = await import("./aimark.js");
    for (const f of files) await markFile(join(run.folder, f));
  }
  return { files, log };
}

/** Nothing stays on the person's account: the notebook and the files sent for it are removed. */
async function cleanUp(token: string, run: KaggleRun) {
  if (run.slug) await call(token, "kernels.KernelsApiService", "DeleteKernel", { userName: run.user, kernelSlug: run.slug }).catch(() => undefined);
  if (run.dataset) await call(token, "datasets.DatasetApiService", "DeleteDataset", { ownerSlug: run.user, datasetSlug: run.dataset }).catch(() => undefined);
}

export async function stopKaggle(id: string): Promise<KaggleRun> {
  const run = (await kaggleRuns()).find((x) => x.id === id);
  if (!run) throw new ToolError("kaggle_not_found");
  if (!active(run)) return run;
  const token = await accountOf(run);
  const stopped = await patch(id, { state: "stopped", endedAt: new Date().toISOString() });
  await cleanUp(token, stopped ?? run);
  return stopped ?? run;
}

/** Takes an ended run off the list; its results stay on the computer. */
export const forgetKaggle = (id: string) =>
  change((list) => {
    const i = list.findIndex((x) => x.id === id && !active(x));
    if (i >= 0) list.splice(i, 1);
  });

/** When the app starts: the runs still at Kaggle are followed again; one whose files were going up cannot go on. */
export async function resumeKaggle() {
  if ((await kaggleRuns()).some(isTest)) await tidyTests();
  const list = (await kaggleRuns()).filter(active);
  if (!list.length) return;
  for (const r of list) {
    if (following.has(r.id) || launching.has(r.id)) continue;
    if (r.state === "preparing") {
      const token = await accountOf(r).catch(() => "");
      if (token) await cleanUp(token, r);
      await patch(r.id, { state: "failed", error: "kaggle_interrupted", endedAt: new Date().toISOString() });
    } else void followKaggle(r.id).catch(() => undefined);
  }
}

// ---- ready-made work -------------------------------------------------------------------------------------------------

export const KAGGLE_ASK_MODEL = "Qwen/Qwen2.5-14B-Instruct";

/** Many questions to an open model, one per line: too slow on many computers, minutes on a graphics card. */
const ASK = `import json, os, torch
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
name = os.environ["BITPULL_MODEL"]
with open(os.path.join(os.environ["BITPULL_INPUT"], "questions.txt"), encoding="utf-8") as f:
    questions = [q.strip() for q in f if q.strip()]
tok = AutoTokenizer.from_pretrained(name, padding_side="left")
tok.pad_token = tok.pad_token or tok.eos_token
model = AutoModelForCausalLM.from_pretrained(name, device_map="auto", quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float16))
system = os.environ.get("BITPULL_SYSTEM", "")
with open("answers.jsonl", "w", encoding="utf-8") as rows, open("answers.md", "w", encoding="utf-8") as page:
    for i in range(0, len(questions), 4):
        part = questions[i:i + 4]
        chats = [([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": q}] for q in part]
        x = tok([tok.apply_chat_template(c, tokenize=False, add_generation_prompt=True) for c in chats], return_tensors="pt", padding=True, add_special_tokens=False).to(model.device)
        y = model.generate(**x, max_new_tokens=1024, do_sample=False)
        for q, a in zip(part, tok.batch_decode(y[:, x["input_ids"].shape[1]:], skip_special_tokens=True)):
            rows.write(json.dumps({"question": q, "answer": a.strip()}, ensure_ascii=False) + "\\n")
            page.write("## " + q + "\\n\\n" + a.strip() + "\\n\\n")
        print(f"BITPULL {min(i + 4, len(questions))}/{len(questions)}", flush=True)
`;

const TRANSCRIBE = `import os
from faster_whisper import WhisperModel
model = WhisperModel("large-v3", device="cuda", compute_type="float16")
stamp = lambda s: "%02d:%02d:%02d,%03d" % (s // 3600, s % 3600 // 60, s % 60, int(s * 1000) % 1000)
folder = os.environ["BITPULL_INPUT"]
for name in sorted(os.listdir(folder)):
    parts, info = model.transcribe(os.path.join(folder, name), vad_filter=True)
    base = os.path.splitext(name)[0]
    with open(base + ".txt", "w", encoding="utf-8") as text, open(base + ".srt", "w", encoding="utf-8") as subs:
        for i, p in enumerate(parts, 1):
            text.write(p.text.strip() + "\\n")
            subs.write(f"{i}\\n{stamp(p.start)} --> {stamp(p.end)}\\n{p.text.strip()}\\n\\n")
    print("BITPULL done", name, info.language, flush=True)
`;

const IMAGES = `import os, torch
from diffusers import AutoPipelineForText2Image
pipe = AutoPipelineForText2Image.from_pretrained("stabilityai/stable-diffusion-xl-base-1.0", torch_dtype=torch.float16, variant="fp16", use_safetensors=True).to("cuda")
pipe.enable_vae_slicing()
with open(os.path.join(os.environ["BITPULL_INPUT"], "prompts.txt"), encoding="utf-8") as f:
    prompts = [p.strip() for p in f if p.strip()]
for i, p in enumerate(prompts, 1):
    pipe(prompt=p, num_inference_steps=30).images[0].save(f"{i:03d}.png")
    print(f"BITPULL {i}/{len(prompts)}", flush=True)
`;

const linesOf = (text: string, max: number) => {
  const list = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  if (!list.length) throw new ToolError("kaggle_nothing_to_do");
  if (list.length > max) throw new ToolError("kaggle_too_many");
  return list.join("\n");
};

/** The ready-made kinds, as the page, the assistants and the command line ask for them. */
export async function startReadyMade(o: { kind: "ask" | "transcribe" | "images"; text?: string; system?: string; model?: string; inputs?: KaggleInput[]; title?: string }): Promise<KaggleRun> {
  if (o.kind === "transcribe") {
    if (!o.inputs?.length) throw new ToolError("kaggle_nothing_to_do");
    return startKaggle({ kind: "transcribe", title: o.title ?? o.inputs.map((x) => x.name).join(", "), code: TRANSCRIBE, inputs: o.inputs, packages: ["faster-whisper"] });
  }
  if (o.kind === "images") {
    const prompts = linesOf(o.text ?? "", 200);
    const { refuseImagePrompt } = await import("./imagesafety.js");
    if (prompts.split("\n").some((p) => refuseImagePrompt(p))) throw new ToolError("kaggle_image_refused");
    const run = await startKaggle({ kind: "images", title: o.title ?? prompts.split("\n")[0]!, code: IMAGES, inputs: [{ name: "prompts.txt", data: Buffer.from(prompts) }], packages: ["diffusers", "accelerate", "safetensors"] });
    return run;
  }
  const model = o.model || KAGGLE_ASK_MODEL;
  if (!/^[\w.-]+\/[\w.-]+$/.test(model)) throw new ToolError("lab_bad_repo");
  const questions = linesOf(o.text ?? "", 2000);
  return startKaggle({ kind: "ask", title: o.title ?? questions.split("\n")[0]!, code: ASK, inputs: [{ name: "questions.txt", data: Buffer.from(questions) }], packages: ["bitsandbytes", "accelerate"], env: { BITPULL_MODEL: model, ...(o.system ? { BITPULL_SYSTEM: o.system.slice(0, 4000) } : {}) } });
}
