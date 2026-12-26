import type { DomainState, GpuClass, GroupModel, SiteVersion } from "@bitpull/core";
import type { Manifest, SignedRelease } from "@bitpull/core";

/** A "Make it realistic" run on BitPull Studio, as the server says it is going. */
export interface RemakeView { id: string; status: string; model: string; cap: number; estimate: number; spent?: number; error: string | null; scenes: { id: string; status: string; url: string | null; tries: number; note: string | null; error: string | null }[]; done: number; total: number }

export interface AiModel {
  id: string;
  name: string;
  provider: string;
  modality: "chat" | "image" | "video" | "model3d";
  /** 3D models: credits for one model (2026-12-11). */
  creditsPerModel?: number;
  /** Offered by itself when its provider published it: chosen by a person, not by the automatic choices. */
  byItself?: boolean;
  /** Higher prices from a certain length of text. */
  longTexts?: { overTokens: number; creditsPerMillionInputTokens: number; creditsPerMillionOutputTokens: number }[];
  creditsPerMillionInputTokens?: number;
  /** Video models: credits for one second of video (2026-12-11). */
  creditsPerSecond?: number;
  creditsPerMillionOutputTokens?: number;
  creditsPerImage?: number;
  maxOutputTokens: number;
  /** The model can search the web (paid per search). */
  webSearch?: boolean;
  creditsPerWebSearch?: number;
}

/** Suggested models for rented GPUs, as the pickers show them. */
export interface RentedCatalog {
  available: boolean;
  freeSecondsLeft?: number;
  models: { id: string; name: string; sizeGb: number; unrestricted: boolean; allowedForYou: boolean; gpu: string; creditsPerMinute: number; creditsPerMillionTokens: number; entryCredits?: number; entryMinutes?: number; machine: "ready" | "starting" | "off"; startMinutes: number }[];
}

/** What a model costs on a rented GPU, and whether the person can use it. */
export interface RentedQuote {
  model: string;
  memoryGb: number;
  unrestricted: boolean;
  allowedForYou: boolean;
  available: boolean;
  reason?: string;
  gpu?: { id: string; count: number; memoryGb: number };
  creditsPerMinute?: number;
  creditsPerMillionTokens?: number;
  machine: "ready" | "starting" | "off";
  startMinutes?: number;
  freeSecondsLeft: number;
  communityComputers: number;
  /** From 2026-12-06: the entry (credits and the minutes of start and stop it counts), and whether the person is inside. */
  entryCredits?: number;
  entryMinutes?: number;
  inside?: boolean;
}

/** The server writes at least every 15 s while a model answers: silence for this long is a lost connection. */
const AI_SILENCE_MS = 90_000;

export interface AiChatRequest {
  model: string;
  system?: string;
  messages: { role: "user" | "assistant"; content: string; images?: string[] }[];
  maxTokens?: number;
  webSearch?: boolean;
  tools?: { name: string; description: string; parameters: Record<string, unknown> }[];
}

export interface AiChatAnswer {
  model: string;
  content: string;
  toolCalls?: { name: string; arguments: Record<string, unknown> }[];
  /** Cut before its end (length limit, broken connection): only the calls that were whole are here. */
  cutOff?: boolean;
  refused: boolean;
  servedBy: string;
  usage: { inputTokens: number; outputTokens: number };
  cost: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public details?: string[],
    serverMessage?: string,
  ) {
    super(serverMessage && serverMessage !== code ? `${code}: ${serverMessage}` : details?.length ? `${code}: ${details.join("; ")}` : code);
  }
}

export interface RepoSummary {
  id: string;
  name: string;
  summary: string;
  tags: string[];
  languages: string[];
  license: string;
  version: string;
  updatedAt: string;
  online?: boolean;
  /** A public GitHub repository offered by BitPull: its files come from GitHub, at a fixed commit. */
  source?: "github";
  url?: string;
  stars?: number;
}

export interface GitHubSource {
  fullName: string;
  commit: string;
  url: string;
  license: string;
  stars: number;
  readme: string;
}

export interface GitHubRepoDetail extends RepoSummary {
  source: "github";
  github: GitHubSource;
}

export const isGitHubRepo = (r: RepoDetail | GitHubRepoDetail): r is GitHubRepoDetail => (r as GitHubRepoDetail).source === "github";

export interface RepoHost {
  nodeId: string;
  address: string;
  kind: "author" | "cache";
}

export interface RepoDetail extends RepoSummary {
  manifest: Manifest;
  release: SignedRelease;
  hosts: RepoHost[];
}

export interface Capacity {
  cpus: number;
  memoryMb: number;
  /** Disk space jobs may use now, in MB: the person's limit, never eating into the last 5 GB free. */
  diskMb?: number;
  gpu: GpuClass;
  /** Set by apps that know every GPU class (GPU_CLASSES_VERSION). */
  gpuClasses?: number;
  models: string[];
  /** Only its owner's jobs may use these, such as a group of the owner's computers. */
  privateModels?: string[];
  /** Models on this computer that are not lent (too slow, or their owner's choice): only its owner's questions. */
  ownModels?: string[];
  /** What this computer gives its colleagues now, or why not (the office's power, 2026-12-17). */
  office?: { cpus: number; memoryMb: number; communityContainers?: boolean; platforms?: Capacity["platforms"] };
  officeWhy?: string;
  /** This computer's system ("darwin-arm64"): said by apps that take a group's engine from its order (2026-12-25). */
  system?: string;
  /** Questions answered at once, said by a company's computer (2026-12-17). */
  slots?: number;
  /** Group models whose files are complete here (2026-12-11). */
  groupModelsCached?: string[];
  containers: boolean;
  isolation?: "vm" | "container";
  /** The graphics card works inside a job's container (checked here, from 0.1.60). */
  containerGpu?: boolean;
  /** Whether other people's container jobs may run here: false with plain Docker sharing a Linux kernel (0.1.61). */
  communityContainers?: boolean;
  /** Image systems the sandbox runs, natively or emulated (0.1.62). */
  platforms?: ("linux/amd64" | "linux/arm64")[];
  /** Blender installed here, for the owner's own renders without a container (0.1.62). */
  nativeBlender?: string;
  /** That Blender draws with Eevee here (tried on this computer, from 1.78.0); false: the last try failed (from 1.80.1). */
  eevee?: boolean;
  /** Only the owner's own jobs right now (lending to others paused, outside its hours, or the owner's own render). */
  ownOnly?: boolean;
  /** What limits the memory offered: the person's rule, the share of the computer, or Docker's own limit (from 0.1.63). */
  memoryLimitedBy?: "rules" | "share" | "docker";
  /** Docker's own memory, when Docker runs the jobs (from 0.1.63). */
  dockerMb?: number;
}

export type Placement = "auto" | "mine";

/** The models on the computers of the person's company (BitPull Business, 2026-12-17). */
export interface AgentClientCompany {
  company: string | null;
  /** Whether they can be used away from the company's network. */
  outside: boolean;
  models: { id: string; name: string; preferred: boolean; ready: boolean; computers: number; busy: boolean; waiting: number }[];
}

export interface GroupOrder {
  id: string;
  model: string;
  hostNodeId: string;
  workers: string[];
  sealedKey: string;
  custom?: GroupModel;
}

/** How this computer helps its colleagues, as the company's IT people chose (2026-12-17). */
export interface OfficeRule {
  name: string;
  when: "idle" | "night" | "always";
  share: number;
}

/** A shared group: several people's computers together. */
export interface TeamView {
  id: string;
  name: string;
  owner: boolean;
  /** This person's role: who made it, an administrator, or a member. */
  role?: "owner" | "admin" | "member";
  /** Set by the creator or an administrator: guidance for every member's agent, and the privacy mode. */
  rules?: { instructions?: string; privacy?: boolean; noKaggle?: boolean; agentsAsk?: boolean };
  /** The managed group of the person's company (BitPull Business): its rules count, it is not one of their groups. */
  company?: boolean;
  /** The office's power (2026-12-17): its colleagues' computers take heavy work, free. */
  office?: boolean;
  /** Seats the group pays: how many, until when, which plan, and the members they cover. */
  seats?: { count: number; until: string | null; plan: string | null; holders: string[] };
  createdAt: string;
  /** When the person who made it can close it (seven days after). */
  closableAt: string;
  /** Unused invitations this person made. */
  invites: { code: string; expiresAt: string }[];
  members: { id: string; label: string; you: boolean; owner: boolean; admin?: boolean; lends: boolean; invitedBy: string | null }[];
  computers: { id: string; member: string; mine: boolean; name: string | null; memoryGb: number; online: boolean; boxKey: string | null; agentVersion: string | null; net: string | null; cachedModels?: string[] }[];
  /** A second copy of each model on other computers of the group (2026-12-11). */
  reserveCopy?: boolean;
}

/** A group's company login (SSO): the TXT record to add proves the domain. */
export interface TeamSso {
  domain: string;
  issuer: string;
  clientId: string;
  verified: boolean;
  txtName: string;
  txtValue: string;
  required?: boolean;
  scim?: boolean;
}

/** Hours this month with one's own groups, what the plan includes (null: no limit) and when paying beyond starts. */
export interface GroupHoursView {
  used: number;
  included: number | null;
  monthStart: string;
  billingFrom: string | null;
  billing: boolean;
}

export interface GroupView {
  /** Set when the copy runs on a shared group's computers. */
  teamId?: string | null;
  /** Started by this person. */
  mine?: boolean;
  id: string;
  model: string;
  hostNodeId: string;
  workers: string[];
  states: Record<string, { state: string; detail?: string }>;
  shared?: boolean;
  name?: string;
}

export interface MyComputer {
  id: string;
  name: string | null;
  online: boolean;
  reputation: number;
  capacity: Capacity | null;
  inNetwork: boolean;
  boxKey?: string | null;
}

export interface JobView {
  id: string;
  keyRequests: { nodeId: string; boxKey: string }[];
  kind: "container" | "inference";
  status: "queued" | "running" | "done" | "failed" | "canceled";
  /** auto: own network first, then the community. mine: only the person's own network. */
  placement?: Placement;
  cost: number | null;
  error: string | null;
  result: unknown;
  createdAt: string;
  finishedAt: string | null;
  /** While a rented GPU starts for this question: its six steps (servers from 2026-11-28). */
  startup?: RentedStartup;
  /** Where it runs now: computer, phase, last report, last output encrypted with the job's key (2026-12-08). */
  runs?: { computer: string; mine: boolean; phase: string | null; since: string; lastSeen: string | null; progress?: string }[];
  /** Why a queued job waits, in plain words (2026-12-08). */
  waiting?: string;
  /** Questions before this one, waiting for the company's computers (2026-12-17). */
  ahead?: number;
}

export type RentedStep = "waiting" | "machine" | "image" | "model" | "loading" | "joining";

/** How far a rented GPU is in starting, step by step, as the server measures it. */
export interface RentedStartup {
  machine: "starting" | "none";
  phases: { phase: RentedStep; state: "done" | "active" | "waiting"; percent: number; estimated: boolean; secondsLeft: number | null; bytes?: { completed: number; total: number } }[];
  percent: number;
  secondsLeft: number;
  withVolume: boolean;
}

/** How much one job can send now, and why not more. */
export interface FileLimits {
  enabled: boolean;
  maxBytes: number;
  limitedBy: "off" | "computers" | "credits";
  partBytes: number;
  includedGb: number;
  usedGb: number;
  creditsPerGb: number;
}

/** A large file in the store: links to its encrypted parts (upload or download). */
export interface NewFile {
  id: string;
  bytes: number;
  parts: number;
  partBytes: number;
  urls: string[];
}

export interface ClaimedJob {
  jobId: string;
  kind: "container" | "inference";
  /** Public part: resources, model. */
  spec: any;
  /** Encrypted job; readable once the requester hands over the key. */
  payload: string;
  requesterBoxKey: string;
  timeoutSec: number;
  /** Download links of the job's large input files, by file id. */
  files?: Record<string, string[]>;
  /** The job of this computer's owner: this is not lending, so lending limits do not apply. */
  own?: boolean;
  /** Started by this computer's owner themselves (a shared group's job is `own` but not `mine`), from 0.1.61. */
  mine?: boolean;
  /** A colleague's work, in the company whose computers help each other (2026-12-17). */
  office?: boolean;
}

export interface NetworkStats {
  computersOnline: number;
  computersLending: number;
  cpus: number;
  memoryGb: number;
  gpus: { total: number } & Partial<Record<GpuClass, number>>;
  models: string[];
  jobsRunning: number;
  jobsQueued: number;
}

export interface Me {
  email: string;
  /** How the account logs in: "password", "github", "google". */
  logins?: string[];
  plan: "free" | "base" | "pro" | "max";
  planUntil: string | null;
  /** The person's company (BitPull Business), if they are in one. */
  business?: { id: string; name: string; role: string; active: boolean; manages: boolean } | null;
  balance: number;
  /** Credits earned by lending that cannot pay for paid AI models yet. */
  heldCredits?: number;
  /** Credits backed by a payment: the only ones that pay for paid AI models. */
  paidCredits?: number;
  threshold: number;
  monthlyCredits: number;
  nodes: MyComputer[];
  repos: RepoSummary[];
}

/** HTTP client for the coordinator. */
/** A skill of the catalog, as listed. */
export interface CatalogSkill {
  id: string;
  name: string;
  description: string;
  version: string;
  license: string | null;
  hasCommands: boolean;
  installs: number;
  files: number;
  by: string;
  kind: "official" | "author" | "popular" | "community";
  stars?: number;
  /** Average stars people gave it (1–5), null before the first vote, and how many votes. */
  rating?: number | null;
  ratings?: number;
}
/** How to get a skill: GitHub addresses, or the community skill's files. */
export interface CatalogItem {
  id: string;
  name: string;
  description: string;
  version: string;
  license: string | null;
  hasCommands: boolean;
  by: string;
  kind: string;
  download?: { base: string; files: { path: string; size: number }[] };
  content?: Record<string, string>;
  rating?: number | null;
  ratings?: number;
}

export interface StudioFilm {
  id: string;
  rev: number;
  timeline: { shot: string; cutStart?: number; cutEnd?: number; fade?: number }[] | null;
  sounds: { id: string; name: string; role: "voice" | "music" | "sound" | "ambience"; volume: number; startSec: number; at?: { shot: string; sec: number } | null; fadeIn?: number; fadeOut?: number; loop?: boolean; duck?: boolean; seconds?: number | null }[];
}

export class CoordinatorClient {
  constructor(
    readonly baseUrl: string,
    private token?: string,
  ) {}

  /** Headers for a request to `url`: the session token goes only to the coordinator. */
  authFor(url: URL): Record<string, string> {
    return this.token && url.origin === new URL(this.baseUrl).origin ? { authorization: `Bearer ${this.token}` } : {};
  }

  private async call<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    const url = new URL(path, this.baseUrl);
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json", ...this.authFor(url) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string; details?: string[]; message?: string };
    if (!res.ok) throw new ApiError(res.status, data.error ?? `http_${res.status}`, data.details, data.message);
    return data as T;
  }

  /** Cloud copies of this computer's projects (cloudcopy.ts): the same calls, typed there. */
  copyCall<T>(method: string, path: string, body?: unknown) {
    return this.call<T>(method, path, body, 120_000);
  }

  register(email: string, password: string) {
    return this.call<{ token: string }>("POST", "/v1/auth/register", { email, password });
  }
  login(email: string, password: string) {
    return this.call<{ token: string }>("POST", "/v1/auth/login", { email, password });
  }
  me() {
    return this.call<Me>("GET", "/v1/me");
  }
  /** "How are you finding BitPull?": the stars and where the person was (rating.ts). */
  rate(body: { score: number; comment?: string; feature: string; usage: Record<string, number>; minutes: number; version: string; os: string; language: string }) {
    return this.call<{ ok: true }>("POST", "/v1/ratings", body);
  }
  /** Sites hosted by BitPull (no Cloudflare or Vercel account of the person's own). */
  hostingList() {
    return this.call<{
      enabled: boolean;
      sites: { id: string; url: string; files: number; bytes: number; status: string; created_at: string; updated_at: string; removed_reason: string | null; expires_at?: string | null }[];
      /** Own domains on hosted sites (absent on an older server). */
      domainsEnabled?: boolean;
      domains?: (DomainState & { site: string })[];
    }>("GET", "/v1/hosting");
  }
  /** The person's own domain on one of their hosted sites. */
  hostingDomainAdd(site: string, hostname: string) {
    return this.call<DomainState & { site: string }>("POST", "/v1/hosting/domains", { site, hostname }, 60_000);
  }
  hostingDomainCheck(hostname: string) {
    return this.call<DomainState & { site: string }>("POST", "/v1/hosting/domains/check", { hostname }, 60_000);
  }
  hostingDomainRemove(hostname: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/hosting/domains/${encodeURIComponent(hostname)}`, undefined, 60_000);
  }
  hostingStart(body: { site?: string; name: string; manifest: Record<string, { hash: string; size: number }> }) {
    return this.call<{ site: string; jwt: string; buckets: string[][]; uploadUrl: string }>("POST", "/v1/hosting/start", body, 60_000);
  }
  hostingFinish(body: { site: string; completion: string; files: number; bytes: number; spa: boolean; server?: { script: string; migrations: { name: string; sql: string }[]; language?: "js" | "python"; modules?: { name: string; text: string; binary?: boolean }[] } }) {
    return this.call<{ site: string; url: string; expiresAt?: string | null; backend?: { migrations: string[] } }>("POST", "/v1/hosting/finish", body, 300_000);
  }
  /** A hosted site's versions (Cloudflare's own history), and putting one back online. */
  hostingVersions(site: string, limit?: number) {
    return this.call<{ site: string; versions: SiteVersion[] }>("GET", `/v1/hosting/${encodeURIComponent(site)}/versions${limit ? `?limit=${limit}` : ""}`, undefined, 60_000);
  }
  hostingRollback(site: string, version: string) {
    return this.call<{ site: string; version: string; live: true; already?: boolean }>("POST", `/v1/hosting/${encodeURIComponent(site)}/rollback`, { version }, 60_000);
  }
  hostingRemove(site: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/hosting/${encodeURIComponent(site)}`);
  }
  // PHP apps on a machine BitPull rents (always on, bought credits by the hour).
  machineQuote() {
    return this.call<{ available: boolean; creditsPerHour: number; creditsPerMonth: number; paidCredits: number }>("GET", "/v1/hosting/machine/quote");
  }
  machineStart(body: { site?: string; name: string; kind: "php" | "node" | "python" | "ruby" | "go"; bytes: number }) {
    return this.call<{ site: string; upload: string }>("POST", "/v1/hosting/machine", body, 60_000);
  }
  machineFinish(site: string) {
    return this.call<{ site: string; url: string }>("POST", "/v1/hosting/machine/finish", { site }, 300_000);
  }
  // Resources for videos (2026-12-09): the shared list, getting one (paid once), publishing one's own.
  assetsList(q: { q?: string; category?: string; sort?: string; free?: boolean; offset?: number }) {
    const p = new URLSearchParams();
    if (q.q) p.set("q", q.q);
    if (q.category) p.set("category", q.category);
    if (q.sort) p.set("sort", q.sort);
    if (q.free) p.set("free", "1");
    if (q.offset) p.set("offset", String(q.offset));
    return this.call<{ assets: RemoteAsset[]; more: boolean }>("GET", `/public/assets?${p}`);
  }
  assetCategories() {
    return this.call<{ categories: Record<string, number> }>("GET", "/public/assets/categories");
  }
  assetBitpullSources() {
    return this.call<{ sources: string[] }>("GET", "/public/assets/bitpull-sources");
  }
  assetItem(id: string) {
    return this.call<RemoteAsset & { own: boolean; got: boolean; myStars: number | null }>("GET", `/v1/assets/${encodeURIComponent(id)}`);
  }
  assetGet(id: string) {
    return this.call<RemoteAsset & { download: { code: string; codeHash: string; files?: string } }>("POST", `/v1/assets/${encodeURIComponent(id)}/get`, {});
  }
  assetPublish(body: unknown) {
    return this.call<{ id: string; uploads: { previews: string[]; files?: string } }>("POST", "/v1/assets/publish", body, 60_000);
  }
  assetReady(id: string) {
    return this.call<{ ok: true; version: number }>("POST", `/v1/assets/${encodeURIComponent(id)}/ready`, {});
  }
  assetsMine() {
    return this.call<{ assets: (RemoteAsset & { status: string })[]; earned: number }>("GET", "/v1/assets/mine");
  }
  assetsGot() {
    return this.call<{ assets: (RemoteAsset & { paid: number })[] }>("GET", "/v1/assets/got");
  }
  assetRate(id: string, stars: number) {
    return this.call<{ rating: number | null; ratings: number; mine: number }>("POST", "/v1/assets/rate", { id, stars });
  }
  assetReport(id: string, reason: string, note?: string) {
    return this.call<{ ok: true }>("POST", "/v1/assets/report", { id, reason, ...(note ? { note } : {}) });
  }
  assetUnpublish(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/assets/${encodeURIComponent(id)}`);
  }
  // Community templates (others' projects to copy, and the person's own published ones).
  templatesList(q = "") {
    return this.call<{ templates: { id: string; title: string; description: string; kind: string; liveUrl: string | null; bytes: number; files: number; copies: number }[] }>("GET", `/public/templates?q=${encodeURIComponent(q)}`);
  }
  templateCreate(body: { title: string; description: string; kind: string; liveUrl?: string; bytes: number; files: number }) {
    return this.call<{ id: string; upload: string }>("POST", "/v1/templates", body);
  }
  templateReady(id: string) {
    return this.call<{ ok: true }>("POST", `/v1/templates/${encodeURIComponent(id)}/ready`, {});
  }
  // ---- the account's connectors (one list for the website and this computer, 2026-12-05) ----
  /** The account's connectors: names only, never a value. */
  connectorsAccount() {
    return this.call<AccountConnectors>("GET", "/v1/connectors");
  }
  connectorSave(connectorId: string, secrets: Record<string, string>) {
    return this.call<AccountConnectors>("POST", "/v1/connectors", { connectorId, secrets });
  }
  connectorCustom(name: string, secrets: Record<string, string>) {
    return this.call<AccountConnectors>("POST", "/v1/connectors/custom", { name, secrets });
  }
  connectorRemove(connectorId: string) {
    return this.call<AccountConnectors>("DELETE", `/v1/connectors/${encodeURIComponent(connectorId)}`);
  }
  /** The values of some account connectors for one local project (a device login's session only; audited by the server). */
  connectorDeviceSecrets(connectorIds: string[], projectRef: string) {
    return this.call<{ connectors: { id: string; name: string; values: Record<string, string>; public: string[] }[]; missing: string[] }>("POST", "/v1/connectors/device-secrets", { connectorIds, projectRef });
  }
  /** A site published on BitPull's hosting from this computer: the server sets these connectors' keys on its Worker. */
  connectorsHosted(site: string, connectorIds: string[]) {
    return this.call<{ site: string; connectors: { id: string; secrets: string[] }[]; missing: string[] }>("POST", "/v1/connectors/hosted", { site, connectorIds });
  }
  /** Projects made with "Crea con BitPull" in a browser or on a phone (same account). */
  webProjects(workspace?: string | null) {
    return this.call<{ projects: { id: string; name: string; kind: "site" | "app"; site: string | null; updatedAt: string; bytes: number; workspace?: string | null }[]; role?: string }>(
      "GET",
      workspace ? `/v1/web/projects?workspace=${encodeURIComponent(workspace)}` : "/v1/web/projects",
    );
  }
  webProject(id: string) {
    return this.call<{ id: string; name: string; kind: "site" | "app"; site: string | null; siteUrl: string | null; workspace?: string | null; chat: { role: string; text: string; steps?: string[] }[]; files: { path: string; data: string; binary: boolean }[] }>("GET", `/v1/web/projects/${encodeURIComponent(id)}`);
  }
  /** The shared workspaces of Crea con BitPull the person is in (the personal space is not listed). */
  webWorkspaces() {
    return this.call<{ workspaces: { id: string; name: string; role: string; members: number }[] }>("GET", "/v1/workspaces");
  }
  // Two-way sync of a web project with a folder here (websync.ts).
  webSyncState(id: string) {
    return this.call<{ rev: number; computerRev: number | null; conflict: { version: number } | null }>("GET", `/v1/web/projects/${encodeURIComponent(id)}/sync`);
  }
  webSyncPush(id: string, base: number, files: { path: string; data: string | null; binary: boolean }[]) {
    return this.call<{ ok: boolean; rev: number }>("PUT", `/v1/web/projects/${encodeURIComponent(id)}/sync`, { base, files }, 120_000);
  }
  webSyncClearConflict(id: string) {
    return this.call<{ ok: boolean }>("DELETE", `/v1/web/projects/${encodeURIComponent(id)}/sync/conflict`);
  }
  templateDownload(id: string) {
    return this.call<{ id: string; title: string; description: string; kind: string; url: string }>("GET", `/v1/templates/${encodeURIComponent(id)}/download`);
  }
  // Working together on a project: the session that joins this computer and its guests.
  collabCreate(label: string) {
    return this.call<{ id: string }>("POST", "/v1/collab", { label });
  }
  collabEnd(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/collab/${encodeURIComponent(id)}`);
  }
  get sessionToken() {
    return this.token;
  }
  // Visit statistics of the person's sites (no cookies, no IP kept).
  statsCreate(label: string) {
    return this.call<{ id: string }>("POST", "/v1/site-stats", { label });
  }
  statsReport(id: string, days = 30) {
    return this.call<{ id: string; label: string; views: number; visitors: number; days: { day: string; views: number; visitors: number }[]; pages: { key: string; count: number }[]; referrers: { key: string; count: number }[] }>("GET", `/v1/site-stats/${encodeURIComponent(id)}?days=${days}`);
  }
  get loggedIn() {
    return !!this.token;
  }
  ledger() {
    return this.call<{ entries: { delta: number; reason: string; created_at: string }[] }>("GET", "/v1/ledger");
  }

  heartbeat(body: { nodeId: string; address: string; publicKey: string; cacheMax: number; capacity?: Capacity | null; deviceHash?: string; name?: string; agentVersion?: string; boxKey?: string; companyState?: Record<string, { state: "downloading" | "failed"; percent?: number; detail?: string }>; groupStates?: Record<string, { state: string; detail?: string }>; wakeMac?: string }) {
    return this.call<{ ok: true; cache: { repoId: string; version: string }[]; groups?: GroupOrder[]; office?: OfficeRule | null; company?: { name: string; models: string[]; start?: { model: string; workers: { id: string; boxKey: string }[] } }; teamStarts?: { teamId: string; model: string; custom?: unknown }[] }>("POST", "/v1/nodes/heartbeat", body);
  }

  publish(nodeId: string, release: SignedRelease) {
    return this.call<RepoSummary>("POST", "/v1/repos", { nodeId, release });
  }
  deleteRepo(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/repos/${encodeURIComponent(id)}`);
  }
  search(query: string, limit = 10) {
    const q = new URLSearchParams({ q: query, limit: String(limit), github: "1" });
    return this.call<{ results: RepoSummary[] }>("GET", `/v1/repos/search?${q}`);
  }
  getRepo(id: string) {
    return this.call<RepoDetail | GitHubRepoDetail>("GET", `/v1/repos/${encodeURIComponent(id)}`);
  }
  registerHost(repoId: string, nodeId: string, version: string) {
    return this.call<{ ok: true }>("POST", `/v1/repos/${encodeURIComponent(repoId)}/hosts`, { nodeId, version });
  }
  reportFetched(repoId: string) {
    return this.call<{ ok: true }>("POST", `/v1/repos/${encodeURIComponent(repoId)}/fetched`);
  }

  submitJob(kind: "container" | "inference", spec: unknown, payload: string, requesterBoxKey: string, placement: Placement | "team" = "auto", teamId?: string) {
    return this.call<JobView>("POST", "/v1/jobs", { kind, spec, payload, requesterBoxKey, placement, ...(teamId ? { teamId } : {}) });
  }
  groups() {
    return this.call<{ groups: GroupView[]; hours?: GroupHoursView }>("GET", "/v1/groups");
  }
  createGroup(body: { model: string; custom?: { repo: string; file: string }; hostNodeId: string; workers: string[]; keys: Record<string, string>; teamId?: string }) {
    return this.call<{ id: string }>("POST", "/v1/groups", body);
  }
  /** Reliability score of each of the person's computers (2026-12-11). */
  nodeScores() {
    return this.call<{ nodes: { id: string; name: string | null; score: number; done: number; failed: number; reputation: number }[] }>("GET", "/v1/nodes-scores");
  }

  /** Hours lent by all the person's computers and the next goal (2026-12-11). */
  lendingGoal() {
    return this.call<{ hours: number; goalHours: number; credits: number; reached: number; work?: number; goalWork?: number; workFrom?: string; workNeeded?: boolean }>("GET", "/v1/lending-goal");
  }

  /** "Ready by" of a group's model, for the morning warm-up (null turns it off). */
  groupReady(id: string, ready: { at: string; days: number[]; tz: string } | null) {
    return this.call<{ ok: true }>("POST", `/v1/groups/${encodeURIComponent(id)}/ready`, { ready });
  }

  shareGroup(id: string, shared: boolean) {
    return this.call<{ ok: true }>("POST", `/v1/groups/${encodeURIComponent(id)}/share`, { shared });
  }
  deleteGroup(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/groups/${encodeURIComponent(id)}`);
  }
  teams() {
    return this.call<{ teams: TeamView[]; ssoJoinable?: { id: string; name: string }[]; seatsAvailable?: boolean }>("GET", "/v1/teams");
  }
  setTeamSsoRequired(teamId: string, required: boolean) {
    return this.call<{ sso: TeamSso }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/sso/required`, { required });
  }
  teamAudit(teamId: string) {
    return this.call<{ entries: { at: string; who: string; action: string; detail: Record<string, unknown> }[] }>("GET", `/v1/teams/${encodeURIComponent(teamId)}/audit`);
  }
  teamUsage(teamId: string) {
    return this.call<{ members: { id: string; label: string; groupHoursThisMonth: number; questions30d: number; credits30d: number; computers: number; online: number }[] }>("GET", `/v1/teams/${encodeURIComponent(teamId)}/usage`);
  }
  teamSeatsCheckout(teamId: string, seats: number, lang?: string) {
    return this.call<{ url: string }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/seats/checkout`, { seats, lang });
  }
  newScimToken(teamId: string) {
    return this.call<{ token: string }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/sso/scim`);
  }
  joinTeamBySso(teamId: string, nodeId: string) {
    return this.call<{ id: string }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/join-sso`, { nodeId });
  }
  hooks() {
    return this.call<{ hooks: { id: string; nodeId: string; name: string; createdAt: string }[] }>("GET", "/v1/hooks");
  }
  // ---- cloud agents (cloud.ts on the person's computer, cloudworker.ts on the machine) ----
  cloud<T = any>(method: string, path: string, body?: unknown, timeoutMs = 60_000) {
    return this.call<T>(method, `/v1/cloud-agents${path}`, body, timeoutMs);
  }
  createHook(nodeId: string, name: string, cloud?: Record<string, unknown>) {
    return this.call<{ id: string; url: string; signingSecret?: string }>("POST", "/v1/hooks", { nodeId, name, signed: true, ...(cloud ? { cloud } : {}) });
  }
  /** The instructions the person approved again, for a webhook that starts on the cloud. */
  setHookInstructions(id: string, instructions: string) {
    return this.call<{ ok: true }>("POST", `/v1/hooks/${encodeURIComponent(id)}/instructions`, { instructions });
  }
  /** The signing secret Slack or Linear made for this webhook (they sign with their own). */
  setHookServiceSecret(id: string, secret: string) {
    return this.call<{ ok: true }>("POST", `/v1/hooks/${encodeURIComponent(id)}/service-secret`, { secret });
  }
  removeHook(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/hooks/${encodeURIComponent(id)}`);
  }
  takeHookEvents(nodeId: string) {
    return this.call<{ events: { id: string; hookId: string; payload: string; at: string }[] }>("POST", `/v1/nodes/${encodeURIComponent(nodeId)}/hook-events`);
  }
  createTeam(name: string, nodeId: string) {
    return this.call<{ id: string }>("POST", "/v1/teams", { name, nodeId });
  }
  joinTeam(code: string, nodeId: string) {
    return this.call<{ id: string }>("POST", "/v1/teams/join", { code, nodeId });
  }
  offerToTeam(teamId: string, nodeId: string, offered: boolean) {
    return this.call<{ ok: true }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/computers`, { nodeId, offered });
  }
  setTeamLending(teamId: string, lends: boolean) {
    return this.call<{ ok: true }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/lending`, { lends });
  }
  newTeamInvite(teamId: string) {
    return this.call<{ inviteCode: string; expiresAt: string }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/invite`);
  }
  setTeamRules(teamId: string, rules: { instructions?: string; privacy?: boolean }) {
    return this.call<{ ok: true; rules: { instructions?: string; privacy?: boolean } }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/rules`, rules);
  }
  setTeamRole(teamId: string, member: string, admin: boolean) {
    return this.call<{ ok: true }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(member)}/role`, { admin });
  }
  teamSso(teamId: string) {
    return this.call<{ sso: TeamSso | null }>("GET", `/v1/teams/${encodeURIComponent(teamId)}/sso`);
  }
  teamReserve(teamId: string, on: boolean) {
    return this.call<{ reserveCopy: boolean }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/reserve`, { on });
  }
  /** The person's design kits of Crea con BitPull (brand in videos, 2026-12-11). */
  designKits() {
    return this.call<{ kits: { id: string; name: string; isDefault?: boolean }[] }>("GET", "/v1/design-kits");
  }
  designKit(id: string) {
    return this.call<{ id: string; name: string; kit: { colors?: Record<string, string>; fonts?: { heading?: string; body?: string }; logo?: string; tone?: string } }>("GET", `/v1/design-kits/${encodeURIComponent(id)}`);
  }
  /** Approved team rules for the agent (team memory, 2026-12-11). */
  teamMemory() {
    return this.call<{ teams: { name: string; rules: string[] }[] }>("GET", "/v1/team-memory");
  }
  teamMemoryList(team: string) {
    return this.call<{ rules: { id: string; text: string; status: string; mine: boolean }[]; canApprove: boolean }>("GET", `/v1/teams/${encodeURIComponent(team)}/memory`);
  }
  teamMemoryAdd(team: string, text: string) {
    return this.call<{ id: string; status: string }>("POST", `/v1/teams/${encodeURIComponent(team)}/memory`, { text });
  }
  teamMemoryApprove(team: string, id: string) {
    return this.call<{ ok: true }>("POST", `/v1/teams/${encodeURIComponent(team)}/memory/${encodeURIComponent(id)}/approve`, {});
  }
  teamMemoryRemove(team: string, id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/teams/${encodeURIComponent(team)}/memory/${encodeURIComponent(id)}`);
  }
  /** The keys of one computer in BitPull's public key log (2026-12-11). */
  async keyLogLookup(nodeId: string) {
    const r = await this.call<{ entries: { seq: number; key: string; at: string }[] }>("GET", `/public/keylog/lookup?kind=node&id=${encodeURIComponent(nodeId)}`);
    return r.entries;
  }
  /** A shared group's signed "zero bytes out" report of a month (2026-12-11). */
  groupEgress(team: string, month: string) {
    return this.call<{ report: { month: string; zeroBytesOut: boolean } }>("GET", `/v1/reports/egress?group=${encodeURIComponent(team)}&month=${encodeURIComponent(month)}`);
  }
  /** SAML 2.0 for a group's company login (2026-12-11). */
  setTeamSsoSaml(team: string, o: { domain: string; idpEntityId: string; entryPoint: string; certificate: string }) {
    return this.call<{ sso: unknown }>("POST", `/v1/teams/${encodeURIComponent(team)}/sso/saml`, o);
  }
  setTeamSso(teamId: string, body: { domain: string; issuer: string; clientId: string; clientSecret?: string }) {
    return this.call<{ sso: TeamSso }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/sso`, body);
  }
  verifyTeamSso(teamId: string) {
    return this.call<{ sso: TeamSso }>("POST", `/v1/teams/${encodeURIComponent(teamId)}/sso/verify`);
  }
  removeTeamSso(teamId: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/teams/${encodeURIComponent(teamId)}/sso`);
  }
  leaveTeam(teamId: string, member = "me") {
    return this.call<{ ok: true; ended?: boolean }>("DELETE", `/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(member)}`);
  }
  setInNetwork(nodeId: string, inNetwork: boolean) {
    return this.call<{ ok: true }>("POST", `/v1/nodes/${encodeURIComponent(nodeId)}/network`, { inNetwork });
  }
  deliverJobKey(jobId: string, nodeId: string, wrappedKey: string) {
    return this.call<{ ok: true }>("POST", `/v1/jobs/${encodeURIComponent(jobId)}/keys`, { nodeId, wrappedKey });
  }
  fetchJobKey(jobId: string, nodeId: string) {
    return this.call<{ wrappedKey: string | null }>("GET", `/v1/jobs/${encodeURIComponent(jobId)}/key?nodeId=${encodeURIComponent(nodeId)}`);
  }
  /** Models suggested for GPUs BitPull rents, with prices (servers from 2026-11-28). */
  rentedCatalog() {
    return this.call<RentedCatalog>("GET", "/v1/rented/catalog");
  }
  /** Price and availability of an open model on a GPU BitPull rents (from 0.1.47). */
  /** A rented GPU for a training run of the Models tab: credits an hour for this card class (2026-12-12). */
  rentedTrainQuote(gpu: string) {
    return this.call<{ available: boolean; gpu?: string; memoryGb?: number; creditsPerHour?: number }>("GET", `/v1/rented/train-quote?gpu=${encodeURIComponent(gpu)}`);
  }
  rentedQuote(model: string) {
    return this.call<RentedQuote>("GET", `/v1/rented/quote?model=${encodeURIComponent(model)}`);
  }
  /** "Leave" a rented machine: the stay ends; the next question pays the entry again (2026-12-06). */
  rentedLeave(model: string) {
    return this.call<{ left: boolean }>("POST", "/v1/rented/leave", { model });
  }
  aiModels() {
    return this.call<{ models: AiModel[] }>("GET", "/v1/ai/models");
  }
  // ---- BitPull Studio (2026-12-19): pictures, videos, avatars, sounds and the Director, through BitPull's server ----
  studioModels() {
    return this.call<{ available: boolean; models: { id: string; name: string; maker: string; task: string; modes: string[]; durations: number[] | null; resolutions: string[] | null; aspects: string[] | null; from: number; tags: string[] }[]; camera: { id: string; name: string; group: string }[]; apps: { id: string; name: string; collection: string; kind: string; photos: number }[] }>("GET", "/v1/studio/models");
  }
  studioQuote(input: Record<string, unknown>) {
    return this.call<{ credits: number; usable: number }>("POST", "/v1/studio/quote", input);
  }
  studioGenerate(input: Record<string, unknown>) {
    return this.call<{ id: string; status: string; estimate: number }>("POST", "/v1/studio/generate", input);
  }
  studioJob(id: string) {
    return this.call<{ id: string; status: string; prompt?: string; model?: string; files: { kind: string; url: string }[]; cost: number | null; error: string | null }>("GET", `/v1/studio/jobs/${encodeURIComponent(id)}`);
  }
  studioJobs(before?: string) {
    return this.call<{ items: { id: string; status: string; model: string; prompt: string; createdAt?: string; files: { kind: string; url: string }[] }[] }>("GET", `/v1/studio/jobs${before ? `?before=${encodeURIComponent(before)}` : ""}`);
  }
  /** Videos of the person's computers as projects in Studio: scenes, montage, tracks (studiosync.ts). */
  studioFilms() {
    return this.call<{ films: { id: string; source: string; title: string; rev: number }[] }>("GET", "/v1/studio/films");
  }
  studioFilm(id: string) {
    return this.call<StudioFilm>("GET", `/v1/studio/films/${encodeURIComponent(id)}`);
  }
  studioFilmPut(body: Record<string, unknown>) {
    return this.call<{ id: string | null; rev: number; need: string[]; changed?: boolean }>("PUT", "/v1/studio/films", body, 120_000);
  }
  /** Canvas boards of Studio. */
  studioBoards() {
    return this.call<{ boards: { id: string; name: string; updatedAt: string }[] }>("GET", "/v1/studio/boards");
  }
  studioBoard(id: string) {
    return this.call<{ id: string; name: string; data: { nodes?: { type: string; kind?: string; url?: string; prompt?: string }[] } }>("GET", `/v1/studio/boards/${encodeURIComponent(id)}`);
  }
  /** A file of this computer, uploaded, among the person's results in Studio (studiosync.ts). */
  studioKeep(body: { ref: string; kind: "video" | "image" | "audio"; name: string; bytes: number; source: string; contentType?: string }) {
    return this.call<{ id: string }>("POST", "/v1/studio/keep", body);
  }
  studioDirector(body: Record<string, unknown>) {
    return this.call<Record<string, unknown>>("POST", "/v1/studio/director", body, 300_000);
  }
  studioAd(body: Record<string, unknown>) {
    return this.call<Record<string, unknown>>("POST", "/v1/studio/ad", body, 300_000);
  }
  studioDub(body: Record<string, unknown>) {
    return this.call<Record<string, unknown>>("POST", "/v1/studio/dub", body, 300_000);
  }
  studioUpload(bytes: number) {
    return this.call<{ ref: string; url: string }>("POST", "/v1/studio/upload", { bytes });
  }
  studioDirectorState(id: string) {
    return this.call<Record<string, unknown>>("GET", `/v1/studio/director/${encodeURIComponent(id)}`);
  }
  studioDirectorDo(id: string, what: "approve" | "stop" | "redo" | "plan", body?: Record<string, unknown>) {
    return this.call<Record<string, unknown>>("POST", `/v1/studio/director/${encodeURIComponent(id)}/${what}`, body ?? {});
  }
  /** Whether BitPull's server offers live use of the computer (OpenAI realtime, paid in credits), and its price. */
  aiLive() {
    return this.call<{ available: boolean; model?: string; creditsPerMinute?: number; reason?: string }>("GET", "/v1/ai/live");
  }
  // ---- skills: BitPull's catalog (2026-11-30) ----
  skillCatalog(q: string, kind?: string, sort?: "rating") {
    return this.call<{ skills: CatalogSkill[] }>("GET", `/v1/skills/catalog?q=${encodeURIComponent(q)}${kind ? `&kind=${encodeURIComponent(kind)}` : ""}${sort ? `&sort=${sort}` : ""}`);
  }
  /** Stars (1–5) for a skill the person installed; voting again changes the vote. */
  skillRate(id: string, stars: number) {
    return this.call<{ rating: number | null; ratings: number; mine: number }>("POST", "/v1/skills/rate", { id, stars });
  }
  /** The stars the person gave, by skill id. */
  skillRatings() {
    return this.call<{ ratings: Record<string, number> }>("GET", "/v1/skills/ratings");
  }
  /** A report to BitPull about a skill of the catalog, once per person. */
  skillReport(id: string, reason: string, note?: string) {
    return this.call<{ ok: true }>("POST", "/v1/skills/report", { id, reason, ...(note ? { note } : {}) });
  }
  skillItem(id: string) {
    return this.call<CatalogItem>("GET", `/v1/skills/item?id=${encodeURIComponent(id)}`);
  }
  skillInstalled(id: string) {
    return this.call<{ ok: true }>("POST", "/v1/skills/installed", { id });
  }
  skillPublish(body: { name: string; author?: string; files: Record<string, string> }) {
    return this.call<{ id: string; version: string }>("POST", "/v1/skills/publish", body);
  }
  skillUnpublish(name: string) {
    return this.call<{ ok: true }>("POST", "/v1/skills/unpublish", { name });
  }
  skillMine() {
    return this.call<{ skills: { id: string; name: string; version: string; installs: number; status: string }[] }>("GET", "/v1/skills/mine");
  }
  /** Models without the usual refusals: whether the person turned them on for their account. */
  unrestricted() {
    return this.call<{ allowed: boolean; available: boolean }>("GET", "/v1/rented/unrestricted");
  }
  setUnrestricted(body: { allowed: true; adult: true; acceptRules: true } | { allowed: false }) {
    return this.call<{ ok: true; allowed: boolean }>("POST", "/v1/rented/unrestricted", body);
  }
  companyModels() {
    return this.call<AgentClientCompany>("GET", "/v1/business/models");
  }
  /**
   * An answer of a paid model, however long (2026-12-25). It comes as lines while the model writes, with a sign of life every
   * 15 s: there is no limit on the whole, only on silence. Waited for in one piece, a long file was given up after five
   * minutes, charged, and asked again from the start. `signal` stops the model too, not only the waiting.
   */
  async aiChat(body: AiChatRequest, signal?: AbortSignal): Promise<AiChatAnswer> {
    const url = new URL("/v1/ai/agent/stream", this.baseUrl);
    const ctl = new AbortController();
    const quiet = () => ctl.abort(new DOMException("BitPull sent nothing for too long while the model was answering.", "TimeoutError"));
    let timer = setTimeout(quiet, AI_SILENCE_MS);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.authFor(url) },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([ctl.signal, signal]) : ctl.signal,
      });
      // A server from before this version.
      if (res.status === 404) return await this.call<AiChatAnswer>("POST", "/v1/ai/chat", body, 660_000);
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string; details?: string[]; message?: string };
        throw new ApiError(res.status, data.error ?? `http_${res.status}`, data.details, data.message);
      }
      const dec = new TextDecoder();
      let rest = "";
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        clearTimeout(timer);
        timer = setTimeout(quiet, AI_SILENCE_MS);
        rest += dec.decode(part, { stream: true });
        const lines = rest.split("\n");
        rest = lines.pop()!;
        for (const line of lines) {
          if (!line.trim()) continue;
          const l = JSON.parse(line) as { t: string; error?: string; status?: number; message?: string } & AiChatAnswer;
          if (l.t === "done") return l;
          if (l.t === "error") throw new ApiError(l.status ?? 500, l.error ?? "provider_error", undefined, l.message);
        }
      }
      throw new Error("network error: the answer broke off before its end");
    } finally {
      clearTimeout(timer);
    }
  }
  /** TikTok, Instagram, YouTube (2026-12-11): the person's connected accounts, and a fresh token to upload a video. */
  socialAccounts() {
    return this.call<{ platforms: string[]; accounts: { platform: string; account: string | null }[] }>("GET", "/v1/social");
  }
  socialToken(platform: "tiktok" | "instagram" | "youtube") {
    return this.call<{ token: string; id: string | null }>("POST", `/v1/social/${platform}/token`, {});
  }
  /** A line in the person's own Slack, when they asked for it on their account page (2026-12-12). */
  notify(event: "render", text: string) {
    return this.call<{ sent: boolean }>("POST", "/v1/account/notify", { event, text: text.slice(0, 500) });
  }
  /** A notification on the person's phone, when they turned it on there: only what happened, never the agent's words (2026-12-16). */
  pushEvent(kind: "agent_done" | "agent_waiting" | "agent_error" | "agent_limit", nodeId?: string) {
    return this.call<{ sent: number }>("POST", "/v1/push/event", { kind, ...(nodeId ? { nodeId } : {}) });
  }
  /** A 3D model from pictures by a paid model (Rodin, 2026-12-11). */
  aiModel3d(body: { model: string; images: string[]; prompt?: string }) {
    return this.call<{ id: string; status: string; estimate: number }>("POST", "/v1/ai/model3d", body, 180_000);
  }
  aiModel3dStatus(id: string) {
    return this.call<{ id: string; status: string; cost?: number; glb?: string }>("GET", `/v1/ai/model3d/${encodeURIComponent(id)}`, undefined, 360_000);
  }
  /** BitPull's natural (paid) voices, and one read aloud (dubbing, 2026-12-11). */
  aiVoices() {
    return this.call<{ voices: { id: string; name: string }[] }>("GET", "/v1/ai/voices");
  }
  aiSpeech(body: { voice: string; text: string }) {
    return this.call<{ audio: string; mime: string; cost: number }>("POST", "/v1/ai/speech", body, 120_000);
  }
  /** A video by a paid model ("Make it realistic", 2026-12-11): started, then asked for until done. */
  aiVideo(body: { model: string; prompt: string; seconds: number; aspect?: string; resolution?: string; firstFrame?: string; lastFrame?: string; references?: string[]; /** The Blender render to follow (a small MP4 as a data URL, 1.68.0). */ clip?: string; id?: string }) {
    return this.call<{ id: string; status: string; estimate: number; seconds?: number }>("POST", "/v1/ai/video", body, 180_000);
  }
  /** The video models to choose from for scenes of these lengths, with the whole price (1.68.0). */
  aiVideoOptions(body: { scenes: number[]; resolution?: "480p" | "720p" | "1080p" }) {
    return this.call<{ usable?: number; models: { id: string; name: string; follows: boolean; resolution: string; ok: boolean; credits?: number; lengths?: number[]; why?: string; longest?: number | null }[] }>("POST", "/v1/ai/video/options", body);
  }
  // ---- "Make it realistic" through BitPull Studio (1.73.0): each scene made again by a Studio model and checked ----
  /** A file for Studio (a scene's clip, a frame, a reference picture): uploaded straight to the store, its reference back. */
  async studioPutFile(bytes: Buffer, type: string) {
    const r = await this.call<{ ref: string; url: string }>("POST", "/v1/studio/upload", { bytes: bytes.length });
    const put = await fetch(r.url, { method: "PUT", body: new Uint8Array(bytes), headers: { "content-type": type, "content-length": String(bytes.length) }, signal: AbortSignal.timeout(600_000) });
    if (!put.ok) throw new Error(`studio_upload_failed: ${put.status}`);
    return r.ref;
  }
  /** A finished file of Studio (https), downloaded. */
  async studioDownload(url: string) {
    const res = await fetch(url, { signal: AbortSignal.timeout(600_000) });
    if (!res.ok) throw new Error(`studio_download_failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  /** One of BitPull Studio's tools, the same as the remote connector's (bitpull.cloud/mcp): voices, prices… */
  studioTool<T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) {
    return this.call<{ result?: T; error?: string; message?: string }>("POST", "/v1/studio/ai-tools/call", { name, arguments: args }, 120_000).then((r) => {
      if (r.error) throw new Error(`${r.error}: ${r.message ?? ""}`);
      return r.result as T;
    });
  }
  remakeOptions(body: { scenes: number[]; resolution: "480p" | "720p" | "1080p" | "4k"; aspect: string; references?: number; voices?: boolean[] }) {
    return this.call<{ usable?: number; models: { id: string; name: string; follows: boolean; ok: boolean; credits?: number; low?: number; lengths?: number[]; resolution?: string; why?: string; longest?: number | null }[] }>("POST", "/v1/studio/remake/options", body, 60_000);
  }
  remakeStart(body: { id: string; model: string; resolution: string; aspect: string; references: string[]; scenes: { id: string; seconds: number; video?: string; stills: string[]; prompt: string; voice?: string }[]; max_credits: number }) {
    return this.call<RemakeView>("POST", "/v1/studio/remake", body, 120_000);
  }
  remakeState(id: string) {
    return this.call<RemakeView>("GET", `/v1/studio/remake/${encodeURIComponent(id)}`, undefined, 120_000);
  }
  remakeStop(id: string) {
    return this.call<RemakeView>("POST", `/v1/studio/remake/${encodeURIComponent(id)}/stop`, {});
  }
  aiVideoStatus(id: string) {
    return this.call<{ id: string; status: string; progress?: number | null; cost?: number; video?: string; error?: string }>("GET", `/v1/ai/video/${encodeURIComponent(id)}`, undefined, 360_000);
  }
  aiImages(body: { model: string; prompt: string; size?: string }) {
    return this.call<{ model: string; images: string[]; cost: number }>("POST", "/v1/ai/images", body, 300_000);
  }
  getJob(id: string) {
    return this.call<JobView>("GET", `/v1/jobs/${encodeURIComponent(id)}`);
  }
  listJobs() {
    return this.call<{ jobs: JobView[] }>("GET", "/v1/jobs");
  }
  /** Several jobs' states in one request, without their results (servers before 2026-12-09 answer the last 20). */
  jobsByIds(ids: string[]) {
    return this.call<{ jobs: JobView[] }>("GET", `/v1/jobs?ids=${ids.map(encodeURIComponent).join(",")}`);
  }
  cancelJob(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/jobs/${encodeURIComponent(id)}`);
  }
  /** The job's result is saved on this computer: BitPull's server drops its copy (from 0.1.63). */
  jobReceived(id: string) {
    return this.call<{ ok: boolean }>("POST", `/v1/jobs/${encodeURIComponent(id)}/received`, {});
  }
  fileLimits(placement: Placement = "auto") {
    return this.call<FileLimits>("GET", `/v1/files/limits?placement=${placement}`);
  }
  /** shared: one upload that several jobs read (the parts of a render, from 0.1.60). */
  createFile(bytes: number, shared = false) {
    return this.call<NewFile>("POST", "/v1/files", { bytes, ...(shared ? { shared: true } : {}) });
  }
  createOutputFile(jobId: string, nodeId: string, bytes: number) {
    return this.call<NewFile>("POST", `/v1/jobs/${encodeURIComponent(jobId)}/files`, { nodeId, bytes });
  }
  getFile(id: string) {
    return this.call<NewFile>("GET", `/v1/files/${encodeURIComponent(id)}`);
  }
  deleteFile(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/files/${encodeURIComponent(id)}`);
  }
  claimJob(nodeId: string, boxKey: string, only?: "inference" | "own" | "own_extra", office?: boolean) {
    return this.call<{ job: ClaimedJob | null }>("POST", "/v1/jobs/claim", { nodeId, boxKey, ...(only ? { only } : {}), ...(office ? { office } : {}) });
  }
  /** The computer running a job: still at it, its phase, the last output encrypted with the job's key (0.1.62). */
  jobProgress(jobId: string, nodeId: string, phase: string, progress?: string) {
    return this.call<{ continue: boolean }>("POST", `/v1/jobs/${encodeURIComponent(jobId)}/progress`, { nodeId, phase, ...(progress ? { progress } : {}) });
  }
    reportJob(jobId: string, body: { nodeId: string; ok: boolean; result?: string; commitment?: string; usage?: Record<string, number>; error?: string }) {
    return this.call<{ ok: true }>("POST", `/v1/jobs/${encodeURIComponent(jobId)}/result`, body);
  }
  models() {
    return this.call<{ models: { model: string; nodes: number; creditsPerMillion?: number }[] }>("GET", "/v1/models");
  }
  report(body: { kind: "repo" | "user" | "job" | "other"; target: string; reason: string; details: string; email?: string }) {
    return this.call<{ id: string }>("POST", "/public/reports", body);
  }
  /** Live resources of the community network (public, no login needed). */
  network() {
    return this.call<NetworkStats>("GET", "/public/network");
  }
  checkout(product: "base" | "pro" | "max" | "recharge", lang?: string, amountEur?: number) {
    return this.call<{ url: string }>("POST", "/v1/billing/checkout", { product, lang, amountEur });
  }
  /** Plans with price and what they include (the same the website shows). */
  plans() {
    return this.call<PlansInfo>("GET", "/public/plans");
  }
  logout() {
    return this.call<{ ok: true }>("POST", "/v1/auth/logout", {});
  }
}

/** The account's connectors as the server shows them: names only, never a value. */
export interface AccountConnectors {
  connectors: { id: string; name: string; custom: boolean; secrets: string[]; public: string[]; projects: { id: string; name: string }[]; updatedAt: string }[];
  projectOnly?: { id: string; name: string; projects: { id: string; name: string }[] }[];
}

export interface PlansInfo {
  currency: string;
  plans: { id: "free" | "base" | "pro" | "max"; priceEurMonth: number; monthlyCredits: number; threshold: number; priority: number; maxGpu: string; maxModel: string }[];
  recharge: { minEur: number; maxEur: number; creditsPerEur: number };
  welcomeCredits: number;
  /** Whether payments are active. */
  payments: boolean;
}

/** A resource for videos as BitPull's list shows it. */
export interface RemoteAsset {
  id: string;
  name: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  license: string;
  blender: string;
  price: number;
  by: string;
  byBitpull: boolean;
  source: { provider: string; id: string; url: string } | null;
  stats: Record<string, number>;
  previews: string[];
  filesBytes: number;
  version: number;
  gets: number;
  rating: number | null;
  ratings: number;
  updatedAt: string;
}
