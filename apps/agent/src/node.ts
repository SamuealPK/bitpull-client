import { refreshTeamRules } from "./teammemory.js";
import { tryEevee, warmBlenderGpu } from "./blenderlocal.js";
import { checkWindow } from "./lendwindow.js";
import { appVersion } from "./updatenote.js";
import { managedOllama, managedOllamaExe, recoverOllama } from "./ollama.js";
import { officialOllama } from "./setup.js";
import { companySlots, followCompany } from "./company.js";
import { officeNow, officeOffer } from "./office.js";
import { DEFAULT_LENDING } from "./config.js";
import { setUpVoice } from "./voice.js";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { join } from "node:path";
import { groupModel, isStretchModel, MANIFEST_FILE, validateManifest } from "@bitpull/core";
import { cachedRepos, syncCache } from "./cache.js";
import type { PublishedRepo } from "./config.js";
import { startFileServer } from "./fileserver.js";
import { startRelayClient } from "./relayclient.js";
import { groupEngine } from "./aitasks.js";
import { StretchManager, type StretchOptions } from "./stretch.js";
import { GroupManager, type GroupOptions } from "./group.js";
import { lemonade } from "./lemonade.js";
import { selectSandbox } from "./sandbox.js";
import { inferenceSlots, machineInfo } from "./hardware.js";
import { buildRelease, deliverPendingKeys, heartbeat, startTeamCopy, type AgentContext } from "./tools.js";
import { detectCapacity, lendingAllowed, startWorker, type WorkerStatus } from "./worker.js";

export interface NodeStatus {
  online: boolean;
  lastHeartbeat: string | null;
  relay: "direct" | "connected" | "disconnected";
  cached: number;
  worker: WorkerStatus;
  lastError: string | null;
}

export interface RunningNode {
  status: NodeStatus;
  servedRepos: () => PublishedRepo[];
  pauseLending: (paused: boolean) => Promise<void>;
  tick: () => Promise<void>;
  stop: () => Promise<void>;
}

/** If the files of a published folder changed, publishes the new signed version. */
export async function republishIfChanged(ctx: AgentContext): Promise<string[]> {
  const updated: string[] = [];
  for (const repo of ctx.config.repos) {
    try {
      const v = validateManifest(JSON.parse(await readFile(join(repo.path, MANIFEST_FILE), "utf8")));
      if (!v.ok) continue;
      const release = await buildRelease(ctx, repo.path, v.manifest);
      if (release.version === repo.version) continue;
      await ctx.client.publish(ctx.config.nodeId, release);
      repo.version = release.version;
      updated.push(repo.name);
    } catch (err) {
      console.error(`Republish of ${repo.name} failed: ${(err as Error).message}`);
    }
  }
  if (updated.length) await ctx.save();
  return updated;
}

/** Starts everything this computer does for the network. */
export async function startNode(ctx: AgentContext, home: string, opts: { heartbeatMs?: number; workerPollMs?: number; bindHost?: string; groups?: GroupOptions; stretch?: StretchOptions; voiceSetup?: boolean } = {}): Promise<RunningNode> {
  if (!ctx.config.token) throw new Error('Not logged in on this computer. Run "bitpull login --device" and approve the code on the website (or open the BitPull app and log in there).');
  let cache: PublishedRepo[] = await cachedRepos(home);
  const servedRepos = () => [...ctx.config.repos, ...cache];
  const status: NodeStatus = {
    online: false,
    lastHeartbeat: null,
    relay: ctx.config.publicAddress ? "direct" : "disconnected",
    cached: cache.length,
    worker: { state: "off", completed: 0 },
    lastError: null,
  };

  ctx.home = home;
  ctx.jobRunning = () => !!status.worker.currentJob;
  // The image/speech/music engine, if the user installed it from the dashboard.
  void lemonade.start().catch(() => false);
  // The Ollama BitPull put in ~/.bitpull (Tab completion), when no other Ollama answers.
  // How many questions this computer answers at once when it lends (hardware.ts), for Ollama and for the worker.
  const slots = process.env.VITEST ? Promise.resolve(1) : machineInfo().then(inferenceSlots, () => 1);
  await recoverOllama();
  if (managedOllamaExe() && !officialOllama()) void slots.then((n) => managedOllama.start(ctx.config.ollamaUrl, n)).catch(() => false);
  const sandbox = async () => (ctx.config.lending.containers ? (await selectSandbox(ctx.config.lending.sandbox)).sandbox : null);
  // Progress reaches the other computers within seconds, not at the next regular heartbeat.
  let reportSoon: NodeJS.Timeout | null = null;
  const groups = new GroupManager(ctx, () => {
    reportSoon ??= setTimeout(() => {
      reportSoon = null;
      void heartbeat(ctx).catch(() => undefined);
    }, 4000);
  }, opts.groups);
  ctx.groups = groups;
  const stretch = new StretchManager(ctx, () => {
    reportSoon ??= setTimeout(() => {
      reportSoon = null;
      void heartbeat(ctx).catch(() => undefined);
    }, 4000);
  }, opts.stretch);
  ctx.stretch = stretch;
  groupEngine.chat = (spec, signal) => (isStretchModel(spec.model) ? stretch.chat(spec, signal) : groups.chat(spec, signal));
  groupEngine.stream = (spec, signal, onText) => (isStretchModel(spec.model) ? stretch : groups).stream({ model: spec.model, messages: spec.messages ?? [], maxTokens: spec.maxTokens, temperature: spec.temperature }, signal, onText);
  // A computer of a company (2026-12-17) works for its people only: no lending rules, no jobs but questions to models.
  const company = !!ctx.config.companyComputer;
  const atOnce = slots.then((n) => (company ? companySlots(n) : n));
  // Lending to others follows the person's rules; their own jobs come anyway ("ownOnly"), unless the computer
  // itself cannot take them (disk or memory nearly full).
  /** What this computer offers colleagues now (office.ts), beside what it lends to others. */
  const withOffice = async () => {
    const own = await lendable();
    const rule = ctx.config.office;
    if (company || !rule) return own;
    const now = await officeNow(ctx.config);
    const base = own ?? { ...(await detectCapacity({ ...ctx.config.lending, containers: false, serveModels: false }, ctx.config.ollamaUrl, null)), containers: false, models: [], ownOnly: true };
    return { ...base, ...(now.ok ? { office: await officeOffer(ctx.config) } : { officeWhy: now.why }) };
  };
  const lendable = async () => {
    if (company) return { ...(await detectCapacity({ ...ctx.config.lending, enabled: true, containers: false, serveModels: true, models: [], aiLimits: DEFAULT_LENDING.aiLimits, maxMemoryMb: Number.MAX_SAFE_INTEGER }, ctx.config.ollamaUrl, null, true)), containers: false, ownOnly: true, slots: await atOnce };
    const allowed = await lendingAllowed(ctx.config.lending);
    if (!allowed.ok && !allowed.own) return null;
    const capacity = await detectCapacity(ctx.config.lending, ctx.config.ollamaUrl, await sandbox());
    return allowed.ok ? capacity : { ...capacity, ownOnly: true };
  };

  ctx.capacity = async () => {
    const capacity = await withOffice();
    if (!capacity) return capacity;
    const ready = groups.readyModels();
    // BitPull Stretch: always its owner's; lent while it runs, when it is fast enough.
    const lent = company || !ctx.config.lending.serveModels || !capacity.models ? [] : await stretch.lent();
    const own = [...(capacity.ownModels ?? []), ...stretch.installed().filter((m) => !lent.includes(m))];
    return { ...capacity, models: [...capacity.models, ...lent], ownModels: own.slice(0, 100), privateModels: ready };
  };

  let server: Server | null = null;
  let relay: { stop: () => void } | null = null;
  if (ctx.config.publicAddress) {
    server = await startFileServer(servedRepos, ctx.config.port, opts.bindHost);
  } else {
    relay = startRelayClient({
      coordinatorUrl: ctx.config.coordinatorUrl,
      token: ctx.config.token,
      nodeId: ctx.config.nodeId,
      repos: servedRepos,
      keepaliveMs: opts.groups?.keepaliveMs,
      onStatus: (c) => (status.relay = c ? "connected" : "disconnected"),
    });
  }

  let lastRepublish = 0;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const hb = await heartbeat(ctx);
      void refreshTeamRules(ctx).catch(() => undefined);
      status.online = true;
      status.lastHeartbeat = new Date().toISOString();
      status.lastError = null;
      // Jobs this user submitted and left running: hand their keys to the nodes that took them.
      await deliverPendingKeys(ctx).catch(() => 0);
      groups.sync(hb.groups ?? []);
      if (hb.office !== undefined && JSON.stringify(hb.office) !== JSON.stringify(ctx.config.office ?? null)) {
        ctx.config.office = hb.office;
        await ctx.save();
      }
      if (hb.company && company) await followCompany(ctx, hb.company, (await ctx.capacity?.())?.models ?? []).catch((err) => console.error(`Company: ${(err as Error).message}`));
      // A copy of the shared group stopped because a computer went away: this computer starts it again.
      for (const order of hb.teamStarts ?? []) {
        if (!groupModel(order.model)) continue; // a model chosen on Hugging Face is started again by a person
        void startTeamCopy(ctx, order.teamId, order.model).catch((err) => console.error(`Shared group: could not start ${order.model} again: ${(err as Error).message}`));
      }
      await syncCache(ctx, home, hb.cache);
      cache = await cachedRepos(home);
      status.cached = cache.length;
      if (Date.now() - lastRepublish > 5 * 60_000) {
        lastRepublish = Date.now();
        await republishIfChanged(ctx);
      }
    } catch (err) {
      status.online = false;
      status.lastError = (err as Error).message;
    } finally {
      busy = false;
    }
  };
  // The first heartbeat may take minutes (Docker isolation check, slow network): it must not delay
  // the dashboard, or the desktop app reports "the agent does not respond". It runs in the background.
  void tick();
  // A lending window: ended when its time comes, the computer kept awake meanwhile if asked.
  const windowTimer = setInterval(() => void checkWindow(ctx.config, () => ctx.save()).catch(() => undefined), 60_000);
  windowTimer.unref();
  // Private LoRA (2026-12-11): projects marked "nightly" train again between 2 and 5 when their code changed.
  void import("./lora.js").then((l) => l.startNightly({ ollamaUrl: () => ctx.config.ollamaUrl })).catch(() => undefined);
  void checkWindow(ctx.config, () => ctx.save()).catch(() => undefined);
  // The microphone ready with nothing to do: the speech engine and the Whisper that suits this computer are
  // installed in the background, a minute after the start so the app opens at full speed (owner, 2026-11-28).
  if (opts.voiceSetup !== false && !company && !process.env.VITEST) setTimeout(() => void setUpVoice(ctx).catch(() => undefined), 60_000).unref();
  // Skills: BitPull's own the first time, then the catalog's updates (those changed by hand wait for the person).
  if (!process.env.VITEST) {
    const skillsTick = async () => {
      const { seedBundledSkills, checkSkillUpdates, shareSkills } = await import("./skillstore.js");
      await seedBundledSkills(ctx).catch(() => undefined);
      await checkSkillUpdates(ctx).catch(() => undefined);
      await shareSkills(ctx).catch(() => undefined);
    };
    setTimeout(() => void skillsTick(), 20_000).unref();
    setInterval(() => void skillsTick(), 12 * 3600_000).unref();
  }
  // Ollama kept up to date and the models the person waits for (enginetick.ts, 2026-12-25).
  if (!process.env.VITEST) {
    const engineTick = () => import("./enginetick.js").then((e) => e.engineTick(ctx)).catch(() => undefined);
    setTimeout(() => void engineTick(), 5 * 60_000).unref();
    setInterval(() => void engineTick(), 30 * 60_000).unref();
  }
  const timer = setInterval(tick, opts.heartbeatMs ?? 30_000);
  // Windows, once per app version: Docker gets the memory jobs need before this computer takes any (2026-12-08).
  let dockerReady = false;
  void import("./dockermemory.js")
    .then(({ fixDockerMemory }) => fixDockerMemory(ctx.config, appVersion()))
    .then(async (state) => {
      if (state) {
        ctx.config.dockerMemory = state;
        await ctx.save();
      }
    })
    .catch(() => undefined)
    .finally(() => (dockerReady = true));
  // The first use of the graphics card by Blender, prepared once in the background (macOS, 2026-12-09).
  if (!process.env.VITEST) {
    const eevee = () => void tryEevee().catch(() => undefined);
    setTimeout(() => { warmBlenderGpu(); eevee(); }, 60_000).unref();
    // Again when a try is due: after one that failed, or when Blender was installed or updated meanwhile (2026-12-26).
    setInterval(eevee, 10 * 60_000).unref();
  }
  const worker = startWorker(ctx, {
    // Someone in the office is waiting for each answer.
    pollMs: opts.workerPollMs ?? (company ? 1000 : undefined),
    sandbox: company ? async () => null : sandbox,
    rules: async () => company ? { ok: true } : (dockerReady ? lendingAllowed(ctx.config.lending) : { ok: false, reason: "docker_setup", own: false }),
  });
  void atOnce.then((n) => worker.setInferenceSlots(n));
  status.worker = worker.status;

  return {
    status,
    servedRepos,
    tick,
    pauseLending: async (paused) => {
      ctx.config.lending.paused = paused;
      await ctx.save();
      if (paused) worker.abortCurrent();
    },
    stop: async () => {
      clearInterval(timer);
      worker.stop();
      relay?.stop();
      lemonade.stop();
      managedOllama.stop();
      groups.stop();
      stretch.stop();
      if (reportSoon) clearTimeout(reportSoon);
      await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    },
  };
}
