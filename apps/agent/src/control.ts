import { kaggleRun } from "./kagglerun.js";
import { fingerprint } from "./knownkeys.js";
import { newerVersion, noteUpdated, UPDATE_MANIFEST } from "./updatenote.js";
import { findEditors, importPreview, vscodeImport, type EditorId } from "./importide.js";
import { LSP_SERVERS, lspSocket } from "./lsp.js";
import { installVscodium, vscodiumInstalled, VscodiumServer, vscodiumTarget } from "./vscodium.js";
import { VscodeBridge, type BridgeCommand } from "./vscodebridge.js";
import { addDocs, docsEmbed, docsName, listDocs, removeDocs } from "./agentcontext.js";
import { agentMessage, listAgentFiles, newAgentFile, readAgentFile, webhookMode } from "./agentfiles.js";
import { isOwnReply, replyTarget, sendReply } from "./hookreply.js";

let docsAdding: { name: string; pages: number } | null = null;
const NextEditBody = z.object({
  path: z.string().max(1000).optional(),
  language: z.string().max(60).optional(),
  window: z.string().max(20_000),
  firstLine: z.number().int().min(1),
  cursorLine: z.number().int().min(1),
  edits: z.array(z.object({ line: z.number().int().min(1), before: z.string().max(2000), after: z.string().max(2000) })).max(20),
});
import { codeIndex } from "./codeindex.js";
import { completionSettings, completionStatus, inlineComplete, installCompletionModel, nextEdit, searchState, takeSearchProblem, turnSearchOn } from "./complete.js";
import { BrowserBridge } from "./browser.js";
import { extensionFolder, showExtensionFolder } from "./browserext.js";
import { checkWindow, endWindow, MAX_WINDOW_HOURS, startWindow } from "./lendwindow.js";
import { runCommand } from "./computer.js";
import { LiveBridge } from "./computerlive.js";
import { createProject } from "./projectkit.js";
import { countUse, setUsageStats, startUsageReports, usageOn } from "./usage.js";
import { machineInfo } from "./hardware.js";
import { qrSvg, RemoteControl } from "./remote.js";
import { homedir } from "node:os";
import { CloudCopySync } from "./cloudcopy.js";
import { workspaceState, workspaceUnlock } from "./cloudworkspace.js";
import { localAddresses } from "./tunnel.js";
import { timingSafeEqual } from "node:crypto";
import { openPorts } from "./ports.js";
import { previewHub } from "./preview.js";
import { backendLanguage, chooseMachine, hasBackend, machineKind, machineQuote, setStats, statsReport } from "./deploy.js";
import { connectorCards, disconnectCard } from "./accountconnectors.js";
import { accounts, addDomain, checkDomain, connect, deployJob, disconnect, forgetPublished, removeDomain, isProvider, neonClaimLink, PROVIDERS, publishedSites, setHostingClient, siteInfo, siteRollback, siteVersions, unpublishBitpull, startPublish, startService, useConnector } from "./deploy.js";
import { createSite, figmaUrl } from "./sitekit.js";
import { cleanEnv } from "./projects.js";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { Drops, MAX_DROP_FILE_BYTES } from "./drops.js";
import { TerminalFiles } from "./termfiles.js";
import { expandSkill, listSkills, skillLabel, SkillTrustError, trustSkill } from "./quick.js";
import { installNaturalVoices, naturalVoices, speakNatural, transcribe, voiceRoute, voiceSetup } from "./voice.js";
import { By, deleteTask, markSeen, saveTask, scheduleOverview, Scheduler, type SchedulerOptions, systemNotify, uiText } from "./schedule.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as netServer } from "node:net";
import { createRequire } from "node:module";
import { loadPty, ptyLoadError, terminalSocket, Terminals } from "./terminal.js";
import { basename, dirname, extname, isAbsolute, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { GPU_CLASSES, GROUP_MODELS, MANIFEST_FILE, maskSecrets } from "@bitpull/core";
import { hubFiles, searchHub } from "./hub.js";
import { localApi } from "./localapi.js";
import { Assistant, type AssistantOptions } from "./assistant.js";
import { ProjectManager, type ProjectOptions } from "./projects.js";
import { assetType, builtInTranslations, contentPolicy, nonce, uiAsset, uiAssetTagged, uiBuild, UiSessions, versionedPath, withBuild, withNonce } from "./uiassets.js";
import { Workspace } from "./workspace.js";
import { googleClient, GOOGLE_SETUP, saveGoogleClient, setGoogleSite } from "./googleapps.js";
import { PcFiles } from "./pcfiles.js";
import { checkSkillUpdates, improveSkill, installedSkills, installSkill, publishSkill, readSkillFiles, saveSkill, setShareSkills, shareSkills, skillUpdatePreview, uninstallSkill, useSkill } from "./skillstore.js";
import { allAgents } from "./allagents.js";
import { answering, chatTurn, deleteChat, deleteGroup, getChat, keepReply, keepTurn, listChats, listGroups, moveChat, saveChat, saveGroup, streamChat } from "./chats.js";
import { z } from "zod";
import { ApiError, CoordinatorClient } from "./client.js";
import { autoJob, setCodeGuard, startAuto } from "./siteauto.js";
import { actionByName, ApprovalQueue, mcpNeedsApproval } from "./actions.js";
import { AsAsked } from "./consent.js";
import { authorisedFolder, bitpullHome, localApiKey } from "./config.js";
import { stats } from "./stats.js";
import { listIconThemes, userFile, userThemeFile } from "./iconthemes.js";
import { securityCheck } from "./securitycheck.js";
import { CollabGuest, CollabHost } from "./collab.js";
import { copyTemplate, communityMarker, publishTemplate } from "./templates.js";
import { downloadWebProject } from "./webprojects.js";
import { WebSyncManager } from "./websync.js";
import { addByAddress, addConnector, addIntegration, connectorList, finishLogin, integrations, login as integrationLogin, publicView, searchRegistry, setLoginReturn, testIntegration, updateIntegration } from "./mcpintegrations.js";
import { cachedIcon, extensionContributions, installedExtensions, installExtension, resolveColorTheme, searchExtensions, uninstallExtension } from "./extensions.js";
import { configurations as debugConfigurations, DebugManager, launchTemplate } from "./debug.js";
import { logoutComputer, startDeviceLogin, waitDeviceLogin } from "./devicelogin.js";
import type { RunningNode } from "./node.js";
import { RentedStarts } from "./rentedstart.js";
import { askOpenModel, rentedQuote, chatModels, groupPreview, myNetwork, prepareDraft, publishRepo, setInNetwork, startGroup, startTeamCopy, teamCode, ToolError, type AgentContext } from "./tools.js";
import { resetSandboxCache, selectSandbox } from "./sandbox.js";
import { connectTool, IntegrationError, toolStatus } from "./integrations.js";
import { catalogModel } from "@bitpull/core";
import { aiUsageTotals } from "./aitasks.js";
import { doctor } from "./doctor.js";
import { DEFAULT_WAIT_MINUTES } from "./tools.js";
import { isCompanyModel } from "./company.js";
import { screenChat, screenModel, screenModels } from "./computeruse.js";
import { ComputerUse } from "./computerapp.js";
import { sendRating } from "./rating.js";
import { downloadInstaller, installersFor, installLemonadeTask, refreshPath, openInBrowser, pullLemonadeModel, pullModel, setupStatus, startApp, startDocker, resetMicrophone, openMicrophoneSettings } from "./setup.js";
import { ENGINES, planRender, planText, renderStatus, startRender, stopRender } from "./render.js";
import { kagglePurpose, PERSON_PLACES, RENDER_PLACES, renderPlaces } from "./farrender.js";
import { editFilm, addMedia, askChange, checkVideo, videoResources, createFilm, filmFolder, filmStatus, filmStatusText, listFilms, listMedia, makeVideos, MEDIA_DIR, removeMedia, renderCost, renderFilm, setReferences, SOUND_ROLES, stopFilm, updateMedia, VIDEOS_DIR, viewableFile, waitFilm } from "./films.js";
import { GPU_CLASSES as RENDER_GPUS } from "@bitpull/core";
import { ASSETS_DIR, getAsset, listAssets, makeAssetPreviews, publishAsset, removeAsset, saveAssetFromVideo, searchLibraries, searchShared, takeFromLibrary, useAssetInVideo } from "./assets.js";
import { makeMusic, makeVoice, searchSounds, takeSound } from "./videoaudio.js";
import { readStudio, studioContinue, studioEstimate, studioLive, studioModels, studioPlace, studioSend, studioSetModel, studioStart, studioState, studioStop } from "./videostudio.js";
const VideoReference = z.object({ mediaId: z.string().max(40).optional(), path: z.string().max(1000).optional(), name: z.string().max(200).optional(), role: z.string().min(1).max(40), note: z.string().max(2000).optional(), shot: z.string().max(40).optional() });
const VideoSound = z.object({ mediaId: z.string().max(40), role: z.enum(SOUND_ROLES), startSec: z.number().min(0).max(3600).default(0), volume: z.number().min(0).max(2).default(1), note: z.string().max(500).optional() });
const VideoNew = z.object({
  title: z.string().min(1).max(80),
  brief: z.string().min(1).max(8000),
  references: z.array(VideoReference).max(20).optional(),
  sounds: z.array(VideoSound).max(20).optional(),
  seconds: z.number().min(1).max(3600).optional(),
  quality: z.enum(["draft", "hd", "full-hd", "4k"]).optional(),
  fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).optional(),
  aspect: z.enum(["16:9", "9:16", "1:1", "4:5", "21:9"]).optional(),
  width: z.number().int().min(16).max(7680).optional(),
  height: z.number().int().min(16).max(7680).optional(),
});
const AssetSearch = z.object({ q: z.string().max(120).optional(), category: z.string().max(20).optional(), sort: z.enum(["popular", "rating", "new", "price"]).optional(), free: z.boolean().optional(), offset: z.number().int().min(0).max(10_000).optional() });
const AssetPublish = z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/), price: z.number().int().min(0).max(100_000_000).optional(), author: z.string().trim().min(1).max(40).optional() });
const VideoVoice = z.object({ text: z.string().min(1).max(20_000), voice: z.string().max(40).optional(), name: z.string().max(80).optional(), placement: z.enum(["mine", "auto"]).optional() });
const VideoMusic = z.object({ prompt: z.string().min(1).max(2000), seconds: z.number().min(5).max(600).optional(), lyrics: z.string().max(4000).optional(), name: z.string().max(80).optional(), placement: z.enum(["mine", "auto"]).optional() });
const VideoChange = z.object({ folder: z.string().min(1).max(1000), shot: z.string().max(40).nullable().optional(), text: z.string().min(1).max(4000), at: z.object({ x: z.number(), y: z.number() }).optional(), references: z.array(VideoReference).max(20).optional(), sounds: z.array(VideoSound.extend({ startSec: z.number().min(0).max(3600).optional() })).max(20).optional() });
const VideoRender = z.object({ aiPurpose: z.boolean().optional(), folder: z.string().min(1).max(1000), shots: z.array(z.string().max(40)).max(200).optional(), placement: z.enum(PERSON_PLACES).optional(), teamId: z.string().max(60).optional(), engine: z.enum(ENGINES).optional(), maxCredits: z.number().positive().max(100_000).optional() });
const RenderInput = z.object({ file: z.string().min(1).max(1000), frames: z.string().max(200).optional(), gpu: z.enum(RENDER_GPUS).optional(), maxCredits: z.number().positive().max(100_000).optional(), placement: z.enum(RENDER_PLACES).optional() }).strict();
import { detectCapacity, lendingAllowed, ruleSupport } from "./worker.js";

/** What may be asked of the video's sound (realaudio.ts). */
const AudioAskSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("voice"), index: z.number().int().min(0).max(999), text: z.string().min(1).max(5000), voice: z.string().min(1).max(120), language: z.string().max(10).optional(), emotion: z.string().max(30).optional(), speed: z.number().min(0.5).max(2).optional(), model: z.string().max(80).optional() }),
  z.object({ kind: z.enum(["music", "sound", "ambience"]), prompt: z.string().min(1).max(2000), seconds: z.number().min(1).max(300), startSec: z.number().min(0).max(36_000), volume: z.number().min(0).max(4).optional(), model: z.string().max(80).optional() }),
]);

/** The dashboard page: embedded at build time in the packaged app, read from disk in development. */
declare const __BITPULL_UI__: string | undefined;
declare const __BITPULL_VERSION__: string | undefined;
const APP_VERSION = typeof __BITPULL_VERSION__ === "string" ? __BITPULL_VERSION__ : "dev";

/** True when the agent runs inside the installed desktop app (which installs updates). */
const inDesktopApp = () => /bitpull-agent(\.exe)?$/i.test(process.execPath);

/** "0.1.10" > "0.1.9" */
const stretchOf = (ctx: AgentContext) => {
  if (!ctx.stretch) throw new ToolError("app_not_running");
  return ctx.stretch;
};

export { newerVersion };

export const UI_LANGUAGES = ["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "ru", "id", "de", "it"];

/** Dashboard translations: embedded in the packaged app, read from disk in development. */
async function dashboardStrings(lang: string): Promise<string | null> {
  if (!UI_LANGUAGES.includes(lang)) return null;
  const d = builtInTranslations(lang);
  if (d !== undefined) return d ? JSON.stringify(d) : null;
  return readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "i18n", `${lang}.json`), "utf8").catch(() => null);
}
async function dashboardHtml(): Promise<string> {
  if (typeof __BITPULL_UI__ === "string") return __BITPULL_UI__;
  return readFile(join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "index.html"), "utf8");
}

const AiLimit = z.object({ requests: z.number().int().min(0).max(10_000_000).nullable(), tokens: z.number().int().min(0).max(100_000_000_000).nullable() });

const Settings = z.object({
  cacheMax: z.number().int().min(0).max(1000).optional(),
  /** How long to wait for answers from the network's AI models, in minutes. */
  answerWaitMinutes: z.number().int().min(1).max(120).optional(),
  lending: z
    .object({
      enabled: z.boolean(),
      maxCpus: z.number().min(0.25).max(256),
      maxMemoryMb: z.number().int().min(256).max(4_194_304),
      maxDiskGb: z.number().int().min(1).max(1_000_000).nullable(),
      gpu: z.enum(GPU_CLASSES),
      containers: z.boolean(),
      sandbox: z.enum(["auto", "apple", "kata", "gvisor", "docker"]),
      serveModels: z.boolean(),
      models: z.array(z.string().max(100)).max(100),
      idleMinutes: z.number().int().min(0).max(1440),
      onlyOnAc: z.boolean(),
      hours: z.tuple([z.number().int().min(0).max(23), z.number().int().min(0).max(24)]).nullable(),
      aiLimits: z.object({ day: AiLimit, week: AiLimit, month: AiLimit }),
      keepAwake: z.boolean(),
    })
    .partial()
    .optional(),
});

/** Text of a message: a string, or (as many tools send it) a list of parts of which the text ones count. */
const MessageText = z.union([z.string(), z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough())]).transform((c) => (typeof c === "string" ? c : c.map((p) => p.text ?? "").join("")));

const ChatBody = z.object({
  model: z.string().optional(),
  // Tool calls (2026-12-11): an assistant turn that called tools and the "tool" turns with their results become text
  // the model reads; the tools themselves go to the model as native tools.
  messages: z
    .array(z.object({ role: z.enum(["system", "developer", "user", "assistant", "tool"]), content: MessageText.nullish().transform((c) => c ?? ""), tool_calls: z.array(z.object({ id: z.string().optional(), function: z.object({ name: z.string(), arguments: z.string().optional() }) }).passthrough()).optional(), tool_call_id: z.string().optional() }))
    .min(1)
    .transform((list) =>
      list.map((m) =>
        m.role === "tool"
          ? { role: "user" as const, content: `Result of tool call ${m.tool_call_id ?? ""}:\n${m.content}` }
          : m.role === "assistant" && m.tool_calls?.length
            ? { role: "assistant" as const, content: `${m.content ? `${m.content}\n` : ""}${m.tool_calls.map((c) => `Called tool ${c.function.name} (${c.id ?? ""}) with ${c.function.arguments ?? "{}"}`).join("\n")}` }
            : { role: m.role === "developer" ? ("system" as const) : (m.role as "system" | "user" | "assistant"), content: m.content },
      ),
    ),
  tools: z.array(z.object({ type: z.string().optional(), function: z.object({ name: z.string().max(64), description: z.string().max(2000).optional(), parameters: z.record(z.string(), z.unknown()).optional() }) })).max(64).optional(),
  max_tokens: z.number().int().min(1).max(32_000).nullish().transform((v) => v ?? undefined),
  max_completion_tokens: z.number().int().min(1).max(32_000).nullish().transform((v) => v ?? undefined),
  temperature: z.number().min(0).max(2).nullish().transform((v) => v ?? undefined),
  /** Tools that read answers as a stream get the whole answer as one piece of it. */
  stream: z.boolean().nullish(),
});

/**
 * A Studio request from an AI assistant: pictures may be https links or files of folders authorised in BitPull (read
 * here and sent as data URLs, 12 MB at most each). Nothing outside those folders is read.
 */
async function studioInput(b: Record<string, unknown>, cfg = currentConfig): Promise<Record<string, unknown>> {
  const picture = async (v: unknown): Promise<string | undefined> => {
    if (typeof v !== "string" || !v) return undefined;
    if (/^https:\/\//.test(v) || v.startsWith("data:image/")) return v;
    if (!cfg) throw new Error("not ready");
    const dir = await authorisedFolder(cfg, dirname(v));
    if (!dir) throw new Error(`${v} is not inside a folder you authorised in BitPull.`);
    const bytes = await readFile(join(dir, basename(v)));
    if (bytes.length > 12_000_000) throw new Error(`${v} is larger than 12 MB.`);
    const ext = extname(v).slice(1).toLowerCase();
    const type = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
    return `data:${type};base64,${bytes.toString("base64")}`;
  };
  const { image, endImage, references, ...rest } = b;
  return {
    ...rest,
    ...(image ? { image: await picture(image) } : {}),
    ...(endImage ? { endImage: await picture(endImage) } : {}),
    ...(Array.isArray(references) ? { references: (await Promise.all(references.slice(0, 8).map(picture))).filter(Boolean) } : {}),
  };
}
let currentConfig: import("./config.js").Config | null = null;

/** A route used by one action takes exactly what the action takes. */
const actionInput = <T>(name: string, b: unknown) => actionByName(name)!.input.parse(b) as T;

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readJson(req: IncomingMessage, limit = 2_000_000): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new ToolError("body too large");
    chunks.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    throw new ToolError("invalid JSON");
  }
}

function send(res: ServerResponse, status: number, body: unknown, type = "application/json") {
  res.writeHead(status, { "content-type": type, "x-content-type-options": "nosniff", "cache-control": "no-store" });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

/** An error as the pages get it: status and body. */
function failure(err: unknown): [number, Record<string, unknown>] {
  if (err instanceof z.ZodError) return [400, { error: "invalid_request", details: err.issues.map((i) => i.message) }];
  if (err instanceof ToolError || err instanceof ApiError) return [400, { error: err.message }];
  if ((err as NodeJS.ErrnoException).code === "ENOENT") return [400, { error: "not found on disk" }];
  console.error(err);
  return [500, { error: "internal" }];
}

/** Local dashboard and API of the agent, reachable only from this computer. */
/** How long BitPull must go unused before a downloaded update installs itself (and the app restarts). */
export const UPDATE_IDLE_MS = 30 * 60_000;

/** This computer for the Models tab: an NVIDIA card and its memory. */
/** Work of this process that takes long: renders, videos being made realistic, models being made, runs on Kaggle. */
async function longWork(): Promise<number> {
  const [{ filmsRunning }, { realisticRunning }, { labTasks }, { kaggleRuns }, { rendersRunning }] = await Promise.all([import("./films.js"), import("./realistic.js"), import("./modellab.js"), import("./kaggle.js"), import("./render.js")]);
  const kaggle = (await kaggleRuns().catch(() => [])).filter((r) => r.state === "preparing").length;
  return filmsRunning() + realisticRunning() + rendersRunning() + labTasks().filter((t) => t.state === "running").length + kaggle;
}
async function labMachine() {
  const { gpus, freeDiskBytes } = await machineInfo();
  const nvidia = gpus.filter((g) => /nvidia|geforce|rtx|quadro|tesla/i.test(g.name));
  return { hasNvidia: nvidia.length > 0, freeDiskBytes, vramMb: Math.max(0, ...nvidia.map((g) => g.memoryMb ?? 0)) || undefined };
}
export function startControlServer(ctx: AgentContext, node: RunningNode, port = ctx.config.controlPort, hooks: { onLogout?: () => void; projects?: ProjectOptions; assistant?: AssistantOptions; scheduler?: SchedulerOptions } = {}): Promise<Server> {
  let boundPort = port;
  // BitPull using the computer: its brain and its Mac app, on while the person's switch is on (computerapp.ts).
  currentConfig = ctx.config;
  const computer = new ComputerUse(ctx, () => boundPort);
  // Live (computerlive.ts): the brain's realtime session, through BitPull's server.
  const liveBridge = new LiveBridge(ctx);
  // Only the desktop app updates itself while nobody is looking: its first start on a new version leaves a notice.
  if (inDesktopApp() && noteUpdated(ctx.config, APP_VERSION)) void ctx.save().catch(() => undefined);
  const workspace = new Workspace(ctx);
  const pcFiles = new PcFiles(ctx);
  const preview = previewHub();
  preview.language = () => ctx.config.language;
  const debug = new DebugManager(() => ctx.config);
  const cloud = new CloudCopySync(() => ctx.config, async () => ctx.save(), () => (ctx.client.loggedIn ? ctx.client : null));
  const projects = new ProjectManager(ctx, { remember: (root, rel, text, why) => workspace.remember(root, rel, text, why), persist: process.env.BITPULL_NO_PERSIST !== "1", ...hooks.projects });
  // The agents of before a restart come back (background ones that were working go on).
  void projects.restoreSaved().catch(() => 0);
  const uiSessions = new UiSessions();
  const drops = new Drops();
  const termFiles = new TerminalFiles(join(ctx.home ?? bitpullHome(), "files"));
  /** Authorises a folder: it can then be opened in Projects, published, and used by the terminal. */
  const addFolder = async (path: string) => {
    const real = await realpath(path);
    if (!(await stat(real)).isDirectory()) throw new ToolError("not a folder");
    // The whole disk, the home folder, or any folder holding BitPull's own keys: never (an AI tricked by a
    // web page or a repository could otherwise authorise them and publish them).
    const own = await realpath(ctx.home ?? bitpullHome()).catch(() => ctx.home ?? bitpullHome());
    const home = await realpath(homedir()).catch(() => homedir());
    if (real === home || own === real || own.startsWith(real.endsWith(sep) ? real : real + sep)) throw new ToolError("This folder is too wide: choose the folder of one project.");
    if (!ctx.config.folders.includes(real)) ctx.config.folders.push(real);
    await ctx.save();
    return { real, folders: ctx.config.folders };
  };
  const allowedHost = (h: string | undefined) => h === `127.0.0.1:${boundPort}` || h === `localhost:${boundPort}`;
  /** The media library and the videos folder, authorised once: the AI reads the images and writes the videos there. */
  const ensureVideoFolders = async () => {
    for (const dir of [MEDIA_DIR(), VIDEOS_DIR()]) {
      await mkdir(dir, { recursive: true });
      const real = await realpath(dir);
      if (!ctx.config.folders.includes(real)) await addFolder(real);
    }
  };

  // Answers a phone asked for, by the name its page gave them: so the phone can stop one later.
  const chatTurns = new Map<string, AbortController>();
  // Rented GPUs started from the model picker: their state outlives a chat switch or a page reload.
  const rentedStarts = new RentedStarts(ctx);
  // Scheduled tasks run while this server runs (the app, or "bitpull start").
  const scheduler = new Scheduler(ctx, hooks.scheduler);
  if (hooks.scheduler?.everyMs !== 0) scheduler.start();
  const byOf = (b: { by?: unknown }) => {
    const r = By.safeParse(b?.by);
    return r.success ? r.data : "you";
  };
  /** Which published site a domain request is about: an authorised folder, or a BitPull site's name. */
  const domainTarget = async (b: { folder?: unknown; site?: unknown }) => {
    if (typeof b.folder === "string" && b.folder) {
      const folder = await authorisedFolder(ctx.config, b.folder);
      if (!folder) throw new ToolError("folder_not_authorised");
      return { folder };
    }
    return { site: typeof b.site === "string" ? b.site : null };
  };
  // BitPull's own hosting publishes with the account this app is logged in to.
  setHostingClient(() => (ctx.client.loggedIn ? ctx.client : null));
  /** After a skill changes: the links in the other agents' folders follow (skillstore.ts shareSkills). */
  const shared = async <T,>(p: Promise<T>): Promise<T> => {
    const r = await p;
    await shareSkills(ctx).catch(() => undefined);
    return r;
  };
  // Steps an AI client (MCP) or a stranger's code asks for: the person answers them in the app.
  const approvals = new ApprovalQueue();
  const voloAsAsked = new AsAsked();
  /** Folders copied from a community template: strangers' code, started only after the person's click. */
  type CommunityFolder = { id?: string; title?: string; author?: string; trusted?: boolean; scripts?: boolean };
  const communityFolders = () => ((ctx.config as { communityFolders?: Record<string, CommunityFolder> }).communityFolders ??= {});
  setCodeGuard(async (folder) => {
    const real = await realpath(folder).catch(() => folder);
    const known = communityFolders()[real];
    const marked = known ?? (await communityMarker(real));
    if (!marked) return "run";
    if (known?.trusted) return known.scripts ? "run" : "safe";
    const a = approvals.request({ kind: "template", folder: real, title: marked.title, author: marked.author }, 10 * 60_000);
    const answer = await approvals.wait(a.id, 10 * 60_000);
    if (answer !== "approve" && answer !== "scripts") return "deny";
    communityFolders()[real] = { ...marked, trusted: true, scripts: answer === "scripts" };
    await ctx.save();
    return answer === "scripts" ? "run" : "safe";
  });
  let collab: CollabHost | CollabGuest | null = null;
  const stopCollab = async () => {
    const c = collab;
    collab = null;
    if (c instanceof CollabHost) await c.stop();
    else c?.leave();
  };
  // ---- the account behind this app (2026-12-09, second video test: the panel opened with no valid account) ----
  // ok: confirmed by BitPull's server. ended: the server refused the session (it is removed here; everything open —
  // projects, chats, terminals, renders — keeps running, and a new login takes over where it was). unreachable: the
  // server or the network is down: the session is kept and checked again. none: never logged in.
  let account: { state: "ok" | "ended" | "unreachable" | "none"; email?: string; at: number; me?: Awaited<ReturnType<typeof ctx.client.me>> } = { state: "unreachable", at: 0 };
  const checkAccount = async (force = false) => {
    if (!force && Date.now() - account.at < 10_000) return account;
    if (!ctx.config.token) return (account = { state: account.state === "ended" ? "ended" : "none", at: Date.now() });
    try {
      const me = await ctx.client.me();
      account = { state: "ok", email: me.email, at: Date.now(), me };
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        // Refused for good: removed here, without stopping anything that runs (never a lost session).
        delete ctx.config.token;
        ctx.client = new CoordinatorClient(ctx.config.coordinatorUrl);
        await ctx.save().catch(() => undefined);
        account = { state: "ended", email: account.email, at: Date.now() };
      } else account = { state: "unreachable", email: account.email, at: Date.now() };
    }
    return account;
  };
  let relogin: { state: "waiting" | "done" | "failed"; url?: string; code?: string; error?: string; abort?: AbortController } | null = null;

  const routes: Record<string, (body: any) => Promise<unknown>> = {
    "GET /api/account": async () => {
      const a = await checkAccount();
      return { account: a.state, ...(a.email ? { email: a.email } : {}), ...(relogin ? { relogin: { state: relogin.state, url: relogin.url, code: relogin.code, error: relogin.error } } : {}) };
    },
    // Logs in again from the panel itself (the person approves on the website, no password here): nothing closes.
    "POST /api/relogin": async (b) => {
      relogin?.abort?.abort();
      const abort = new AbortController();
      const start = await startDeviceLogin(ctx.config, b.via === "github" || b.via === "google" ? b.via : undefined);
      relogin = { state: "waiting", url: start.verificationUrl, code: start.userCode, abort };
      openInBrowser(start.verificationUrl);
      const mine = relogin;
      void waitDeviceLogin(ctx.config, start, abort.signal)
        .then(async (token) => {
          const before = account.email;
          ctx.config.token = token;
          ctx.client = new CoordinatorClient(ctx.config.coordinatorUrl, token);
          await ctx.save();
          const a = await checkAccount(true);
          mine.state = "done";
          // Another account on this computer: the app starts again for it (its work belongs to the other one).
          if (before && a.email && a.email !== before) setTimeout(() => hooks.onLogout?.(), 500);
        })
        .catch((err: Error) => {
          mine.state = "failed";
          mine.error = err.message;
        });
      return { url: start.verificationUrl, code: start.userCode };
    },
    "GET /api/status": async () => {
      // All at once: one after the other they made each refresh of the page wait three round trips.
      const [me, jobs, network, fileLimits, lendingNow, local, machine] = await Promise.all([
        checkAccount(true).then((a) => a.me ?? null).catch(() => null),
        ctx.client.listJobs().catch(() => ({ jobs: [] })),
        ctx.client.network().catch(() => null),
        Promise.resolve().then(() => ctx.client.fileLimits()).catch(() => null),
        lendingAllowed(ctx.config.lending),
        // The sandbox probe runs only when container lending is on (it may download a small image).
        (async () => {
          const sandbox = ctx.config.lending.containers ? await selectSandbox(ctx.config.lending.sandbox) : { sandbox: null, tried: [] };
          return { sandbox, capacity: await detectCapacity(ctx.config.lending, ctx.config.ollamaUrl, sandbox.sandbox) };
        })(),
        machineInfo().then(async (m) => ({ ...m, rules: await ruleSupport() })),
      ]);
      // Each computer's key as BitPull's server hands it out, with its fingerprint to compare with what that computer
      // shows of itself; this computer's own is checked here at once (2026-12-07).
      const ownKey = ctx.config.boxKeys?.publicKey;
      const ownPrint = ownKey ? fingerprint(ownKey) : null;
      const meShown = me && Array.isArray(me.nodes) ? { ...me, nodes: me.nodes.map((n) => ({ ...n, keyPrint: n.boxKey ? fingerprint(n.boxKey) : null, ...(n.id === ctx.config.nodeId && ownKey && n.boxKey && n.boxKey !== ownKey ? { keyMismatch: true } : {}) })) } : me;
      return {
        me: meShown,
        account: account.state,
        ownKeyPrint: ownPrint,
        network,
        node: node.status,
        nodeId: ctx.config.nodeId,
        coordinator: ctx.config.coordinatorUrl,
        folders: ctx.config.folders,
        modelFolders: ctx.config.modelFolders ?? [],
        repos: ctx.config.repos,
        cacheMax: ctx.config.cacheMax,
        answerWaitMinutes: ctx.config.answerWaitMinutes ?? DEFAULT_WAIT_MINUTES,
        lending: ctx.config.lending,
        lendingOnNotice: !!ctx.config.lendingOnNotice && !ctx.config.companyComputer,
        // This computer belongs to a company and answers its people (BitPull Business, 2026-12-17).
        companyComputer: ctx.config.companyComputer?.name ?? null,
        // The company uses this computer for its colleagues' heavy work, as its IT people chose: always said here.
        office: ctx.config.office ?? null,
        dockerMemory: ctx.config.dockerMemory ?? null,
        fileLimits,
        lendingNow,
        ...local,
        machine,
        jobs: jobs.jobs.slice(0, 10),
        openaiBaseUrl: `http://127.0.0.1:${boundPort}/v1`,
        // For other programs: opens only the models, not this dashboard.
        openaiKey: localApiKey(ctx.config),
        // The installed app runs the agent as one executable; in development it is the TypeScript CLI.
        mcpCommand: /bitpull-agent(\.exe)?$/i.test(process.execPath)
          ? `claude mcp add bitpull -- "${process.execPath}" mcp`
          : `claude mcp add bitpull -- npx tsx ${join(process.cwd(), "apps/agent/src/cli.ts")} mcp`,
      };
    },
    "POST /api/folders": async (b) => ({ folders: (await addFolder(String(b.path ?? ""))).folders }),
    // What the person dropped on the app's window: told by the desktop app, then used by the page by id.
    "POST /api/drop": async (b) => drops.add(Array.isArray(b.paths) ? b.paths.map(String) : []),
    "POST /api/drop/folder": async (b) => {
      const item = drops.get(String(b.id ?? ""), Number(b.i ?? 0));
      if (!item || item.kind !== "folder") throw new ToolError("drop_not_found");
      return { folder: (await addFolder(item.path)).real };
    },
    "POST /api/model-folders": async (b) => {
      const real = await realpath(String(b.path ?? ""));
      if (!(await stat(real)).isDirectory()) throw new ToolError("not a folder");
      ctx.config.modelFolders = [...new Set([...(ctx.config.modelFolders ?? []), real])];
      await ctx.save();
      return { modelFolders: ctx.config.modelFolders };
    },
    "POST /api/model-folders/remove": async (b) => {
      ctx.config.modelFolders = (ctx.config.modelFolders ?? []).filter((f) => f !== b.path);
      await ctx.save();
      return { modelFolders: ctx.config.modelFolders };
    },
    "POST /api/folders/remove": async (b) => {
      ctx.config.folders = ctx.config.folders.filter((f) => f !== b.path);
      await ctx.save();
      return { folders: ctx.config.folders };
    },
    /** The notice "lending is on" was read (or lending turned off from it): it is not shown again. */
    "POST /api/lending/notice-seen": async (b) => {
      ctx.config.lendingOnNotice = false;
      if (b.turnOff === true) ctx.config.lending = { ...ctx.config.lending, enabled: false };
      await ctx.save();
      return { ok: true, enabled: ctx.config.lending.enabled };
    },
    "POST /api/settings": async (b) => {
      const s = Settings.parse(b);
      if (s.cacheMax !== undefined) ctx.config.cacheMax = s.cacheMax;
      if (s.answerWaitMinutes !== undefined) ctx.config.answerWaitMinutes = s.answerWaitMinutes;
      if (s.lending) ctx.config.lending = { ...ctx.config.lending, ...s.lending };
      await ctx.save();
      void node.tick();
      return { cacheMax: ctx.config.cacheMax, answerWaitMinutes: ctx.config.answerWaitMinutes ?? DEFAULT_WAIT_MINUTES, lending: ctx.config.lending };
    },
    // ---- the person's browser, through the extension ----
    // BitPull using the computer: which model sees the screen, chosen here or automatic (2026-12-17).
    "GET /api/computer": async () => {
      const [models, now] = await Promise.all([screenModels(ctx), screenModel(ctx).catch(() => null)]);
      return { enabled: !!ctx.config.computerUse?.enabled, model: ctx.config.computerUse?.model ?? "auto", wake: !!ctx.config.computerUse?.wake, speak: ctx.config.computerUse?.speak !== false, live: ctx.config.computerUse?.live !== false, liveOffer: computer.liveOffer ?? (await ctx.client.aiLive().catch(() => null)), liveCredits: liveBridge.creditsLeft, liveProblem: liveBridge.problem, now, models, state: computer.state, voice: computer.voice?.view ?? null, last: computer.last, platform: process.platform };
    },
    // Windows and Linux: a request written in the panel, on the whole computer; the panel reads how it went from GET /api/computer.
    // "How are you finding BitPull?" (2026-12-18): asked only to people signed in, sent with where they were (rating.ts).
    "GET /api/rating": async () => ({ canAsk: ctx.client.loggedIn }),
    "POST /api/rating": async (b) => {
      const o = z.object({ score: z.number().int().min(1).max(5), comment: z.string().max(1000).optional(), feature: z.string().max(80), usage: z.record(z.string().max(80), z.number().min(0)) }).strict().parse(b);
      if (!ctx.client.loggedIn) throw new Error("not_logged_in");
      await sendRating(ctx.client, o, { version: APP_VERSION, platform: process.platform, language: ctx.config.language ?? "en" });
      return { ok: true };
    },
    "POST /api/computer/task": async (b) => {
      const o = z.object({ text: z.string().trim().min(1).max(2000) }).strict().parse(b);
      if (!ctx.config.computerUse?.enabled) throw new Error("computer_use_off");
      // A refusal (busy, not on this computer, brain stopped) comes back at once; the request itself runs on.
      const started = computer.runTask(o.text);
      started.catch(() => null);
      await Promise.race([started, new Promise((r) => setTimeout(r, 1500))]);
      return { ok: true };
    },
    // The desktop app asks whether to show Volo's circle (Windows and Linux; the Mac has its own).
    "GET /api/computer/circle": async () => ({ show: !!computer.voice }),
    "POST /api/computer/task/stop": async () => (computer.stopTask(), { ok: true }),
    "POST /api/computer": async (b) => {
      const o = z.object({ enabled: z.boolean().optional(), model: z.string().min(1).max(200).optional(), wake: z.boolean().optional(), speak: z.boolean().optional(), live: z.boolean().optional() }).strict().parse(b);
      const was = ctx.config.computerUse;
      ctx.config.computerUse = { enabled: o.enabled ?? !!was?.enabled, model: o.model ?? was?.model ?? "auto", wake: o.wake ?? !!was?.wake, speak: o.speak ?? was?.speak !== false, live: o.live ?? was?.live !== false };
      await ctx.save();
      // A new way of calling it reaches the Mac app at its next start.
      if ((o.wake !== undefined && o.wake !== !!was?.wake) || (o.speak !== undefined && o.speak !== (was?.speak !== false)) || (o.live !== undefined && o.live !== (was?.live !== false))) computer.stop();
      await computer.sync();
      return { ok: true };
    },
    "GET /api/browser": async () => ({ ...browser.view(), extensionFolder: extensionFolder() }),
    "POST /api/browser/approve": async (b) => browser.approve(b),
    "POST /api/browser/show-extension": async () => showExtensionFolder(),
    "POST /api/browser/deny": async (b) => browser.deny(b),
    "POST /api/browser/unlink": async () => browser.unlink(),
    "POST /api/browser/sites/allow": async (b) => browser.allowSite(b),
    "POST /api/browser/sites/remove": async (b) => browser.removeSite(b),
    "POST /api/browser/command": async (b) => ({ result: await browser.command(b) }),
    // ---- the person's approvals: what an AI client asked through MCP, a template's first start ----
    "GET /api/approvals": async () => ({ approvals: approvals.pending(), kaggleSetup: (await import("./kaggle.js")).takeSetup() }),
    "POST /api/approvals/request": async (b) => {
      const action = actionByName(String(b.action ?? ""));
      if (!action || action.mcp === false || !mcpNeedsApproval(action, b.args)) throw new ToolError("approval_not_needed");
      let args = "";
      try {
        args = maskSecrets(JSON.stringify(b.args ?? {}));
      } catch {
        args = "";
      }
      const client = typeof b.client === "string" ? b.client.replace(/[\u0000-\u001f]/g, " ").slice(0, 60) : undefined;
      const ttl = typeof b.ttlMs === "number" ? Math.min(Math.max(b.ttlMs, 1000), 15 * 60_000) : 5 * 60_000;
      const a = approvals.request({ kind: "mcp", action: action.name, args, client }, ttl);
      return { id: a.id, expires: a.expires };
    },
    "POST /api/approvals/wait": async (b) => ({ status: await approvals.wait(String(b.id ?? ""), Math.min(Math.max(Number(b.ms) || 25_000, 0), 25_000)) }),
    "POST /api/approvals/answer": async (b) => {
      try {
        return approvals.answer(String(b.id ?? ""), b.answer);
      } catch (err) {
        throw new ToolError((err as Error).message);
      }
    },
    // Docker's own memory, raised to what the person lends (approved in the panel, 2026-12-09).
    "POST /api/docker/memory": async (b) => {
      const mb = Number(b.mb);
      if (!Number.isFinite(mb) || mb < 1024 || mb > 1_048_576) throw new ToolError("invalid_request");
      const { raiseDockerMemory } = await import("./dockermemory.js");
      return raiseDockerMemory(mb);
    },
    "POST /api/lending/window": async (b) => {
      const o = z.object({ hours: z.number().min(0.25).max(MAX_WINDOW_HOURS).optional(), until: z.string().max(40).optional(), stayAwake: z.boolean().optional() }).strict().parse(b);
      let w;
      try {
        w = startWindow(ctx.config, o);
      } catch (err) {
        throw new ToolError((err as Error).message);
      }
      await ctx.save();
      void checkWindow(ctx.config, () => ctx.save()).catch(() => undefined);
      void node.tick();
      return { window: w, lending: ctx.config.lending };
    },
    // Quiet lending (2026-12-11): calibration, limits, and the NVIDIA power limit while lending.
    "GET /api/lending/quiet": async () => {
      const { DEFAULT_QUIET, readTemps, tooWarm } = await import("./quiet.js");
      const quiet = { ...DEFAULT_QUIET, ...ctx.config.lending.quiet };
      const temps = await readTemps();
      return { quiet, temps, silent: quiet.on && !tooWarm(temps, quiet) };
    },
    "POST /api/lending/quiet": async (b) => {
      const o = z.object({ on: z.boolean().optional(), cpuMaxC: z.number().min(40).max(100).nullable().optional(), gpuMaxC: z.number().min(40).max(95).nullable().optional(), gpuPowerShare: z.number().min(0.4).max(1).optional() }).strict().parse(b);
      const { DEFAULT_QUIET, readTemps, setGpuPower } = await import("./quiet.js");
      const quiet = { ...DEFAULT_QUIET, ...ctx.config.lending.quiet, ...o };
      ctx.config.lending.quiet = quiet;
      await ctx.save();
      const powerLimited = await setGpuPower(quiet.on ? quiet.gpuPowerShare : null);
      void node.tick();
      return { quiet, powerLimited, hasNvidia: (await readTemps()).gpuC !== null };
    },
    "POST /api/lending/quiet/calibrate": async () => {
      const { DEFAULT_QUIET, calibrate } = await import("./quiet.js");
      const c = await calibrate();
      ctx.config.lending.quiet = { ...DEFAULT_QUIET, ...ctx.config.lending.quiet, cpuMaxC: c.cpuMaxC, gpuMaxC: c.gpuMaxC, calibratedAt: c.calibratedAt };
      await ctx.save();
      return { ...c, quiet: ctx.config.lending.quiet };
    },
    "POST /api/lending/window/stop": async () => {
      const ended = endWindow(ctx.config);
      await ctx.save();
      void node.tick();
      return { ended, lending: ctx.config.lending };
    },
    "POST /api/pause": async (b) => {
      await node.pauseLending(!!b.paused);
      return { paused: ctx.config.lending.paused };
    },
    "POST /api/draft": async (b) => ({ draft: await prepareDraft(ctx, String(b.folder ?? "")) }),
    "POST /api/publish": async (b) => {
      const folder = String(b.folder ?? "");
      const manifest = b.manifest ?? JSON.parse(await readFile(join(await realpath(folder), MANIFEST_FILE), "utf8"));
      return publishRepo(ctx, folder, manifest);
    },
    "POST /api/repos/remove": async (b) => {
      await ctx.client.deleteRepo(String(b.id));
      ctx.config.repos = ctx.config.repos.filter((r) => r.id !== b.id);
      await ctx.save();
      return { ok: true };
    },
    "POST /api/checkout": async (b) => ctx.client.checkout(b.product, typeof b.lang === "string" ? b.lang : undefined, typeof b.amountEur === "number" ? b.amountEur : undefined),
    "GET /api/plans": async () => ctx.client.plans(),
    "GET /api/hosting": async () => ctx.client.hostingList(),
    /** The panel's "My sites": what this computer published and what BitPull hosts for the account. */
    "GET /api/sites/mine": async () => {
      const hosted = ctx.client.loggedIn ? await ctx.client.hostingList().catch(() => null) : null;
      return { sites: await publishedSites(hosted ? hosted.sites : null, { enabled: !!hosted?.domainsEnabled, domains: hosted?.domains ?? [] }), hosting: !!hosted?.enabled, loggedIn: !!ctx.client.loggedIn };
    },
    /** The person's own domain on a published site: a folder's site, or a BitPull site by its name. */
    "POST /api/sites/domain/add": async (b) => addDomain(await domainTarget(b), b.hostname),
    "POST /api/sites/domain/check": async (b) => checkDomain(await domainTarget(b), b.hostname),
    "POST /api/sites/domain/remove": async (b) => removeDomain(await domainTarget(b), b.hostname),
    /** A published site's versions (the provider's own history), and putting an earlier one back online. */
    "POST /api/sites/versions": async (b) => siteVersions(await domainTarget(b), b.limit),
    "POST /api/sites/rollback": async (b) => siteRollback(await domainTarget(b), b.version),
    /** A site hosted by BitPull that no folder on this computer knows: removed by its name. */
    "POST /api/hosting/remove-site": async (b) => {
      const site = String(b.site ?? "");
      if (!/^[a-z0-9-]{1,80}$/.test(site)) throw new ToolError("invalid_request");
      return ctx.client.hostingRemove(site);
    },
    /** A folder's site that no longer exists on the provider: the panel stops listing it. */
    "POST /api/sites/forget": async (b) => {
      const folder = String(b.folder ?? "");
      if (!folder) throw new ToolError("invalid_request");
      await forgetPublished(folder);
      return { ok: true };
    },
    "POST /api/hosting/remove": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return unpublishBitpull(folder, (site) => ctx.client.hostingRemove(site));
    },
    /** Logs this computer out; the agent then stops and the app shows its login page. */
    "POST /api/logout": async () => {
      const r = await logoutComputer(ctx.config);
      hooks.onLogout?.();
      return { ok: true, ...r };
    },
    /** Current and latest app version, and the progress of an update started from here. */
    "GET /api/update": async () => {
      const home = ctx.home ?? bitpullHome();
      const status = await readFile(join(home, "update-status.json"), "utf8").then((x) => JSON.parse(x) as Record<string, unknown>).catch(() => null);
      const latest = await fetch(UPDATE_MANIFEST, { signal: AbortSignal.timeout(8000) })
        .then((r) => (r.ok ? (r.json() as Promise<{ version: string }>) : null))
        .then((m) => m?.version ?? null)
        .catch(() => null);
      // While a release is being published, a cached manifest may still name the previous version:
      // never show a "latest" older than the version already installed.
      const shown = latest && APP_VERSION !== "dev" && newerVersion(APP_VERSION, latest) ? APP_VERSION : latest;
      return { current: APP_VERSION, latest: shown, available: !!latest && APP_VERSION !== "dev" && newerVersion(latest, APP_VERSION), inApp: inDesktopApp(), status, later: ctx.config.updateLater ?? null, auto: ctx.config.autoUpdate !== false, updatedTo: ctx.config.updatedTo ?? null };
    },
    /** Installing new versions by itself when BitPull is not in use: on or off. Off, the person is only told. */
    "POST /api/update/auto": async (b) => {
      ctx.config.autoUpdate = z.object({ on: z.boolean() }).strict().parse(b).on;
      await ctx.save();
      return { auto: ctx.config.autoUpdate };
    },
    /** The notice "BitPull was updated" was read. */
    "POST /api/update/seen": async () => {
      ctx.config.updatedTo = null;
      await ctx.save();
      return { updatedTo: null };
    },
    /** "Remind me later": the reminder of this version waits for the next new chat, opening or session. */
    "POST /api/update/later": async (b) => {
      ctx.config.updateLater = String(b.version ?? "").slice(0, 40) || null;
      await ctx.save();
      return { later: ctx.config.updateLater };
    },
    /** A new chat, the app opened, a new session: a reminder put off for later may show again. */
    "POST /api/update/occasion": async () => {
      if (ctx.config.updateLater) {
        ctx.config.updateLater = null;
        await ctx.save();
      }
      return { later: null };
    },
    /**
     * Whether the desktop app may install a downloaded update and restart now: nobody used BitPull for a while,
     * and no shell, agent, chat answer or lent job would be cut. Asked by the app itself (see main.rs).
     */
    "GET /api/update/safe": async () => {
      const away = Date.now() - lastUse;
      const busy = {
        terminals: terminals.count(),
        agents: projects.working(),
        chats: answering.size,
        jobs: node.status?.worker?.currentJob ? 1 : 0,
        // Videos, models and renders of hours: a restart would cut them (2026-12-16).
        work: await longWork(),
      };
      const safe = ctx.config.autoUpdate !== false && away >= UPDATE_IDLE_MS && Object.values(busy).every((n) => !n);
      return { safe, awayMinutes: Math.floor(away / 60_000), ...busy };
    },
    /** Asks the desktop app to check for an update and install it now. */
    "POST /api/update": async () => {
      if (!inDesktopApp()) throw new ToolError("updates_only_in_app");
      const home = ctx.home ?? bitpullHome();
      await writeFile(join(home, "update-status.json"), JSON.stringify({ state: "requested", at: Math.floor(Date.now() / 1000) }));
      await writeFile(join(home, "update-request"), String(Date.now()));
      return { ok: true };
    },
    /** AI tools on this computer that can use BitPull, and whether they already do. */
    "GET /api/integrations": async () => ({ tools: await toolStatus() }),
    "POST /api/integrations/connect": async (b) => {
      try {
        return await connectTool(String(b.id ?? ""));
      } catch (err) {
        if (err instanceof IntegrationError) throw new ToolError(err.message);
        throw err;
      }
    },
    "GET /api/language": async () => ({ language: ctx.config.language ?? null }),
    "GET /api/usage-stats": async () => ({ enabled: usageOn(ctx) }),
    "POST /api/usage-stats": async (b) => setUsageStats(ctx, b.enabled === true),
    "POST /api/language": async (b) => {
      if (!UI_LANGUAGES.includes(String(b.language))) throw new ToolError("unknown language");
      ctx.config.language = String(b.language);
      await ctx.save();
      return { language: ctx.config.language };
    },
    // "Set up this computer": what lending needs, detected, with one-click installs.
    "GET /api/setup": async () => ({ ...(await setupStatus(ctx.config.ollamaUrl)), kaggle: await (await import("./kaggle.js")).kaggleSummary(), aiUsage: await aiUsageTotals(), aiLimits: ctx.config.lending.aiLimits }),
    "GET /api/doctor": async () => doctor(ctx.config),
    "POST /api/setup/download": async (b) => {
      if (b.id === "lemonade") return installLemonadeTask();
      const inst = installersFor()[String(b.id)];
      if (!inst) throw new ToolError("unknown installer");
      return downloadInstaller(inst);
    },
    "POST /api/setup/start": async (b) => {
      if (b.id !== "docker" && b.id !== "ollama") throw new ToolError("unknown app");
      // Docker: the answer says whether its engine really runs (it is restarted when stuck), so neither the
      // person nor the AI is told "started" when nothing works.
      if (b.id === "docker") {
        const r = await startDocker();
        resetSandboxCache();
        return { ok: r.running, ...r };
      }
      startApp(b.id);
      resetSandboxCache();
      return { ok: true };
    },
    "POST /api/setup/pull": async (b) => {
      const model = String(b.model ?? "");
      const runtime = catalogModel(model)?.runtime;
      if (runtime === "clm") return (await import("./setup.js")).pullClm();
      // A model of Hugging Face that this Ollama cannot start is said before downloading it (2026-12-25).
      const repo = /^(?:hf\.co|huggingface\.co)\/([\w.-]+\/[\w.-]+)(?::|$)/.exec(model)?.[1];
      if (repo && b.force !== true) {
        const fit = await (async () => (await import("./engines.js")).modelFit((await (await import("./modellab.js")).modelFiles(repo)).arch, ctx.config))().catch(() => null);
        if (fit?.me === "unsupported") throw new ToolError(`lab_engine_unsupported: ${fit.arch}`);
        if (fit?.me === "update") throw new ToolError(`lab_engine_update: ${fit.newest}`);
      }
      return runtime === "lemonade" ? pullLemonadeModel(model) : pullModel(ctx.config.ollamaUrl, model);
    },
    /** Opens a web page in the computer's default browser (the desktop window cannot open new windows). */
    "POST /api/open": async (b) => {
      const url = new URL(String(b.url ?? ""));
      if (url.protocol !== "https:") throw new ToolError("only https links");
      openInBrowser(url.toString());
      return { ok: true };
    },
    "POST /api/setup/recheck": async () => {
      await refreshPath();
      resetSandboxCache();
      return { ok: true };
    },
    "POST /api/ask": async (b) => askOpenModel(ctx, { messages: [{ role: "user", content: String(b.prompt ?? "") }], tier: b.tier, model: b.model || undefined, placement: b.placement === "mine" ? "mine" : "auto" }),
    "GET /api/groups": async () => ({ speed: ctx.groups?.speed() ?? null, wakeCommand: ctx.groups?.wakeCommand ?? null, models: GROUP_MODELS.map((m) => ({ id: m.id, name: m.name, family: m.family, license: m.license, frontier: !!m.frontier, gb: Math.round(m.bytes / 1e8) / 10, memoryGb: m.memoryGb })), ...(await ctx.client.groups().then((r) => ({ groups: r.groups, hours: r.hours ?? null }))) }),
    "POST /api/groups/preview": async (b) => groupPreview(ctx, String(b.model ?? "")),
    // Model of the week (2026-12-11): which open model the network uses and wants most, for choosing what to download.
    "GET /api/node-score": async () => {
      if (!ctx.config.token) return null;
      const r = await ctx.client.nodeScores().catch(() => null);
      return r?.nodes.find((n) => n.id === ctx.config.nodeId) ?? null;
    },
    "GET /api/lending-goal": async () => (ctx.config.token ? ctx.client.lendingGoal().catch(() => null) : null),
    "GET /api/model-of-the-week": async () => {
      const res = await fetch(new URL("/public/model-of-the-week", ctx.config.coordinatorUrl), { signal: AbortSignal.timeout(10_000) }).catch(() => null);
      return res?.ok ? await res.json() : { mostUsed: null, mostWanted: null };
    },
    "POST /api/groups/share": async (b) => ctx.client.shareGroup(String(b.id ?? ""), b.shared === true),
    "POST /api/teams/reserve": async (b) => ctx.client.teamReserve(String(b.team ?? ""), b.on === true),
    "POST /api/groups/ready": async (b) => {
      const r = b.ready as { at?: unknown; days?: unknown } | null;
      return ctx.client.groupReady(String(b.id ?? ""), r && typeof r.at === "string" && Array.isArray(r.days) ? { at: r.at, days: r.days.map(Number), tz: Intl.DateTimeFormat().resolvedOptions().timeZone } : null);
    },
    "GET /api/chat/models": async () => chatModels(ctx),
    /** Price, GPU and start time of a model typed in the picker, for a rented GPU. */
    "POST /api/rented/quote": async (b) => rentedQuote(ctx, String(b.model ?? "")),
    // ---- Blender renders on BitPull (render.ts, 2026-12-06) ----
    "POST /api/render/plan": async (b) => {
      const plan = await planRender(ctx, RenderInput.parse(b));
      return { text: planText(plan), plan: { file: plan.file, frames: plan.frames, parts: plan.parts.length, gpu: plan.gpu, placement: plan.placement, where: plan.where, ownComputers: plan.ownComputers, computers: plan.computers, memoryMb: plan.memoryMb, price: plan.price, maxCredits: plan.maxCredits, secondsPerFrame: plan.secondsPerFrame, outputDir: plan.outputDir, warnings: plan.warnings } };
    },
    "POST /api/render/start": async (b) => {
      const plan = await planRender(ctx, RenderInput.parse(b));
      const st = await startRender(ctx, plan);
      return { id: st.id, text: `${planText(plan)}\nStarted: follow it with render_status (id ${st.id}).` };
    },
    "POST /api/render/status": async (b) => renderStatus(typeof b.id === "string" ? b.id : undefined),
    "POST /api/render/stop": async (b) => ({ stopped: await stopRender(String(b.id ?? ""), ctx) }),
    // 18+ models, turned on by the person in the app as on their account page (owner's request, 2026-11-29):
    // they confirm they are an adult and accept the rules; never by an AI (NOT_FOR_AI).
    "GET /api/rented/unrestricted": async () => ctx.client.unrestricted(),
    // The picker starts a rented GPU (a one-token first question, paid as usual), follows it, cancels it.
    "GET /api/rented/status": async () => rentedStarts.status(),
    "POST /api/rented/start": async (b) => rentedStarts.start(String(b.model ?? "")),
    "POST /api/rented/stop": async (b) => rentedStarts.stop(String(b.model ?? "")),
    // Leave a rented machine (2026-12-06): the stay ends at BitPull, and this page forgets the started machine.
    "POST /api/rented/leave": async (b) => {
      const model = String(b.model ?? "");
      const r = await ctx.client.rentedLeave(model);
      await Promise.resolve(rentedStarts.stop(model)).catch(() => undefined);
      return r;
    },
    "POST /api/rented/unrestricted": async (b) => ctx.client.setUnrestricted(z.union([z.object({ allowed: z.literal(true), adult: z.literal(true), acceptRules: z.literal(true) }).strict(), z.object({ allowed: z.literal(false) }).strict()]).parse(b)),
    // The chat's microphone: which way speech becomes text here, and the text of a recording.
    // Scheduled tasks: the page, the app's chat (as actions), MCP clients and "bitpull schedule" all use these.
    "GET /api/schedule": async () => scheduleOverview(),
    "POST /api/schedule/save": async (b) => {
      const { by: _by, ...rest } = b ?? {};
      return saveTask(rest, byOf(b));
    },
    "POST /api/schedule/delete": async (b) => deleteTask(String(b.id ?? "")),
    "POST /api/schedule/run": async (b) => scheduler.run(String(b.id ?? "")),
    "POST /api/schedule/seen": async (b) => markSeen(Array.isArray(b.ids) ? b.ids.map(String) : "all"),
    "GET /api/voice": async () => ({ ...(await voiceRoute(ctx, true)), inApp: inDesktopApp(), setup: voiceSetup }),
    "POST /api/voice/transcribe": async (b) => transcribe(ctx, b),
    // The desktop window's bar takes the page's colours: written for the app, which reads it (main.rs).
    "POST /api/ui/window-theme": async (b) => {
      const t = z.object({ dark: z.boolean(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/) }).parse(b);
      await writeFile(join(ctx.home ?? bitpullHome(), "window-theme.json"), JSON.stringify(t));
      return { ok: true };
    },
    // Natural voices (Kokoro, on this computer) for the spoken conversation.
    "POST /api/voice/natural": async (b) => naturalVoices(String(b.language ?? "en")),
    "POST /api/voice/natural/install": async () => installNaturalVoices(),
    "POST /api/voice/speak": async (b) => speakNatural(ctx, b),
    // ---- skills: installed, catalog, editor, publishing, updates (2026-11-30) ----
    "GET /api/skills": async () => installedSkills(ctx),
    "POST /api/skills/catalog": async (b) => ctx.client.skillCatalog(String(b.q ?? "").slice(0, 100), typeof b.kind === "string" ? b.kind : undefined, b.sort === "rating" ? "rating" : undefined),
    "POST /api/skills/rate": async (b) => ctx.client.skillRate(String(b.id ?? "").slice(0, 300), Number(b.stars)),
    "GET /api/skills/ratings": async () => ctx.client.skillRatings(),
    "POST /api/skills/report": async (b) => ctx.client.skillReport(String(b.id ?? "").slice(0, 300), String(b.reason ?? ""), typeof b.note === "string" ? b.note.slice(0, 500) : undefined),
    "POST /api/skills/item": async (b) => ctx.client.skillItem(String(b.id ?? "").slice(0, 300)),
    "POST /api/skills/install": async (b) => shared(installSkill(ctx, b)),
    "POST /api/skills/uninstall": async (b) => shared(uninstallSkill(ctx, b)),
    "POST /api/skills/read": async (b) => readSkillFiles(b),
    "POST /api/skills/save": async (b) => shared(saveSkill(b)),
    "POST /api/skills/publish": async (b) => publishSkill(ctx, b),
    "POST /api/skills/unpublish": async (b) => ctx.client.skillUnpublish(String(b.name ?? "")),
    "GET /api/skills/mine": async () => ctx.client.skillMine(),
    "POST /api/skills/update": async (b) => shared(checkSkillUpdates(ctx, { apply: String(b.name ?? "") })),
    "POST /api/skills/update-preview": async (b) => skillUpdatePreview(ctx, b),
    "GET /api/skills/share": async () => shareSkills(ctx),
    "POST /api/skills/share": async (b) => setShareSkills(ctx, b),
    "POST /api/skills/check-updates": async () => checkSkillUpdates(ctx),
    "POST /api/skills/improve": async (b) => improveSkill(ctx, b),
    "POST /api/skills/use": async (b) => useSkill(ctx, b),
    // A microphone refused by mistake: asked again (macOS forgets the answer), or the settings opened.
    "POST /api/voice/mic-reset": async () => (inDesktopApp() ? resetMicrophone() : { reset: false }),
    "POST /api/voice/mic-settings": async () => openMicrophoneSettings(),
    // Only plain text goes to the assistant: a file or an image is a question, not a request to the app.
    /** The chats whose answer is still being prepared here (the page may have been closed meanwhile). */
    "GET /api/chats/answering": async () => ({ chats: Object.fromEntries(answering) }),
    "GET /api/chat/tools": async () => ({ searchKey: !!(await (await import("./chattools.js")).exaKey()), apps: (await integrations()).filter((i) => i.enabled).map((i) => i.title) }),
    "POST /api/chat/search-key": async (b) => (await import("./chattools.js")).setExaKey(String(b.key ?? "")),
    "POST /api/chat/app": async (b) => (await import("./chattools.js")).useApp(z.object({ server: z.string(), tool: z.string(), args: z.record(z.string(), z.unknown()).optional() }).strict().parse(b)),
    "POST /api/chat": async (b) => {
      const started = Date.now();
      const kept = keepTurn(b);
      if (kept) answering.set(kept.chat, { since: started, ...(kept.turn ? { turn: kept.turn } : {}), ...(kept.modelName ? { modelName: kept.modelName } : {}) });
      try {
      const r = (await ((b.appControl === true || b.web === true || b.apps === true) && (b.task ?? "chat") === "chat" && !b.files?.length ? (b.appControl === true && !assistant.overview().enabled && !b.web && !b.apps ? chatTurn(ctx, b) : assistant.turn({ ...b, appControl: b.appControl === true && assistant.overview().enabled })) : chatTurn(ctx, b))) as Record<string, unknown>;
      // From a phone: the answer is saved here first, so it is there even if the phone went away meanwhile.
      await keepReply(b, {
        content: r.content || "",
        ...(r.proposal ? { proposal: r.proposal } : {}),
        did: Array.isArray(r.done) ? r.done.map((d: { action?: unknown }) => d.action) : [],
        ...(r.sources ? { sources: r.sources } : {}),
        ...(r.searchLimited ? { searchLimited: true } : {}),
        ...(r.media ? { media: r.media } : {}),
        ...(r.cost ? { cost: r.cost } : {}),
        // A rented GPU is paid by the minute, not in the answer: never "free on your computers".
        free: !r.cost && b.rented !== true,
        ...(b.rented === true ? { rented: true } : {}),
        seconds: Math.round((Date.now() - started) / 1000),
        ...(r.tokensPerSecond ? { tokensPerSecond: r.tokensPerSecond } : {}),
      }).catch(() => false);
      return r;
      } finally {
        if (kept && answering.get(kept.chat)?.since === started) answering.delete(kept.chat);
      }
    },
    /** Stops an answer a phone asked for: its page may be gone, so it cannot just close the request. */
    "POST /api/chat/cancel": async (b) => {
      chatTurns.get(String(b.turn ?? ""))?.abort();
      return { ok: true };
    },
    // The person's side of the AI's control of the app: these are reached by the page, never by a model.
    "GET /api/remote": async () => ({ ...remote.status(), shells: terminal.phoneShells() }),
    // Projects kept, encrypted, in BitPull's cloud: worked on from the phone with this computer off (cloudcopy.ts).
    "GET /api/cloud-copies": async () => {
      const home = homedir();
      const seen = new Set<string>();
      const folders: string[] = [];
      for (const f of [...cloud.list().map((c) => c.folder), ...((await projects.overview()).sessions.map((x) => x.folder)), ...ctx.config.folders]) {
        if (!f || f === home || seen.has(f)) continue;
        seen.add(f);
        folders.push(f);
      }
      return {
        loggedIn: ctx.client.loggedIn,
        phones: (ctx.config.remote?.phones ?? []).length,
        folders: folders.slice(0, 40).map((f) => ({ folder: f, name: f.split(/[\\/]/).filter(Boolean).pop() ?? f, on: !!cloud.of(f), status: cloud.status.get(f) ?? null })),
      };
    },
    "POST /api/cloud-copies": async (b) => {
      const o = z.object({ folder: z.string().min(1).max(4000), on: z.boolean() }).parse(b);
      const folder = await authorisedFolder(ctx.config, o.folder);
      if (!folder) throw new Error("folder_not_authorised");
      if (!ctx.client.loggedIn) throw new Error("login_required");
      if (o.on) await cloud.enable(folder, folder.split(/[\\/]/).filter(Boolean).pop() ?? "Project");
      else await cloud.disable(folder);
      return { ok: true, on: !!cloud.of(folder), status: cloud.status.get(folder) ?? null };
    },
    // A cloud machine opening another computer's copy ("Open with the terminal" on the phone): its files come here.
    "POST /api/cloud-copies/adopt": async (b) => {
      if (!process.env.BITPULL_CLOUD_AGENT) throw new Error("only_on_cloud_machines");
      const o = z.object({ folder: z.string().min(1).max(4000), id: z.string().uuid(), key: z.string().min(40).max(60) }).parse(b);
      return cloud.adopt(o.folder, o.id, o.key);
    },
    "POST /api/cloud-copies/sync-all": async () => {
      await cloud.syncAll();
      return { ok: true };
    },
    // BitPull in the browser: the person's browser gives this machine the key of their saved work (cloudworkspace.ts).
    "GET /api/workspace": async () => workspaceState(),
    "POST /api/workspace/unlock": async (b) => workspaceUnlock(b),
    "POST /api/cloud-copies/sync": async (b) => {
      const o = z.object({ folder: z.string().min(1).max(4000) }).parse(b);
      return cloud.sync(o.folder);
    },
    "POST /api/remote/settings": async (b) => {
      const { enabled } = z.object({ enabled: z.boolean() }).parse(b);
      // Phones turned off: the shells they left running end now, not an hour later.
      if (!enabled) terminal.forgetPhones();
      return remote.setEnabled(enabled);
    },
    // A browser of the same account asking to use this computer: shown as a prompt here, answered only here.
    "GET /api/remote/requests": async () => remote.pendingRequests(),
    "POST /api/remote/requests/answer": async (b) => {
      const o = z.object({ id: z.string().max(64), allow: z.boolean() }).parse(b);
      return remote.answerRequest(o.id, o.allow);
    },
    "POST /api/remote/pair": async (b) => remote.pair(z.object({ name: z.string().max(60).default("") }).parse(b ?? {}).name),
    "POST /api/remote/remove": async (b) => {
      const { id } = z.object({ id: z.string().max(64) }).parse(b);
      terminal.forgetPhones(id);
      return remote.removePhone(id);
    },
    "GET /api/terminal": async () => ({ enabled: !!ctx.config.terminal?.enabled, available: !!loadPty(), ...(loadPty() ? {} : { reason: ptyLoadError().slice(0, 200) }) }),
    // A file the person picks for their terminal (a phone cannot drag one onto the computer): saved here
    // in pieces, then its path is typed into the shell by the page.
    "POST /api/terminal/file": async (b) => {
      if (!ctx.config.terminal?.enabled) throw new ToolError("terminal_off");
      // With the computer's system: the page writes the path as this computer's shell reads it (a phone is not it).
      return { ...(await termFiles.piece(b)), platform: process.platform };
    },
    // Agents written as files of the project (.bitpull/agents/*.md), and webhooks that start them here.
    "POST /api/projects/agents": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("project_folder_not_authorised");
      return { agents: await listAgentFiles(folder) };
    },
    "POST /api/projects/agents/new": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("project_folder_not_authorised");
      return { path: await newAgentFile(folder, String(b.name ?? "")) };
    },
    "POST /api/projects/agents/start": async (b) => {
      const o = z.object({ folder: z.string().max(4000), agent: z.string().max(60), text: z.string().max(20_000).optional(), model: z.string().min(1).max(200), modelName: z.string().max(200).optional(), paid: z.boolean().optional(), rented: z.boolean().optional(), placement: z.enum(["auto", "mine"]).default("mine"), remoteConfirmed: z.boolean().optional(), background: z.boolean().optional() }).parse(b);
      const folder = await authorisedFolder(ctx.config, o.folder);
      if (!folder) throw new ToolError("project_folder_not_authorised");
      const a = await readAgentFile(folder, o.agent);
      const v = (await projects.open({ folder, model: o.model, modelName: o.modelName, paid: o.paid, rented: o.rented, placement: o.placement, mode: a.mode, remoteConfirmed: o.remoteConfirmed, background: o.background })) as { id: string };
      projects.setTitle(v.id, a.name);
      return projects.send({ id: v.id, text: agentMessage(a, { text: o.text }) });
    },
    // Cloud agents (cloud.ts): on a machine BitPull rents for the person, paid with bought credits.
    "POST /api/cloud/quote": async () => ctx.client.cloud("GET", "/quote"),
    "POST /api/cloud/list": async () => ctx.client.cloud("GET", ""),
    "POST /api/cloud/state": async (b) => ctx.client.cloud("GET", `/${encodeURIComponent(z.string().uuid().parse(b.id))}?after=${Number(b.after ?? 0) || 0}`),
    "POST /api/cloud/send": async (b) => ctx.client.cloud("POST", `/${encodeURIComponent(z.string().uuid().parse(b.id))}/message`, { text: String(b.text ?? "") }),
    "POST /api/cloud/stop": async (b) => ctx.client.cloud("POST", `/${encodeURIComponent(z.string().uuid().parse(b.id))}/stop`, {}),
    "POST /api/cloud/snapshot/delete": async (b) => ctx.client.cloud("DELETE", `/snapshots/${encodeURIComponent(z.string().uuid().parse(b.id))}`),
    "POST /api/cloud/github": async () => ctx.client.cloud("GET", "/github"),
    "POST /api/cloud/start": async (b) => {
      const o = z.object({
        folder: z.string().max(4000), prompt: z.string().trim().min(1).max(40_000), from: z.enum(["github", "copy"]), title: z.string().max(120).optional(),
        model: z.string().min(1).max(200), modelName: z.string().max(200).optional(), paid: z.boolean().optional(), rented: z.boolean().optional(),
        createPr: z.boolean().optional(), autopilot: z.boolean().optional(), snapshotId: z.string().uuid().optional(), saveSnapshot: z.string().trim().max(80).optional(), setup: z.string().max(4000).optional(), env: z.string().max(60_000).optional(),
        /** Handoff: this agent of Projects moves to the cloud with its conversation. */
        session: z.string().uuid().optional(),
      }).parse(b);
      const folder = await authorisedFolder(ctx.config, o.folder);
      if (!folder) throw new ToolError("project_folder_not_authorised");
      const context = o.session ? ((await projects.exportMarkdown({ id: o.session })) as { markdown: string }).markdown : undefined;
      const { parseEnv, startCloudAgent } = await import("./cloud.js");
      // The models the person picked for the parts on this computer, without those that only work here.
      const sub = ctx.config.subagents;
      const models = Object.fromEntries(Object.entries(sub?.models ?? {}).filter(([, k]) => k.startsWith("paid:")));
      return startCloudAgent(ctx.client, { ...o, folder, saveSnapshot: o.saveSnapshot || undefined, context, env: o.env ? parseEnv(o.env) : undefined, subagents: { choice: (sub?.choice ?? "auto") === "auto" ? "auto" : "same", ...(Object.keys(models).length ? { models } : {}) } });
    },
    "POST /api/cloud/bring-back": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("project_folder_not_authorised");
      const { bringBack } = await import("./cloud.js");
      return bringBack(ctx.client, folder, z.string().uuid().parse(b.id));
    },
    "GET /api/hooks": async () => ({ hooks: ctx.config.hooks ?? [] }),
    "POST /api/hooks/new": async (b) => {
      const o = z.object({ folder: z.string().max(4000), agent: z.string().max(60), name: z.string().trim().min(1).max(80), model: z.string().min(1).max(200), modelName: z.string().max(200).optional(), paid: z.boolean().optional(), rented: z.boolean().optional(), placement: z.enum(["auto", "mine"]).default("mine"), cloud: z.boolean().optional() }).parse(b);
      const folder = await authorisedFolder(ctx.config, o.folder);
      if (!folder) throw new ToolError("project_folder_not_authorised");
      const file = await readAgentFile(folder, o.agent);
      if (!ctx.config.nodeId) throw new ToolError("not_logged_in");
      let cloud: Record<string, unknown> | undefined;
      if (o.cloud) {
        const { githubRepo, pushedState } = await import("./cloud.js");
        const repo = await githubRepo(folder);
        if (!repo) throw new ToolError("cloud_not_github");
        cloud = { instructions: file.instructions, repo, branch: (await pushedState(folder)).branch, model: o.model, modelName: o.modelName, paid: o.paid, rented: o.rented, createPr: true };
      }
      const h = await ctx.client.createHook(ctx.config.nodeId, o.name, cloud);
      ctx.config.hooks = [...(ctx.config.hooks ?? []), { id: h.id, name: o.name, folder, agent: o.agent, model: o.model, modelName: o.modelName, paid: o.paid, rented: o.rented, placement: o.placement, agentHash: file.hash, ...(o.cloud ? { cloud: true } : {}) }];
      await ctx.save();
      return { id: h.id, url: h.url, signingSecret: h.signingSecret };
    },
    // Slack and Linear sign calls with a secret of their own: the person pastes it here once.
    "POST /api/hooks/service-secret": async (b) => {
      const o = z.object({ id: z.string().min(1).max(100), secret: z.string().trim().min(8).max(200) }).parse(b);
      if (!(ctx.config.hooks ?? []).some((h) => h.id === o.id)) throw new ToolError("hook_not_found");
      return ctx.client.setHookServiceSecret(o.id, o.secret);
    },
    // The person read the agent file again and says yes to its content as it is now.
    "POST /api/hooks/approve": async (b) => {
      const h = (ctx.config.hooks ?? []).find((x) => x.id === String(b.id ?? ""));
      if (!h) throw new ToolError("hook_not_found");
      const file = await readAgentFile(h.folder, h.agent);
      if (h.cloud) await ctx.client.setHookInstructions(h.id, file.instructions);
      h.agentHash = file.hash;
      h.stale = false;
      await ctx.save();
      return { hooks: ctx.config.hooks };
    },
    "POST /api/hooks/remove": async (b) => {
      const id = String(b.id ?? "");
      await ctx.client.removeHook(id).catch(() => undefined);
      ctx.config.hooks = (ctx.config.hooks ?? []).filter((h) => h.id !== id);
      await ctx.save();
      return { hooks: ctx.config.hooks };
    },
    // @docs: documentation downloaded once and searched on this computer.
    "GET /api/projects/docs": async () => ({ docs: await listDocs(), adding: docsAdding }),
    "POST /api/projects/docs/add": async (b) => {
      const o = z.object({ name: z.string().trim().min(1).max(40), url: z.string().url().max(2000), maxPages: z.number().int().min(1).max(200).optional() }).parse(b);
      if (docsAdding) throw new ToolError("docs_busy");
      docsAdding = { name: docsName(o.name), pages: 0 };
      try {
        return await addDocs({ name: o.name, url: o.url, maxPages: o.maxPages, embed: docsEmbed(ctx.config.ollamaUrl), onProgress: (pages) => docsAdding && (docsAdding.pages = pages) });
      } finally {
        docsAdding = null;
      }
    },
    "POST /api/projects/docs/remove": async (b) => {
      await removeDocs(z.object({ name: z.string().min(1).max(60) }).parse(b).name);
      return { docs: await listDocs() };
    },
    // The real VS Code in Projects (VSCodium): status, start, commands to it and what it tells.
    "GET /api/ide/vscode": async () => vscodeStatus(),
    "POST /api/ide/vscode/start": async () => {
      startVscode();
      return vscodeStatus();
    },
    "POST /api/ide/vscode/settings": async (b) => {
      ctx.config.vscode = { ...ctx.config.vscode, enabled: z.object({ enabled: z.boolean() }).parse(b).enabled };
      await ctx.save();
      if (!ctx.config.vscode.enabled) vscodium.stop();
      return vscodeStatus();
    },
    "POST /api/ide/vscode/command": async (b) => {
      const c = z.object({ type: z.enum(["open", "diff", "reload"]), folder: z.string().max(4000).optional(), path: z.string().max(2000), line: z.number().int().min(1).optional(), id: z.string().max(100).optional() }).parse(b);
      if (c.type === "diff") {
        const f = await projects.workFile({ id: c.id, path: c.path });
        // Shown in the window of the project the page has open (several stay open).
        const shown = c.folder ? await authorisedFolder(ctx.config, c.folder) : null;
        bridge.send({ type: "diff", path: f.rel, work: f.abs, id: String(c.id), title: `${f.rel} (agent)` }, shown);
      } else {
        const folder = await authorisedFolder(ctx.config, c.folder ?? "");
        if (!folder) throw new ToolError("project_folder_not_authorised");
        bridge.send({ type: c.type, folder, path: c.path, ...(c.line ? { line: c.line } : {}) } as BridgeCommand);
      }
      return { ok: true };
    },
    // "Import from Cursor / VS Code" into the real VS Code: what there is, then everything sent to it.
    "POST /api/ide/vscode/import/preview": async (b) => {
      const r = await vscodeImport(z.object({ editor: z.enum(["cursor", "vscode", "windsurf", "vscodium"]) }).parse(b).editor as EditorId);
      return { name: r.name, settings: Object.keys(r.settings).length, keybindings: r.keybindings.length, extensions: r.extensions };
    },
    "POST /api/ide/vscode/import": async (b) => {
      const o = z.object({ editor: z.enum(["cursor", "vscode", "windsurf", "vscodium"]), settings: z.boolean(), keybindings: z.boolean(), extensions: z.boolean() }).parse(b);
      const r = await vscodeImport(o.editor as EditorId);
      bridge.setup({ type: "apply", ...(o.settings ? { settings: r.settings } : {}), ...(o.keybindings ? { keybindings: r.keybindings } : {}), ...(o.extensions ? { extensions: r.extensions.map((x) => x.id) } : {}) });
      return { ok: true, now: bridge.connected };
    },
    // Files dropped on VS Code's part of the window (the desktop app gives their real paths).
    "POST /api/ide/vscode/drop": async (b) => {
      const paths = z.array(z.string().min(1).max(4000)).min(1).max(50).parse(b.paths);
      // To the window of the project shown, not to another project's terminal.
      const shown = typeof b.folder === "string" ? await authorisedFolder(ctx.config, b.folder) : null;
      bridge.send({ type: "drop", paths }, shown);
      return { ok: true };
    },
    "POST /api/ide/vscode/theme": async (b) => {
      bridge.theme = { dark: b.dark !== false };
      bridge.send({ type: "theme", dark: bridge.theme.dark });
      return { ok: true };
    },
    "POST /api/ide/vscode/model": async (b) => {
      const m = z.object({ model: z.string().min(1).max(200), label: z.string().max(200), paid: z.boolean().optional(), rented: z.boolean().optional(), placement: z.enum(["auto", "mine"]) }).nullable().parse(b && (b as { model?: unknown }).model ? b : null);
      bridge.model = m;
      return { ok: true };
    },
    "POST /api/ide/vscode/events": async (b) => ({ events: bridge.eventsAfter(Number((b as { after?: unknown }).after) || 0), current: bridge.current, epoch: bridge.epoch }),
    // Language servers in Projects: on unless the person turns them off.
    "GET /api/ide/lsp": async () => ({ enabled: ctx.config.lsp?.enabled !== false, servers: LSP_SERVERS }),
    "POST /api/ide/lsp": async (b) => {
      ctx.config.lsp = { enabled: z.object({ enabled: z.boolean() }).parse(b).enabled };
      await ctx.save();
      return { enabled: ctx.config.lsp.enabled, servers: LSP_SERVERS };
    },
    // Import from Cursor / VS Code: read on this computer, applied by the page.
    "GET /api/ide/import": async () => ({ editors: await findEditors() }),
    "POST /api/ide/import/preview": async (b) => importPreview(z.object({ editor: z.enum(["cursor", "vscode", "windsurf", "vscodium"]) }).parse(b).editor as EditorId),
    // Tab completion in Projects: a local code model, nothing leaves the computer.
    "GET /api/ide/completion": async () => completionStatus(ctx.config.ollamaUrl, completionSettings(ctx.config.completion)),
    "POST /api/ide/completion": async (b) => {
      const { enabled } = z.object({ enabled: z.boolean() }).parse(b);
      ctx.config.completion = { ...ctx.config.completion, enabled };
      await ctx.save();
      return completionStatus(ctx.config.ollamaUrl, completionSettings(ctx.config.completion));
    },
    // The agent's code search works by words only while Ollama is off: the notice's button turns it on.
    "GET /api/ide/search": async () => {
      const s = await searchState(ctx.config.ollamaUrl);
      const problem = s.state === "no_model" ? takeSearchProblem() : null;
      return { ...s, ...(problem ? { problem } : {}) };
    },
    "POST /api/ide/search/on": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      // What was added while it was off is read now, in the background.
      return turnSearchOn(ctx.config.ollamaUrl, () => folder && !process.env.BITPULL_NO_INDEX && void codeIndex(folder, ctx.config.ollamaUrl).update().catch(() => undefined));
    },
    "POST /api/ide/completion/install": async () => installCompletionModel(ctx.config.ollamaUrl, completionSettings(ctx.config.completion)),
    "POST /api/ide/complete": async (b) => {
      const r = z.object({ prefix: z.string().max(200_000), suffix: z.string().max(200_000).default(""), path: z.string().max(1000).optional(), language: z.string().max(60).optional() }).parse(b);
      return inlineComplete(ctx.config.ollamaUrl, completionSettings(ctx.config.completion), r);
    },
    // Tab "next edit": the change that follows from the person's recent edits (same local model).
    "POST /api/ide/next-edit": async (b) => nextEdit(ctx.config.ollamaUrl, completionSettings(ctx.config.completion), NextEditBody.parse(b)),
    "POST /api/terminal/settings": async (b) => {
      ctx.config.terminal = { enabled: z.object({ enabled: z.boolean() }).parse(b).enabled };
      await ctx.save();
      // Turned off: every open shell ends now.
      if (!ctx.config.terminal.enabled) terminal.terminals.closeAll();
      return { enabled: ctx.config.terminal.enabled };
    },
    "GET /api/assistant": async () => ({ ...assistant.overview(), ...(await assistant.logEntries()) }),
    "POST /api/assistant/settings": async (b) => assistant.setSettings(b),
    "POST /api/assistant/confirm": async (b) => assistant.confirm(b),
    "POST /api/assistant/reject": async (b) => assistant.reject(b),
    "POST /api/assistant/undo": async (b) => assistant.undo(b),
    "POST /api/assistant/grants": async (b) => assistant.grantsView(b as { conversation?: unknown }),
    "POST /api/assistant/revoke": async (b) => assistant.revoke(b as never),
    // Working on a local folder. Only this page reaches these: the model never does.
    "GET /api/projects": async () => projects.overview(),
    /** Every agent of the app, wherever it works: Projects, videos, chat, scheduled tasks, cloud, Volo. */
    "GET /api/agents": async () => allAgents(ctx, { sessions: (await projects.overview()).sessions, tasks: scheduler.working(), volo: computer.last }),
    "GET /api/projects/log": async () => projects.logEntries(),
    "POST /api/projects/open": async (b) => projects.open(b),
    "POST /api/projects/state": async (b) => projects.state(b),
    // The person's own words count as their yes (consent.ts); what an AI wrote for them does not.
    "POST /api/projects/send": async (b) => projects.send({ ...b, words: b.byAi === true ? undefined : b.text }),
    "POST /api/projects/restore-points": async (b) => projects.restorePoints(b),
    "POST /api/projects/restore": async (b) => projects.restoreTo(b),
    "POST /api/projects/commit-message": async (b) => projects.commitMessage(b as never),
    "POST /api/projects/pr-description": async (b) => projects.prDescription(b),
    "POST /api/projects/autopilot": async (b) => projects.autopilotStart(b),
    "POST /api/projects/autopilot/list": async () => projects.autopilotList(),
    "POST /api/projects/autopilot/stop": async (b) => projects.autopilotStop(b),
    "POST /api/projects/resolve-conflict": async (b) => projects.resolveConflict(b as never),
    "POST /api/projects/model": async (b) => projects.setModel(b),
    "POST /api/projects/mode": async (b) => projects.setMode(b),
    "GET /api/projects/subagents": async () => projects.subagentSettings(),
    "POST /api/projects/subagents": async (b) => projects.subagentSettings(b),
    "POST /api/projects/limits": async (b) => projects.setLimits(b),
    "POST /api/projects/approve": async (b) => projects.approve(b),
    "POST /api/projects/continue": async (b) => projects.proceed(b),
    "POST /api/projects/stop": async (b) => projects.stopRun(b),
    "POST /api/projects/undo": async (b) => projects.undo(b),
    // Quick commands of the composer: "!" and the session commands.
    "POST /api/projects/shell": async (b) => projects.shell(b),
    "POST /api/projects/compact": async (b) => projects.compact(b),
    "POST /api/projects/export": async (b) => projects.exportMarkdown(b),
    "POST /api/terminal/suggest": async (b) => projects.shellCommand(b),
    "POST /api/projects/best-of": async (b) => projects.bestOf(b),
    "POST /api/projects/best-of/list": async (b) => projects.bestOfList(b),
    "POST /api/projects/best-of/pick": async (b) => projects.bestOfPick(b),
    // The person's own statistics (kept on this computer only): what the AI wrote, with which models, for how much.
    "POST /api/stats": async (b) => stats.summary(Math.min(365, Math.max(1, Math.round(Number(b.days) || 30)))),
    "POST /api/projects/aside": async (b) => projects.aside(b),
    "POST /api/projects/rename": async (b) => projects.rename(b),
    "POST /api/projects/context": async (b) => projects.context(b),
    "POST /api/quick/commands": async (b) => ({ skills: (await listSkills(ctx.config, b.folder ? String(b.folder) : undefined)).filter((x) => x.userInvocable).map(skillLabel) }),
    "POST /api/quick/expand": async (b) => {
      try {
        const r = await expandSkill(ctx.config, { folder: b.folder ? String(b.folder) : undefined, name: String(b.name ?? ""), args: String(b.args ?? ""), sessionId: b.session ? String(b.session) : undefined });
        return { prompt: r.prompt, name: r.skill.name, model: r.skill.model ?? null };
      } catch (err) {
        // The page shows the commands and asks; with a yes it calls /api/quick/trust and tries again.
        if (err instanceof SkillTrustError) return { needsTrust: true, name: err.skill, commands: err.commands };
        throw err;
      }
    },
    "POST /api/quick/trust": async (b) => {
      await trustSkill(ctx.config, { folder: b.folder ? String(b.folder) : undefined, name: String(b.name ?? "") });
      return { ok: true };
    },
    // The person's keys for the composer, from ~/.bitpull/keybindings.json (missing or wrong: the defaults).
    "GET /api/icon-themes": async () => ({ themes: await listIconThemes() }),
    // Extensions for the editor, from Open VSX: themes, icons, snippets, grammars; never their code.
    "POST /api/extensions/search": async (b) => searchExtensions(String(b.query ?? ""), Number(b.offset) || 0),
    "GET /api/extensions/installed": async () => ({ extensions: await installedExtensions() }),
    "POST /api/extensions/install": async (b) => installExtension(String(b.id ?? "")),
    "POST /api/extensions/uninstall": async (b) => uninstallExtension(String(b.id ?? "")),
    "GET /api/extensions/contributions": async () => extensionContributions(),
    "POST /api/extensions/theme": async (b) => resolveColorTheme(String(b.extension ?? ""), String(b.path ?? "")),
    // Integrations (MCP servers) for Projects' agent: added and configured only by the person.
    "POST /api/mcp/search": async (b) => ({ servers: await searchRegistry(String(b.query ?? "")) }),
    "GET /api/mcp": async () => ({ integrations: (await integrations()).map(publicView) }),
    "POST /api/mcp/add": async (b) => addIntegration(b),
    "POST /api/mcp/update": async (b) => updateIntegration(b),
    "POST /api/mcp/test": async (b) => testIntegration(String(b.name ?? "")),
    // Connectors: the catalog, and the person's own login at a service (opened in the browser).
    "GET /api/connectors": async () => ({ connectors: await connectorList(), googleReady: !!(await googleClient()) }),
    "POST /api/connectors/google-setup": async () => {
      openInBrowser(GOOGLE_SETUP);
      return { url: GOOGLE_SETUP };
    },
    "POST /api/connectors/google-client": async (b) => saveGoogleClient(b),
    "POST /api/connectors/add": async (b) => {
      const r = await addConnector(b);
      if (r.loginUrl) openInBrowser(r.loginUrl);
      return r;
    },
    "POST /api/connectors/address": async (b) => {
      const r = await addByAddress(b);
      if (r.loginUrl) openInBrowser(r.loginUrl);
      return r;
    },
    "POST /api/connectors/login": async (b) => {
      const r = await integrationLogin(String(b.name ?? ""));
      if (r.loginUrl) openInBrowser(r.loginUrl);
      return r;
    },
    // The account's connectors (one list with the website's, 2026-12-05): the cards, keys typed by the person (sent
    // once to the account, encrypted there, never shown again), disconnecting, and using one in a project's folder
    // (its keys go to .env.local, which no AI reads; only names come back).
    "GET /api/connectors/account": async () => connectorCards(ctx.client, ctx.config.language),
    "POST /api/connectors/account/save": async (b) => {
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      const secrets = Object.fromEntries(Object.entries((b.secrets ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === "string" && v.trim()).map(([k, v]) => [k, String(v).trim()]));
      if (!Object.keys(secrets).length) throw new ToolError("connector_no_secrets");
      if (b.custom === true) await ctx.client.connectorCustom(String(b.name ?? ""), secrets);
      else await ctx.client.connectorSave(String(b.connectorId ?? ""), secrets);
      return connectorCards(ctx.client, ctx.config.language);
    },
    "POST /api/connectors/account/remove": async (b) => disconnectCard(ctx.client, String(b.id ?? ""), ctx.config.language),
    "POST /api/connectors/use": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return useConnector(folder, String(b.service ?? ""));
    },
    // Run and Debug: started only by the person, in an authorised folder, with the terminal turned on.
    "POST /api/debug/configs": async (b) => {
      const configs = await debugConfigurations(ctx.config, String(b.folder ?? ""));
      return { configs, template: launchTemplate(configs) };
    },
    "POST /api/debug/start": async (b) => debug.start(b),
    "POST /api/debug/state": async (b) => debug.state(b),
    "POST /api/debug/action": async (b) => debug.action(b),
    "POST /api/debug/breakpoints": async (b) => debug.breakpoints(b),
    "POST /api/debug/scopes": async (b) => debug.scopes(b),
    "POST /api/debug/variables": async (b) => debug.variables(b),
    "POST /api/debug/evaluate": async (b) => debug.evaluate(b),
    "GET /api/quick/keymap": async () => {
      try {
        const raw = JSON.parse(await readFile(join(bitpullHome(), "keybindings.json"), "utf8")) as unknown;
        return { keymap: raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}, file: join(bitpullHome(), "keybindings.json") };
      } catch {
        return { keymap: {}, file: join(bitpullHome(), "keybindings.json") };
      }
    },
    "POST /api/projects/close": async (b) => projects.close(b),
    // Agents in parallel: the copy of the project of one agent (git worktree).
    "POST /api/projects/worktree/diff": async (b) => projects.worktreeDiff(b),
    "POST /api/projects/worktree/merge": async (b) => projects.worktreeMerge(b),
    "POST /api/projects/worktree/discard": async (b) => projects.worktreeDiscard(b),
    "POST /api/projects/write": async (b) => projects.writeWork(b),
    "POST /api/projects/original": async (b) => projects.original(b),
    "POST /api/projects/edit-selection": async (b) => projects.editSelection(b),
    // The editor: what the person does by hand in an authorised folder.
    // The computer's files for the person's own page (a phone's "Choose a file"): the whole computer, as when
    // one sits at it. Never an AI's (actions.ts NOT_FOR_AI).
    "POST /api/pc/list": async (b) => pcFiles.list(b),
    "POST /api/pc/read": async (b) => pcFiles.read(b),
    "POST /api/ws/tree": async (b) => workspace.tree(b),
    "POST /api/ws/read": async (b) => workspace.read(b),
    "POST /api/ws/write": async (b) => workspace.write(b),
    "POST /api/ws/create": async (b) => workspace.create(b),
    // Files added to the project by hand: the computer's (by path, also from the phone) or sent by the page.
    "POST /api/ws/add-files": async (b) => workspace.addFiles(b),
    "POST /api/ws/upload": async (b) => workspace.upload(b),
    "POST /api/ws/rename": async (b) => workspace.rename(b),
    "POST /api/ws/delete": async (b) => workspace.remove(b),
    "POST /api/ws/search": async (b) => workspace.search(b),
    "POST /api/ws/git/status": async (b) => workspace.gitStatus(b),
    "POST /api/ws/git/diff": async (b) => workspace.gitDiff(b),
    "POST /api/ws/git/stage": async (b) => workspace.gitStage(b, true),
    "POST /api/ws/git/unstage": async (b) => workspace.gitStage(b, false),
    "POST /api/ws/git/commit": async (b) => workspace.gitCommit(b),
    "POST /api/ws/git/push": async (b) => workspace.gitPush(b),
    "POST /api/ws/problems": async (b) => workspace.problems(b),
    "POST /api/ws/history": async (b) => workspace.history(b),
    "POST /api/ws/replace-text": async (b) => workspace.replaceText(b),
    "POST /api/ws/image-place": async (b) => workspace.imagePlace(b),
    "POST /api/ws/replace-image": async (b) => workspace.replaceImage(b),
    "POST /api/ws/version": async (b) => workspace.version(b),
    "POST /api/ws/preview": async (b) => workspace.preview(b),
    "GET /api/ws/ports": async () => ({ ports: await openPorts() }),
    // The preview of a local site: the app's page shows it, the AI looks, clicks and types in it.
    "GET /api/preview/state": async () => preview.state(),
    "POST /api/preview/open": async (b) => preview.open(String(b.url ?? "")),
    // A phone app (Expo): the address Expo Go opens on the person's phone, on the same Wi-Fi, as a QR code.
    // App Store and Google Play for a phone app (2026-12-11): prepares the project and gives the steps.
    "POST /api/mobile/stores": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      const { prepareStores } = await import("./storepublish.js");
      return prepareStores(folder, { id: typeof b.id === "string" ? b.id : undefined });
    },
    "POST /api/preview/phone": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      const pkg = await readFile(join(folder, "package.json"), "utf8").then((t) => JSON.parse(t) as { dependencies?: Record<string, string> }, () => null);
      if (!pkg?.dependencies?.expo) return { expo: false };
      const server = (preview.state().servers as { cwd: string; command: string; url: string | null; running: boolean }[]).find((s) => s.running && s.cwd === folder && /expo/.test(s.command));
      const port = server?.url ? Number(new URL(server.url).port) || 8081 : Number(/--port\s+(\d+)/.exec(server?.command ?? "")?.[1] ?? 8081);
      const ip = localAddresses()[0];
      if (!ip) return { expo: true, running: !!server, url: null };
      const url = `exp://${ip}:${port}`;
      return { expo: true, running: !!server, url, svg: qrSvg(url) };
    },
    // Whether the site last shown with a project still answers (after a restart): it is opened, not started twice.
    "POST /api/preview/alive": async (b) => ({ alive: await preview.alive(String(b.url ?? "")) }),
    "POST /api/preview/command": async (b) => {
      const cmd = String(b.cmd ?? "");
      if (!["look", "click", "type", "scroll", "screenshot", "navigate", "back", "reload"].includes(cmd)) throw new ToolError("preview_bad_command");
      const { cmd: _c, ...args } = b as Record<string, unknown>;
      return { result: await preview.command(cmd, args, cmd === "screenshot" ? 30_000 : undefined) };
    },
    "POST /api/preview/snippet": async (b) => preview.snippet(String(b.code ?? "")),
    // The chat's AI tests the pages it writes (2026-11-30): it shows one beside the chat, looks, clicks, types,
    // and reads what the page printed. Only the page's own frame answers, never the app's or a site's.
    "POST /api/chat-page/state": async () => {
      preview.watching();
      return { opened: preview.opened, current: preview.current, chat: preview.chatShown };
    },
    "POST /api/chat-page/show": async (b) => {
      const after = preview.lastLog;
      const shown = await preview.showChatPage(z.string().min(1).max(500_000).parse(b.html));
      if (!shown.open) throw new ToolError("chat_page_not_open");
      const look = await preview.chatCommand("look").catch((err: Error) => ({ error: err.message }));
      return { shown: true, page: look, console: preview.chatLogsAfter(after).map((l) => `${l.level}: ${l.text}`) };
    },
    "POST /api/chat-page/command": async (b) => {
      const a = z.object({ cmd: z.enum(["look", "click", "type", "scroll"]), ref: z.number().int().min(1).max(10_000).optional(), text: z.string().max(5000).optional(), enter: z.boolean().optional(), direction: z.enum(["up", "down"]).optional() }).strict().parse(b);
      const args = a.cmd === "type" ? { ref: a.ref, value: a.text ?? "", enter: a.enter } : a.cmd === "click" ? { ref: a.ref, text: a.text } : a.cmd === "scroll" ? { ref: a.ref, direction: a.direction } : {};
      const after = preview.lastLog;
      const result = await preview.chatCommand(a.cmd, args);
      return { result, console: preview.chatLogsAfter(after).map((l) => `${l.level}: ${l.text}`) };
    },
    "POST /api/chat-page/console": async () => ({ page: preview.chatPage(), console: preview.chatLogsAfter(0).slice(-60).map((l) => `${l.level}: ${l.text}`) }),
    "POST /api/preview/logs": async (b) => ({ logs: preview.logsAfter(Number(b.after ?? 0)), last: preview.lastLog }),
    "POST /api/preview/serve": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      const command = String(b.command ?? "").trim();
      if (!command || command.length > 4000) throw new ToolError("invalid_request");
      const s = await preview.startServer(command, folder, cleanEnv());
      const shown = s.url ? await preview.open(s.url) : null;
      return { id: s.id, url: s.url, running: s.running, output: s.output.slice(-4000), preview: shown, notFound: !!s.notFound };
    },
    "POST /api/preview/stop": async (b) => ({ ok: preview.stopServer(String(b.id ?? "")) }),
    // One click for people who do not program: BitPull finds what the site is, gets what it needs, starts it.
    "POST /api/preview/auto": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return startAuto(folder, { startServer: (command, cwd) => preview.startServer(command, cwd, cleanEnv()), startStatic: (root) => preview.startStatic(root) });
    },
    "POST /api/preview/auto/job": async (b) => autoJob(String(b.id ?? "")),
    // Sites: the person's own accounts (keys stay on this computer), publishing and services.
    "GET /api/accounts": async () => ({ accounts: await accounts() }),
    "POST /api/accounts/connect": async (b) => {
      if (!isProvider(b.provider)) throw new ToolError("invalid_request");
      return connect(b.provider, { token: b.token, email: b.email });
    },
    "POST /api/accounts/disconnect": async (b) => {
      if (!isProvider(b.provider)) throw new ToolError("invalid_request");
      return disconnect(b.provider);
    },
    "POST /api/accounts/page": async (b) => {
      const provider: unknown = b.provider;
      if (!isProvider(provider)) throw new ToolError("invalid_request");
      // Only the provider's own fixed pages: never an address sent by the page.
      const url = b.signup === true ? PROVIDERS[provider].signupUrl : PROVIDERS[provider].tokenUrl;
      openInBrowser(url);
      return { ok: true, url };
    },
    /** A command the person confirmed in the chat (the assistant's run_command), here on this computer. */
    "POST /api/computer/run": async (b) => runCommand(ctx.config, { command: String(b.command ?? ""), folder: typeof b.folder === "string" ? b.folder : undefined }),
    /** A new project in a folder that did not exist yet, with a git repository if asked; authorised at once. */
    "POST /api/projects/create": async (b) => {
      const p = await createProject({ name: String(b.name ?? ""), parent: typeof b.parent === "string" ? b.parent : undefined, git: b.git === true });
      await addFolder(p.folder);
      return p;
    },
    // ---- videos from a description and the person's images and sounds (films.ts, 2026-12-08) ----
    "GET /api/video": async () => ({ videos: await listFilms(), media: await listMedia(), mediaDir: MEDIA_DIR(), videosDir: VIDEOS_DIR() }),
    /** A file the person dropped or chose on the page: always theirs to add. */
    "POST /api/video/media/upload": async (b) => {
      const item = await addMedia(ctx, { data: String(b.data ?? ""), fileName: String(b.fileName ?? ""), name: typeof b.name === "string" ? b.name : undefined, note: typeof b.note === "string" ? b.note : undefined }, { chosenByPerson: true });
      await ensureVideoFolders();
      return item;
    },
    /** A file on this computer, inside an authorised folder (what an AI may add). */
    "POST /api/video/media/add": async (b) => {
      const item = await addMedia(ctx, { path: String(b.path ?? ""), name: typeof b.name === "string" ? b.name : undefined, note: typeof b.note === "string" ? b.note : undefined });
      await ensureVideoFolders();
      return item;
    },
    /** A file of this computer chosen from a phone (pcfiles.js, 2026-12-10): only where the phone may look. */
    "POST /api/video/media/pc": async (b) => {
      const path = await pcFiles.allowed(String(b.path ?? ""));
      const item = await addMedia(ctx, { path, name: typeof b.name === "string" ? b.name : undefined }, { chosenByPerson: true });
      await ensureVideoFolders();
      return item;
    },
    // ---- BitPull Studio (2026-12-19), for AI assistants: the server's models, generations and the Director ----
    "GET /api/studio/models": async () => {
      const r = await ctx.client.studioModels();
      // Short, for an assistant: what each model does and its lowest price; camera moves and apps by name.
      return { available: r.available, models: r.models.map((m) => ({ id: m.id, name: m.name, task: m.task, modes: m.modes, durations: m.durations, resolutions: m.resolutions, aspects: m.aspects, fromCredits: m.from, tags: m.tags })), camera: r.camera.map((c) => c.id), apps: r.apps.map((a) => ({ id: a.id, name: a.name, kind: a.kind, photos: a.photos })) };
    },
    "POST /api/studio/quote": async (b) => ctx.client.studioQuote(await studioInput(b)),
    "POST /api/studio/generate": async (b) => ctx.client.studioGenerate(await studioInput(b)),
    "POST /api/studio/status": async (b) => (b.id ? ctx.client.studioJob(String(b.id)) : ctx.client.studioJobs()),
    "POST /api/studio/director": async (b) => {
      const id = typeof b.id === "string" ? b.id : null;
      const common = { ...(b.seconds ? { seconds: Number(b.seconds) } : {}), ...(b.aspect ? { aspect: String(b.aspect) } : {}), ...(b.quality ? { quality: String(b.quality) } : {}) };
      // "Click to Ad": a product's page becomes an ad's plan.
      if (!id && typeof b.productUrl === "string") return ctx.client.studioAd({ url: b.productUrl, ...common, ...(typeof b.style === "string" ? { style: b.style } : {}) });
      // Dubbing: a video of an authorised folder, sent to the file store, then translated with lip-sync.
      if (!id && typeof b.dubVideo === "string") {
        const dir = await authorisedFolder(ctx.config, dirname(b.dubVideo));
        if (!dir) throw new Error(`${b.dubVideo} is not inside a folder you authorised in BitPull.`);
        const bytes = await readFile(join(dir, basename(b.dubVideo)));
        const up = await ctx.client.studioUpload(bytes.length);
        const put = await fetch(up.url, { method: "PUT", body: new Uint8Array(bytes) });
        if (!put.ok) throw new Error("The video could not be sent.");
        return ctx.client.studioDub({ video: up.ref, seconds: Number(b.seconds ?? 30), language: String(b.language ?? ""), ...(typeof b.words === "string" ? { words: b.words } : {}) });
      }
      if (!id) return ctx.client.studioDirector({ request: String(b.request ?? ""), ...common, ...(b.storyboard ? { storyboard: true } : {}) });
      if (b.approve) return ctx.client.studioDirectorDo(id, "approve");
      if (b.stop) return ctx.client.studioDirectorDo(id, "stop");
      if (b.redo) return ctx.client.studioDirectorDo(id, "redo", b.redo as Record<string, unknown>);
      return ctx.client.studioDirectorState(id);
    },
    "POST /api/video/media/update": async (b) => updateMedia(String(b.id ?? ""), { name: typeof b.name === "string" ? b.name : undefined, note: typeof b.note === "string" ? b.note : undefined }),
    "POST /api/video/media/remove": async (b) => removeMedia(String(b.id ?? "")),
    "POST /api/video/new": async (b) => {
      const v = VideoNew.parse(b);
      const film = await createFilm(v);
      await ensureVideoFolders();
      // Its own folder too: Projects lists it and opens it at once.
      await addFolder(film.folder);
      return film;
    },
    "POST /api/video/info": async (b) => {
      const folder = await filmFolder(ctx, String(b.folder ?? ""));
      // A video made before, or by an AI app: in Projects' list too.
      if (!ctx.config.folders.includes(folder)) await addFolder(folder);
      return filmStatus(folder);
    },
    "POST /api/video/change": async (b) => {
      const c = VideoChange.parse(b);
      return askChange(await filmFolder(ctx, c.folder), c);
    },
    /** The references and sounds of one video, changed at any time (2026-12-16). */
    "POST /api/video/references": async (b) => {
      const o = z.object({ folder: z.string().min(1).max(1000), references: z.array(VideoReference).max(60).optional(), sounds: z.array(VideoSound).max(400).optional() }).parse(b);
      return setReferences(await filmFolder(ctx, o.folder), o);
    },
    /** The finished video with its sounds put in again: nothing is rendered. Both versions, when there are two. */
    "POST /api/video/sounds/apply": async (b) => {
      return makeVideos(await filmFolder(ctx, String(b.folder ?? "")));
    },
    /** Eevee (quick) or Cycles (best): what this video's next render uses. */
    "POST /api/video/engine": async (b) => {
      const engine = z.enum(ENGINES).parse(b.engine);
      await editFilm(await filmFolder(ctx, String(b.folder ?? "")), async (f) => void (f.engine = engine));
      return { engine };
    },
    "POST /api/video/render": async (b) => {
      const r = VideoRender.parse(b);
      kagglePurpose(r.placement, r.aiPurpose);
      return renderFilm(ctx, await filmFolder(ctx, r.folder), r);
    },
    "POST /api/video/make": async (b) => makeVideos(await filmFolder(ctx, String(b.folder ?? "")), { allowIncomplete: b.allowIncomplete === true }),
    "POST /api/video/status": async (b) => ({ status: await filmStatusText(await filmFolder(ctx, String(b.folder ?? ""))) }),
    "POST /api/video/wait": async (b) => ({ status: await waitFilm(await filmFolder(ctx, String(b.folder ?? "")), Number(b.minutes) || 30) }),
    "POST /api/video/resources": async (b) => ({ resources: await videoResources(ctx, await filmFolder(ctx, String(b.folder ?? ""))) }),
    // ---- videos for everyone (2026-12-10): the Video page's own chat, the same agent as Projects underneath ----
    "POST /api/video/studio/estimate": async (b) => studioEstimate(ctx, await filmFolder(ctx, String(b.folder ?? ""))),
    "GET /api/video/studio/prefs": async () => ({ placement: ctx.config.videoPlacement ?? null, teamId: ctx.config.videoTeamId ?? null }),
    "POST /api/video/studio/start": async (b) => {
      const o = z.object({ folder: z.string().min(1).max(1000), placement: z.enum(PERSON_PLACES), aiPurpose: z.boolean().optional(), teamId: z.string().max(60).optional(), remember: z.boolean().optional(), lang: z.string().max(20).optional(), model: z.string().max(200).optional() }).parse(b);
      kagglePurpose(o.placement, o.aiPurpose);
      return studioStart(ctx, projects, await filmFolder(ctx, o.folder), o);
    },
    "POST /api/video/studio/models": async (b) => studioModels(ctx, b.folder ? await filmFolder(ctx, String(b.folder)) : undefined),
    "POST /api/video/studio/model": async (b) => studioSetModel(ctx, projects, await filmFolder(ctx, String(b.folder ?? "")), z.string().max(200).optional().parse(b.model || undefined)),
    "POST /api/video/studio/state": async (b) => studioState(projects, await filmFolder(ctx, String(b.folder ?? "")), Number(b.after) || 0, Math.min(15_000, Number(b.wait) || 0)),
    "POST /api/video/studio/send": async (b) => studioSend(projects, await filmFolder(ctx, String(b.folder ?? "")), z.string().trim().min(1).max(8000).parse(b.text)),
    "POST /api/video/studio/answer": async (b) => {
      const st = await readStudio(await filmFolder(ctx, String(b.folder ?? "")));
      if (!st) throw new ToolError("studio_not_started");
      return projects.approve({ id: st.session, action: String(b.id ?? ""), approved: b.yes === true });
    },
    "POST /api/video/studio/stop": async (b) => studioStop(ctx, projects, await filmFolder(ctx, String(b.folder ?? "")), z.string().max(80).optional().parse(b.session)),
    // ---- the live preview (2026-12-23), on the Video page and in Projects
    "POST /api/video/live": async (b) => studioLive(projects, await filmFolder(ctx, String(b.folder ?? "")), z.string().max(80).optional().parse(b.session)),
    "POST /api/video/studio/continue": async (b) => studioContinue(projects, await filmFolder(ctx, String(b.folder ?? "")), z.object({ session: z.string().max(80).optional(), text: z.string().max(500).optional() }).parse({ session: b.session, text: b.text })),
    "POST /api/video/studio/place": async (b) => {
      const o = z.object({ placement: z.enum(PERSON_PLACES), teamId: z.string().max(60).optional(), remember: z.boolean().optional() }).parse({ placement: b.placement, teamId: b.teamId, remember: b.remember });
      kagglePurpose(o.placement, b.aiPurpose);
      if (o.remember && o.placement !== "kaggle") {
        ctx.config.videoPlacement = o.placement;
        ctx.config.videoTeamId = o.teamId;
        await ctx.save();
      }
      return studioPlace(await filmFolder(ctx, String(b.folder ?? "")), o.placement, o.teamId);
    },
    // ---- resources for videos (2026-12-09): BitPull's list, free libraries, "My resources", sounds, voice, music ----
    "POST /api/assets/search": async (b) => searchShared(ctx, AssetSearch.parse(b)),
    "GET /api/assets/categories": async () => ctx.client.assetCategories(),
    "POST /api/assets/item": async (b) => ctx.client.assetItem(String(b.id ?? "")),
    "POST /api/assets/get": async (b) => getAsset(ctx, String(b.id ?? "")),
    "GET /api/assets/mine": async () => {
      const [local, mine, got] = await Promise.all([listAssets(), ctx.client.assetsMine().catch(() => null), ctx.client.assetsGot().catch(() => null)]);
      return { local, published: mine?.assets ?? [], earned: mine?.earned ?? 0, got: got?.assets ?? [], dir: ASSETS_DIR() };
    },
    "POST /api/assets/use": async (b) => useAssetInVideo(await filmFolder(ctx, String(b.folder ?? "")), String(b.name ?? "")),
    "POST /api/assets/save": async (b) => saveAssetFromVideo(await filmFolder(ctx, String(b.folder ?? "")), String(b.name ?? "")),
    "POST /api/assets/previews": async (b) => makeAssetPreviews(join(ASSETS_DIR(), String(b.name ?? "").replace(/[^a-z0-9-]/g, ""))),
    "POST /api/assets/publish": async (b) => {
      const p = AssetPublish.parse(b);
      return publishAsset(ctx, p.name, p);
    },
    "POST /api/assets/unpublish": async (b) => ctx.client.assetUnpublish(String(b.id ?? "")),
    "POST /api/assets/remove": async (b) => removeAsset(String(b.name ?? "")),
    "POST /api/assets/rate": async (b) => ctx.client.assetRate(String(b.id ?? ""), Number(b.stars)),
    "POST /api/assets/report": async (b) => ctx.client.assetReport(String(b.id ?? ""), String(b.reason ?? ""), typeof b.note === "string" ? b.note.slice(0, 500) : undefined),
    "POST /api/assets/library": async (b) => searchLibraries(ctx, { q: typeof b.q === "string" ? b.q.slice(0, 100) : "", kind: typeof b.kind === "string" ? b.kind : undefined, provider: typeof b.provider === "string" ? b.provider : undefined }),
    "POST /api/assets/library/take": async (b) => takeFromLibrary(String(b.provider ?? ""), String(b.id ?? "")),
    "POST /api/video/sounds": async (b) => searchSounds({ q: String(b.q ?? ""), kind: b.kind === "music" ? "music" : b.kind === "sound" ? "sound" : undefined, page: Number(b.page) || 1 }),
    "POST /api/video/sounds/take": async (b) => {
      const item = await takeSound(ctx, String(b.id ?? ""), typeof b.name === "string" ? b.name.slice(0, 80) : undefined);
      await ensureVideoFolders();
      return item;
    },
    "POST /api/video/voice": async (b) => {
      const v = VideoVoice.parse(b);
      const r = await makeVoice(ctx, v);
      await ensureVideoFolders();
      return r;
    },
    "POST /api/video/music": async (b) => {
      const m = VideoMusic.parse(b);
      const r = await makeMusic(ctx, m);
      await ensureVideoFolders();
      return r;
    },
    "POST /api/video/check": async (b) => ({ check: await checkVideo(await filmFolder(ctx, String(b.folder ?? ""))) }),
    // "Make it realistic" (2026-12-16): the whole video made again by the AI the person chose, following the render.
    "POST /api/video/realistic": async (b) => {
      const { startRealistic } = await import("./realistic.js");
      const o = z.object({ folder: z.string().min(1).max(4000), model: z.string().min(1).max(120), place: z.enum(["mine", "network", "kaggle", "rented"]).optional(), shots: z.array(z.string().max(80)).max(200).optional(), note: z.string().max(2400).optional(), sound: z.boolean().optional(), resolution: z.enum(["480p", "720p", "1080p", "4k"]).optional(), keepMix: z.boolean().optional() }).parse(b);
      return startRealistic(ctx, await filmFolder(ctx, o.folder), o, await labMachine());
    },
    "POST /api/video/realistic/price": async (b) => (await import("./realistic.js")).realisticPrice(ctx, await filmFolder(ctx, String(b.folder ?? "")), z.object({ model: z.string().max(120), shots: z.array(z.string().max(80)).max(200).optional(), resolution: z.enum(["480p", "720p", "1080p", "4k"]).optional() }).parse(b)),
    // All of Studio for a video of this computer (filmstudio.ts): checked by the action's own schema.
    "POST /api/video/studio/tool": async (b) => (await import("./filmstudio.js")).studioCall(ctx, await filmFolder(ctx, String(b.folder ?? "")), actionInput<Parameters<typeof import("./filmstudio.js").studioCall>[2]>("video_studio_tool", b)),
    "POST /api/video/studio/take": async (b) => {
      const r = await (await import("./filmstudio.js")).studioTake(ctx, await filmFolder(ctx, String(b.folder ?? "")), actionInput<import("./filmstudio.js").TakeAsk>("video_studio_take", b));
      await ensureVideoFolders();
      return r;
    },
    // One library with Studio in the browser (studiosync.ts, 2026-12-25).
    "POST /api/video/studio/library": async (b) => (await import("./studiosync.js")).studioLibrary(ctx, z.string().max(40).optional().parse(b.before)),
    "POST /api/video/studio/bring": async (b) => {
      const item = await (await import("./studiosync.js")).studioBring(ctx, z.object({ id: z.string().uuid(), n: z.number().int().min(0).max(20).optional() }).parse(b));
      await ensureVideoFolders();
      return item;
    },
    "POST /api/video/studio/share": async (b) => {
      const o = z.object({ folder: z.string().max(4000).optional(), mediaId: z.string().max(40).optional() }).parse(b);
      return (await import("./studiosync.js")).studioShare(ctx, { ...(o.folder ? { folder: await filmFolder(ctx, o.folder) } : {}), mediaId: o.mediaId });
    },
    // Studio's characters and boards, used in the app too (2026-12-26).
    "POST /api/video/studio/people": async () => (await import("./studiosync.js")).studioPeople(ctx),
    "POST /api/video/studio/board": async (b) => (await import("./studiosync.js")).studioBoardItems(ctx, z.string().uuid().parse(b.id)),
    "POST /api/video/studio/picture": async (b) => (await import("./studiosync.js")).studioPicture(ctx, z.object({ character: z.string().uuid().optional(), board: z.string().uuid().optional(), n: z.number().int().min(0).max(5000).optional() }).parse(b)),
    "POST /api/video/studio/character": async (b) => (await import("./studiosync.js")).studioCharacterTake(ctx, await filmFolder(ctx, String(b.folder ?? "")), z.string().uuid().parse(b.id)),
    "POST /api/video/studio/board/bring": async (b) => {
      const o = z.object({ id: z.string().uuid(), n: z.number().int().min(0).max(5000) }).parse(b);
      const item = await (await import("./studiosync.js")).studioBoardBring(ctx, o.id, o.n);
      await ensureVideoFolders();
      return item;
    },
    "POST /api/video/studio/sync": async (b) => {
      ctx.config.studioSync = z.object({ on: z.boolean() }).strict().parse(b).on;
      await ctx.save();
      if (ctx.config.studioSync) void import("./studiosync.js").then((m) => m.studioSyncTick(ctx)).catch(() => undefined);
      return { auto: ctx.config.studioSync };
    },
    "POST /api/video/mix": async (b) => (await import("./filmstudio.js")).mixSounds(await filmFolder(ctx, String(b.folder ?? "")), actionInput<{ changes: import("./filmstudio.js").MixAsk[] }>("video_mix", b).changes),
    "POST /api/video/realistic/choices": async (b) => (await import("./realistic.js")).realisticChoices(ctx, await filmFolder(ctx, String(b.folder ?? "")), await labMachine(), { qualities: true }),
    // The video's sound with BitPull Studio (realaudio.ts, 1.73.0): list, price, make, put back, take away.
    "POST /api/video/audio": async (b) => (await import("./realaudio.js")).audioList(await filmFolder(ctx, String(b.folder ?? ""))),
    "POST /api/video/audio/voices": async (b) => ctx.client.studioTool<{ system: { id: string; lang: string; sex: string; age: string; style?: string }[]; bitpull: { id: string; name?: string }[]; own: { id: string; name: string }[] }>("studio_voices", typeof b.language === "string" && b.language ? { language: b.language.slice(0, 10) } : {}),
    "POST /api/video/audio/quote": async (b) => (await import("./realaudio.js")).audioQuote(ctx, await filmFolder(ctx, String(b.folder ?? "")), AudioAskSchema.parse(b.ask)),
    "POST /api/video/audio/make": async (b) => {
      const { audioMake } = await import("./realaudio.js");
      const max = z.number().positive().parse(b.maxCredits);
      return audioMake(ctx, await filmFolder(ctx, String(b.folder ?? "")), { ...AudioAskSchema.parse(b.ask), maxCredits: max });
    },
    "POST /api/video/audio/undo": async (b) => (await import("./realaudio.js")).audioUndo(await filmFolder(ctx, String(b.folder ?? "")), z.number().int().min(0).parse(b.index)),
    "POST /api/video/audio/remove": async (b) => (await import("./realaudio.js")).audioRemove(await filmFolder(ctx, String(b.folder ?? "")), z.number().int().min(0).parse(b.index)),
    "POST /api/video/realistic/stop": async (b) => ({ stopped: await (await import("./realistic.js")).stopRealistic(ctx, await filmFolder(ctx, String(b.folder ?? ""))) }),
    // Where a video can be rendered now (2026-12-16): own computers, a group, the community, Kaggle, a rented GPU.
    "POST /api/video/cost": async (b) => renderCost(ctx, await filmFolder(ctx, String(b.folder ?? "")), z.enum(["auto", "rented"]).parse(b.placement)),
    "POST /api/video/places": async () => ({ places: await renderPlaces(ctx) }),
    // A finished video on TikTok, Instagram or YouTube (2026-12-11): uploaded from this computer with the person's account.
    "POST /api/video/publish": async (b) => {
      const folder = await filmFolder(ctx, String(b.folder ?? ""));
      const { readFilm } = await import("./films.js");
      const film = await readFilm(folder);
      if (!film.video) throw new ToolError("video_not_made");
      const platform = String(b.platform ?? "");
      if (platform !== "tiktok" && platform !== "instagram" && platform !== "youtube") throw new ToolError("invalid_request");
      const { publishVideo } = await import("./socialpublish.js");
      return publishVideo(ctx, platform, { file: join(folder, film.video), title: String(b.title ?? film.title).slice(0, 100), description: typeof b.description === "string" ? b.description.slice(0, 4000) : undefined, privacy: b.privacy === "public" || b.privacy === "unlisted" ? b.privacy : "private", signature: b.signature !== false, language: typeof b.language === "string" ? b.language.slice(0, 5) : undefined });
    },
    "GET /api/social": async () => ctx.client.socialAccounts(),
    // A model that learns the project's code (private LoRA, 2026-12-11): trained on this computer only.
    "POST /api/lora/train": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      const { trainProject } = await import("./lora.js");
      const lines: string[] = [];
      const r = await trainProject(folder, { ollamaUrl: ctx.config.ollamaUrl, steps: typeof b.steps === "number" ? Math.min(2000, Math.max(20, b.steps)) : undefined, nightly: b.nightly === true, say: (l) => lines.push(l) });
      return { ...r, log: lines.slice(-30) };
    },
    "POST /api/lora/nightly": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      const { setNightly } = await import("./lora.js");
      return setNightly(folder, b.on === true);
    },
    "GET /api/lora": async () => ({ projects: Object.values(await (await import("./lora.js")).loraStates()) }),
    // The person's own Kaggle account (2026-12-15): free graphics cards for their own work, never for other people's.
    "GET /api/kaggle": async () => {
      const k = await import("./kaggle.js");
      const s = await k.kaggleStatus();
      return { ...s, account: await k.kaggleState(60_000).catch(() => null), runs: (await k.kaggleRuns()).reverse(), found: !s.connected && !!(await k.tokenOnComputer()) };
    },
    "GET /api/kaggle/state": async () => {
      const k = await import("./kaggle.js");
      return { ...(await k.kaggleState()), forAgents: await k.kaggleForAgents() };
    },
    "POST /api/kaggle/connect": async (b) => {
      const k = await import("./kaggle.js");
      return k.connectKaggle(b.found === true ? ((await k.tokenOnComputer()) ?? "") : String(b.token ?? ""), b.accept === true);
    },
    "POST /api/kaggle/setup": async () => {
      const k = await import("./kaggle.js");
      const s = await k.kaggleStatus();
      if (!s.connected) k.askSetup();
      return s.connected ? { connected: true, user: s.user } : { connected: false, opened: true, next: "A window in the BitPull app guides the person in 3 steps (open Kaggle, paste the token, accept the limits). Ask them to bring the app to the front. Never ask for the token here: it goes only in that window. Then check with the action kaggle." };
    },
    "POST /api/kaggle/test": async () => (await import("./kaggle.js")).testKaggle(),
    "POST /api/kaggle/use": async (b) => (await import("./kaggle.js")).useKaggle(String(b.user ?? "")),
    "POST /api/kaggle/disconnect": async () => {
      await (await import("./kaggle.js")).disconnectKaggle();
      return { ok: true };
    },
    "POST /api/kaggle/run": async (b) => kaggleRun(ctx, b),
    "POST /api/kaggle/stop": async (b) => (await import("./kaggle.js")).stopKaggle(String(b.id ?? "")),
    "POST /api/kaggle/forget": async (b) => {
      await (await import("./kaggle.js")).forgetKaggle(String(b.id ?? ""));
      return { ok: true };
    },
    // Models tab (2026-12-12): any open-weight model from Hugging Face, trained with Soup, in versions, lent if wanted.
    "GET /api/lab": async () => {
      const lab = await import("./modellab.js");
      const { installedWithWeights, weightsOf } = await import("./unfilter.js");
      return { models: (await lab.labModels()).map((m) => ({ ...m, lendable: lab.lendable(m.license), canUnfilter: !!weightsOf(m) && !m.versions.find((v) => v.n === m.current)?.unfiltered })), unfilterAccepted: !!ctx.config.unfilterAccepted, tasks: lab.labTasks(), installed: await installedWithWeights(ctx.config.ollamaUrl).catch(() => []), soup: lab.SOUP_VERSION, hfToken: !!(await lab.hfToken()) };
    },
    // Every model on this computer and its complete removal; BitPull Stretch (2026-12-22).
    "GET /api/models/stored": async () => (await import("./modelstore.js")).storedModels(ctx),
    "POST /api/models/remove": async (b) => (await import("./modelstore.js")).removeModel(ctx, String(b.key ?? "")),
    "GET /api/stretch": async () => stretchOf(ctx).list(),
    "POST /api/stretch/start": async (b) => stretchOf(ctx).start(String(b.model ?? ""), b.accept === true),
    "POST /api/stretch/stop": async () => {
      stretchOf(ctx).stop();
      return stretchOf(ctx).state();
    },
    "POST /api/stretch/lend": async (b) => {
      ctx.config.stretchLend = b.on === true;
      await ctx.save();
      return { lend: ctx.config.stretchLend };
    },
    "GET /api/lab/discover": async () => (await import("./modelfit.js")).discover(ctx.config.ollamaUrl),
    "POST /api/lab/search": async (b) => ({ models: await (await import("./modellab.js")).searchModels(String(b.q ?? "").slice(0, 100)) }),
    "POST /api/lab/files": async (b) => {
      const r = await (await import("./modellab.js")).modelFiles(String(b.repo ?? ""));
      const e = await import("./engines.js");
      const { fitOf, pickFile, roomOf } = await import("./modelfit.js");
      const room = roomOf(await machineInfo());
      return { ...r, files: r.files.map((f) => ({ ...f, here: fitOf(f.bytes, room) })), pick: pickFile(r.files, room)?.file ?? null, fit: await e.modelFit(r.arch, ctx.config), watched: (await e.watched()).some((w) => w.repo === r.repo) };
    },
    // The engines that run open models (2026-12-25): versions, whether Ollama updates itself, models waited for.
    "GET /api/engines": async () => (await import("./enginetick.js")).enginesStatus(ctx),
    "POST /api/engines/auto": async (b) => {
      ctx.config.engineAutoUpdate = z.object({ on: z.boolean() }).strict().parse(b).on;
      await ctx.save();
      return { auto: ctx.config.engineAutoUpdate };
    },
    "POST /api/engines/update": async () => (await import("./enginetick.js")).updateNow(ctx),
    "POST /api/lab/watch": async (b) => {
      const q = z.object({ repo: z.string().min(3).max(200), on: z.boolean() }).strict().parse(b);
      const e = await import("./engines.js");
      return { watched: await e.watchModel(q.repo, q.on ? (await (await import("./modellab.js")).modelFiles(q.repo)).arch : null, q.on) };
    },
    "POST /api/lab/download": async (b) => (await import("./modellab.js")).downloadModel({ ollamaUrl: ctx.config.ollamaUrl, repo: String(b.repo ?? ""), file: String(b.file ?? ""), name: typeof b.name === "string" ? b.name : undefined, scope: b.scope === "group" ? "group" : "me", accept: b.accept === true, force: b.force === true, coordinatorUrl: ctx.config.coordinatorUrl }),
    "POST /api/lab/train": async (b) => {
      const lab = await import("./modellab.js");
      // The examples the person read and corrected in the window, kept under the model's name there.
      if (b.examples === true) b.dataText = await (await import("./traindata.js")).savedExamples(String(b.id ?? ""));
      b.id = await (await import("./unfilter.js")).labId(String(b.id ?? ""));
      // The data: a file on this computer (assistants) or the rows the page read from the file the person picked.
      let data = typeof b.path === "string" ? b.path : "";
      if (typeof b.dataText === "string") {
        const tmp = join(bitpullHome(), "lab", "uploads");
        await mkdir(tmp, { recursive: true });
        data = join(tmp, `data-${Date.now()}.jsonl`);
        await writeFile(data, b.dataText.slice(0, 140_000_000));
      } else if (!isAbsolute(data) || !existsSync(data)) throw new ToolError("lab_data_not_found");
      const place = String(b.place ?? "mine");
      // "Without refusals" at the end of the training: only after the person said yes to its notice.
      const unfilter = b.unfilter === true;
      if (unfilter && b.accept === true) { ctx.config.unfilterAccepted = new Date().toISOString(); await ctx.save(); }
      if (unfilter && !ctx.config.unfilterAccepted) throw new ToolError("lab_unfilter_accept");
      if (place === "group" || place === "community" || place === "rented") {
        const text = typeof b.dataText === "string" ? b.dataText : await readFile(data, "utf8");
        return lab.trainElsewhere(ctx, { id: String(b.id ?? ""), dataText: text, task: b.task === "dpo" ? "dpo" : "sft", epochs: Number(b.epochs) || 3, base: typeof b.base === "string" && b.base ? b.base : undefined, unfilter, place, teamId: typeof b.teamId === "string" ? b.teamId : undefined });
      }
      if (place === "kaggle") {
        await (await import("./kaggle.js")).kaggleAllowed(ctx);
        const text = typeof b.dataText === "string" ? b.dataText : await readFile(data, "utf8");
        return lab.trainOnKaggle({ ollamaUrl: ctx.config.ollamaUrl, id: String(b.id ?? ""), dataText: text, task: b.task === "dpo" ? "dpo" : "sft", epochs: Number(b.epochs) || 3, base: typeof b.base === "string" && b.base ? b.base : undefined, unfilter });
      }
      if (place !== "mine") throw new ToolError("lab_place_not_here");
      const gpus = (await machineInfo()).gpus;
      const nvidia = gpus.filter((g) => /nvidia|geforce|rtx|quadro|tesla/i.test(g.name));
      return lab.trainHere({ ollamaUrl: ctx.config.ollamaUrl, id: String(b.id ?? ""), data, task: b.task === "dpo" ? "dpo" : "sft", epochs: Number(b.epochs) || 3, base: typeof b.base === "string" && b.base ? b.base : undefined, unfilter, hasNvidia: nvidia.length > 0, vramMb: Math.max(0, ...nvidia.map((g) => g.memoryMb ?? 0)) || undefined, gpus });
    },
    // Teaching in three steps (2026-12-29): the examples made from documents, where to train, before and after.
    "POST /api/lab/examples": async (b) => {
      const d = await import("./traindata.js");
      const o = z.object({ id: z.string().min(1).max(200), files: z.array(z.object({ name: z.string().max(300), data: z.string().max(80_000_000) })).max(50).optional(), keep: z.array(z.object({ q: z.string().optional(), a: z.string(), raw: z.string().optional() })).max(5000).optional(), stop: z.boolean().optional() }).parse(b);
      if (o.stop) return d.stopExamples(o.id);
      if (o.keep) return d.keepExamples(o.id, o.keep);
      if (o.files) await d.makeExamples({ ollamaUrl: ctx.config.ollamaUrl, model: o.id, files: o.files.map((f) => ({ name: f.name, data: Buffer.from(f.data, "base64") })) });
      return { job: await d.examplesOf(o.id) };
    },
    "POST /api/lab/places": async (b) => {
      const info = await machineInfo();
      return (await import("./modellab.js")).trainPlaces(ctx, { id: await (await import("./unfilter.js")).labId(String(b.id ?? "")), chars: Math.max(0, Number(b.chars) || 0), epochs: Number(b.epochs) || 3, base: typeof b.base === "string" && b.base ? b.base : undefined }, { gpus: info.gpus, memoryMb: info.memoryMb, hasNvidia: info.gpus.some((g) => /nvidia|geforce|rtx|quadro|tesla/i.test(g.name)) });
    },
    "POST /api/lab/compare": async (b) => (await import("./traindata.js")).compareVersions({ ollamaUrl: ctx.config.ollamaUrl, id: String(b.id ?? ""), n: Number(b.n), question: z.string().min(1).max(4000).parse(b.question) }),
    "POST /api/lab/quote": async (b) => (await import("./modellab.js")).trainQuote(ctx, { id: await (await import("./unfilter.js")).labId(String(b.id ?? "")), base: typeof b.base === "string" && b.base ? b.base : undefined, place: (["mine", "group", "community", "rented", "kaggle"].includes(String(b.place)) ? String(b.place) : "mine") as never }),
    // "Without refusals" (unfilter.ts): where it can run, then one press.
    "POST /api/lab/unfilter/places": async (b) => (await import("./unfilter.js")).unfilterPlaces(ctx, String(b.id ?? ""), await labMachine()),
    "POST /api/lab/unfilter": async (b) => {
      const place = z.enum(["mine", "network", "kaggle", "rented"]).parse(b.place);
      return (await import("./unfilter.js")).startUnfilter(ctx, { id: String(b.id ?? ""), place, accept: b.accept === true }, await labMachine());
    },
    "POST /api/lab/stop": async (b) => (await import("./modellab.js")).stopLab(ctx, String(b.id ?? "")),
    "POST /api/lab/finish": async (b) => (await import("./modellab.js")).finishVersion({ ollamaUrl: ctx.config.ollamaUrl, id: String(b.id ?? ""), n: Number(b.n) }),
    "POST /api/lab/lend": async (b) => (await import("./modellab.js")).setLend(String(b.id ?? ""), b.on === true, b.accept === true),
    "POST /api/lab/token": async (b) => {
      await (await import("./modellab.js")).setHfToken(String(b.token ?? ""));
      return { ok: true };
    },
    "POST /api/lab/remove": async (b) => ({ model: await (await import("./modellab.js")).removeVersion({ ollamaUrl: ctx.config.ollamaUrl, id: String(b.id ?? ""), n: Number(b.n) }) }),
    // A 3D model from pictures (Rodin, paid, 2026-12-11): quote first, then the resource.
    "POST /api/video/model-from-pictures": async (b) => {
      const { modelFromPictures } = await import("./assets.js");
      if (b.quote === true) return { models: (await ctx.client.aiModels()).models.filter((m) => m.modality === "model3d").map((m) => ({ id: m.id, name: m.name, creditsPerModel: m.creditsPerModel })) };
      return modelFromPictures(ctx, { name: String(b.name ?? ""), title: typeof b.title === "string" ? b.title : undefined, images: Array.isArray(b.images) ? b.images.map(String) : [], prompt: typeof b.prompt === "string" ? b.prompt.slice(0, 1000) : undefined, model: typeof b.model === "string" ? b.model : undefined });
    },
    // Dubbing into another of the 12 languages (2026-12-11): a copy of the video with the voices translated.
    "POST /api/video/dub": async (b) => {
      const { dubFilm } = await import("./dubbing.js");
      return dubFilm(ctx, await filmFolder(ctx, String(b.folder ?? "")), { language: String(b.language ?? "") as never, voice: typeof b.voice === "string" ? b.voice : undefined, placement: b.placement === "mine" ? "mine" : "auto" });
    },
    // BitPull's AI mark in a picture or video (metadata and invisible watermark, 2026-12-12).
    "POST /api/video/check-ai-mark": async (b) => {
      const path = String(b.path ?? "");
      if (!isAbsolute(path) || !existsSync(path)) throw new ToolError("file_not_found");
      const { checkFile } = await import("./aimark.js");
      return checkFile(path);
    },
    // Basic timeline (2026-12-11): order, cuts and dissolves of the shots; the video is put together with them.
    "POST /api/video/timeline": async (b) => {
      const { setTimeline } = await import("./films.js");
      const items = b.timeline === null ? null : z.array(z.object({ shot: z.string().max(80), cutStart: z.number().min(0).max(3600).optional(), cutEnd: z.number().min(0).max(3600).optional(), fade: z.number().min(0).max(5).optional() }).strict()).max(200).parse(b.timeline);
      return { film: await setTimeline(await filmFolder(ctx, String(b.folder ?? "")), items) };
    },
    // The brand of the person's sites in a video (2026-12-11).
    "POST /api/video/brand": async (b) => {
      const { applyBrand } = await import("./brandvideo.js");
      return applyBrand(ctx, await filmFolder(ctx, String(b.folder ?? "")), typeof b.kit === "string" ? b.kit : undefined);
    },
    // Videos for websites (2026-12-11): scroll-driven frames or a transparent video, in output/web.
    "POST /api/video/web-export": async (b) => {
      const { webExport } = await import("./webexport.js");
      return webExport(await filmFolder(ctx, String(b.folder ?? "")), b.kind === "transparent" ? "transparent" : "scroll");
    },
    // Subtitles from the voices' own text (2026-12-11): an .srt, and with burn a copy of the video with them drawn in.
    "POST /api/video/subtitles": async (b) => {
      const { makeSubtitles } = await import("./subtitles.js");
      return makeSubtitles(await filmFolder(ctx, String(b.folder ?? "")), { burn: b.burn === true });
    },
    "POST /api/video/stop": async (b) => ({ stopped: await stopFilm(ctx, await filmFolder(ctx, String(b.folder ?? ""))) }),
    "POST /api/sites/new": async (b) => {
      const figma = b.from === "figma" ? figmaUrl(b.figma) : null;
      if (b.from === "figma" && !figma) throw new ToolError("figma_link_invalid");
      const from = b.from === "screenshot" ? ({ kind: "screenshot" } as const) : figma ? ({ kind: "figma", url: figma } as const) : undefined;
      const site = await createSite({ name: String(b.name ?? ""), description: String(b.description ?? ""), template: b.template === "react" || b.template === "app" || b.template === "mobile" || b.template === "fullstack" || b.template === "fullstack-python" || b.template === "php" ? b.template : "static", from, starter: typeof b.starter === "string" && b.starter ? b.starter : undefined });
      await addFolder(site.folder);
      return site;
    },
    "POST /api/sites/info": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return { folder, site: await siteInfo(folder), accounts: await accounts(), server: (await hasBackend(folder)) ? await backendLanguage(folder) : null, machine: await machineKind(folder) };
    },
    "POST /api/sites/publish": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      if (!isProvider(b.provider)) throw new ToolError("invalid_request");
      // "Publish anyway" after the security check: only the person, from the page.
      return startPublish(folder, b.provider, { force: b.force === true });
    },
    // ---- working together on a project (collab.ts): this computer shares a folder, or joins someone's ----
    "GET /api/collab": async () => {
      if (collab instanceof CollabHost) return { role: "host", folder: collab.folder, link: collab.link, people: collab.people() };
      if (collab instanceof CollabGuest) return { role: "guest", label: collab.label, state: collab.state };
      return { role: null };
    },
    "POST /api/collab/share": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      await stopCollab();
      const host = new CollabHost(folder, { baseUrl: ctx.client.baseUrl, token: ctx.client.sessionToken ?? null, collabCreate: (l) => ctx.client.collabCreate(l), collabEnd: (id) => ctx.client.collabEnd(id) });
      collab = host;
      return host.start();
    },
    "POST /api/collab/join": async (b) => {
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      await stopCollab();
      const me = await ctx.client.me().catch(() => null);
      const guest = new CollabGuest(String(b.link ?? ""), { baseUrl: ctx.client.baseUrl, token: ctx.client.sessionToken ?? null }, String(me?.email ?? "guest").split("@")[0]!.slice(0, 40));
      guest.join();
      collab = guest;
      return { role: "guest", label: guest.label };
    },
    "POST /api/collab/stop": async () => {
      await stopCollab();
      return { role: null };
    },
    "POST /api/collab/approve": async (b) => {
      if (!(collab instanceof CollabHost)) throw new ToolError("collab_off");
      return collab.approve(String(b.id ?? ""), b.allow === true);
    },
    "POST /api/collab/do": async (b) => {
      const req = { t: String(b.t ?? ""), path: b.path as string | undefined, base: b.base as number | undefined, op: b.op as never, pos: b.pos as number | undefined };
      if (!["files", "open", "op", "cursor", "create"].includes(req.t)) throw new ToolError("collab_bad_request");
      if (collab instanceof CollabHost) return collab.handle("host", "host", req);
      if (collab instanceof CollabGuest) return collab.handle(req);
      throw new ToolError("collab_off");
    },
    "POST /api/collab/events": async (b) => {
      if (!collab) return { events: [{ n: 0, t: "ended" }], last: 0 };
      return collab.events.after(Number(b.after) || 0, Math.min(25_000, Number(b.wait) || 25_000));
    },
    // ---- community templates: others' projects to copy, and publishing one's own ----
    "POST /api/templates/search": async (b) => ctx.client.templatesList(String(b.q ?? "").slice(0, 80)),
    "POST /api/web-projects": async (b) => {
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      // Personal projects, or a shared workspace's (2026-12-05); the workspaces to choose from come with them.
      const workspace = typeof b.workspace === "string" && /^[0-9a-f-]{36}$/.test(b.workspace) ? b.workspace : null;
      const [r, ws] = await Promise.all([ctx.client.webProjects(workspace), ctx.client.webWorkspaces().catch(() => ({ workspaces: [] }))]);
      // Chats of the web app are not projects to bring here.
      return { workspace, role: r.role ?? null, workspaces: ws.workspaces.map((w) => ({ id: w.id, name: w.name, role: w.role })), projects: r.projects.filter((p) => (p.kind as string) !== "chat") };
    },
    "POST /api/web-projects/open": async (b) => {
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      const r = await downloadWebProject(ctx.client, String(b.id ?? ""));
      await addFolder(r.folder);
      return r;
    },
    // Two-way sync of the folders opened from the browser (websync.ts, 2026-12-05).
    "POST /api/web-sync": async () => ({ folders: await webSync.status() }),
    "POST /api/web-sync/set": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return { folder: await webSync.setSync(folder, b.on !== false) };
    },
    "POST /api/web-sync/now": async (b) => {
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      if (b.folder === undefined) {
        await webSync.syncAll();
        return { folders: await webSync.status() };
      }
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return { result: await webSync.sync(folder), folders: await webSync.status() };
    },
    "POST /api/web-sync/conflict-ok": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return webSync.clearConflict(folder);
    },
    "POST /api/templates/copy": async (b) => {
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      const r = await copyTemplate(ctx.client, String(b.id ?? ""), String(b.name ?? ""));
      const { real } = await addFolder(r.folder);
      // Strangers' code: its first preview waits for the person's click (see setCodeGuard above).
      communityFolders()[real] = { id: r.id, title: r.title, author: r.author };
      await ctx.save();
      return r;
    },
    "POST /api/templates/publish": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      if (!ctx.client.loggedIn) throw new ToolError("not_logged_in");
      const liveUrl = typeof b.liveUrl === "string" && /^https:\/\//.test(b.liveUrl) ? b.liveUrl : (await siteInfo(folder)).hosting?.url;
      return publishTemplate(ctx.client, folder, { title: String(b.title ?? "").trim(), description: String(b.description ?? "").trim(), liveUrl });
    },
    "POST /api/sites/machine-quote": async () => machineQuote(),
    "POST /api/sites/machine-use": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return { machine: await chooseMachine(folder) };
    },
    "POST /api/sites/stats": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      if (typeof b.on === "boolean") return setStats(folder, b.on);
      return { ...((await statsReport(folder, Math.max(1, Math.min(365, Number(b.days) || 30)))) as object), on: (await siteInfo(folder)).stats?.on !== false };
    },
    "POST /api/sites/check": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      return securityCheck(folder, { audit: true });
    },
    "POST /api/sites/service": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      if (!isProvider(b.provider)) throw new ToolError("invalid_request");
      return startService(folder, b.provider, b.instant === true);
    },
    "POST /api/sites/job": async (b) => deployJob(String(b.id ?? "")),
    "POST /api/sites/claim": async (b) => {
      const folder = await authorisedFolder(ctx.config, String(b.folder ?? ""));
      if (!folder) throw new ToolError("folder_not_authorised");
      const r = await neonClaimLink(folder);
      openInBrowser(r.claimUrl);
      return r;
    },
    "GET /api/chats": async () => ({ chats: await listChats(), groups: await listGroups() }),
    "POST /api/chats/groups/save": async (b) => saveGroup(b),
    "POST /api/chats/groups/delete": async (b) => deleteGroup(String(b.id ?? "")),
    "POST /api/chats/move": async (b) => moveChat(b),
    "POST /api/chats/get": async (b) => getChat(String(b.id ?? "")),
    "POST /api/chats/save": async (b) => saveChat(b),
    "POST /api/chats/delete": async (b) => deleteChat(String(b.id ?? "")),
    "POST /api/groups": async (b) => startGroup(ctx, String(b.model ?? ""), b.custom ? { repo: String(b.custom.repo ?? ""), file: String(b.custom.file ?? "") } : undefined),
    "POST /api/hub/search": async (b) => ({ results: await searchHub(String(b.query ?? "")) }),
    "POST /api/hub/files": async (b) => ({ files: await hubFiles(String(b.repo ?? "")) }),
    "POST /api/groups/stop": async (b) => ctx.client.deleteGroup(String(b.id ?? "")),
    // Shared groups: joining people, offering computers and lending are always the person's own clicks.
    "GET /api/teams": async () => {
      const r = await ctx.client.teams();
      return { teams: r.teams.filter((t) => !t.company), ssoJoinable: r.ssoJoinable ?? [], seatsAvailable: !!r.seatsAvailable, thisComputer: ctx.config.nodeId };
    },
    "POST /api/teams/sso/required": async (b) => ctx.client.setTeamSsoRequired(String(b.team ?? ""), b.required === true),
    "POST /api/teams/sso/scim-token": async (b) => ctx.client.newScimToken(String(b.team ?? "")),
    "POST /api/teams/audit": async (b) => ctx.client.teamAudit(String(b.team ?? "")),
    "POST /api/teams/usage": async (b) => ctx.client.teamUsage(String(b.team ?? "")),
    "POST /api/teams/seats": async (b) => ctx.client.teamSeatsCheckout(String(b.team ?? ""), z.number().int().min(1).max(50).parse(b.seats), typeof b.lang === "string" ? b.lang : undefined),
    "POST /api/teams/join-sso": async (b) => ctx.client.joinTeamBySso(String(b.team ?? ""), ctx.config.nodeId),
    // Making or joining a group brings this computer into it: every member offers at least one.
    "POST /api/teams": async (b) => ctx.client.createTeam(String(b.name ?? "").slice(0, 60), ctx.config.nodeId),
    "POST /api/teams/join": async (b) => ctx.client.joinTeam(teamCode(String(b.code ?? "")), ctx.config.nodeId),
    "POST /api/teams/offer": async (b) => ctx.client.offerToTeam(String(b.team ?? ""), String(b.nodeId ?? ""), b.offered === true),
    "POST /api/teams/lending": async (b) => ctx.client.setTeamLending(String(b.team ?? ""), b.lends === true),
    "POST /api/teams/invite": async (b) => ctx.client.newTeamInvite(String(b.team ?? "")),
    "POST /api/teams/leave": async (b) => ctx.client.leaveTeam(String(b.team ?? ""), b.member ? String(b.member) : "me"),
    "POST /api/teams/start": async (b) => startTeamCopy(ctx, String(b.team ?? ""), String(b.model ?? "")),
    // The creator and administrators: shared rules, administrators, company login (SSO).
    "POST /api/teams/rules": async (b) => ctx.client.setTeamRules(String(b.team ?? ""), z.object({ instructions: z.string().max(8000).optional(), privacy: z.boolean().optional() }).parse({ instructions: b.instructions, privacy: b.privacy })),
    "POST /api/teams/role": async (b) => ctx.client.setTeamRole(String(b.team ?? ""), String(b.member ?? ""), b.admin === true),
    "POST /api/teams/sso": async (b) => ctx.client.teamSso(String(b.team ?? "")),
    "POST /api/teams/sso/save": async (b) => {
      const o = z.object({ domain: z.string().max(253), issuer: z.string().max(500), clientId: z.string().min(1).max(500), clientSecret: z.string().max(2000).optional() }).parse(b);
      return ctx.client.setTeamSso(String(b.team ?? ""), o);
    },
    // Team memory (2026-12-11): rules every member's AI agent follows; members propose, the creator or admins approve.
    "POST /api/teams/memory": async (b) => ctx.client.teamMemoryList(String(b.team ?? "")),
    "POST /api/teams/memory/add": async (b) => ctx.client.teamMemoryAdd(String(b.team ?? ""), String(b.text ?? "")),
    "POST /api/teams/memory/approve": async (b) => ctx.client.teamMemoryApprove(String(b.team ?? ""), String(b.id ?? "")),
    "POST /api/teams/memory/remove": async (b) => ctx.client.teamMemoryRemove(String(b.team ?? ""), String(b.id ?? "")),
    "POST /api/teams/egress": async (b) => ctx.client.groupEgress(String(b.team ?? ""), String(b.month ?? new Date().toISOString().slice(0, 7))),
    "POST /api/teams/sso/save-saml": async (b) => {
      const o = z.object({ domain: z.string().max(253), idpEntityId: z.string().max(500), entryPoint: z.string().max(1000), certificate: z.string().max(20_000) }).parse(b);
      return ctx.client.setTeamSsoSaml(String(b.team ?? ""), o);
    },
    "POST /api/teams/sso/verify": async (b) => ctx.client.verifyTeamSso(String(b.team ?? "")),
    "POST /api/teams/sso/remove": async (b) => ctx.client.removeTeamSso(String(b.team ?? "")),
    "GET /api/network": async () => ({ computers: await myNetwork(ctx) }),
    "POST /api/network": async (b) => ({ computers: await setInNetwork(ctx, String(b.id ?? ""), b.inNetwork === true) }),
  };

  const terminals = new Terminals();
  const terminal = terminalSocket({ config: () => ctx.config, port: () => boundPort, terminals });
  // When the person last used a page of BitPull (the desktop app installs an update only when they are away).
  let lastUse = Date.now();
  const lsp = lspSocket({ config: () => ctx.config, port: () => boundPort });
  // Webhook calls collected from bitpull.cloud: each one starts its agent file, in the background, on this computer.
  const hookTimer = setInterval(() => void collectHookCalls(), 30_000);
  hookTimer.unref?.();
  let collecting = false;
  async function collectHookCalls() {
    const mine = ctx.config.hooks ?? [];
    if (collecting || !mine.length || !ctx.config.token || !ctx.config.nodeId) return;
    collecting = true;
    try {
      const { events } = await ctx.client.takeHookEvents(ctx.config.nodeId);
      for (const e of events) {
        const h = mine.find((x) => x.id === e.hookId);
        if (!h) continue;
        try {
          const a = await readAgentFile(h.folder, h.agent);
          // The agent file is part of the project: a pull, a branch or a collaborator can change it. It runs
          // only as the person approved it; a changed file waits for a new yes in Projects › Agents.
          if (!h.agentHash || h.agentHash !== a.hash) {
            if (!h.stale) {
              h.stale = true;
              await ctx.save();
            }
            continue;
          }
          const ev = JSON.parse(e.payload) as { source?: string; body?: string };
          // A comment BitPull wrote itself does not start the agent again.
          if (isOwnReply(String(ev.source ?? ""), String(ev.body ?? ""))) continue;
          // Anyone can write the issue or the message that arrives: never more than edits, every command asks.
          const v = (await projects.open({ folder: h.folder, model: h.model, modelName: h.modelName, paid: h.paid, rented: h.rented, placement: h.placement, mode: webhookMode(a.mode), remoteConfirmed: true, background: true })) as { id: string };
          projects.setTitle(v.id, `${a.name} · ${h.name}`);
          await projects.send({ id: v.id, text: agentMessage(a, { event: { source: String(ev.source ?? "webhook"), body: String(ev.body ?? ""), at: e.at } }) });
          // Its answer goes back to the issue, the pull request or the Slack channel, when it ends.
          const target = h.reply === false ? null : replyTarget(String(ev.source ?? ""), String(ev.body ?? ""));
          if (target) void projects.whenDone(v.id).then((said) => (said ? sendReply(target, said) : false)).catch(() => false);
        } catch (err) {
          console.error("webhook agent", h.name, (err as Error).message);
        }
      }
    } catch {
      /* offline: next time */
    } finally {
      collecting = false;
    }
  }
  // The real VS Code in Projects (VSCodium), and BitPull's extension inside it.
  const bridge = new VscodeBridge();
  const vscodium = new VscodiumServer({
    env: () => ({ BITPULL_BRIDGE_URL: `http://127.0.0.1:${boundPort}`, BITPULL_BRIDGE_TOKEN: bridge.token }),
    bridge: async () => {
      const out: Record<string, Buffer> = {};
      for (const f of ["package.json", "extension.js"]) {
        const data = await uiAsset(`vscode-bridge/${f}`);
        if (data) out[f] = data;
      }
      return out;
    },
    port: () => ctx.config.vscode?.port,
    language: () => ctx.config.language,
    onPort: (port) => {
      ctx.config.vscode = { ...ctx.config.vscode, port };
      void ctx.save();
    },
  });
  /** VS Code's door keeps one port (its settings live in the window, per address); chosen the first time. */
  const vscodePort = async () => {
    if (!ctx.config.vscode?.port) {
      const port = await new Promise<number>((resolve, reject) => {
        const s = netServer();
        s.on("error", reject);
        s.listen(0, "127.0.0.1", () => {
          const p = (s.address() as { port: number }).port;
          s.close(() => resolve(p));
        });
      });
      ctx.config.vscode = { ...ctx.config.vscode, port };
      // Kept in memory even if it cannot be written now: it is saved with the next change.
      await Promise.resolve(ctx.save?.()).catch(() => undefined);
    }
    return ctx.config.vscode!.port!;
  };
  const vsState = { state: "idle" as "idle" | "installing" | "starting" | "ready" | "failed", progress: 0, error: null as string | null };
  const vscodeStatus = () => {
    const info = vscodium.info;
    return {
      supported: !!vscodiumTarget(),
      enabled: ctx.config.vscode?.enabled === true,
      installed: vscodiumInstalled(),
      state: info ? "ready" : vsState.state === "ready" ? "idle" : vsState.state,
      progress: vsState.progress,
      error: vsState.error,
      // On 127.0.0.1 (the dashboard's own site, so the browser keeps VS Code's access cookie inside the window);
      // the dashboard's cookie is HttpOnly, for /ui/ only, so VS Code never sees it.
      url: info ? `http://127.0.0.1:${info.port}/${info.secret}/?tkn=${info.token}` : null,
      port: info?.port ?? null,
    };
  };
  const startVscode = () => {
    if (vscodium.info || vsState.state === "installing" || vsState.state === "starting") return;
    vsState.error = null;
    void (async () => {
      try {
        if (!vscodiumInstalled()) {
          vsState.state = "installing";
          await installVscodium((p) => (vsState.progress = p));
        }
        vsState.state = "starting";
        bridge.reset();
        await vscodium.start();
        vsState.state = "ready";
      } catch (err) {
        vsState.state = "failed";
        vsState.error = (err as Error).message.slice(0, 300);
      }
    })();
  };
  const browser = new BrowserBridge({ config: () => ctx.config, save: () => ctx.save() });
  // The Projects agent may use the person's browser too, with the same rules as the chat.
  projects.useBrowser(browser as never);
  const remote = new RemoteControl({ config: () => ctx.config, save: ctx.save, port: () => boundPort, previewPort: () => preview.currentPort(), asked: (device) => void uiText(ctx, "remote.asked", { device }).then((title) => systemNotify(title, "BitPull")) });
  // Projects opened from the browser stay in step with it while this runs (websync.ts): every 30 s and after a change.
  const webSync = new WebSyncManager({ folders: () => ctx.config.folders, client: () => (ctx.client.loggedIn ? ctx.client : null) });
  if (!process.env.VITEST) webSync.start();
  // While this computer is online its cloud copies stay in step: now and then, and soon after it starts.
  const cloudTimer = setInterval(() => { if (ctx.client.loggedIn) void cloud.syncAll(); }, 120_000);
  cloudTimer.unref?.();
  setTimeout(() => { if (ctx.client.loggedIn) void cloud.syncAll(); }, 15_000).unref?.();
  // What the app's chat changes in the schedule is marked as the chat's.
  projects.appCall = async (route, body) => routes[route]!(body as never);
  const assistant = new Assistant(ctx, (route, body) => routes[route]!(route.startsWith("POST /api/schedule/save") ? { ...(body as object), by: "chat" } : (body ?? {})), hooks.assistant);

  const server = createServer(async (req, res) => {
    try {
      // Blocks DNS-rebinding: only requests addressed to localhost are served.
      if (!allowedHost(req.headers.host)) return send(res, 403, { error: "forbidden_host" });
      const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
      // Any page request counts as the person using BitPull, except the app's own question about updates.
      if (url.pathname !== "/api/update/safe") lastUse = Date.now();

      // The pages: each with its own nonce, under a policy that runs no script from elsewhere.
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/ide" || url.pathname === "/circle")) {
        const ide = url.pathname === "/ide" ? (await uiAsset("ide.html"))?.toString("utf8") : undefined;
        const html = url.pathname === "/" ? await dashboardHtml() : url.pathname === "/circle" ? (await uiAsset("circle.html"))?.toString("utf8") : ide && withBuild(ide, await uiBuild(APP_VERSION));
        if (!html) return send(res, 404, { error: "not_found" });
        const n = nonce();
        // VS Code's port is only allowed in the page's rules: without one (or if it cannot be saved), the classic editor stays.
        const vsPort = url.pathname === "/ide" && ctx.config.vscode?.enabled === true && vscodiumTarget() ? await vscodePort().catch(() => undefined) : undefined;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store", "content-security-policy": contentPolicy(n, { ide: url.pathname === "/ide", vscodePort: vsPort }), "referrer-policy": "no-referrer" });
        return res.end(withNonce(html, n));
      }
      // The editor's files: only for a page that showed the token (it got a cookie for this).
      if (req.method === "GET" && url.pathname.startsWith("/ui/")) {
        if (!uiSessions.valid(req.headers.cookie)) return send(res, 401, { error: "unauthorized" });
        // The person's own file icon themes (~/.bitpull/icon-themes): data and pictures only, never run.
        // The page may ask with its build's name in the address (/ui/~build/…): the same files.
        const plain = url.pathname.replace(/^\/ui\/~[^/]+\//, "/ui/");
        // Installed extensions' declarative files, and Open VSX icons kept on this computer.
        if (plain.startsWith("/ui/user-extensions/") || plain === "/ui/ext-icon") {
          const f = plain === "/ui/ext-icon" ? await cachedIcon(url.searchParams.get("u") ?? "") : await userFile(join(bitpullHome(), "extensions"), plain.slice("/ui/user-extensions/".length));
          if (!f) return send(res, 404, { error: "not_found" });
          res.writeHead(200, { "content-type": f.type, "x-content-type-options": "nosniff", "cache-control": "private, max-age=86400", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
          return res.end(f.data);
        }
        if (plain.startsWith("/ui/user-icon-themes/")) {
          const f = await userThemeFile(plain.slice("/ui/user-icon-themes/".length));
          if (!f) return send(res, 404, { error: "not_found" });
          res.writeHead(200, { "content-type": f.type, "x-content-type-options": "nosniff", "cache-control": "private, no-cache", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" });
          return res.end(f.data);
        }
        const { rel, versioned } = versionedPath(url.pathname.slice("/ui/".length));
        const file = await uiAssetTagged(rel);
        if (!file) return send(res, 404, { error: "not_found" });
        // With the build's name in the address the file never changes: kept for a year. Otherwise checked each time.
        const headers = { "content-type": assetType(rel)!, "x-content-type-options": "nosniff", "cache-control": versioned ? "private, max-age=31536000, immutable" : "private, no-cache", etag: file.etag };
        if (req.headers["if-none-match"] === file.etag) {
          res.writeHead(304, headers);
          return res.end();
        }
        res.writeHead(200, headers);
        return res.end(file.data);
      }
      const i18n = /^\/i18n\/([a-z]{2})\.json$/.exec(url.pathname);
      if (req.method === "GET" && i18n) {
        const body = await dashboardStrings(i18n[1]!);
        return body ? send(res, 200, body, "application/json; charset=utf-8") : send(res, 404, { error: "not_found" });
      }

      // OpenAI-compatible endpoint for any tool: base URL http://127.0.0.1:<port>/v1, API key = control token.
      if (url.pathname.startsWith("/v1/") || url.pathname.startsWith("/ollama/")) {
        // Claude clients send the key in x-api-key, the others as a bearer token.
        const key = String(req.headers["x-api-key"] ?? (req.headers.authorization ?? "").replace(/^Bearer /, ""));
        if (!safeEqual(key, ctx.config.controlToken) && !safeEqual(key, localApiKey(ctx.config))) return send(res, 401, { error: { message: "invalid api key" } });
        const local = await localApi(ctx, req.method ?? "", url.pathname, () => readJson(req));
        if (local) return "json" in local ? send(res, 200, local.json) : send(res, 200, local.text, local.type);
        if (req.method === "GET" && url.pathname === "/v1/models") {
          const { models } = await ctx.client.models();
          return send(res, 200, { object: "list", data: models.map((m) => ({ id: m.model, object: "model", owned_by: "bitpull-network" })) });
        }
        // The screen's own address: the model is BitPull's choice, never a computer of the community (computeruse.ts).
        // Its voice: BitPull's Whisper on this computer only (OpenAI's multipart form, as the brain sends it).
        if (req.method === "POST" && url.pathname === "/v1/computer/audio/transcriptions") {
          if (!ctx.config.computerUse?.enabled) return send(res, 403, { error: { message: "computer_use_off" } });
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const c of req) {
            size += (c as Buffer).length;
            if (size > 20_000_000) return send(res, 413, { error: { message: "too large" } });
            chunks.push(c as Buffer);
          }
          const form = await new Request("http://local/", { method: "POST", headers: { "content-type": String(req.headers["content-type"] ?? "") }, body: Buffer.concat(chunks) }).formData();
          const file = form.get("file");
          if (!(file instanceof Blob)) return send(res, 400, { error: { message: "file missing" } });
          const language = String(form.get("language") ?? "").slice(0, 2) || undefined;
          const r = await transcribe(ctx, { audio: Buffer.from(await file.arrayBuffer()).toString("base64"), network: false, ...(language && /^[a-z]{2}$/.test(language) ? { language } : {}) });
          return send(res, 200, { text: r.text });
        }
        // BitPull's own functions for Volo: the same rule as an AI connected through MCP. What costs, publishes or opens the
        // computer waits for the person's click in this app (appactions.ts).
        if (req.method === "POST" && url.pathname === "/v1/computer/app") {
          if (!ctx.config.computerUse?.enabled) return send(res, 403, { error: { message: "computer_use_off" } });
          const b = z.object({ find: z.string().max(200).optional(), name: z.string().max(60).optional(), arguments: z.record(z.string(), z.unknown()).optional(), asked: z.string().max(2000).optional(), said: z.array(z.string().max(4000)).max(10).optional() }).parse(await readJson(req));
          const { findActions, runAppAction } = await import("./appactions.js");
          if (!b.name) return send(res, 200, { result: findActions(b.find) });
          const place = await screenModel(ctx).then((m) => m.place, () => "paid");
          let waiting = false;
          const work = runAppAction({ name: b.name, arguments: b.arguments }, async (route, body) => routes[route]!((body ?? {}) as never), {
            source: place === "mine" ? "own" : "paid",
            auto: true,
            // `said` comes from Volo's own program (what it heard or was written), never from its model.
            asked: ({ action, args }) => voloAsAsked.allows(action.name, args, b.asked, b.said ?? [], true),
            ask: async ({ action, args, what }) => {
              waiting = true;
              const a = approvals.request({ kind: "mcp", action: action.name, args: `${what ? `${what}\n` : ""}${maskSecrets(JSON.stringify(args))}`, client: "BitPull Volo" }, 120_000);
              const answer = await approvals.wait(a.id, 120_000);
              waiting = false;
              return answer === "approve" ? true : answer === "deny" ? false : null;
            },
          });
          // Long work goes on by itself: Volo is told, and asks its status.
          const late = (async () => {
            for (let left = 100; left > 0; left--) {
              await new Promise((r) => setTimeout(r, 1000));
              if (waiting) left++;
            }
            return "Still working: it goes on by itself. Ask its status later, do not start it again.";
          })();
          return send(res, 200, { result: await Promise.race([work, late]) });
        }
        if (req.method === "POST" && url.pathname === "/v1/computer/chat/completions") {
          if (!ctx.config.computerUse?.enabled) return send(res, 403, { error: { message: "computer_use_off" } });
          const body = (await readJson(req, 40_000_000)) as { stream?: boolean };
          if (body?.stream) {
            // Freefall's brain reads the answer as it comes (server-sent events, OpenAI's chunks): the first step starts sooner.
            const stop = new AbortController();
            res.on("close", () => !res.writableEnded && stop.abort());
            const id = `chatcmpl-${Date.now()}`;
            const created = Math.floor(Date.now() / 1000);
            const chunk = (o: object) => res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: "auto", ...o })}\n\n`);
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
            try {
              const r = await screenChat(ctx, body, stop.signal, (text) => chunk({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }));
              chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: r.usage.promptTokens ?? 0, completion_tokens: r.usage.completionTokens ?? 0 }, bitpull: { place: r.model.place, cost: r.cost } });
            } catch (err) {
              res.write(`data: ${JSON.stringify({ error: { message: (err as Error).message } })}\n\n`);
            }
            return res.end("data: [DONE]\n\n");
          }
          const r = await screenChat(ctx, body);
          return send(res, 200, { id: `chatcmpl-${Date.now()}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: r.model.id, bitpull: { place: r.model.place, cost: r.cost }, choices: [{ index: 0, message: { role: "assistant", content: r.content }, finish_reason: "stop" }], usage: { prompt_tokens: r.usage.promptTokens ?? 0, completion_tokens: r.usage.completionTokens ?? 0, total_tokens: (r.usage.promptTokens ?? 0) + (r.usage.completionTokens ?? 0) } });
        }
        if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
          const body = ChatBody.parse(await readJson(req));
          const model = body.model && body.model !== "auto" ? body.model : undefined;
          const tools = body.tools?.map((t) => ({ name: t.function.name, description: t.function.description ?? "", parameters: t.function.parameters ?? { type: "object", properties: {} } }));
          const r = await askOpenModel(ctx, { messages: body.messages, model, maxTokens: body.max_tokens ?? body.max_completion_tokens, temperature: body.temperature, ...(tools?.length ? { tools } : {}) });
          const usage = { prompt_tokens: r.usage?.promptTokens ?? 0, completion_tokens: r.usage?.completionTokens ?? 0, total_tokens: (r.usage?.promptTokens ?? 0) + (r.usage?.completionTokens ?? 0) };
          const calls = (r.toolCalls ?? []).map((c, i) => ({ id: `call_${r.jobId.slice(0, 8)}_${i}`, type: "function" as const, function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } }));
          if (body.stream) {
            const id = `chatcmpl-${r.jobId}`;
            const created = Math.floor(Date.now() / 1000);
            const chunk = (delta: object, finish: string | null, extra: object = {}) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: r.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
            res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
            res.write(chunk({ role: "assistant", content: r.content || (calls.length ? null : ""), ...(calls.length ? { tool_calls: calls.map((c, index) => ({ index, ...c })) } : {}) }, null));
            res.write(chunk({}, calls.length ? "tool_calls" : "stop", { usage }));
            return res.end("data: [DONE]\n\n");
          }
          return send(res, 200, {
            id: `chatcmpl-${r.jobId}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: r.model,
            choices: [{ index: 0, message: { role: "assistant", content: calls.length && !r.content ? null : r.content, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: calls.length ? "tool_calls" : "stop" }],
            usage: { prompt_tokens: r.usage?.promptTokens ?? 0, completion_tokens: r.usage?.completionTokens ?? 0, total_tokens: (r.usage?.promptTokens ?? 0) + (r.usage?.completionTokens ?? 0) },
          });
        }
        return send(res, 404, { error: { message: "not found" } });
      }

      // The browser coming back from a connector's login page: a one-time state chosen here, then the page closes.
      if (req.method === "GET" && url.pathname === "/oauth/mcp/callback") {
        let title = "";
        let ok = false;
        try {
          title = await finishLogin(url.searchParams.get("state") ?? "", url.searchParams.get("code") ?? "");
          ok = true;
        } catch {}
        const raw = await dashboardStrings(/^[a-z]{2}$/.test(ctx.config.language ?? "") ? ctx.config.language! : "en").catch(() => null);
        const words = raw ? (JSON.parse(raw) as Record<string, string>) : undefined;
        const say = (k: string, fallback: string) => String(words?.[k] ?? fallback).replace("{name}", title);
        const text = ok ? say("conn.done", "{name} is connected. You can close this page and go back to BitPull.") : say("conn.failed", "The login did not finish. Go back to BitPull and try again.");
        const esc = text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
        res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "cache-control": "no-store", "referrer-policy": "no-referrer" });
        return res.end(`<!doctype html><meta charset="utf-8"><title>BitPull</title><body style="font:16px system-ui;background:#0b1220;color:#e6edf7;display:grid;place-items:center;height:100vh;margin:0"><p>${esc}</p></body>`);
      }
      // The browser extension asking to be joined: a code that the person confirms in the app (no token yet).
      // Only JSON and never from a web page: a site cannot send JSON here without the browser asking first (a
      // preflight this server never allows), and a page's own requests carry its web origin.
      if (req.method === "POST" && (url.pathname === "/api/browser/pair" || url.pathname === "/api/browser/pair/status")) {
        const origin = String(req.headers.origin ?? "");
        if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? "")) || /^https?:/i.test(origin)) return send(res, 403, { error: "browser_pair_refused" });
        const body = (await readJson(req, 10_000)) as never;
        return send(res, 200, url.pathname.endsWith("/status") ? browser.pairStatus(body) : browser.pairRequest(body));
      }
      // BitPull's extension inside VSCodium: its own token, only these addresses, only from this computer.
      if (url.pathname.startsWith("/bridge/")) {
        const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "");
        if (!local || !safeEqual(String(req.headers["x-bitpull-bridge"] ?? ""), bridge.token)) return send(res, 401, { error: "unauthorized" });
        const body = req.method === "POST" ? ((await readJson(req)) as Record<string, unknown>) : {};
        if (req.method === "GET" && url.pathname === "/bridge/poll") return send(res, 200, { cmd: await bridge.poll(undefined, url.searchParams.get("folder")) });
        if (req.method === "POST" && url.pathname === "/bridge/event") {
          const type = body.type === "ask" || body.type === "ready" ? body.type : "active";
          return send(res, 200, bridge.event({ type, path: body.path as string, line: body.line as number, selection: body.selection as string, folder: body.folder as string }));
        }
        if (req.method === "POST" && url.pathname === "/bridge/complete") {
          const r = z.object({ prefix: z.string().max(200_000), suffix: z.string().max(200_000).default(""), path: z.string().max(1000).optional(), language: z.string().max(60).optional() }).parse(body);
          return send(res, 200, await inlineComplete(ctx.config.ollamaUrl, completionSettings(ctx.config.completion), r));
        }
        // VS Code's AI buttons, with the model chosen in BitPull's panel.
        if (req.method === "POST" && (url.pathname === "/bridge/commit-message" || url.pathname === "/bridge/resolve-conflict" || url.pathname === "/bridge/inline-edit")) {
          if (!bridge.model) return send(res, 400, { error: "project_needs_model" });
          const folder = String(body.folder ?? "");
          const one = { ...bridge.model, folder, remoteConfirmed: body.remoteConfirmed === true };
          try {
            const r =
              url.pathname === "/bridge/commit-message"
                ? await projects.commitMessage(one as never)
                : url.pathname === "/bridge/inline-edit"
                  ? await projects.inlineEdit({ ...one, path: body.path, selection: body.selection, instruction: body.instruction, context: body.context })
                  : await projects.resolveConflict({ ...one, path: String(body.path ?? "") } as never);
            return send(res, 200, r);
          } catch (err) {
            return send(res, 400, { error: (err as Error).message.slice(0, 300) });
          }
        }
        if (req.method === "GET" && url.pathname === "/bridge/strings") {
          // The words the extension shows, in the person's language (its own and BitPull's error messages).
          const read = async (lang: string) => JSON.parse(((await uiAsset(`i18n/${lang}.json`)) ?? Buffer.from("{}")).toString()) as Record<string, string>;
          const en = await read("en");
          const mine = { ...en, ...(await read(/^[a-z]{2}$/.test(ctx.config.language ?? "") ? ctx.config.language! : "en").catch(() => ({}))) };
          const strings = Object.fromEntries(Object.entries(mine).filter(([k]) => k.startsWith("vsx.") || k.startsWith("pj.err.")));
          return send(res, 200, { strings, theme: bridge.theme, model: bridge.model ? { label: bridge.model.label, leaves: !!bridge.model.paid || !!bridge.model.rented || bridge.model.placement !== "mine" } : null });
        }
        if (req.method === "POST" && url.pathname === "/bridge/next-edit") return send(res, 200, await nextEdit(ctx.config.ollamaUrl, completionSettings(ctx.config.completion), NextEditBody.parse(body)));
        if (req.method === "GET" && url.pathname === "/bridge/before") {
          const o = await projects.original({ id: url.searchParams.get("id") ?? "", path: url.searchParams.get("path") ?? "" });
          return send(res, 200, { before: o.before ?? "" });
        }
        if (req.method === "GET" && url.pathname === "/bridge/setup") {
          const cmd = bridge.pendingSetup;
          bridge.pendingSetup = null;
          return send(res, 200, { cmd });
        }
        if (req.method === "POST" && url.pathname === "/bridge/applied") {
          const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(10_000, Math.floor(v))) : 0);
          bridge.event({ type: "applied", done: { settings: n(body.settings), extensions: n(body.extensions), of: n(body.of), keybindings: n(body.keybindings) } });
          return send(res, 200, { ok: true });
        }
        return send(res, 404, { error: "not_found" });
      }
      if (!safeEqual(String(req.headers["x-bitpull-token"] ?? ""), ctx.config.controlToken)) return send(res, 401, { error: "unauthorized" });
      // A file dropped on the window, for the chat: only one that was dropped, for a few minutes.
      // A picture, sound or video of the media library or of a video, for the Video page (2026-12-08).
      if (req.method === "GET" && url.pathname === "/api/video/file") {
        const f = await viewableFile(url.searchParams.get("path") ?? "");
        if (!f) return send(res, 404, { error: "not_found" });
        res.writeHead(200, { "content-type": f.type, "x-content-type-options": "nosniff", "cache-control": "no-store" });
        return void createReadStream(f.path).on("error", () => res.destroy()).pipe(res);
      }
      // A picture, sound or video picked in the page goes into the library as it is, whatever its size (2026-12-16:
      // as text in a request, only small ones passed).
      if (req.method === "POST" && url.pathname === "/api/video/media/file") {
        const { pipeline } = await import("node:stream/promises");
        const { createWriteStream } = await import("node:fs");
        const { mkdtemp, rm } = await import("node:fs/promises");
        const { tmpdir } = await import("node:os");
        const { basename } = await import("node:path");
        const dir = await mkdtemp(join(tmpdir(), "bitpull-media-"));
        try {
          const name = basename(String(url.searchParams.get("name") ?? "")).replace(/[\0/\\]/g, "") || "file";
          if (Number(req.headers["content-length"] ?? 0) > 500 * 1024 * 1024) return send(res, 413, { error: "media_too_large" });
          await pipeline(req, createWriteStream(join(dir, name)));
          const item = await addMedia(ctx, { path: join(dir, name) }, { chosenByPerson: true });
          await ensureVideoFolders();
          return send(res, 200, item);
        } catch (err) {
          return send(res, 400, { error: (err as Error).message });
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      }
      if (req.method === "GET" && url.pathname === "/api/drop/file") {
        const item = drops.get(url.searchParams.get("id") ?? "", Number(url.searchParams.get("i") ?? -1));
        if (!item || item.kind !== "file") return send(res, 404, { error: "drop_not_found" });
        if (item.size > MAX_DROP_FILE_BYTES) return send(res, 413, { error: "too_large" });
        res.writeHead(200, { "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": "no-store", "x-file-name": encodeURIComponent(item.name) });
        return void createReadStream(item.path).on("error", () => res.destroy()).pipe(res);
      }
      if (req.method === "POST" && url.pathname === "/api/ui/session") {
        res.writeHead(200, { "content-type": "application/json", "set-cookie": `bp_ui=${uiSessions.create()}; Path=/ui/; HttpOnly; SameSite=Strict`, "cache-control": "no-store" });
        return res.end(JSON.stringify({ ok: true }));
      }
      if (req.method === "POST" && url.pathname === "/api/chat/stream") {
        const body = (await readJson(req, 40_000_000)) as { model?: string };
        if (!isCompanyModel(body.model) && !ctx.groups?.canStream(String(body.model ?? "")) && !ctx.stretch?.canStream(String(body.model ?? ""))) return send(res, 409, { error: "not_streaming_here" });
        const stop = new AbortController();
        const keep = keepTurn(body);
        if (keep?.turn) chatTurns.set(keep.turn, stop);
        const since = Date.now();
        if (keep) answering.set(keep.chat, { since, ...(keep.turn ? { turn: keep.turn } : {}) });
        // A page that went away (Projects opened) does not stop the answer: the computer keeps it in the chat.
        // "Stop" goes through /api/chat/cancel with the turn.
        res.on("close", () => !res.writableEnded && !keep && stop.abort());
        res.writeHead(200, { "content-type": "application/x-ndjson", "x-content-type-options": "nosniff", "cache-control": "no-store" });
        const started = Date.now();
        let text = "";
        let finished: { tokensPerSecond?: unknown; cost?: number } | null = null;
        try {
          await streamChat(ctx, body, stop.signal, (line) => {
            const l = line as { text?: string; done?: boolean; tokensPerSecond?: unknown; cost?: number };
            if (l.text) text += l.text;
            if (l.done) return void (finished = l);
            res.write(`${JSON.stringify(line)}\n`);
          });
        } catch (err) {
          if (!stop.signal.aborted) res.write(`${JSON.stringify({ error: (err as Error).message })}\n`);
        } finally {
          if (keep?.turn) chatTurns.delete(keep.turn);
          if (keep && answering.get(keep.chat)?.since === since) answering.delete(keep.chat);
        }
        // From a phone: the answer is saved here before the page hears it is complete.
        const last = finished as { tokensPerSecond?: unknown; cost?: number } | null;
        if (last && !stop.signal.aborted) await keepReply(body, { content: text, free: !last.cost, ...(last.cost ? { cost: last.cost } : {}), seconds: Math.round((Date.now() - started) / 1000), ...(last.tokensPerSecond ? { tokensPerSecond: last.tokensPerSecond } : {}) }).catch(() => false);
        if (last) res.write(`${JSON.stringify(last)}\n`);
        return res.end();
      }
      const handler = routes[`${req.method} ${url.pathname}`];
      if (!handler) return send(res, 404, { error: "not_found" });
      // Only the name of the action, and only if the person turned the statistics on.
      if (req.method === "POST") countUse(ctx, `app:${url.pathname}`);
      const input = req.method === "POST" ? await readJson(req, url.pathname.startsWith("/api/chat") || url.pathname === "/api/voice/transcribe" || url.pathname === "/api/projects/send" ? 40_000_000 : url.pathname === "/api/video/media/upload" || url.pathname === "/api/lab/train" || url.pathname === "/api/lab/examples" || url.pathname === "/api/kaggle/run" ? 150_000_000 : undefined) : {};
      if (req.headers["x-bitpull-keepalive"] !== "1") return send(res, 200, await handler(input));
      // The desktop window gives up on a request silent for 60 seconds ("BitPull does not answer" while a rented
      // GPU was starting, ~4 minutes: owner's report, 2026-11-29). For pages that ask: after 15 seconds the
      // answer starts, with spaces (JSON allows them) every 15 seconds; a failure then comes as { failed }.
      let early = false;
      let beat: NodeJS.Timeout | null = null;
      const every = Number(process.env.BITPULL_KEEPALIVE_MS) || 15_000;
      const wait = setTimeout(() => {
        early = true;
        res.writeHead(200, { "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": "no-store" });
        res.write(" ");
        beat = setInterval(() => res.write(" "), every);
      }, every);
      try {
        const out = await handler(input);
        clearTimeout(wait);
        if (!early) return send(res, 200, out);
        return void res.end(JSON.stringify(out));
      } catch (err) {
        clearTimeout(wait);
        if (!early) throw err;
        const [status, body] = failure(err);
        return void res.end(JSON.stringify({ ...body, failed: status }));
      } finally {
        if (beat) clearInterval(beat);
      }
    } catch (err) {
      const [status, body] = failure(err);
      return send(res, status, body);
    }
  });
  server.on("upgrade", (req, socket, head) => {
    if (!liveBridge.handleUpgrade(req, socket, head) && !computer.voice?.handleUpgrade(req, socket, head, boundPort) && !browser.handleUpgrade(req, socket, head) && !terminal.handleUpgrade(req, socket, head) && !lsp.handleUpgrade(req, socket, head)) socket.destroy();
  });
  const stopUsage = startUsageReports(ctx);
  // What was changed in Studio in the browser comes back; with "also in Studio" on, what is new here goes there.
  const studioTimer = setInterval(() => void import("./studiosync.js").then((m) => m.studioSyncTick(ctx)).catch(() => undefined), 5 * 60_000);
  studioTimer.unref();
  server.on("close", () => clearInterval(studioTimer));
  // Work left at the person's Kaggle when BitPull was closed: followed again, its results come home.
  void (async () => {
    const { resumeKaggle } = await import("./kaggle.js");
    await resumeKaggle();
    await (await import("./modellab.js")).resumeLab(ctx);
    await (await import("./films.js")).resumeFilms(ctx);
    await (await import("./realistic.js")).resumeRealistic(ctx, await labMachine());
  })().catch(() => undefined);
  server.on("close", () => {
    computer.stop();
    stopUsage();
    scheduler.stop();
    terminal.close();
    lsp.close();
    clearInterval(hookTimer);
    vscodium.stop();
    browser.close();
    preview.close();
    remote.stop();
    remote.stopWatching();
    clearInterval(cloudTimer);
    webSync.stop();
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => {
      boundPort = (server.address() as { port: number }).port;
      setLoginReturn(`http://127.0.0.1:${boundPort}`);
      setGoogleSite(ctx.config.coordinatorUrl);
      remote.start();
      if (!process.env.VITEST) void computer.sync().catch(() => undefined);
      // Tests start many dashboards with made-up accounts: they do not wait on a real server.
      if (!process.env.VITEST) remote.watchRequests();
      resolve(server);
    }),
  );
}
