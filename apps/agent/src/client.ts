import type { GroupModel } from "@bitpull/core";
import type { Manifest, SignedRelease } from "@bitpull/core";

export interface AiModel {
  id: string;
  name: string;
  provider: string;
  modality: "chat" | "image";
  creditsPerMillionInputTokens?: number;
  creditsPerMillionOutputTokens?: number;
  creditsPerImage?: number;
  maxOutputTokens: number;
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
  gpu: "none" | "consumer" | "high" | "datacenter";
  models: string[];
  /** Only its owner's jobs may use these, such as a group of the owner's computers. */
  privateModels?: string[];
  containers: boolean;
  isolation?: "vm" | "container";
}

export type Placement = "auto" | "mine";

export interface GroupOrder {
  id: string;
  model: string;
  hostNodeId: string;
  workers: string[];
  sealedKey: string;
  custom?: GroupModel;
}

/** A shared group: several people's computers together. */
export interface TeamView {
  id: string;
  name: string;
  owner: boolean;
  createdAt: string;
  /** When the person who made it can close it (seven days after). */
  closableAt: string;
  /** Unused invitations this person made. */
  invites: { code: string; expiresAt: string }[];
  members: { id: string; label: string; you: boolean; owner: boolean; lends: boolean; invitedBy: string | null }[];
  computers: { id: string; member: string; mine: boolean; name: string | null; memoryGb: number; online: boolean; boxKey: string | null; agentVersion: string | null; net: string | null }[];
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
}

export interface NetworkStats {
  computersOnline: number;
  computersLending: number;
  cpus: number;
  memoryGb: number;
  gpus: { total: number; consumer: number; high: number; datacenter: number };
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

  register(email: string, password: string) {
    return this.call<{ token: string }>("POST", "/v1/auth/register", { email, password });
  }
  login(email: string, password: string) {
    return this.call<{ token: string }>("POST", "/v1/auth/login", { email, password });
  }
  me() {
    return this.call<Me>("GET", "/v1/me");
  }
  ledger() {
    return this.call<{ entries: { delta: number; reason: string; created_at: string }[] }>("GET", "/v1/ledger");
  }

  heartbeat(body: { nodeId: string; address: string; publicKey: string; cacheMax: number; capacity?: Capacity | null; deviceHash?: string; name?: string; agentVersion?: string; boxKey?: string; groupStates?: Record<string, { state: string; detail?: string }> }) {
    return this.call<{ ok: true; cache: { repoId: string; version: string }[]; groups?: GroupOrder[]; teamStarts?: { teamId: string; model: string; custom?: unknown }[] }>("POST", "/v1/nodes/heartbeat", body);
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

  submitJob(kind: "container" | "inference", spec: unknown, payload: string, requesterBoxKey: string, placement: Placement = "auto") {
    return this.call<JobView>("POST", "/v1/jobs", { kind, spec, payload, requesterBoxKey, placement });
  }
  groups() {
    return this.call<{ groups: GroupView[]; hours?: GroupHoursView }>("GET", "/v1/groups");
  }
  createGroup(body: { model: string; custom?: { repo: string; file: string }; hostNodeId: string; workers: string[]; keys: Record<string, string>; teamId?: string }) {
    return this.call<{ id: string }>("POST", "/v1/groups", body);
  }
  shareGroup(id: string, shared: boolean) {
    return this.call<{ ok: true }>("POST", `/v1/groups/${encodeURIComponent(id)}/share`, { shared });
  }
  deleteGroup(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/groups/${encodeURIComponent(id)}`);
  }
  teams() {
    return this.call<{ teams: TeamView[] }>("GET", "/v1/teams");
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
  aiModels() {
    return this.call<{ models: AiModel[] }>("GET", "/v1/ai/models");
  }
  aiChat(body: { model: string; system?: string; messages: { role: "user" | "assistant"; content: string; images?: string[] }[]; maxTokens?: number }) {
    return this.call<{ model: string; content: string; refused: boolean; servedBy: string; usage: { inputTokens: number; outputTokens: number }; cost: number }>(
      "POST", "/v1/ai/chat", body, 300_000);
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
  cancelJob(id: string) {
    return this.call<{ ok: true }>("DELETE", `/v1/jobs/${encodeURIComponent(id)}`);
  }
  fileLimits(placement: Placement = "auto") {
    return this.call<FileLimits>("GET", `/v1/files/limits?placement=${placement}`);
  }
  createFile(bytes: number) {
    return this.call<NewFile>("POST", "/v1/files", { bytes });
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
  claimJob(nodeId: string, boxKey: string) {
    return this.call<{ job: ClaimedJob | null }>("POST", "/v1/jobs/claim", { nodeId, boxKey });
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

export interface PlansInfo {
  currency: string;
  plans: { id: "free" | "base" | "pro" | "max"; priceEurMonth: number; monthlyCredits: number; threshold: number; priority: number; maxGpu: string; maxModel: string }[];
  recharge: { minEur: number; maxEur: number; creditsPerEur: number };
  welcomeCredits: number;
  /** Whether payments are active. */
  payments: boolean;
}
