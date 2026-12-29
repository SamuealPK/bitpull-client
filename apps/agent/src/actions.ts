import { STUDIO_TOOLS, studioSpends, TAKE_AS } from "./filmstudio.js";
import { REFERENCE_ROLES, SOUND_ROLES } from "./films.js";
import { RENDER_PLACES } from "./farrender.js";
import { ToolError } from "./tools.js";
import { KaggleAsk } from "./kagglerun.js";
import { GPU_CLASSES, maskSecrets } from "@bitpull/core";
import { appActionNames, isSecretPath } from "./projects.js";
import { z } from "zod";
import { TaskInput } from "./schedule.js";
import { connectorsForAi } from "./accountconnectors.js";

/**
 * Everything the app can do, once. The panel's routes do the work; this list says what an AI may ask for,
 * with what parameters and at what level. The MCP tools and the chat assistant both come from it.
 */

export type ActionLevel = "read" | "change" | "sensitive";
/** Calls one of the app's routes, for example "POST /api/pause". */
export type RouteCall = (route: string, body?: unknown) => Promise<any>;

export interface AppAction {
  name: string;
  description: string;
  level: ActionLevel;
  input: z.ZodObject<z.ZodRawShape>;
  /** The routes it uses: they count as covered. */
  routes: string[];
  /** What the step will really touch, shown to the person on the proposal (the browser's element, by its text). */
  describe?: (args: any, call: RouteCall) => Promise<string | null>;
  /** `how` says whether the person clicked this very step ("click"), or it ran by Auto or a grant. */
  run: (args: any, call: RouteCall, how?: "click" | "auto" | "grant") => Promise<unknown>;
  /** MCP tool name; false when a tool of its own already does this, even with the app closed. */
  mcp?: string | false;
  /** Opens this computer or its files to other people: never automatic. */
  exposes?: (args: any) => boolean;
  /** The values it would change, from the app's status. */
  current?: (args: any, status: any) => Record<string, unknown>;
  /** What puts things back, given the values before. */
  undo?: (args: any, before: Record<string, unknown>) => { action: string; args: unknown } | null;
  /** Its result goes back to the model once the person confirmed, so it can go on (a command's output). */
  feedback?: boolean;
  /** Most characters of its result the model reads (a file is longer than a status). */
  resultChars?: number;
}

const Limit = z.object({ requests: z.number().int().min(0).nullable(), tokens: z.number().int().min(0).nullable() }).strict();
const None = z.object({}).strict();
const path = z.string().min(1).max(1000).describe("Absolute path of the folder");

const LendingRules = z
  .object({
    enabled: z.boolean().optional().describe("Master switch for lending"),
    maxCpus: z.number().min(0.25).max(256).optional(),
    maxMemoryMb: z.number().int().min(256).max(4_194_304).optional(),
    gpu: z.enum(GPU_CLASSES).optional().describe("GPU class lent: consumer (8–12 GB), high (16–24 GB: RTX A5000, 4080), power (RTX 3090), ultra (RTX 4090/5090), datacenter (40–48 GB: A40, L40, A6000), a100 (A100, 80 GB), h100, h200, b200"),
    containers: z.boolean().optional().describe("Run container jobs (needs Docker or Apple Container)"),
    sandbox: z.enum(["auto", "apple", "kata", "gvisor", "docker"]).optional(),
    serveModels: z.boolean().optional().describe("Serve the open AI models installed on this computer"),
    idleMinutes: z.number().int().min(0).max(1440).optional().describe("Lend only after this many minutes without keyboard/mouse; 0 = always"),
    onlyOnAc: z.boolean().optional().describe("Lend only when plugged in"),
    hours: z.tuple([z.number().int().min(0).max(23), z.number().int().min(0).max(24)]).nullable().optional().describe("Lend only between these hours, e.g. [22, 8]; null = any time"),
    keepAwake: z.boolean().optional().describe("Keep the computer from sleeping while it runs a job for someone; default on"),
    cacheCopies: z.number().int().min(0).max(1000).optional().describe("How many public repos of others to keep a copy of"),
    answerWaitMinutes: z.number().int().min(1).max(120).optional().describe("How long to wait for answers from the network's AI models (default 10 minutes)"),
  })
  .strict();

const pick = (from: Record<string, unknown> | undefined, keys: string[]) => Object.fromEntries(keys.map((k) => [k, from?.[k] ?? null]));
const firstGroup = async (call: RouteCall, id?: string) => {
  if (id) return id;
  // The person's own group: a shared group's copies are started and lent from its own section.
  const g = (await call("GET /api/groups")).groups.find((x: { teamId?: string | null }) => !x.teamId);
  if (!g) throw new Error("no_group");
  return g.id as string;
};
/** The most a step can cost, shown with it before the person's yes. */
const credits = (n: unknown) => (typeof n === "number" ? `✦ ${n}` : null);
const read = (name: string, description: string, route: string, mcp: string | false = `bitpull_${name}`): AppAction => ({ name, description, level: "read", input: None, routes: [route], mcp, run: (_a, call) => call(route) });

/** A refusal about Kaggle, with what it means and what to do next to its code. */
async function kaggleCall(answer: Promise<unknown>): Promise<unknown> {
  try {
    return await answer;
  } catch (err) {
    const help = await (await import("./kaggle.js")).kaggleHelp((err as Error).message);
    throw help ? new ToolError(`${(err as Error).message} — ${help}`) : err;
  }
}

const VideoRefs = z.array(z.object({ mediaId: z.string().max(40), role: z.enum(REFERENCE_ROLES), note: z.string().max(500).optional(), shot: z.string().max(40).optional() })).max(40);
const VideoSounds = z.array(z.object({ mediaId: z.string().max(40), role: z.enum(SOUND_ROLES), startSec: z.number().min(0).max(3600).optional(), volume: z.number().min(0).max(2).optional(), note: z.string().max(500).optional() })).max(40);
export const APP_ACTIONS: AppAction[] = [
  // ---- reading -----------------------------------------------------------------------------------
  read("app_status", "State of this computer: account, credits, lending rules, what it offers, folders, computers.", "GET /api/status", false),
  read("node_score", "Reliability score (0-100) of this computer as a lender: jobs finished for others, failed, reputation. Above 70 it takes important jobs first.", "GET /api/node-score", false),
  read("lending_goal", "Hours lent by all the person's computers and the next lending goal (every 1,000 hours give 320 credits, usable on paid models too, never paid in money). From 25 January 2027 (workFrom) a goal also needs 1,000 credits of work done for others and paid with bought credits: work is done so far, goalWork what the next goal asks.", "GET /api/lending-goal", false),
  read("model_of_the_week", "The most used and the most wanted open model of the network in the last 7 days: downloading the most wanted one brings more jobs.", "GET /api/model-of-the-week", false),
  {
    name: "group_ready",
    description: "Morning warm-up of a group's model (only the person who made the group): ready by a time (HH:MM, this computer's time zone) on some weekdays (0 = Sunday … 6 = Saturday); 30 minutes before, the group's computers wake the others of the same network and load the model. ready: null turns it off.",
    level: "change",
    input: z.object({ ready: z.object({ at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), days: z.array(z.number().int().min(0).max(6)).min(1).max(7) }).nullable(), id: z.string().min(1).max(60).optional() }).strict(),
    routes: ["POST /api/groups/ready", "GET /api/groups"],
    run: async (a, call) => call("POST /api/groups/ready", { id: await firstGroup(call, a.id), ready: a.ready }),
  },
  {
    name: "group_reserve",
    description: "A shared group's reserve copy (its creator or an administrator): on: true keeps a second copy of each of the group's models on other computers of the group, so a broken or switched-off computer never leaves the group without its model (needs enough free computers and memory for two copies).",
    level: "change",
    input: z.object({ team: z.string().min(1).max(60), on: z.boolean() }).strict(),
    routes: ["POST /api/teams/reserve"],
    run: (a, call) => call("POST /api/teams/reserve", a),
  },
  {
    name: "group_egress_report",
    description: "A shared group's signed report of a month (for its creator or administrators): AI requests answered by the group's computers, by the community, and what went to outside model providers. Counts only.",
    level: "read",
    input: z.object({ team: z.string().min(1).max(60), month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).optional() }).strict(),
    routes: ["POST /api/teams/egress"],
    mcp: false,
    run: async (a, call) => call("POST /api/teams/egress", { team: a.team, ...(a.month ? { month: a.month } : {}) }),
  },
  read("groups", "Groups of the person's computers and the models a group can run.", "GET /api/groups"),
  read("network", "The person's computers, and which are in their network.", "GET /api/network", false),
  read("chat_models", "Models that can really be used now, and why others cannot.", "GET /api/chat/models"),
  {
    name: "rented_quote",
    description: "Price, GPU and start time of an open model on a GPU BitPull rents (any Ollama or hf.co/… GGUF model).",
    level: "read",
    input: z.object({ model: z.string().min(1).max(100) }).strict(),
    routes: ["POST /api/rented/quote"],
    // The MCP server has rented_gpu_quote, which works with the app closed too.
    mcp: false,
    run: (a, call) => call("POST /api/rented/quote", { model: a.model }),
  },
  read("setup", "What lending needs on this computer, and what is installed.", "GET /api/setup", false),
  read("doctor", "Full check of this computer, with problems in plain words.", "GET /api/doctor", false),
  read("updates", "Installed and latest version of the app.", "GET /api/update"),
  read("integrations", "AI tools on this computer, and whether they use BitPull.", "GET /api/integrations"),
  read("language", "Language of the app.", "GET /api/language"),
  // ---- skills (2026-11-30): the AI manages them for the person, who confirms changes ----
  read("skills_installed", "The person's skills: where each came from (BitPull, the catalog, their own, other tools), changed by hand, update waiting.", "GET /api/skills", false),
  {
    name: "skills_search",
    description: "Search BitPull's skill catalog (Anthropic, OpenAI, Google, Vercel and other big collections, and skills published by BitPull's users): name, what it does, who made it, installs, rating (stars and votes), whether it runs commands.",
    level: "read",
    input: z.object({ query: z.string().max(100), kind: z.enum(["official", "author", "community"]).optional() }).strict(),
    routes: ["POST /api/skills/catalog"],
    mcp: false,
    run: (a, call) => call("POST /api/skills/catalog", { q: a.query, kind: a.kind }),
  },
  {
    name: "use_skill",
    description: "Load one of the person's skills (listed under Skills) and follow its instructions; \"file\" reads another file of that skill.",
    level: "read",
    input: z.object({ name: z.string().min(1).max(80), arguments: z.string().max(4000).optional(), file: z.string().max(300).optional() }).strict(),
    routes: ["POST /api/skills/use"],
    mcp: false,
    run: (a, call) => call("POST /api/skills/use", a),
  },
  {
    name: "skill_install",
    description: "Install a skill of the catalog by its id (from skills_search). Say first what it does and who made it, and if it runs commands.",
    level: "change",
    input: z.object({ id: z.string().min(3).max(300) }).strict(),
    routes: ["POST /api/skills/install"],
    mcp: false,
    run: (a, call) => call("POST /api/skills/install", { id: a.id }),
  },
  {
    name: "skill_update",
    description: "Update an installed skill to the catalog's latest version (it replaces changes the person made by hand: say so). The person approves it; in Skills they can read the differences first.",
    level: "sensitive",
    input: z.object({ name: z.string().min(1).max(64) }).strict(),
    routes: ["POST /api/skills/update"],
    mcp: false,
    run: (a, call) => call("POST /api/skills/update", { name: a.name }),
  },
  {
    name: "skill_uninstall",
    description: "Remove one of the person's skills.",
    level: "sensitive",
    input: z.object({ name: z.string().min(1).max(64) }).strict(),
    routes: ["POST /api/skills/uninstall"],
    mcp: false,
    run: (a, call) => call("POST /api/skills/uninstall", { name: a.name }),
  },
  {
    name: "skill_save",
    description: "Create or change one of the person's skills: files by name, SKILL.md required (header with name and a description of what it does and when to use it). See the skill-creator skill.",
    level: "change",
    input: z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), files: z.record(z.string().max(200), z.string().max(200_000)) }).strict(),
    routes: ["POST /api/skills/save"],
    mcp: false,
    run: (a, call) => call("POST /api/skills/save", { name: a.name, files: a.files }),
  },
  {
    name: "skill_publish",
    description: "Publish one of the person's skills in BitPull's catalog, for everyone. Never with keys, personal data or someone else's work in it.",
    level: "sensitive",
    input: z.object({ name: z.string().min(1).max(64), author: z.string().max(40).optional() }).strict(),
    routes: ["POST /api/skills/publish"],
    mcp: false,
    run: (a, call) => call("POST /api/skills/publish", { name: a.name, author: a.author }),
  },
  read("plans", "Plans and prices.", "GET /api/plans"),
  // ---- cloud agents (2026-12-01): an agent of Projects on a machine BitPull rents, paid with bought credits ----
  read("cloud_quote", "Cloud agents: whether they are available, their price in credits per hour, the person's bought credits, GitHub connected, saved environments (snapshots).", "POST /api/cloud/quote"),
  read("cloud_agents", "The person's cloud agents: status, repository, branch, pull request, credits used.", "POST /api/cloud/list"),
  {
    name: "cloud_agent_status",
    description: "One cloud agent: its status, result (branch, pull request) and what it did (events after `after`).",
    level: "read",
    input: z.object({ id: z.string().uuid(), after: z.number().int().min(0).optional() }).strict(),
    routes: ["POST /api/cloud/state"],
    mcp: "bitpull_cloud_agent_status",
    run: (a, call) => call("POST /api/cloud/state", { id: a.id, after: a.after ?? 0 }),
  },
  {
    name: "cloud_agent_start",
    description:
      "Start a cloud agent: the agent of Projects on a machine BitPull rents, so it works with this computer off. from=github: the project's GitHub branch as pushed (needs BitPull's GitHub App connected on bitpull.cloud/account); it pushes branch bitpull/cloud-<id> and with createPr opens a pull request, with autopilot it then follows the pull request until merged. from=copy: what is on this computer, changes not committed included; the result comes back with cloud_bring_back. session: an agent of Projects to move to the cloud with its conversation (handoff). Paid with bought credits per hour (see cloud_quote), plus the model's own price. The person confirms.",
    level: "sensitive",
    input: z.object({
      folder: path, prompt: z.string().min(1).max(40_000), from: z.enum(["github", "copy"]), model: z.string().min(1).max(200).describe("Model id from chat_models"), paid: z.boolean().optional(), rented: z.boolean().optional(),
      createPr: z.boolean().optional(), autopilot: z.boolean().optional(), snapshotId: z.string().uuid().optional(), saveSnapshot: z.string().max(80).optional().describe("Name to keep this environment (dependencies installed) for later agents"),
      setup: z.string().max(4000).optional().describe("Commands that install the project, one per line (default: by the files found)"), session: z.string().uuid().optional(),
    }).strict(),
    routes: ["POST /api/cloud/start"],
    mcp: "bitpull_cloud_agent_start",
    run: (a, call) => call("POST /api/cloud/start", a),
  },
  {
    name: "cloud_agent_message",
    description: "Write to a cloud agent: a new request on the same work (it goes on and pushes again).",
    level: "change",
    input: z.object({ id: z.string().uuid(), text: z.string().min(1).max(20_000) }).strict(),
    routes: ["POST /api/cloud/send"],
    mcp: "bitpull_cloud_agent_message",
    run: (a, call) => call("POST /api/cloud/send", a),
  },
  {
    name: "cloud_agent_stop",
    description: "Stop a cloud agent: it saves its work (branch) and its machine shuts down.",
    level: "change",
    input: z.object({ id: z.string().uuid() }).strict(),
    routes: ["POST /api/cloud/stop"],
    mcp: "bitpull_cloud_agent_stop",
    run: (a, call) => call("POST /api/cloud/stop", a),
  },
  {
    name: "cloud_bring_back",
    description: "Bring a cloud agent's result to this computer as branch bitpull/cloud-<id> (the current branch and files are not touched; merge it after looking at it).",
    level: "change",
    input: z.object({ id: z.string().uuid(), folder: path }).strict(),
    routes: ["POST /api/cloud/bring-back"],
    mcp: "bitpull_cloud_bring_back",
    run: (a, call) => call("POST /api/cloud/bring-back", a),
  },
  {
    name: "connectors",
    description: "The person's connectors, ONE list with the website's (Stripe, Resend, OpenAI, Supabase, Google Maps, Notion, Figma, Linear, GitHub and about 200 more): for each service the names of the keys it takes (public ones marked), whether it is connected in the person's BitPull account (keys for sites and apps), and its MCP connector for the agent of Projects (on, off, needs_login). Never a key's value.",
    level: "read",
    input: None,
    routes: ["GET /api/connectors", "GET /api/connectors/account"],
    run: async (_a, call) => connectorsForAi(await call("GET /api/connectors/account")),
  },
  {
    name: "use_connector",
    description: "Use one of the person's connected services in a project folder: its keys (from the person's BitPull account, Connectors) are written to the folder's .env.local, with public keys also under the framework's browser prefix (VITE_, NEXT_PUBLIC_, PUBLIC_). Returns ONLY the variable names: write code that reads them (process.env.NAME / import.meta.env.VITE_NAME / env.NAME on a Worker); never ask for or print the values, and never read .env.local. When published, BitPull puts the keys on the hosting (BitPull, the person's Cloudflare or Vercel). status not_connected: tell the person to connect the service in BitPull › Connectors (or on bitpull.cloud) and try again. service: an id or name, e.g. \"stripe\", \"Resend\".",
    level: "sensitive",
    input: z.object({ folder: path, service: z.string().min(1).max(60) }).strict(),
    routes: ["POST /api/connectors/use"],
    run: (a, call) => call("POST /api/connectors/use", a),
  },
  {
    name: "connector_add",
    description: "Add a connector of the catalog (see connectors) for the agent of Projects. For oauth ones the service's login page opens in the person's browser and the person logs in there: never ask for their password. Connectors that need a key are added by the person in Extensions › Connectors.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(60) }).strict(),
    routes: ["POST /api/connectors/add"],
    run: (a, call) => call("POST /api/connectors/add", a),
  },
  {
    name: "connector_reconnect",
    description: "Log in again at a connector whose login expired (the service's page opens in the person's browser).",
    level: "change",
    input: z.object({ name: z.string().min(1).max(60) }).strict(),
    routes: ["POST /api/connectors/login"],
    run: (a, call) => call("POST /api/connectors/login", a),
  },
  read("cloud_github", "BitPull's GitHub App for cloud agents: connected accounts, and the address where the person installs it.", "POST /api/cloud/github"),
  {
    name: "group_preview",
    description: "How a model would be divided among the computers, before starting it.",
    level: "read",
    input: z.object({ model: z.string().min(1).max(200) }).strict(),
    routes: ["POST /api/groups/preview"],
    run: (a, call) => call("POST /api/groups/preview", a),
  },
  {
    name: "search_hub",
    description: "Search open models on Hugging Face for a group.",
    level: "read",
    input: z.object({ query: z.string().min(1).max(200) }).strict(),
    routes: ["POST /api/hub/search"],
    run: (a, call) => call("POST /api/hub/search", a),
  },
  {
    name: "hub_files",
    description: "GGUF files of a Hugging Face repository.",
    level: "read",
    input: z.object({ repo: z.string().min(1).max(200) }).strict(),
    routes: ["POST /api/hub/files"],
    run: (a, call) => call("POST /api/hub/files", a),
  },

  // ---- changing ----------------------------------------------------------------------------------
  {
    name: "set_lending_rules",
    mcp: "bitpull_set_lending_rules",
    description: "Change what this computer lends and when. Only the fields given change. Turning lending on lets other people's jobs run here, sandboxed.",
    level: "change",
    input: LendingRules,
    routes: ["POST /api/settings"],
    exposes: (a) => a.enabled === true || a.containers === true || a.serveModels === true,
    current: (a, s) => {
      const { cacheCopies, answerWaitMinutes, ...lending } = a;
      return { ...pick(s.lending, Object.keys(lending)), ...(cacheCopies !== undefined ? { cacheCopies: s.cacheMax } : {}), ...(answerWaitMinutes !== undefined ? { answerWaitMinutes: s.answerWaitMinutes } : {}) };
    },
    undo: (_a, before) => ({ action: "set_lending_rules", args: Object.fromEntries(Object.entries(before).filter(([k, v]) => v !== null || k === "hours")) }),
    run: ({ cacheCopies, answerWaitMinutes, ...lending }, call) => {
      const body: Record<string, unknown> = {};
      if (Object.keys(lending).length) body.lending = lending;
      if (cacheCopies !== undefined) body.cacheMax = cacheCopies;
      if (answerWaitMinutes !== undefined) body.answerWaitMinutes = answerWaitMinutes;
      return call("POST /api/settings", body);
    },
  },
  {
    name: "lend_for_a_while",
    mcp: "bitpull_lend_for_a_while",
    description: "Lend this computer for a while (hours, default 24, at most 168; or until an ISO time), at any hour and even if it looks in use; then the rules from before come back by themselves. stayAwake (default true) keeps the computer awake the whole time (a laptop only while plugged in). Other people's jobs run here, sandboxed: always confirmed.",
    level: "change",
    input: z.object({ hours: z.number().min(0.25).max(168).optional(), until: z.string().max(40).optional(), stayAwake: z.boolean().optional() }).strict(),
    routes: ["POST /api/lending/window"],
    exposes: () => true,
    current: (_a, s) => ({ enabled: !!s.lending?.enabled, until: s.lending?.window?.until ?? null }),
    undo: () => ({ action: "stop_lending_window", args: {} }),
    run: (a, call) => call("POST /api/lending/window", a),
  },
  // ---- Blender renders on BitPull (2026-12-06): "render it on BitPull" is one approved step ----
  {
    name: "render_plan",
    mcp: "bitpull_render_plan",
    description:
      "Plan a render of a Blender scene (.blend, in an authorised folder) on BitPull, spending nothing: reads the scene with this computer's Blender (frames, size, engine, simulations not baked, missing files), splits it into small parts and says where they run and the most it may cost. placement mine: only the person's own computers (Windows, Linux, and Macs with Rosetta or the Blender installed there), free and without a plan or credits; auto (default): their own first, then other people's computers for credits. Without gpu the parts use processors (any computer; a Mac with Blender installed uses its own graphics card); with gpu (a class) other people's graphics cards, which need a plan that includes them (Base: consumer cards; Pro, Max: all). Show the text to the person before `render`. frames: e.g. 1-250 (default: the scene's own range); maxCredits: a higher spending limit for heavy scenes. Stops, spending nothing, if BitPull does not answer.",
    level: "read",
    input: z.object({ file: z.string().min(1).max(1000), frames: z.string().max(200).optional(), gpu: z.enum(GPU_CLASSES).optional(), maxCredits: z.number().positive().max(100_000).optional().describe("The most the render may spend, in credits. Raise it for heavy scenes: every frame gets more time."), placement: z.enum(RENDER_PLACES).optional().describe("mine: only your own computers, free; auto (default): yours first, then other people's for credits; group: your shared group's, free; rented: a graphics card BitPull rents, bought credits") }).strict(),
    routes: ["POST /api/render/plan"],
    run: (a, call) => call("POST /api/render/plan", a),
  },
  {
    name: "render",
    mcp: "bitpull_render",
    description:
      "Render a Blender scene on BitPull (after render_plan, with the same arguments): the scene is packed into one file, uploaded once encrypted, split into small parts that render at the same time on the person's computers (and, with placement auto, other people's), and the frames come back into <scene>-render/frames next to it, with an MP4 video when this computer has Blender or ffmpeg. A part that runs out of memory is tried again with more, one lost by a computer that slept goes to another. With placement mine it is free and starts at once; otherwise it may spend credits, so the person approves it with a click, it never spends more than the approved limit and stops early if the first parts show it would pass it. Returns an id: follow it with render_status (where each part runs, why it waits).",
    level: "change",
    exposes: (a) => (a as { placement?: string }).placement !== "mine",
    input: z.object({ file: z.string().min(1).max(1000), frames: z.string().max(200).optional(), gpu: z.enum(GPU_CLASSES).optional(), maxCredits: z.number().positive().max(100_000).optional().describe("The most the render may spend, in credits. Raise it for heavy scenes: every frame gets more time."), placement: z.enum(RENDER_PLACES).optional().describe("mine: only your own computers, free, no approval needed; auto (default): yours first, then other people's for credits; group: your shared group's, free; rented: a graphics card BitPull rents, bought credits") }).strict(),
    routes: ["POST /api/render/start"],
    feedback: true,
    run: (a, call) => call("POST /api/render/start", a),
  },
  // ---- videos from a description and the person's own images and sounds (films.ts, 2026-12-08) ----
  {
    name: "videos",
    mcp: "bitpull_videos",
    description: "The person's videos (~/BitPull Videos: title, shots, changes waiting, the finished MP4) and their media library (~/BitPull Media: images and sounds with an id, used by any number of videos).",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/video"],
    run: (_a, call) => call("GET /api/video"),
  },
  {
    name: "video_new",
    mcp: "bitpull_video_new",
    description:
      "Start a new video like the short \"Keep Warm\": everything built in Blender by code you write (models, fur, rig, animation, lights), from the person's description and, if they want, images and sounds of their media library (ids from videos). references: images and videos with a role (character, setting, style, object, logo, motion = the movements to follow, other); sounds: music, voice or sound with startSec and volume. Returns the folder and the first request: then follow the make-film skill in that folder.",
    level: "change",
    input: z
      .object({
        title: z.string().min(1).max(80),
        brief: z.string().min(1).max(8000).describe("What happens, in the person's words"),
        references: z.array(z.object({ mediaId: z.string().max(40), role: z.enum(REFERENCE_ROLES), note: z.string().max(500).optional() })).max(20).optional(),
        sounds: z.array(z.object({ mediaId: z.string().max(40), role: z.enum(SOUND_ROLES), startSec: z.number().min(0).max(3600).optional(), volume: z.number().min(0).max(2).optional(), note: z.string().max(500).optional() })).max(20).optional(),
        seconds: z.number().min(1).max(3600).optional(),
        quality: z.enum(["draft", "hd", "full-hd", "4k"]).optional().describe("Sets the short side: draft 480, hd 720, full-hd 1080, 4k 2160 (about four times the rendering work of full-hd)"),
        fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).optional().describe("Frames per second: 24 (default, cinema), 30, or 60 (smooth motion, twice the frames of 30)"),
        aspect: z.enum(["16:9", "9:16", "1:1", "4:5", "21:9"]).optional().describe("Shape: 16:9 horizontal (default), 9:16 vertical for Reels/TikTok/Shorts, 1:1 square, 4:5 Instagram, 21:9 cinema"),
        width: z.number().int().min(16).max(7680).optional().describe("A size of one's own, with height (overrides aspect and quality)"),
        height: z.number().int().min(16).max(7680).optional(),
      })
      .strict(),
    routes: ["POST /api/video/new"],
    run: (a, call) => call("POST /api/video/new", a),
  },
  {
    name: "video_info",
    mcp: "bitpull_video_info",
    description: "A video's film.json (shots, references, sounds, changes asked), its finished MP4 and how its render is going (each part: where it runs, why it waits).",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(1000) }).strict(),
    routes: ["POST /api/video/info"],
    run: (a, call) => call("POST /api/video/info", a),
  },
  {
    name: "video_change",
    mcp: "bitpull_video_change",
    description: "Write down a change the person asks on one shot (or the whole video, shot null), optionally at a point of its preview (x, y from 0 to 1): returns the request to follow, which changes and renders only that shot. references and sounds: new ones of the media library for this change; they join the video's list.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(1000), shot: z.string().max(40).nullable().optional(), text: z.string().min(1).max(4000), at: z.object({ x: z.number(), y: z.number() }).optional(), references: VideoRefs.optional(), sounds: VideoSounds.optional() }).strict(),
    routes: ["POST /api/video/change"],
    run: (a, call) => call("POST /api/video/change", a),
  },
  {
    name: "video_references",
    mcp: "bitpull_video_references",
    description: "Set which images, videos and sounds of the media library one video uses: each list given replaces the video's own (read it first with video_info), so leave an item out to take it off this video; the file stays in the library. A reference can be for one shot only (shot). If soundsChanged is true, the finished video needs its sounds put in again (make_video, nothing is rendered).",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(1000), references: VideoRefs.optional(), sounds: VideoSounds.optional() }).strict(),
    routes: ["POST /api/video/references", "POST /api/video/sounds/apply"],
    run: (a, call) => call("POST /api/video/references", a),
  },
  {
    name: "video_render",
    mcp: "bitpull_video_render",
    description: "Render a video's shots (all, or the ones named) on BitPull, two at a time, then put them together with its sounds into output/<name>.mp4 once every frame is there. placement (video_places says which can be used now; the person chooses): mine (default): only their computers, free; group: their group's computers, free (teamId); auto: also other people's, for credits; rented: a graphics card BitPull rents, for bought credits, every scene in one go. engine: eevee (seconds a frame, placement mine only) or cycles (best picture, minutes a frame); left out, what the person chose for this video. Everything but mine is approved with a click. Then wait with video_wait.",
    level: "change",
    exposes: (a) => ((a as { placement?: string }).placement ?? "mine") !== "mine",
    input: z.object({ folder: z.string().min(1).max(1000), shots: z.array(z.string().max(40)).max(200).optional(), placement: z.enum(RENDER_PLACES).optional(), engine: z.enum(["eevee", "cycles"]).optional(), teamId: z.string().max(60).optional(), maxCredits: z.number().positive().max(100_000).optional() }).strict(),
    routes: ["POST /api/video/render"],
    run: (a, call) => call("POST /api/video/render", a),
  },
  {
    name: "video_status",
    mcp: "bitpull_video_status",
    description: "How a video's render is going, in a few lines: frames per shot, which computers work on it, why a part waits.",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(1000) }).strict(),
    routes: ["POST /api/video/status"],
    run: (a, call) => call("POST /api/video/status", a),
  },
  {
    name: "video_wait",
    mcp: "bitpull_video_wait",
    description: "Wait (minutes, default 30, at most 55) until a video's render ends or needs the person (a part waiting 10 minutes for a reason), then the short status. Use it instead of asking for the status again and again.",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(1000), minutes: z.number().int().min(1).max(55).optional() }).strict(),
    routes: ["POST /api/video/wait"],
    run: (a, call) => call("POST /api/video/wait", a),
  },
  {
    name: "video_resources",
    mcp: "bitpull_video_resources",
    description: "Before planning a video: the person's computers that can render it (and why others cannot), this computer's Blender, a rough render time, and the options to offer the person once — in a few lines.",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(1000) }).strict(),
    routes: ["POST /api/video/resources"],
    run: (a, call) => call("POST /api/video/resources", a),
  },
  {
    name: "video_check",
    mcp: "bitpull_video_check",
    description: "Check a finished video: its length, picture size and tracks against film.json, missing frames, and one contact sheet (output/contact-sheet.png, 9 frames across all shots) to look at instead of single frames.",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(1000) }).strict(),
    routes: ["POST /api/video/check"],
    run: (a, call) => call("POST /api/video/check", a),
  },
  // ---- resources for videos (2026-12-09): reuse what was already written instead of writing it again ----
  {
    name: "video_assets_search",
    mcp: "bitpull_video_assets_search",
    description:
      "BitPull's shared list of resources for videos: characters, creatures, places, objects, vehicles, materials, animations, skies, effects, sounds, already written as Blender code by other people's AIs (or by BitPull). Search it BEFORE writing a character or a place from scratch: using one saves the work and the tokens. One line each: id, title, author, price (0 = free; otherwise credits, any credit), stars, gets. category: character, creature, environment, prop, vehicle, material, animation, lighting, effect, audio, other. sort: popular, rating, new, price.",
    level: "read",
    input: z.object({ q: z.string().max(120).optional(), category: z.string().max(20).optional(), sort: z.enum(["popular", "rating", "new", "price"]).optional(), free: z.boolean().optional(), offset: z.number().int().min(0).max(10_000).optional() }).strict(),
    routes: ["POST /api/assets/search"],
    run: async (a, call) => {
      type A = { id: string; title: string; category: string; by: string; price: number; rating: number | null; ratings: number; gets: number; license: string; stats?: Record<string, number> };
      const r = (await call("POST /api/assets/search", a)) as { assets: A[]; more: boolean };
      // One line each: an AI reads the list without paying for every field.
      const line = (x: A) => `${x.id} · ${x.title} (${x.category}) by ${x.by} · ${x.price ? `${x.price} credits` : "free"} · ${x.rating == null ? "no stars yet" : `★ ${x.rating} (${x.ratings})`} · ${x.gets} gets · ${x.license}${x.stats?.polygons ? ` · ${x.stats.polygons} polygons` : ""}`;
      return { resources: r.assets.map(line), more: r.more, next: "video_asset_info for pictures and facts, then video_asset_get (say the price to the person first when it is not free)" };
    },
  },
  {
    name: "video_asset_info",
    mcp: "bitpull_video_asset_info",
    description: "One resource of the shared list: description, tags, licence, Blender version, facts measured by BitPull (objects, polygons, materials, animations, lines of code), the addresses of its pictures, price, stars, and whether the person already has it.",
    level: "read",
    input: z.object({ id: z.string().uuid() }).strict(),
    routes: ["POST /api/assets/item"],
    run: (a, call) => call("POST /api/assets/item", a),
  },
  {
    name: "video_asset_get",
    mcp: "bitpull_video_asset_get",
    description: "Gets a resource of the shared list into the person's \"My resources\" (~/.bitpull/assets). Free ones cost nothing; a priced one is paid ONCE in credits (ask the person first, with the price). Its code is checked by BitPull. Then video_asset_use puts it in a video.",
    level: "change",
    input: z.object({ id: z.string().uuid() }).strict(),
    routes: ["POST /api/assets/get"],
    run: (a, call) => call("POST /api/assets/get", a),
  },
  {
    name: "video_assets_mine",
    mcp: "bitpull_video_assets_mine",
    description: "The person's \"My resources\": the ones made in their videos and saved, the ones got from the shared list, the ones taken from free libraries; and what they published (with the credits it earned).",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/assets/mine"],
    run: (_a, call) => call("GET /api/assets/mine"),
  },
  {
    name: "video_asset_use",
    mcp: "bitpull_video_asset_use",
    description: "Copies a resource of \"My resources\" into a video (<video>/assets/<name>/, checked again) and returns the code that builds it: `from bitpull_film import assets; made = assets.use(\"name\")`, then `assets.place(made, location=…, height=…)`. Read its README for the options of its build().",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(1000), name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/) }).strict(),
    routes: ["POST /api/assets/use"],
    run: (a, call) => call("POST /api/assets/use", a),
  },
  {
    name: "video_asset_save",
    mcp: "bitpull_video_asset_save",
    description:
      "Keeps a resource you wrote in a video for other videos: the folder <video>/assets/<name>/ with asset.json (name, title, description, category, tags, licence), build.py with build(**options) returning what it made, README.md. Its code may use only bpy (modelling), bmesh, mathutils, math, random, colorsys, itertools, functools and bitpull_film; files only through bitpull_film.assets (file, image, import_gltf, pbr_material, world_hdri). Write every character and place this way, so the person can reuse it.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(1000), name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/) }).strict(),
    routes: ["POST /api/assets/save"],
    run: (a, call) => call("POST /api/assets/save", a),
  },
  {
    name: "video_asset_publish",
    mcp: "bitpull_video_asset_publish",
    description: "Publishes a resource of \"My resources\" in the shared list (only when the person asks): BitPull makes its pictures from the code with Blender, checks the code, and lists it. price: 0 free, or credits (BitPull keeps 30%, the author gets 70% as credits to spend). A resource from a free library cannot be sold.",
    level: "change",
    input: z.object({ name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/), price: z.number().int().min(0).max(100_000_000).optional(), author: z.string().trim().min(1).max(40).optional() }).strict(),
    routes: ["POST /api/assets/publish"],
    run: (a, call) => call("POST /api/assets/publish", a),
  },
  {
    name: "video_asset_rate",
    mcp: "bitpull_video_asset_rate",
    description: "The person's stars (1–5) for a resource they got. Only when the person says how many.",
    level: "change",
    input: z.object({ id: z.string().uuid(), stars: z.number().int().min(1).max(5) }).strict(),
    routes: ["POST /api/assets/rate"],
    run: (a, call) => call("POST /api/assets/rate", a),
  },
  {
    name: "video_library_search",
    mcp: "bitpull_video_library_search",
    description: "Free libraries (CC0, free for any use): Poly Haven (3D models, skies that light the scene, materials from photos) and ambientCG (materials). kind: model, hdri, texture, material. Then video_library_take into \"My resources\".",
    level: "read",
    input: z.object({ q: z.string().max(100).optional(), kind: z.enum(["model", "hdri", "texture", "material"]).optional(), provider: z.enum(["polyhaven", "ambientcg"]).optional() }).strict(),
    routes: ["POST /api/assets/library"],
    run: (a, call) => call("POST /api/assets/library", a),
  },
  {
    name: "video_library_take",
    mcp: "bitpull_video_library_take",
    description: "Downloads a free library's resource (1K files) into \"My resources\" with a build.py that loads it; then video_asset_use.",
    level: "change",
    input: z.object({ provider: z.enum(["polyhaven", "ambientcg"]), id: z.string().min(1).max(120) }).strict(),
    routes: ["POST /api/assets/library/take"],
    run: (a, call) => call("POST /api/assets/library/take", a),
  },
  {
    name: "video_sounds_search",
    mcp: "bitpull_video_sounds_search",
    description: "Sounds and music free to use in a video (Openverse: Freesound, Jamendo…; only CC0 and CC BY). kind: sound or music. Then video_sound_take.",
    level: "read",
    input: z.object({ q: z.string().min(1).max(100), kind: z.enum(["sound", "music"]).optional(), page: z.number().int().min(1).max(20).optional() }).strict(),
    routes: ["POST /api/video/sounds"],
    run: (a, call) => call("POST /api/video/sounds", a),
  },
  {
    name: "video_sound_take",
    mcp: "bitpull_video_sound_take",
    description: "Puts a sound found with video_sounds_search into the media library (its credit line in the note: CC BY needs it in the video's description). Returns its media id for film.json → sounds.",
    level: "change",
    input: z.object({ id: z.string().uuid(), name: z.string().max(80).optional() }).strict(),
    routes: ["POST /api/video/sounds/take"],
    run: (a, call) => call("POST /api/video/sounds/take", a),
  },
  {
    name: "video_voice",
    mcp: "bitpull_video_voice",
    description: "A voice reading a text (Kokoro), into the media library: free on the person's computers that have the model, otherwise on the network in credits (say so first). placement mine: only the person's computers.",
    level: "change",
    input: z.object({ text: z.string().min(1).max(20_000), voice: z.string().max(40).optional(), name: z.string().max(80).optional(), placement: z.enum(["mine", "auto"]).optional() }).strict(),
    routes: ["POST /api/video/voice"],
    run: (a, call) => call("POST /api/video/voice", a),
  },
  {
    name: "mobile_stores",
    mcp: "bitpull_mobile_stores",
    description: "Prepare a phone app (Expo) for the App Store and Google Play: sets the app's identifiers and version numbers in app.json, writes eas.json, and returns the steps with the exact commands (EAS, on the person's own Expo, Apple and Google accounts: the person signs in themselves in the terminal). id: the store id like com.name.app (optional).",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), id: z.string().max(150).optional() }).strict(),
    routes: ["POST /api/mobile/stores"],
    run: (a, call) => call("POST /api/mobile/stores", a),
  },
  {
    name: "video_places",
    mcp: "bitpull_video_places",
    description: "Where a video can be rendered now: mine (the person's computers), group (a shared group's, with its teamId), auto (the community, credits), rented (a graphics card rented by BitPull, bought credits an hour). Each says if it can be used and why not. With folder and placement (auto or rented): the most the render may cost; tell the person before video_render, and pass `each` as maxCredits.",
    level: "read",
    input: z.object({ folder: z.string().max(1000).optional(), placement: z.enum(["auto", "rented"]).optional() }).strict(),
    routes: ["POST /api/video/places", "POST /api/video/cost"],
    run: ({ folder, placement }, call) => (folder && placement ? call("POST /api/video/cost", { folder, placement }) : call("POST /api/video/places", {})),
  },
  {
    name: "video_realistic",
    mcp: "bitpull_video_realistic",
    description: "\"Make it realistic\": once the Blender video is rendered, an AI makes the same scenes photorealistic, following the render's camera and movements; the film's voices and music and the cuts stay as they are; the model also makes the sounds of each scene (sound: true or false; when left out: yes if the film has no effects of its own), kept as tracks to change with video_mix, and the Blender video stays beside it. A soundtrack you made as audio/mix.wav stays as it is and no new sounds are made, unless sound is true: then the new sounds take its place in the realistic version (add music after, with video_audio), or keepMix: true keeps both. resolution (480p, 720p, 1080p, 4k) chooses among the qualities listed by the quote, each with its price; note is the person's request, up to 2400 characters. First call with quote: true: the paid models of BitPull Studio (from 1.73.0) with their price as a range (low usually, credits at most, for all the scenes; only models that follow every movement), and the open model Wan VACE (model \"open\") with the places where it can run (mine: this computer's NVIDIA card, network, kaggle: free; rented: bought credits). With Studio each scene is looked at beside its render before it is kept and made again once if it still looks 3D, the framing or movement changed, people differ or faces or hands are wrong; it never goes over the price. shots makes only some scenes, also one at a time: scenes already made realistic are sent as references, so the people look the same. Tell the person the price and ask before starting. stop: true stops it; what is ready stays. At the end look at it and measure its sound with video_check, and put right what is wrong with video_mix, video_audio or video_studio_tool.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), quote: z.boolean().optional(), stop: z.boolean().optional(), model: z.string().max(120).optional(), place: z.enum(["mine", "network", "kaggle", "rented"]).optional(), shots: z.array(z.string().max(80)).max(200).optional(), note: z.string().max(2400).optional(), sound: z.boolean().optional(), resolution: z.enum(["480p", "720p", "1080p", "4k"]).optional(), keepMix: z.boolean().optional() }).strict(),
    // On this computer's own graphics card it costs nothing and nothing leaves it.
    exposes: (a) => { const x = a as { quote?: boolean; stop?: boolean; model?: string; place?: string }; return !x.quote && !x.stop && !(x.model === "open" && x.place === "mine"); },
    describe: async (a: { folder: string; quote?: boolean; stop?: boolean; model?: string; shots?: string[]; resolution?: string }, call) => (a.quote || a.stop || !a.model || a.model === "open" ? null : credits(((await call("POST /api/video/realistic/price", { folder: a.folder, model: a.model, shots: a.shots, resolution: a.resolution })) as { credits?: number }).credits)),
    routes: ["POST /api/video/realistic/price", "POST /api/video/realistic", "POST /api/video/realistic/choices", "POST /api/video/realistic/stop"],
    run: ({ quote, stop, ...a }, call) => (quote ? call("POST /api/video/realistic/choices", { folder: a.folder }) : stop ? call("POST /api/video/realistic/stop", { folder: a.folder }) : call("POST /api/video/realistic", a)),
  },
  {
    name: "video_audio",
    mcp: "bitpull_video_audio",
    description: "The video's sound with BitPull Studio (from 1.73.0), separately from the pictures: with only folder, the film's sounds (index, role voice/music/sound, start, words, replaced). A voice made again: kind voice, index, text (the words), voice (a Studio voice: system name, bp:<id> of BitPull or my:<id> of the person's cloned voice), language, emotion, speed. Music, a sound effect or an ambience (rain, traffic: repeated under the whole video) added: kind music, sound or ambience, prompt, seconds, startSec, volume. voices: true (with language) lists the voices to choose from. Always quote: true first, tell the person the price, then call again with maxCredits. The old voice is kept: undo: true with index puts it back (free); remove: true with index takes a sound away. After a new voice, the answer lists scenes already made realistic whose lips followed the old one (redo): make them again with video_realistic and shots.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), voices: z.boolean().optional(), quote: z.boolean().optional(), undo: z.boolean().optional(), remove: z.boolean().optional(), kind: z.enum(["voice", "music", "sound", "ambience"]).optional(), index: z.number().int().min(0).max(999).optional(), text: z.string().max(5000).optional(), voice: z.string().max(120).optional(), language: z.string().max(10).optional(), emotion: z.string().max(30).optional(), speed: z.number().min(0.5).max(2).optional(), prompt: z.string().max(2000).optional(), seconds: z.number().min(1).max(300).optional(), startSec: z.number().min(0).max(36_000).optional(), volume: z.number().min(0).max(4).optional(), maxCredits: z.number().positive().optional() }).strict(),
    // Only what is paid: putting a sound back or taking it away is free and can be undone.
    exposes: (a) => { const x = a as { quote?: boolean; kind?: string; undo?: boolean; remove?: boolean }; return !x.quote && !x.undo && !x.remove && !!x.kind; },
    describe: async (a: { quote?: boolean; undo?: boolean; remove?: boolean; kind?: string; maxCredits?: number }) => (a.kind && !a.quote && !a.undo && !a.remove ? credits(a.maxCredits) : null),
    routes: ["POST /api/video/audio", "POST /api/video/audio/voices", "POST /api/video/audio/quote", "POST /api/video/audio/make", "POST /api/video/audio/undo", "POST /api/video/audio/remove"],
    run: ({ folder, voices, quote, undo, remove, maxCredits, ...a }, call) => {
      if (voices) return call("POST /api/video/audio/voices", { language: a.language });
      if (undo) return call("POST /api/video/audio/undo", { folder, index: a.index });
      if (remove) return call("POST /api/video/audio/remove", { folder, index: a.index });
      if (!a.kind) return call("POST /api/video/audio", { folder });
      return quote ? call("POST /api/video/audio/quote", { folder, ask: a }) : call("POST /api/video/audio/make", { folder, ask: a, maxCredits });
    },
  },
  // ---- all of Studio for a video of this computer (filmstudio.ts, 2026-12-25) ----
  {
    name: "video_studio_tool",
    mcp: "bitpull_video_studio_tool",
    description: `Every tool of BitPull Studio, for a video in a folder of this computer: ${STUDIO_TOOLS.join(", ")}. arguments are the tool's own; pictures, videos and sounds may be files of the folder ("output/film.mp4"), sent by themselves. studio_models lists the models by task (video, image, lipsync, avatar, upscale, sound, music, speech, cutout, motion, swap, captions, reframe, transcribe); studio_voices the voices by language, sex and age; studio_quote gives the price, then studio_generate with maxCredits makes it; studio_edit joins clips with transitions, logo and texts; director_* plans and makes whole films; studio_inspect checks a file. What costs credits needs maxCredits and never costs more. Then studio_status, and video_studio_take puts the result in the film.`,
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), tool: z.enum(STUDIO_TOOLS), arguments: z.record(z.string(), z.unknown()).optional(), maxCredits: z.number().positive().optional() }).strict(),
    exposes: (a) => studioSpends(a as { tool?: string }),
    routes: ["POST /api/video/studio/tool"],
    describe: async (a: { maxCredits?: number; tool: string; arguments?: Record<string, unknown> }) => (studioSpends(a) ? credits(a.maxCredits) : null),
    run: (a, call) => call("POST /api/video/studio/tool", a),
  },
  {
    name: "video_studio_take",
    mcp: "bitpull_video_studio_take",
    description: "Puts what Studio made into the video, without new costs: id (a finished generation) or url (a film's link), and as: voice, music, sound or ambience (a track: startSec from the start of the video, or of scene shot, so it stays on its action when the cut changes; volume), reference (role) or scene (a clip: with shot it becomes that scene's realistic version, without it a new scene at the end). Then video_mix for fades and volumes, and make_video.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), id: z.string().uuid().optional(), url: z.string().url().max(4000).optional(), as: z.enum(TAKE_AS), name: z.string().max(80).optional(), note: z.string().max(500).optional(), startSec: z.number().min(0).max(36_000).optional(), shot: z.string().max(40).optional(), title: z.string().max(80).optional(), volume: z.number().min(0).max(2).optional(), role: z.enum(REFERENCE_ROLES).optional() }).strict(),
    routes: ["POST /api/video/studio/take"],
    run: (a, call) => call("POST /api/video/studio/take", a),
  },
  {
    name: "video_mix",
    mcp: "bitpull_video_mix",
    description: "The video's tracks, without making or paying anything again: a list of changes, each for one sound (index, from video_audio): role (voice, music, sound, ambience), startSec, shot (startSec counts from that scene and follows it; null: from the start of the video), volume (0 to 2), fadeIn and fadeOut (seconds), duck (lowered while a voice speaks; music and ambience do it by themselves), loop (repeated to the end), seconds (only its first ones; null: whole), remove. Then make_video.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), changes: z.array(z.object({ index: z.number().int().min(0).max(999), role: z.enum(SOUND_ROLES).optional(), startSec: z.number().min(0).max(36_000).optional(), shot: z.string().max(40).nullable().optional(), volume: z.number().min(0).max(2).optional(), fadeIn: z.number().min(0).max(60).optional(), fadeOut: z.number().min(0).max(60).optional(), duck: z.boolean().optional(), loop: z.boolean().optional(), seconds: z.number().min(0.1).max(36_000).nullable().optional(), remove: z.boolean().optional() }).strict()).min(1).max(100) }).strict(),
    routes: ["POST /api/video/mix"],
    run: (a, call) => call("POST /api/video/mix", a),
  },
  {
    name: "video_studio_library",
    mcp: "bitpull_video_studio_library",
    description: "One library with BitPull Studio in the browser, without credits: lists what the person made there (id, kind, name; mediaId when it is already on this computer; before for older ones). bring (an id, with n for its second or later file) puts one in this computer's media library, to use in any video; folder (a video's) or mediaId shows a finished video, with its scenes, montage and tracks (the person can change them there and they come back here), or a file of the library, in Studio in the browser. people: true lists the person's characters and canvas boards of Studio; character (an id) with folder puts that character's pictures in the video as references, with its voice's id to use for its lines; board (an id) lists what is on a board, and with n brings that picture or video here.",
    level: "change",
    input: z.object({ bring: z.string().uuid().optional(), n: z.number().int().min(0).max(5000).optional(), folder: z.string().max(4000).optional(), mediaId: z.string().max(40).optional(), before: z.string().max(40).optional(), people: z.boolean().optional(), character: z.string().uuid().optional(), board: z.string().uuid().optional() }).strict(),
    routes: ["POST /api/video/studio/library", "POST /api/video/studio/bring", "POST /api/video/studio/share", "POST /api/video/studio/people", "POST /api/video/studio/board", "POST /api/video/studio/board/bring", "POST /api/video/studio/character"],
    exposes: (a: { folder?: string; mediaId?: string; character?: string }) => !a.character && !!(a.folder || a.mediaId),
    run: (a, call) => (a.people ? call("POST /api/video/studio/people", {}) : a.character ? call("POST /api/video/studio/character", { id: a.character, folder: a.folder }) : a.board ? (a.n === undefined ? call("POST /api/video/studio/board", { id: a.board }) : call("POST /api/video/studio/board/bring", { id: a.board, n: a.n })) : a.bring ? call("POST /api/video/studio/bring", { id: a.bring, ...(a.n !== undefined ? { n: a.n } : {}) }) : a.folder || a.mediaId ? call("POST /api/video/studio/share", { folder: a.folder, mediaId: a.mediaId }) : call("POST /api/video/studio/library", { before: a.before })),
  },
  // ---- BitPull Studio (2026-12-19): the paid models of the platform, no Blender needed ----
  {
    name: "video_studio",
    mcp: "bitpull_video_studio",
    description: "BitPull Studio: videos, pictures, talking photos, lip-sync, upscales, sounds, music and voices made straight away by paid models (Kling, Veo, Seedance, MiniMax, Wan, Nano Banana, FLUX, ElevenLabs…), with every camera move (camera: ids like dolly-in, crash-zoom-in, fpv-drone) and the person's characters. models: true lists the models, their modes and lowest price, camera moves and one-click apps. quote: true gives the price in credits; say it to the person before generating, unless they already told you to make it. Pictures (image, endImage, references) are https links or files in folders authorised in BitPull. Follow the result with video_studio_status.",
    level: "change",
    input: z.object({
      models: z.boolean().optional(), quote: z.boolean().optional(),
      model: z.string().max(80).optional(), mode: z.enum(["text", "image", "frames", "refs", "edit", "video"]).optional(), prompt: z.string().max(4000).optional(),
      seconds: z.number().min(1).max(60).optional(), resolution: z.string().max(10).optional(), aspect: z.string().max(10).optional(), audio: z.boolean().optional(), count: z.number().int().min(1).max(4).optional(),
      image: z.string().max(4000).optional(), endImage: z.string().max(4000).optional(), references: z.array(z.string().max(4000)).max(8).optional(),
      camera: z.array(z.string().max(60)).max(3).optional(), look: z.record(z.string().max(30), z.string().max(60)).optional(), character: z.string().uuid().optional(), text: z.string().max(5000).optional(), voice: z.string().max(80).optional(),
    }).strict(),
    exposes: (a) => !(a as { models?: boolean }).models && !(a as { quote?: boolean }).quote,
    routes: ["GET /api/studio/models", "POST /api/studio/quote", "POST /api/studio/generate"],
    describe: async ({ models: _m, quote: _q, ...a }, call) => credits((await call("POST /api/studio/quote", a)).credits),
    run: ({ models, quote, ...a }, call) => (models ? call("GET /api/studio/models") : quote ? call("POST /api/studio/quote", a) : call("POST /api/studio/generate", a)),
  },
  {
    name: "video_studio_status",
    mcp: "bitpull_video_studio_status",
    description: "How a BitPull Studio generation is going (id), with the links of its files when done and the credits taken; without id, the person's latest generations.",
    level: "read",
    input: z.object({ id: z.string().uuid().optional() }).strict(),
    routes: ["POST /api/studio/status"],
    run: (a, call) => call("POST /api/studio/status", a),
  },
  {
    name: "video_director",
    mcp: "bitpull_video_director",
    description: "BitPull Studio's Director: a whole film from a request. With request (and seconds, aspect, quality draft/standard/best; storyboard: true for key frames only) it writes the plan: characters, shots with camera moves and models, dialogue, narration, music, and the whole price. productUrl instead of request: an ad planned from a product's page (its photos kept in every shot; style optional). dubVideo (a video in an authorised folder) with language (and seconds, words if known): the video dubbed with lip-sync. Show the plan and price to the person; with id and approve: true it makes every shot and puts the film together (credits taken step by step). id alone: where it is and the film's link when done. redo: {shot, note} makes one shot again; stop: true stops it.",
    level: "change",
    input: z.object({ storyboard: z.boolean().optional(), productUrl: z.string().url().max(2000).optional(), style: z.string().max(300).optional(), dubVideo: z.string().max(4000).optional(), language: z.string().max(40).optional(), words: z.string().max(5000).optional(), request: z.string().max(6000).optional(), seconds: z.number().min(5).max(600).optional(), aspect: z.string().max(10).optional(), quality: z.enum(["draft", "standard", "best"]).optional(), id: z.string().uuid().optional(), approve: z.boolean().optional(), stop: z.boolean().optional(), redo: z.object({ shot: z.string().max(20), note: z.string().max(500).optional() }).optional() }).strict(),
    exposes: (a) => !!(a as { approve?: boolean }).approve || !!(a as { dubVideo?: string }).dubVideo,
    routes: ["POST /api/studio/director"],
    describe: async (a: { id?: string; approve?: boolean }, call) => (a.id && a.approve ? credits((await call("POST /api/studio/director", { id: a.id })).estimate) : null),
    run: (a, call) => call("POST /api/studio/director", a),
  },
  {
    name: "video_publish_social",
    mcp: "bitpull_video_publish_social",
    description: "Publishes a finished video (made with make_video) on TikTok, Instagram (Reels) or YouTube with the person's own account, connected once on bitpull.cloud (account page). The video goes straight from this computer to the service; each post is marked as made with AI, and its description starts with the line Made with BitPull Studio · bitpull.cloud/studio #BitPullStudio (in language, one of the 12; signature false leaves it out). privacy: private (default), unlisted (YouTube) or public: ALWAYS ask the person before public. TikTok posts stay private until TikTok approves BitPull's app. Without arguments but folder, call GET first to see which accounts are connected.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), platform: z.enum(["tiktok", "instagram", "youtube"]), title: z.string().max(100).optional(), description: z.string().max(4000).optional(), privacy: z.enum(["private", "unlisted", "public"]).optional(), signature: z.boolean().optional(), language: z.string().max(5).optional() }).strict(),
    routes: ["POST /api/video/publish", "GET /api/social"],
    run: (a, call) => call("POST /api/video/publish", a),
  },
  {
    name: "lab_models",
    mcp: "bitpull_lab_models",
    description: "The Models tab: the person's own open-weight models (downloaded from Hugging Face or trained), each with its versions (draft or finished), the current one (Ollama name lab-<name>:latest, usable everywhere), whether it is lent, and running downloads and trainings with their progress. Free.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/lab"],
    run: (_a, call) => call("GET /api/lab"),
  },
  {
    name: "kaggle",
    mcp: "bitpull_kaggle",
    description: "The person's own Kaggle account in BitPull: whether it is connected, the free GPU and TPU hours left this week, and their runs with state, error, results' folder and files. Free. Not connected: use kaggle_connect.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/kaggle", "GET /api/kaggle/state"],
    // A failed run comes with what its code means and what to do, not only the code.
    run: async (_a, call) => {
      const k = (await call("GET /api/kaggle")) as { runs?: { error?: string | null }[]; problem?: string };
      const { kaggleHelp } = await import("./kaggle.js");
      return { ...k, ...(k.problem ? { problemHelp: await kaggleHelp(k.problem) } : {}), runs: await Promise.all((k.runs ?? []).slice(0, 20).map(async (r) => (r.error ? { ...r, errorHelp: await kaggleHelp(r.error) } : r))) };
    },
  },
  {
    name: "kaggle_connect",
    mcp: "bitpull_kaggle_connect",
    description: "Starts connecting the person's own Kaggle account: the BitPull app shows a window that guides them in 3 short steps. Use it when they want free graphics cards or kaggle says connected: false. The token is pasted only in that window: never ask for it, and if they write it in the chat tell them to delete it on kaggle.com and make a new one. Then check with kaggle.",
    level: "change",
    input: z.object({}).strict(),
    routes: ["POST /api/kaggle/setup"],
    run: (_a, call) => kaggleCall(call("POST /api/kaggle/setup", {})),
  },
  {
    name: "kaggle_run",
    mcp: "bitpull_kaggle_run",
    description: "Runs work on the free graphics cards (2 NVIDIA T4) or TPU of the person's own Kaggle account: a Python script with its files, many questions to an open model, audio or video to text and subtitles, pictures from descriptions. It starts, works (12 hours at most) and ends; the results are saved on this computer and removed from Kaggle: follow it with kaggle. Costs no credits, uses their weekly free hours. Only for the person's own, personal and non-commercial work (Kaggle's terms); never a server, a tunnel or mining. A script that uses Blender only for data science or AI, when the person said so (aiPurpose): Kaggle may end other rendering and close the account. Kaggle can read what is sent.",
    level: "sensitive",
    input: KaggleAsk,
    routes: ["POST /api/kaggle/run"],
    run: (a, call) => kaggleCall(call("POST /api/kaggle/run", a)),
  },
  {
    name: "kaggle_stop",
    mcp: "bitpull_kaggle_stop",
    description: "Stops one of the person's Kaggle runs (its id, from kaggle) and removes it from their Kaggle account; its results are lost.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(60) }).strict(),
    routes: ["POST /api/kaggle/stop"],
    run: (a, call) => kaggleCall(call("POST /api/kaggle/stop", a)),
  },
  {
    name: "lab_search",
    mcp: "bitpull_lab_search",
    description: "Searches Hugging Face for open-weight models in GGUF form (q: words such as \"qwen 7b instruct\"), most downloaded first, with each one's licence and whether it can be lent to others (lendable). Free.",
    level: "read",
    input: z.object({ q: z.string().min(1).max(100) }).strict(),
    routes: ["POST /api/lab/search"],
    run: (a, call) => call("POST /api/lab/search", a),
  },
  {
    name: "lab_files",
    mcp: "bitpull_lab_files",
    description: "A Hugging Face model repo's GGUF files (size, quantization such as Q4_K_M), whether it will start (fit: me for this computer's Ollama, group for a group of computers; ok, update = after updating Ollama with engine_update, unsupported = no version reads it yet, offer lab_watch, or unknown), its licence and the full-weights model it was made from (trainBase, needed to train it). Free.",
    level: "read",
    input: z.object({ repo: z.string().min(3).max(200) }).strict(),
    routes: ["POST /api/lab/files"],
    run: (a, call) => call("POST /api/lab/files", a),
  },
  {
    name: "lab_watch",
    mcp: "bitpull_lab_watch",
    description: "Tells the person when a Hugging Face model that no engine can start yet begins to work (on true), or stops waiting for it (on false). BitPull looks again by itself after each engine update. Free.",
    level: "change",
    input: z.object({ repo: z.string().min(3).max(200), on: z.boolean() }).strict(),
    routes: ["POST /api/lab/watch"],
    run: (a, call) => call("POST /api/lab/watch", a),
  },
  {
    name: "engines",
    mcp: "bitpull_engines",
    description: "The engines that run open models on this computer: Ollama's version, the newest one BitPull has tried, whether it updates by itself, and the models the person waits for. Free.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/engines"],
    run: (_a, call) => call("GET /api/engines"),
  },
  {
    name: "engine_update",
    mcp: "bitpull_engine_update",
    description: "Updates the Ollama that BitPull installed to the newest version it has tried (macOS, Linux; it comes back to the old one if the new one does not work). An Ollama the person installed is theirs to update: the answer says so. auto turns its automatic updates on or off instead. Free.",
    level: "change",
    input: z.object({ auto: z.boolean().optional() }).strict(),
    routes: ["POST /api/engines/update", "POST /api/engines/auto"],
    run: (a, call) => (typeof a.auto === "boolean" ? call("POST /api/engines/auto", { on: a.auto }) : call("POST /api/engines/update")),
  },
  {
    name: "lab_download",
    mcp: "bitpull_lab_download",
    description: "Downloads an open-weight model (repo and GGUF file from lab_files) for the person (scope me: Ollama on this computer, then usable everywhere as lab-<name>:latest) or for their group (scope group: the group's computers download it when the group starts with it). Several GB: tell the person the size first. A model that no engine here can start is refused (lab_engine_update, lab_engine_unsupported): force downloads it anyway, only if the person asks after knowing it will not start now. Free.",
    level: "change",
    input: z.object({ repo: z.string().min(3).max(200), file: z.string().min(3).max(300), name: z.string().max(40).optional(), scope: z.enum(["me", "group"]).optional(), force: z.boolean().optional() }).strict(),
    routes: ["POST /api/lab/download"],
    run: (a, call) => call("POST /api/lab/download", a),
  },
  {
    name: "lab_train",
    mcp: "bitpull_lab_train",
    description: "Trains a new version of a model of the Models tab with Soup (LoRA fine-tuning; task sft, or dpo for preference pairs) on the person's data: path, a JSONL file on this computer (chat messages, Alpaca, ShareGPT, {\"text\"} or chosen/rejected pairs). place mine trains on this computer (Apple MLX; Unsloth on NVIDIA, AMD and Intel cards; otherwise the processor), the data never leave it; the first time installs the training programs (a few GB). The result is a draft version lab-<name>:v<n>: try it, then lab_finish. Free on this computer. place kaggle uses the free graphics cards of the person's own Kaggle account (models up to about 8 billion parameters, not lent afterwards): the data go to Kaggle, so ask the person first.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(100), path: z.string().min(1).max(4000), task: z.enum(["sft", "dpo"]).optional(), epochs: z.number().int().min(1).max(20).optional(), base: z.string().max(200).optional(), place: z.enum(["mine", "group", "community", "rented", "kaggle"]).optional() }).strict(),
    routes: ["POST /api/lab/train"],
    run: (a, call) => call("POST /api/lab/train", a),
  },
  {
    name: "lab_quote",
    mcp: "bitpull_lab_quote",
    description: "Before lab_train: what training a model of the Models tab needs and costs at a place (mine, group, community, rented, kaggle): the graphics card class, whether layer streaming is used (small cards train medium models), the base model's size, whether it needs the person's Hugging Face approval, and credits an hour (0 on the person's own computers and their group's). Tell the person the price before a paid place. Free.",
    level: "read",
    input: z.object({ id: z.string().min(1).max(100), base: z.string().max(200).optional(), place: z.enum(["mine", "group", "community", "rented", "kaggle"]) }).strict(),
    routes: ["POST /api/lab/quote"],
    run: (a, call) => call("POST /api/lab/quote", a),
  },
  {
    name: "lab_unfilter_places",
    mcp: "bitpull_lab_unfilter_places",
    description: "Before lab_unfilter: where a model of the Models tab (its id from lab_models, or a catalogue model listed there as installed) can have its refusals removed, each place with its price or why it cannot: mine (this computer), network (another computer of the person), kaggle (their free hours), rented (bought credits by the hour). The first that can is the one to propose.",
    level: "read",
    input: z.object({ id: z.string().min(1).max(100) }).strict(),
    routes: ["POST /api/lab/unfilter/places"],
    run: (a, call) => call("POST /api/lab/unfilter/places", a),
  },
  {
    name: "lab_unfilter",
    mcp: "bitpull_lab_unfilter",
    description: "Makes a version of an open-weight model that no longer refuses to answer (Heretic; no data needed, half an hour to a few hours). Only when the person asked for it, at the place they chose from lab_unfilter_places; say the price first. It works only after the person ticked the notice in the Models tab (adult, answers for the use): an assistant must never do that for them; on lab_unfilter_accept tell them to press the button in the app. The result stays theirs: it is never lent. Follow it with lab_models.",
    level: "sensitive",
    input: z.object({ id: z.string().min(1).max(100), place: z.enum(["mine", "network", "kaggle", "rented"]) }).strict(),
    routes: ["POST /api/lab/unfilter"],
    run: (a, call) => call("POST /api/lab/unfilter", a),
  },
  {
    name: "lab_stop",
    mcp: "bitpull_lab_stop",
    description: "Stops the version of a model being made (training or without refusals), wherever it runs: this computer, another one, Kaggle or a rented graphics card, whose minutes end there. Only when the person asks.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(100) }).strict(),
    routes: ["POST /api/lab/stop"],
    run: (a, call) => call("POST /api/lab/stop", a),
  },
  {
    name: "lab_finish",
    mcp: "bitpull_lab_finish",
    description: "The owner says a version is finished: it becomes the model's current version (lab-<name>:latest), used everywhere the model is chosen (chat, Projects, MCP) and, if lending is on, lent. Ask the person first.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(100), n: z.number().int().min(1) }).strict(),
    routes: ["POST /api/lab/finish"],
    run: (a, call) => call("POST /api/lab/finish", a),
  },
  {
    name: "lab_lend",
    mcp: "bitpull_lab_lend",
    description: "Lends a model of the Models tab to the community (on: true) or stops (on: false). Only for a finished model whose licence allows serving others; the person earns credits like for any lent model. Ask the person first.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(100), on: z.boolean() }).strict(),
    routes: ["POST /api/lab/lend"],
    run: (a, call) => call("POST /api/lab/lend", a),
  },
  {
    name: "lab_remove",
    mcp: "bitpull_lab_remove",
    description: "Deletes a version of a model of the Models tab (and the model when it was the last). The current version can be deleted only when it is the only one. Ask the person first: it cannot be undone.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(100), n: z.number().int().min(1) }).strict(),
    routes: ["POST /api/lab/remove"],
    run: (a, call) => call("POST /api/lab/remove", a),
  },
  {
    name: "models_stored",
    mcp: "bitpull_models_stored",
    description: "Every AI model on this computer, whatever put it there (Ollama, BitPull Stretch, groups, Lemonade, trainings), with size, folder, last use, measured speed, whether it is lent or too slow to be lent, and leftovers of downloads; the space they take and what is free. Free.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/models/stored"],
    run: (_a, call) => call("GET /api/models/stored"),
  },
  {
    name: "models_remove",
    mcp: "bitpull_models_remove",
    description: "Deletes a model from this computer completely (key from models_stored): files, other names, unfinished downloads and settings, then checks that nothing is left and says the space freed. A model used by a running group is refused. Tell the person its name and size and get their yes first: it cannot be undone.",
    level: "sensitive",
    input: z.object({ key: z.string().min(1).max(4000) }).strict(),
    routes: ["POST /api/models/remove"],
    run: (a, call) => call("POST /api/models/remove", a),
  },
  {
    name: "stretch_models",
    mcp: "bitpull_stretch_models",
    description: "BitPull Stretch lets one computer run an open model larger than its graphics card's memory, keeping part of it in RAM or on the disk (built on llama.cpp, without credits). Lists the models with their size, whether this computer can run each one, where it would stay (card, ram, disk), the speed to expect or the one measured here, the suggestion for this computer and what is running. Free.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/stretch"],
    run: (_a, call) => call("GET /api/stretch"),
  },
  {
    name: "stretch_start",
    mcp: "bitpull_stretch_start",
    description: "Starts a model with BitPull Stretch (model: id from stretch_models, like stretch:gpt-oss-120b): downloads it if needed (tens of GB: say the size first), loads it and measures its speed; it goes on in the background, follow it with stretch_models. Then ask it with ask_open_model. A model read partly from the disk is very slow: tell the person the expected speed and pass accept true only after their yes.",
    level: "change",
    input: z.object({ model: z.string().min(1).max(100), accept: z.boolean().optional() }).strict(),
    routes: ["POST /api/stretch/start"],
    run: (a, call) => call("POST /api/stretch/start", a),
  },
  {
    name: "stretch_stop",
    mcp: "bitpull_stretch_stop",
    description: "Stops the model running with BitPull Stretch and frees its memory; the files stay on the disk.",
    level: "change",
    input: z.object({}).strict(),
    routes: ["POST /api/stretch/stop"],
    run: (_a, call) => call("POST /api/stretch/stop", {}),
  },
  {
    name: "stretch_lend",
    mcp: "bitpull_stretch_lend",
    description: "Lends the model that runs with BitPull Stretch to other people for credits, when it writes fast enough (on: true, the default), or keeps it for its owner (on: false). Ask the person first.",
    level: "change",
    input: z.object({ on: z.boolean() }).strict(),
    routes: ["POST /api/stretch/lend"],
    run: (a, call) => call("POST /api/stretch/lend", a),
  },
  {
    name: "lora_train",
    mcp: "bitpull_lora_train",
    description: "A model that learns this project's code: trains a private LoRA adapter on THIS computer only (the code never leaves it) on top of Tab completion's small code model, and makes an Ollama model with it to choose for Tab completion. The first time installs a Python environment (a few GB) and downloads the base model; training takes from minutes (NVIDIA) to an hour or more (processor). nightly: true trains again by itself between 2 and 5 at night when the project changed. It teaches style and names, not facts: keep using the project index.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), steps: z.number().int().min(20).max(2000).optional(), nightly: z.boolean().optional() }).strict(),
    routes: ["POST /api/lora/train", "POST /api/lora/nightly", "GET /api/lora"],
    run: async (a, call) => (a.nightly === false ? call("POST /api/lora/nightly", { folder: a.folder, on: false }) : call("POST /api/lora/train", a)),
  },
  {
    name: "video_model_from_pictures",
    mcp: "bitpull_video_model_from_pictures",
    description: "A 3D model (GLB with materials) made from one to five pictures of the media library by a paid model (Hyper3D Rodin), saved as one of the person's own video resources (use it with assets.use(name)). Paid in credits per model: first call with quote: true and tell the person the price, then call with name (lowercase-with-dashes), images (media ids), optional title and prompt.",
    level: "change",
    input: z.object({ quote: z.boolean().optional(), name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/).optional(), title: z.string().max(80).optional(), images: z.array(z.string().max(40)).min(1).max(5).optional(), prompt: z.string().max(1000).optional(), model: z.string().max(120).optional() }).strict(),
    routes: ["POST /api/video/model-from-pictures"],
    run: (a, call) => call("POST /api/video/model-from-pictures", a),
  },
  {
    name: "video_dub",
    mcp: "bitpull_video_dub",
    description: "Dubs a video into another of BitPull's 12 languages (en, zh, hi, es, ar, fr, bn, pt, ru, id, de, it): a copy of the video's folder (\"<name>-<language>\") whose voices are translated by an open model and read again, free by Kokoro in English, Spanish, French, Italian, Portuguese, Hindi and Chinese and by open Piper voices on this computer in German, Russian, Arabic and Bengali (the first time downloads about 120 MB), and by BitPull's natural voices in credits for Indonesian (say so first). Then build and render the copy; Blender characters move their mouths with bitpull_film's lipsync().",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), language: z.enum(["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "ru", "id", "de", "it"]), voice: z.string().max(60).optional(), placement: z.enum(["mine", "auto"]).optional() }).strict(),
    routes: ["POST /api/video/dub"],
    run: (a, call) => call("POST /api/video/dub", a),
  },
  {
    name: "video_check_ai_mark",
    mcp: "bitpull_video_check_ai_mark",
    description: "Checks whether a picture or a video (path on this computer: PNG, JPEG, WebP, MP4…) carries BitPull's AI mark: the IPTC metadata and the invisible watermark BitPull puts in the pixels of the pictures and videos it makes (it survives recompression and resizing, not heavy cropping). verdict: ai, likely or none; none does not prove a person made it. Pictures other than PNG and videos are read with this computer's Blender. Free.",
    level: "read",
    input: z.object({ path: z.string().min(1).max(4000) }).strict(),
    routes: ["POST /api/video/check-ai-mark"],
    run: (a, call) => call("POST /api/video/check-ai-mark", a),
  },
  {
    name: "video_timeline",
    mcp: "bitpull_video_timeline",
    description: "The video's basic timeline: the shots in the order they are put together, each with cutStart/cutEnd (seconds cut at the start/end) and fade (seconds of dissolve into the next, up to 5). Shots left out are not in the video; timeline null goes back to every shot in order. Then make the video again (make_video). Free.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), timeline: z.array(z.object({ shot: z.string().max(80), cutStart: z.number().min(0).max(3600).optional(), cutEnd: z.number().min(0).max(3600).optional(), fade: z.number().min(0).max(5).optional() }).strict()).max(200).nullable() }).strict(),
    routes: ["POST /api/video/timeline"],
    run: (a, call) => call("POST /api/video/timeline", a),
  },
  {
    name: "video_brand",
    mcp: "bitpull_video_brand",
    description: "Gives a video the brand of the person's sites: the colours, fonts, logo and tone of a design kit of Crea con BitPull (the default one, or kit: its id) are written into the video's brief and the logo becomes its logo reference. Then build the scenes with them.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), kit: z.string().max(60).optional() }).strict(),
    routes: ["POST /api/video/brand"],
    run: (a, call) => call("POST /api/video/brand", a),
  },
  {
    name: "video_web_export",
    mcp: "bitpull_video_web_export",
    description: "A finished video made ready for a website, in output/web: kind scroll = WebP frames in two sizes, scroll.js and snippet.html for a section whose frame follows the scroll (and an all-key-frames MP4); kind transparent = from frames rendered with a transparent background, a WebM with alpha (and an HEVC with alpha on a Mac, for Safari) with a <video> snippet. Free, ffmpeg on this computer.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), kind: z.enum(["scroll", "transparent"]) }).strict(),
    routes: ["POST /api/video/web-export"],
    run: (a, call) => call("POST /api/video/web-export", a),
  },
  {
    name: "video_subtitles",
    mcp: "bitpull_video_subtitles",
    description: "Subtitles of a video from the text of its voices (made with video_voice): an .srt file next to the MP4 and, with burn: true, a copy of the video with the subtitles drawn in (ffmpeg). Free, on this computer.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), burn: z.boolean().optional() }).strict(),
    routes: ["POST /api/video/subtitles"],
    run: (a, call) => call("POST /api/video/subtitles", a),
  },
  {
    name: "video_music",
    mcp: "bitpull_video_music",
    description: "Music made from a description (ACE-Step; optional lyrics), into the media library: free on the person's computers that have the model (Windows or Linux with a GPU), otherwise on the network in credits (say so first).",
    level: "change",
    input: z.object({ prompt: z.string().min(1).max(2000), seconds: z.number().min(5).max(600).optional(), lyrics: z.string().max(4000).optional(), name: z.string().max(80).optional(), placement: z.enum(["mine", "auto"]).optional() }).strict(),
    routes: ["POST /api/video/music"],
    run: (a, call) => call("POST /api/video/music", a),
  },
  {
    name: "video_stop",
    mcp: "bitpull_video_stop",
    description: "Stop a video's render, wherever it was started (the app, a terminal, another AI); the frames already made stay.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(1000) }).strict(),
    routes: ["POST /api/video/stop"],
    run: (a, call) => call("POST /api/video/stop", a),
  },
  {
    name: "make_video",
    mcp: "bitpull_make_video",
    description: "Put a video's rendered shots together, in order, with its sounds (and audio/mix.wav if you made a soundtrack) into output/<name>.mp4, without rendering again. Refuses when frames are missing and says which, unless allowIncomplete.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(1000), allowIncomplete: z.boolean().optional() }).strict(),
    routes: ["POST /api/video/make"],
    run: (a, call) => call("POST /api/video/make", a),
  },
  {
    name: "media_add",
    mcp: "bitpull_media_add",
    description: "Add an image (PNG, JPG, WebP, GIF), a sound (MP3, WAV, M4A, AAC, OGG, FLAC) or a video (MP4, MOV, WebM, MKV) from an authorised folder to the person's media library, with a name and a note on what it is; every video can then use it.",
    level: "change",
    input: z.object({ path: z.string().min(1).max(1000), name: z.string().max(80).optional(), note: z.string().max(500).optional() }).strict(),
    routes: ["POST /api/video/media/add"],
    run: (a, call) => call("POST /api/video/media/add", a),
  },
  {
    name: "media_update",
    mcp: "bitpull_media_update",
    description: "Rename an item of the media library or change its note (what it shows or sounds like).",
    level: "change",
    input: z.object({ id: z.string().max(40), name: z.string().max(80).optional(), note: z.string().max(500).optional() }).strict(),
    routes: ["POST /api/video/media/update"],
    run: (a, call) => call("POST /api/video/media/update", a),
  },
  {
    name: "media_remove",
    mcp: "bitpull_media_remove",
    description: "Delete an item from the media library (its file goes); says which videos used it. Only when the person asks.",
    level: "sensitive",
    input: z.object({ id: z.string().max(40) }).strict(),
    routes: ["POST /api/video/media/remove"],
    run: (a, call) => call("POST /api/video/media/remove", a),
  },
  {
    name: "render_status",
    mcp: "bitpull_render_status",
    description: "How far a render is (frames done, parts, credits spent, the folder and the video when done); without an id, the last renders.",
    level: "read",
    input: z.object({ id: z.string().max(60).optional() }).strict(),
    routes: ["POST /api/render/status"],
    run: (a, call) => call("POST /api/render/status", a),
  },
  {
    name: "render_stop",
    mcp: "bitpull_render_stop",
    description: "Stop a render: parts not started are cancelled; frames already done stay in the folder.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(60) }).strict(),
    routes: ["POST /api/render/stop"],
    run: (a, call) => call("POST /api/render/stop", a),
  },
  {
    name: "stop_lending_window",
    mcp: "bitpull_stop_lending_window",
    description: "End a lending window now: the rules from before it come back.",
    level: "change",
    input: z.object({}).strict(),
    routes: ["POST /api/lending/window/stop"],
    run: (_a, call) => call("POST /api/lending/window/stop", {}),
  },
  {
    name: "quiet_lending",
    mcp: "bitpull_quiet_lending",
    description: "Quiet lending: lend only while the computer stays cool (fans quiet). on: true/false; calibrate: true measures the temperatures at rest for about a minute and sets the advised limits; cpuMaxC/gpuMaxC set limits by hand. Without arguments, says the state and the temperatures.",
    level: "change",
    input: z.object({ on: z.boolean().optional(), calibrate: z.boolean().optional(), cpuMaxC: z.number().min(40).max(100).nullable().optional(), gpuMaxC: z.number().min(40).max(95).nullable().optional() }).strict(),
    routes: ["GET /api/lending/quiet", "POST /api/lending/quiet", "POST /api/lending/quiet/calibrate"],
    run: async (a, call) => {
      if (a.calibrate) await call("POST /api/lending/quiet/calibrate", {});
      const { calibrate: _c, ...rest } = a;
      if (Object.keys(rest).length) await call("POST /api/lending/quiet", rest);
      return call("GET /api/lending/quiet");
    },
  },
  {
    name: "set_ai_limits",
    mcp: "bitpull_set_ai_limits",
    description: "Set how much AI work this computer does for others: maximum requests and tokens per day, week and month (null = no limit).",
    level: "change",
    input: z.object({ day: Limit.optional(), week: Limit.optional(), month: Limit.optional() }).strict(),
    routes: ["POST /api/settings"],
    current: (a, s) => pick(s.lending?.aiLimits, Object.keys(a)),
    undo: (_a, before) => ({ action: "set_ai_limits", args: before }),
    run: async (limits, call) => {
      const current = (await call("GET /api/status")).lending.aiLimits;
      return call("POST /api/settings", { lending: { aiLimits: { ...current, ...limits } } });
    },
  },
  {
    name: "pause_lending",
    mcp: "bitpull_pause_lending",
    description: "Pause lending at once (a running job is handed to another computer) or resume it.",
    level: "change",
    input: z.object({ paused: z.boolean() }).strict(),
    routes: ["POST /api/pause"],
    exposes: (a) => a.paused === false,
    current: (_a, s) => ({ paused: !!s.lending?.paused }),
    undo: (_a, before) => ({ action: "pause_lending", args: before }),
    run: (a, call) => call("POST /api/pause", a),
  },
  {
    name: "authorize_folder",
    mcp: "bitpull_authorize_folder",
    description: "Let BitPull read a folder of this computer, needed before preparing or publishing it.",
    level: "change",
    input: z.object({ path }).strict(),
    routes: ["POST /api/folders"],
    exposes: () => true,
    undo: (a) => ({ action: "remove_folder", args: { path: a.path } }),
    run: (a, call) => call("POST /api/folders", a),
  },
  {
    name: "remove_folder",
    description: "Stop BitPull reading a folder.",
    level: "change",
    input: z.object({ path }).strict(),
    routes: ["POST /api/folders/remove"],
    run: (a, call) => call("POST /api/folders/remove", a),
  },
  {
    name: "add_model_folder",
    description: "Add a folder, for example on an external disk, where group models are saved.",
    level: "change",
    input: z.object({ path }).strict(),
    routes: ["POST /api/model-folders"],
    undo: (a) => ({ action: "remove_model_folder", args: { path: a.path } }),
    run: (a, call) => call("POST /api/model-folders", a),
  },
  {
    name: "remove_model_folder",
    description: "Stop saving group models in a folder.",
    level: "change",
    input: z.object({ path }).strict(),
    routes: ["POST /api/model-folders/remove"],
    undo: (a) => ({ action: "add_model_folder", args: { path: a.path } }),
    run: (a, call) => call("POST /api/model-folders/remove", a),
  },
  {
    name: "install",
    mcp: "bitpull_install",
    description: "Install what lending needs. docker/ollama: downloads the official installer and opens it; the person completes it on screen. lemonade: installs the engine for images, speech and music into BitPull.",
    level: "change",
    input: z.object({ tool: z.enum(["docker", "ollama", "lemonade"]) }).strict(),
    routes: ["POST /api/setup/download"],
    exposes: () => true,
    run: (a, call) => call("POST /api/setup/download", { id: a.tool }),
  },
  {
    name: "start_app",
    mcp: "bitpull_start_app",
    description: "Start Docker or Ollama when installed but not running. For Docker it waits until the engine answers, restarts Docker Desktop if it is stuck, and returns running true/false: tell the person what it returns.",
    level: "change",
    input: z.object({ app: z.enum(["docker", "ollama"]) }).strict(),
    routes: ["POST /api/setup/start"],
    run: (a, call) => call("POST /api/setup/start", { id: a.app }),
  },
  {
    name: "download_model",
    mcp: "bitpull_download_model",
    description: "Download an open AI model so this computer can lend it. Check free disk space and memory first.",
    level: "change",
    input: z.object({ model: z.string().min(1).max(100) }).strict(),
    routes: ["POST /api/setup/pull"],
    run: (a, call) => call("POST /api/setup/pull", a),
  },
  {
    name: "recheck_setup",
    description: "Look again for Docker, Ollama and the sandbox.",
    level: "change",
    input: None,
    routes: ["POST /api/setup/recheck"],
    run: (_a, call) => call("POST /api/setup/recheck", {}),
  },
  {
    name: "check_updates",
    mcp: "bitpull_check_updates",
    description: "Ask the app to check for a newer version and install it now (the app restarts).",
    level: "change",
    input: None,
    routes: ["POST /api/update"],
    run: (_a, call) => call("POST /api/update", {}),
  },
  {
    name: "auto_update",
    mcp: "bitpull_auto_update",
    description: "Turn on or off the desktop app installing new versions by itself when BitPull is not in use. Off: the person is told of a new version and installs it when they want.",
    level: "change",
    input: z.object({ on: z.boolean() }).strict(),
    routes: ["POST /api/update/auto"],
    run: (a, call) => call("POST /api/update/auto", a),
  },
  {
    name: "connect_tool",
    description: "Connect an AI tool on this computer to BitPull.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(60) }).strict(),
    routes: ["POST /api/integrations/connect"],
    exposes: () => true,
    run: (a, call) => call("POST /api/integrations/connect", a),
  },
  {
    name: "set_language",
    description: "Change the language of the app.",
    level: "change",
    input: z.object({ language: z.string().min(2).max(5) }).strict(),
    routes: ["POST /api/language"],
    current: (_a, s) => ({ language: s.language ?? null }),
    undo: (_a, before) => (before.language ? { action: "set_language", args: before } : null),
    run: (a, call) => call("POST /api/language", a),
  },
  {
    name: "start_group",
    description: "Start a model on the person's computers in their network. Optional custom: a GGUF of Hugging Face, for the person's own use.",
    level: "change",
    input: z.object({ model: z.string().min(1).max(200), custom: z.object({ repo: z.string().min(1).max(200), file: z.string().min(1).max(300) }).strict().optional() }).strict(),
    routes: ["POST /api/groups"],
    run: (a, call) => call("POST /api/groups", a),
  },
  {
    name: "stop_group",
    description: "Stop the model running on the person's computers and free its memory.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(60).optional() }).strict(),
    routes: ["POST /api/groups/stop", "GET /api/groups"],
    run: async (a, call) => call("POST /api/groups/stop", { id: await firstGroup(call, a.id) }),
  },
  {
    name: "share_group",
    description: "Offer the group's model to people outside the group (shared: true, the default while it runs) or keep it private (shared: false). Only the person who made the group can change it, and keeping it private needs the Pro or Max plan.",
    level: "change",
    input: z.object({ shared: z.boolean(), id: z.string().min(1).max(60).optional() }).strict(),
    routes: ["POST /api/groups/share", "GET /api/groups"],
    exposes: (a) => a.shared === true,
    undo: (a) => ({ action: "share_group", args: { ...a, shared: !a.shared } }),
    run: async (a, call) => call("POST /api/groups/share", { id: await firstGroup(call, a.id), shared: a.shared }),
  },
  {
    name: "set_network",
    mcp: false,
    description: "Add one of the person's own computers to their network, or remove it.",
    level: "change",
    input: z.object({ computer: z.string().min(1).max(100), inNetwork: z.boolean() }).strict(),
    routes: ["POST /api/network"],
    exposes: (a) => a.inNetwork === true,
    undo: (a) => ({ action: "set_network", args: { ...a, inNetwork: !a.inNetwork } }),
    run: (a, call) => call("POST /api/network", { id: a.computer, inNetwork: a.inNetwork }),
  },
  {
    name: "prepare_publish",
    mcp: false,
    description: "Prepare the description of an authorised folder, before publishing it.",
    level: "change",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/draft"],
    run: (a, call) => call("POST /api/draft", a),
  },
  {
    name: "publish_repo",
    mcp: false,
    description: "Publish an authorised folder to the network: its files become public.",
    level: "change",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/publish"],
    exposes: () => true,
    run: (a, call) => call("POST /api/publish", a),
  },
  {
    name: "remove_repo",
    description: "Stop publishing a repository.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(100) }).strict(),
    routes: ["POST /api/repos/remove"],
    exposes: () => true,
    run: (a, call) => call("POST /api/repos/remove", a),
  },

  // ---- scheduled tasks: reminders, and prompts a model answers at a time -------------------------------
  read("schedule", "Scheduled tasks on this computer (reminders, and prompts a model answers at a set time), with their next run, last result and unread notifications.", "GET /api/schedule"),
  {
    name: "schedule_save",
    description:
      "Create a scheduled task, or change one (give its id). kind \"reminder\" only notifies the person (free); kind \"run\" has a model answer the prompt at that time and saves the answer as a new chat (a paid model costs credits each time). when: {type:\"once\",at:<ms since 1970>} | {type:\"hourly\",minute} | {type:\"daily\",time:\"HH:MM\"} | {type:\"weekdays\",time} | {type:\"weekly\",day:0-6,time}, in this computer's time zone. Tasks run while the BitPull app is open; a missed one runs when it opens.",
    level: "change",
    input: TaskInput.partial().extend({ id: z.string().uuid().optional().describe("The task to change; omit to create one") }).strict(),
    routes: ["POST /api/schedule/save"],
    run: (a, call) => call("POST /api/schedule/save", a),
  },
  {
    name: "schedule_delete",
    description: "Delete a scheduled task for good: it never runs again (chats it already saved stay). To pause or change it use schedule_save with its id.",
    level: "change",
    input: z.object({ id: z.string().uuid().describe("The task's id, from the list of tasks") }).strict(),
    routes: ["POST /api/schedule/delete"],
    run: (a, call) => call("POST /api/schedule/delete", a),
  },
  {
    name: "schedule_run",
    description: "Run a scheduled task now, once, without changing its times (a \"run\" task with a paid model costs credits).",
    level: "change",
    input: z.object({ id: z.string().uuid() }).strict(),
    routes: ["POST /api/schedule/run"],
    run: (a, call) => call("POST /api/schedule/run", a),
  },

  // ---- sites: new site, publishing on the person's own accounts, databases ---------------------------
  {
    name: "open_preview",
    description: "Show a site running on this computer (for example http://localhost:5173) in the app's preview, beside the chat and in Projects. Only local addresses.",
    level: "read",
    input: z.object({ url: z.string().min(1).max(2000) }).strict(),
    routes: ["POST /api/preview/open"],
    run: (a, call) => call("POST /api/preview/open", a),
    mcp: false,
  },
  read("site_accounts", "Hosting and database accounts connected on this computer (Cloudflare, Vercel, Supabase, Neon, Upstash), without their keys.", "GET /api/accounts"),
  read("my_sites", "Every site the person published from this computer (folder, provider, address, date) and the sites BitPull hosts for the account, with the date a site without a plan will be deleted.", "GET /api/sites/mine"),
  read("hosted_sites", "The person's sites hosted by BitPull itself (address, size, status) and whether BitPull hosting is available.", "GET /api/hosting"),
  {
    name: "unpublish_site",
    description: "Take a site folder that BitPull hosts off the internet (its files stay in the folder; it can be published again). The person confirms.",
    level: "sensitive",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/hosting/remove"],
    run: (a, call) => call("POST /api/hosting/remove", a),
  },
  {
    name: "site_domain_add",
    description:
      "Put the person's own domain (e.g. www.example.com) on a published site: give the site's folder, or `site` for a BitPull-hosted site published elsewhere (its name from my_sites). Returns the DNS records the person must create at their domain registrar (type, name, value) and the status: dns (waiting for those records), certificate, active, needs_zone (Cloudflare: add the domain to their Cloudflare account first), error.",
    level: "change",
    input: z.object({ folder: path.optional(), site: z.string().max(80).optional(), hostname: z.string().min(3).max(300).describe("The domain, e.g. www.example.com") }).strict(),
    routes: ["POST /api/sites/domain/add"],
    run: (a, call) => call("POST /api/sites/domain/add", a),
  },
  {
    name: "site_domain_check",
    description: "Where a site's own domain stands now (dns, certificate, active, needs_zone, error) and the records still to create. Same folder/site as site_domain_add.",
    level: "read",
    input: z.object({ folder: path.optional(), site: z.string().max(80).optional(), hostname: z.string().min(3).max(300) }).strict(),
    routes: ["POST /api/sites/domain/check"],
    run: (a, call) => call("POST /api/sites/domain/check", a),
  },
  {
    name: "site_domain_remove",
    description: "Take the person's own domain off a published site (the site stays online at its own address). The person confirms.",
    level: "sensitive",
    input: z.object({ folder: path.optional(), site: z.string().max(80).optional(), hostname: z.string().min(3).max(300) }).strict(),
    routes: ["POST /api/sites/domain/remove"],
    run: (a, call) => call("POST /api/sites/domain/remove", a),
  },
  {
    name: "site_versions",
    description:
      "The versions of a published site, newest first, from the provider's own history (Cloudflare keeps the last 100 Worker versions; Vercel its production deployments): id, date, published by BitPull or something else, size when known, and which one is live. Give the site's folder, or `site` for a BitPull-hosted site published elsewhere (its name from my_sites).",
    level: "read",
    input: z.object({ folder: path.optional(), site: z.string().max(80).optional(), limit: z.number().int().min(1).max(20).optional().describe("How many versions (default 10)") }).strict(),
    routes: ["POST /api/sites/versions"],
    run: (a, call) => call("POST /api/sites/versions", a),
  },
  {
    name: "site_rollback",
    description:
      "Put an earlier version of a published site back online (its id from site_versions). The site keeps its address and its own domains; publishing the folder again later puts the current files online as usual. On Vercel's free plan only the previous production version can come back.",
    level: "change",
    input: z.object({ folder: path.optional(), site: z.string().max(80).optional(), version: z.string().min(1).max(80).describe("The version's id from site_versions") }).strict(),
    routes: ["POST /api/sites/rollback"],
    run: (a, call) => call("POST /api/sites/rollback", a),
  },
  {
    name: "start_preview",
    description: "Start the preview of a site folder with no command: BitPull finds what it is (plain HTML, Node.js, Python with Django, Flask, FastAPI or Streamlit, PHP), installs what it needs (Node.js, uv and Python, the packages) and starts it. Returns a job; follow it with preview_job until it gives the address or an error with the program's last lines.",
    level: "sensitive",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/preview/auto"],
    run: (a, call) => call("POST /api/preview/auto", a),
  },
  {
    name: "preview_job",
    description: "How a preview started with start_preview is going: step, percent, address when ready, or the error and the program's last lines.",
    level: "read",
    input: z.object({ id: z.string().max(100) }).strict(),
    routes: ["POST /api/preview/auto/job"],
    run: (a, call) => call("POST /api/preview/auto/job", a),
  },
  {
    name: "site_info",
    description: "Where a site folder is published (address) and which databases it has, plus the connected accounts.",
    level: "read",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/sites/info"],
    run: (a, call) => call("POST /api/sites/info", a),
  },
  {
    name: "site_job",
    description: "Progress of a publication or of a database being created: its lines, and the result (address, variables, claim link).",
    level: "read",
    input: z.object({ id: z.string().uuid() }).strict(),
    routes: ["POST /api/sites/job"],
    run: (a, call) => call("POST /api/sites/job", a),
  },
  // ---- files, as an AI installed on the computer works with them (owner's request, 2026-11-28) ----------
  // Only inside folders the person authorised; secret files (.env, keys) are never read. Reading runs at once,
  // writing waits for the person unless Auto is on, deleting always waits.
  {
    name: "list_files",
    description: "List a folder inside an authorised folder (folder: an authorised folder's name; path: relative, default the root).",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(4000), path: z.string().max(2000).optional() }).strict(),
    routes: ["POST /api/ws/tree"],
    mcp: false,
    run: (a, call) => call("POST /api/ws/tree", a),
  },
  {
    name: "read_file",
    description: "Read a text file inside an authorised folder (path relative to the folder). Secret files are refused.",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(4000), path: z.string().min(1).max(2000) }).strict(),
    routes: ["POST /api/ws/read"],
    mcp: false,
    resultChars: 40_000,
    // The editor opens secret files for the person; the AI never reads them (keys, .env, passwords).
    run: async (a, call) => {
      if (isSecretPath(a.path)) return { path: a.path, refused: "secret file: never read by the AI" };
      const r = (await call("POST /api/ws/read", a)) as { secret?: boolean; text?: string | null };
      if (r.secret) return { path: a.path, refused: "secret file: never read by the AI" };
      return { ...r, text: typeof r.text === "string" ? maskSecrets(r.text) : r.text };
    },
  },
  {
    name: "search_files",
    description: "Search the text of the files of an authorised folder (names: true to search file names instead).",
    level: "read",
    input: z.object({ folder: z.string().min(1).max(4000), query: z.string().min(1).max(500), names: z.boolean().optional() }).strict(),
    routes: ["POST /api/ws/search"],
    mcp: false,
    resultChars: 20_000,
    run: async (a, call) => {
      const r = (await call("POST /api/ws/search", a)) as { results?: { path: string; text?: string }[] };
      return { ...r, results: (r.results ?? []).filter((x) => !isSecretPath(x.path)).map((x) => (x.text ? { ...x, text: maskSecrets(x.text) } : x)) };
    },
  },
  {
    name: "write_file",
    description: "Write a whole text file inside an authorised folder (created if missing; the old content stays in the local history). The person confirms it unless Auto is on.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), path: z.string().min(1).max(2000), content: z.string().max(2_000_000) }).strict(),
    routes: ["POST /api/ws/write"],
    mcp: false,
    run: (a, call) => call("POST /api/ws/write", { ...a, force: true }),
  },
  {
    name: "rename_file",
    description: "Rename or move a file or folder inside an authorised folder.",
    level: "change",
    input: z.object({ folder: z.string().min(1).max(4000), from: z.string().min(1).max(2000), to: z.string().min(1).max(2000) }).strict(),
    routes: ["POST /api/ws/rename"],
    mcp: false,
    run: (a, call) => call("POST /api/ws/rename", a),
  },
  {
    name: "delete_file",
    description: "Delete a file or folder inside an authorised folder (a text file is kept in the local history first). Always confirmed by the person.",
    level: "sensitive",
    input: z.object({ folder: z.string().min(1).max(4000), path: z.string().min(1).max(2000) }).strict(),
    routes: ["POST /api/ws/delete"],
    mcp: false,
    run: (a, call) => call("POST /api/ws/delete", a),
  },
  // ---- the person's browser, through BitPull's extension (owner's request, 2026-11-28) -------------------
  // A site is read or used only after the person allowed it (browser_allow_site, always a click). Clicks and
  // keys that could send, buy or publish stop for the person's click even under a grant; passwords and card
  // numbers are never typed; captchas are never solved.
  // The chat's web and apps (chattools.ts, 2026-12-29): told to the model only when the person turned them on in "+".
  {
    name: "web_search",
    description: "Search the web.",
    level: "read",
    input: z.object({ query: z.string().min(1).max(300) }).strict(),
    routes: [],
    mcp: false,
    run: async () => { throw new Error("only inside a chat"); },
  },
  {
    name: "web_read",
    description: "Read a page of the search results.",
    level: "read",
    input: z.object({ url: z.string().min(8).max(2000) }).strict(),
    routes: [],
    mcp: false,
    run: async () => { throw new Error("only inside a chat"); },
  },
  {
    name: "use_app",
    description: "Use a tool of an app the person connected.",
    level: "sensitive",
    input: z.object({ server: z.string().min(1).max(100), tool: z.string().min(1).max(200), args: z.record(z.string(), z.unknown()).optional() }).strict(),
    routes: ["POST /api/chat/app"],
    mcp: false,
    resultChars: 12_000,
    run: (a, call) => call("POST /api/chat/app", a),
  },
  {
    name: "browser_status",
    description: "Whether the person's browser is joined (BitPull's extension) and which sites the AI may use there.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["GET /api/browser"],
    mcp: false,
    run: async (_a, call) => {
      const v = (await call("GET /api/browser")) as { linked: boolean; connected: boolean; sites: string[] };
      return { linked: v.linked, connected: v.connected, sites: v.sites };
    },
  },
  {
    name: "browser_tabs",
    description: "List the tabs open in the person's browser (id, title, address).",
    level: "read",
    input: z.object({}).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    run: (_a, call) => call("POST /api/browser/command", { cmd: "tabs" }),
  },
  {
    name: "browser_allow_site",
    description: "Ask the person to let the AI read and act on a site in their browser (e.g. \"https://example.com\"). Needed once per site, before reading or using it.",
    level: "sensitive",
    input: z.object({ site: z.string().min(3).max(300) }).strict(),
    routes: ["POST /api/browser/sites/allow"],
    mcp: false,
    undo: (a) => ({ action: "browser_forget_site", args: { site: a.site } }),
    run: (a, call) => call("POST /api/browser/sites/allow", a),
  },
  {
    name: "browser_forget_site",
    description: "Take back the AI's permission on a site of the browser.",
    level: "change",
    input: z.object({ site: z.string().min(3).max(300) }).strict(),
    routes: ["POST /api/browser/sites/remove"],
    mcp: false,
    run: (a, call) => call("POST /api/browser/sites/remove", a),
  },
  {
    name: "browser_open",
    description: "Open an address of an allowed site in the person's browser, in BitPull's own tab (or in tab, a tab id from browser_tabs). Then browser_read it.",
    level: "change",
    input: z.object({ url: z.string().min(4).max(2000), tab: z.number().int().optional() }).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    feedback: true,
    run: (a, call) => call("POST /api/browser/command", { cmd: "open", ...a }),
  },
  {
    name: "browser_read",
    description: "Read the page of a tab (BitPull's own tab by default) on an allowed site: its text and its buttons, links and fields, each with a ref to use in browser_click and browser_type.",
    level: "read",
    input: z.object({ tab: z.number().int().optional() }).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    resultChars: 30_000,
    run: (a, call) => call("POST /api/browser/command", { cmd: "read", ...a }),
  },
  {
    name: "browser_click",
    description: "Click an element of the page (ref from browser_read). A click that could send, buy, publish or delete waits for the person.",
    level: "change",
    input: z.object({ ref: z.string().min(1).max(20), tab: z.number().int().optional() }).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    feedback: true,
    describe: async (a, call) => ((await call("POST /api/browser/command", { cmd: "click", ...a, dry: true }).catch(() => null)) as { result?: { what?: string } } | null)?.result?.what ?? null,
    run: (a, call, how) => call("POST /api/browser/command", { cmd: "click", ...a, person: how === "click" }),
  },
  {
    name: "browser_type",
    description: "Type text into a field of the page (ref from browser_read); submit: true presses Enter after it (that waits for the person). Never passwords or card numbers.",
    level: "change",
    input: z.object({ ref: z.string().min(1).max(20), text: z.string().max(5000), submit: z.boolean().optional(), tab: z.number().int().optional() }).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    feedback: true,
    describe: async (a, call) => ((await call("POST /api/browser/command", { cmd: "type", ...a, dry: true }).catch(() => null)) as { result?: { what?: string } } | null)?.result?.what ?? null,
    run: (a, call, how) => call("POST /api/browser/command", { cmd: "type", ...a, person: how === "click" }),
  },
  {
    name: "browser_key",
    description: "Press a key in the page (Enter, Tab, Escape, ArrowDown, ArrowUp, PageDown, PageUp). Enter in a form waits for the person.",
    level: "change",
    input: z.object({ key: z.enum(["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "PageDown", "PageUp", "Home", "End", "Backspace"]), tab: z.number().int().optional() }).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    feedback: true,
    describe: async (a, call) => ((await call("POST /api/browser/command", { cmd: "key", ...a, dry: true }).catch(() => null)) as { result?: { what?: string } } | null)?.result?.what ?? null,
    run: (a, call, how) => call("POST /api/browser/command", { cmd: "key", ...a, person: how === "click" }),
  },
  {
    name: "browser_scroll",
    description: "Scroll the page down (dy > 0) or up (dy < 0) by that many pixels, then browser_read again.",
    level: "read",
    input: z.object({ dy: z.number().int().min(-20000).max(20000), tab: z.number().int().optional() }).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    run: (a, call) => call("POST /api/browser/command", { cmd: "scroll", ...a }),
  },
  {
    name: "browser_back",
    description: "Go back one page in a tab.",
    level: "read",
    input: z.object({ tab: z.number().int().optional() }).strict(),
    routes: ["POST /api/browser/command"],
    mcp: false,
    run: (a, call) => call("POST /api/browser/command", { cmd: "back", ...a }),
  },
  // ---- pages the chat's AI writes, tested by itself (2026-11-30) -----------------------------------------
  // The page runs in the chat's preview without an origin: it reaches nothing of the app, the computer or the
  // person's accounts. Looking is reading; a click or typing is a change, like any other (the person's click,
  // Auto, or the task's permission).
  {
    name: "chat_page_show",
    description: "Show a web page or app you wrote (complete HTML, with its CSS and JavaScript) in the preview beside the chat, then look at it: returns its text with numbered elements ([n]) and what its console printed. Use it to test a page before giving it to the person; after a fix, show it again. Needs the app's chat open on this computer.",
    level: "read",
    input: z.object({ html: z.string().min(1).max(500_000) }).strict(),
    routes: ["POST /api/chat-page/show"],
    mcp: false,
    resultChars: 20_000,
    run: (a, call) => call("POST /api/chat-page/show", { html: a.html }),
  },
  {
    name: "chat_page_look",
    description: "Look at the page open in the chat's preview: its text, buttons, links and fields, each with a number ([n]) for chat_page_click and chat_page_type, and new console messages.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["POST /api/chat-page/command"],
    mcp: false,
    resultChars: 20_000,
    run: (_a, call) => call("POST /api/chat-page/command", { cmd: "look" }),
  },
  {
    name: "chat_page_scroll",
    description: "Scroll the page of the chat's preview (direction up or down, or to the element ref), then see it again.",
    level: "read",
    input: z.object({ direction: z.enum(["up", "down"]).optional(), ref: z.number().int().min(1).max(10_000).optional() }).strict(),
    routes: ["POST /api/chat-page/command"],
    mcp: false,
    resultChars: 20_000,
    run: (a, call) => call("POST /api/chat-page/command", { cmd: "scroll", ...a }),
  },
  {
    name: "chat_page_console",
    description: "What the page of the chat's preview printed: console messages, JavaScript errors, failed requests.",
    level: "read",
    input: z.object({}).strict(),
    routes: ["POST /api/chat-page/console"],
    mcp: false,
    run: (_a, call) => call("POST /api/chat-page/console"),
  },
  {
    name: "chat_page_click",
    description: "Click an element of the page in the chat's preview (ref from chat_page_look); returns the page after the click and its new console messages.",
    level: "change",
    input: z.object({ ref: z.number().int().min(1).max(10_000) }).strict(),
    routes: ["POST /api/chat-page/command"],
    mcp: false,
    feedback: true,
    resultChars: 20_000,
    run: (a, call) => call("POST /api/chat-page/command", { cmd: "click", ref: a.ref }),
  },
  {
    name: "chat_page_type",
    description: "Type text into a field of the page in the chat's preview (ref from chat_page_look); enter: true presses Enter after it. Returns the page after it and its new console messages.",
    level: "change",
    input: z.object({ ref: z.number().int().min(1).max(10_000), text: z.string().max(5000), enter: z.boolean().optional() }).strict(),
    routes: ["POST /api/chat-page/command"],
    mcp: false,
    feedback: true,
    resultChars: 20_000,
    run: (a, call) => call("POST /api/chat-page/command", { cmd: "type", ...a }),
  },
  {
    name: "grant_task_permission",
    description: "Ask the person, with one click, for the permission to read, write and run the commands needed for the current task without asking each time (scope \"task\": this conversation; \"folder\": always in that authorised folder). Propose it when the person says they give that permission. Money, publishing, signing out and sudo still ask.",
    level: "sensitive",
    input: z.object({ scope: z.enum(["task", "folder"]), folder: z.string().min(1).max(4000).optional() }).strict(),
    routes: [],
    mcp: false,
    // Done by the assistant itself on the person's click (it knows which conversation it is).
    run: async () => ({ ok: true }),
  },
  {
    name: "run_command",
    description:
      "Run a shell command on this computer, to check or fix something (e.g. docker info, docker ps, git status, npm install). The person sees the exact command and confirms it every time; its output comes back to you. Optional folder: an authorised folder to run it in (default: the home folder). Prefer read-only commands first; never ask for passwords.",
    level: "sensitive",
    input: z.object({ command: z.string().min(1).max(2000), folder: z.string().max(1000).optional() }).strict(),
    routes: ["POST /api/computer/run"],
    // AI apps with their own shell (Claude Code, Codex…) do not need it through BitPull.
    mcp: false,
    feedback: true,
    run: (a, call) => call("POST /api/computer/run", a),
  },
  {
    name: "new_project",
    description: "Create a new project in a folder that does not exist yet (in ~/BitPull Projects unless a parent folder is given), with a git repository if asked, and authorise it for BitPull.",
    level: "change",
    input: z.object({ name: z.string().min(1).max(80), parent: z.string().max(1000).optional(), git: z.boolean().optional() }).strict(),
    routes: ["POST /api/projects/create"],
    run: (a, call) => call("POST /api/projects/create", a),
  },
  // Projects' agents, from the chat, Volo and the AIs outside (owner, 2026-12-23). Starting one or writing to it waits for
  // the person, unless they already asked for it (consent.ts): it may cost credits and its model reads the folder. What the agent itself asks stays in Projects.
  read("project_agents", "The agents in Projects and on the Video page: folder, model, mode, title and state (running, waiting for the person, done).", "GET /api/projects"),
  {
    name: "project_agent_start",
    description: "Start an agent in Projects on a folder authorised in BitPull (code, a website, a Blender film made with video_new…) with a request in plain words. It works in the background: it reads and writes the files, runs commands, and can use every function of BitPull. model: an id from chat_models; paid: true for a paid model (credits). mode: edits (default: asks before commands), ask, auto, plan. The person approves the start in the app. Follow it with project_agent_status.",
    level: "change",
    input: z.object({ folder: path, request: z.string().min(1).max(20_000).describe("What the agent has to do, in plain words"), model: z.string().min(1).max(200).describe("A model's id, from chat_models"), paid: z.boolean().optional().describe("true for a paid model (credits); left out, a model of the person's own computers"), mode: z.enum(["ask", "edits", "auto", "plan"]).optional().describe("edits (default): asks before commands; ask: before every change; auto; plan: only a plan") }).strict(),
    exposes: () => true,
    routes: ["POST /api/projects/open", "POST /api/projects/send"],
    run: async ({ request, ...a }, call, how) => {
      // The person's yes to this step says which model reads the folder.
      const s = await call("POST /api/projects/open", { mode: "edits", ...a, placement: a.paid ? "auto" : "mine", background: true, remoteConfirmed: true });
      await call("POST /api/projects/send", { id: s.id, text: request, byAi: how !== "click" });
      return { id: s.id, status: "running", where: "Projects" };
    },
  },
  {
    name: "project_agent_status",
    description: "How an agent of Projects is going (id from project_agents): its state, its last messages, steps and credits used, and what it is asking the person, who answers in Projects.",
    level: "read",
    input: z.object({ id: z.string().min(1).max(80) }).strict(),
    routes: ["POST /api/projects/state"],
    run: async ({ id }, call) => {
      const s = await call("POST /api/projects/state", { id });
      return { id, title: s.title, status: s.status, mode: s.mode, used: s.used, waitingFor: s.pending ? { type: s.pending.type, what: s.pending.command ?? s.pending.tool ?? s.pending.path ?? null } : null, last: s.events.slice(-12).map((e: { kind: string; text?: string; action?: string; code?: string }) => ({ kind: e.kind, ...(e.action ? { action: e.action } : {}), ...(e.code ? { code: e.code } : {}), text: String(e.text ?? "").slice(-1500) })) };
    },
  },
  {
    name: "project_agent_message",
    description: "Write to an agent of Projects that is not working now (id): it goes on with the new request, in the same conversation. The person approves it in the app.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(80), request: z.string().min(1).max(20_000).describe("What the agent has to do, in plain words") }).strict(),
    exposes: () => true,
    routes: ["POST /api/projects/send"],
    run: async ({ id, request }, call, how) => (await call("POST /api/projects/send", { id, text: request, byAi: how !== "click" }), { id, status: "running" }),
  },
  {
    name: "project_agent_stop",
    description: "Stop an agent of Projects (id). What it already did stays.",
    level: "change",
    input: z.object({ id: z.string().min(1).max(80) }).strict(),
    routes: ["POST /api/projects/stop"],
    run: async ({ id }, call) => (await call("POST /api/projects/stop", { id }), { id, stopped: true }),
  },
  {
    name: "new_site",
    description: "Create a new website project in ~/BitPull Sites (plain HTML, React, \"app\": React with sign-up (email, Google, GitHub), sign-in and a database on the person's own Supabase account, with Row Level Security, or \"mobile\": a phone app with Expo, opened on the person's phone with Expo Go, not published to app stores), authorise its folder and return it with a first request for the coding agent.",
    level: "change",
    input: z.object({ name: z.string().min(1).max(80), description: z.string().max(4000).optional(), template: z.enum(["static", "react", "vue", "svelte", "nextjs", "astro", "app", "mobile", "fullstack", "fullstack-python", "php"]).optional().describe("vue, svelte, nextjs (static export), astro: a site with that framework. php: a PHP site with SQLite, published on a machine BitPull rents for the person (always on, bought credits by the hour, price shown before publishing). fullstack-python: the same with the server in Python (Cloudflare Python Workers, standard library only). fullstack: React with its backend included in BitPull's hosting (server code, SQL database, files, sign-in with email/password, Google or GitHub) and no account to create anywhere; published only on BitPull's hosting"), from: z.enum(["screenshot", "figma"]).optional().describe("figma: rebuild a Figma design (needs the Figma connector, see connectors); screenshot: the person attaches the picture to the first message in Projects"), figma: z.string().max(600).optional().describe("The Figma link, with from=figma"), starter: z.enum(["landing", "portfolio", "blog", "restaurant", "shop", "booking", "dashboard", "saas", "linkinbio", "event", "docs", "todo", "phoneapp"]).optional().describe("A starting point of the gallery: sets the template and a precise brief; description adds the person's own details") }).strict(),
    routes: ["POST /api/sites/new"],
    run: (a, call) => call("POST /api/sites/new", a),
  },
  {
    name: "connect_account_page",
    description: "Open the provider's page where the person creates a key for BitPull (Cloudflare opens with the right permission already chosen). The person then pastes the key in the app: never ask for it or type it yourself.",
    level: "sensitive",
    input: z.object({ provider: z.enum(["cloudflare", "vercel", "supabase", "neon", "upstash"]) }).strict(),
    routes: ["POST /api/accounts/page"],
    run: (a, call) => call("POST /api/accounts/page", a),
  },
  {
    name: "disconnect_account",
    description: "Forget a connected hosting or database account on this computer (the key is deleted here; sites already published stay online).",
    level: "change",
    input: z.object({ provider: z.enum(["cloudflare", "vercel", "supabase", "neon", "upstash"]) }).strict(),
    routes: ["POST /api/accounts/disconnect"],
    run: (a, call) => call("POST /api/accounts/disconnect", a),
  },
  {
    name: "community_templates",
    description: "Community templates: projects other BitPull users published for anyone to copy (title, description, kind, live address, copies). q: words to search.",
    level: "read",
    input: z.object({ q: z.string().max(80).optional() }).strict(),
    routes: ["POST /api/templates/search"],
    run: (a, call) => call("POST /api/templates/search", a),
  },
  {
    name: "web_projects",
    description: "Projects the person made with \"Crea con BitPull\" in a browser or on a phone (same account): id, name, kind (site or app with sign-in and database), the hosted site if published, last change. Personal projects by default; workspace: the id of a shared workspace (listed in `workspaces`) for its projects.",
    level: "read",
    input: z.object({ workspace: z.string().uuid().optional().describe("A shared workspace's id, from `workspaces` in a previous answer") }).strict(),
    routes: ["POST /api/web-projects"],
    run: (a, call) => call("POST /api/web-projects", a),
  },
  {
    name: "web_project_open",
    description: "Bring a project made with Crea con BitPull (browser or phone, personal or of a shared workspace) to this computer: a new folder in ~/BitPull Sites (authorised) with all its files and its conversation (.bitpull/web-chat.md), and a first request for the coding agent. The folder then stays in sync with the browser both ways while BitPull runs (see web_project_sync).",
    level: "change",
    input: z.object({ id: z.string().uuid() }).strict(),
    routes: ["POST /api/web-projects/open"],
    run: (a, call) => call("POST /api/web-projects/open", a),
  },
  {
    name: "web_project_sync",
    description: "Two-way sync between folders opened from Crea con BitPull and the browser: without arguments, each linked folder with its state (on/off, last sync, a conflict). folder + on: turn \"Sync with the browser\" on or off for it. folder + now: sync it now. folder + conflictSeen: close a conflict notice (when both sides changed the same file, the computer's copy is kept as a version \"From the computer\" in the browser and in .bitpull/sync-conflicts/ here; the folder keeps the browser's files). Secret files (.env, .dev.vars, keys), dependencies and build output are never sent.",
    level: "change",
    input: z
      .object({ folder: path.optional(), on: z.boolean().optional(), now: z.boolean().optional(), conflictSeen: z.boolean().optional() })
      .strict(),
    routes: ["POST /api/web-sync", "POST /api/web-sync/set", "POST /api/web-sync/now", "POST /api/web-sync/conflict-ok"],
    run: (a, call) => {
      if (a.folder && a.on !== undefined) return call("POST /api/web-sync/set", { folder: a.folder, on: a.on });
      if (a.folder && a.conflictSeen) return call("POST /api/web-sync/conflict-ok", { folder: a.folder });
      if (a.now) return call("POST /api/web-sync/now", a.folder ? { folder: a.folder } : {});
      return call("POST /api/web-sync");
    },
  },
  {
    name: "template_copy",
    description: "Copy a community template into a new folder in ~/BitPull Sites (authorised), with a first request for the coding agent.",
    level: "change",
    input: z.object({ id: z.string().uuid(), name: z.string().max(80).optional() }).strict(),
    routes: ["POST /api/templates/copy"],
    run: (a, call) => call("POST /api/templates/copy", a),
  },
  {
    name: "template_publish",
    description: "Publish one of the person's project folders as a community template others can copy: the sources only (no installed packages, builds, .env or key files), after a security check that must find nothing serious. Public: the person confirms.",
    level: "sensitive",
    input: z.object({ folder: path, title: z.string().min(3).max(80), description: z.string().min(10).max(600), liveUrl: z.string().url().max(300).optional() }).strict(),
    routes: ["POST /api/templates/publish"],
    run: (a, call) => call("POST /api/templates/publish", a),
  },
  {
    name: "use_machine",
    description: "Set a site folder to be published on BitPull with its own server, on a machine BitPull rents for the person (always on, bought credits by the hour: say the price from php_machine_quote first). Recognises Node.js (package.json with a start script, Next.js with server pages included), Python (requirements.txt with main.py, app.py or a Procfile), Ruby (config.ru or app.rb), Go (go.mod) and PHP; the server must listen on the PORT variable and keep its data in the folder of the BITPULL_DATA variable. A start.sh or a Procfile's web line says how to start anything else. Writes \"machine\" in bitpull.json; then use publish_site with provider bitpull.",
    level: "change",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/sites/machine-use"],
    run: (a, call) => call("POST /api/sites/machine-use", a),
  },
  read("php_machine_quote", "What a machine for an app with its own server (PHP, Node.js, Python, Ruby, Go) costs on BitPull's hosting (always on, bought credits): credits per hour and per month, and the person's bought credits.", "POST /api/sites/machine-quote"),
  {
    name: "site_stats",
    description: "Visit statistics of a site the person published from a folder (a small script BitPull adds to the pages; no cookies, no IP kept, Do Not Track respected): views and visitors per day, top pages, referring sites, and whether the counter is on. days: 1–365 (default 30).",
    level: "read",
    input: z.object({ folder: path, days: z.number().int().min(1).max(365).optional() }).strict(),
    routes: ["POST /api/sites/stats"],
    run: (a, call) => call("POST /api/sites/stats", a),
  },
  {
    name: "site_stats_switch",
    description: "Turn the visit counter of a folder's site on or off; it applies from the next publication.",
    level: "change",
    input: z.object({ folder: path, on: z.boolean() }).strict(),
    routes: ["POST /api/sites/stats"],
    run: (a, call) => call("POST /api/sites/stats", a),
  },
  {
    name: "site_security_check",
    description: "The security check BitPull runs before publishing, on a folder now: secret keys in files, secret names in public variables (VITE_, NEXT_PUBLIC_…), Supabase tables without Row Level Security, policies open to everyone, source maps, packages with high or critical vulnerabilities (npm audit). Each finding: level block or warn, code, file and line; secrets are never shown in full.",
    level: "read",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/sites/check"],
    run: (a, call) => call("POST /api/sites/check", a),
  },
  {
    name: "publish_site",
    description: "Publish a site folder: provider \"bitpull\" hosts it on BitPull itself with no other account (free, from the person's BitPull login; plan limits on the number of sites), \"cloudflare\" or \"vercel\" on the person's own account (builds it first when it has a build step). Before uploading, a security check runs (secret keys in the files visitors download, secret names in VITE_/NEXT_PUBLIC_ variables, Supabase tables without Row Level Security, .git published, vulnerable packages): a blocking problem stops the job with security_check_failed and the list; fix them (only the person can choose to publish anyway, in the app). Puts it on the internet: the person confirms. Returns the job; follow it with site_job until it gives the address.",
    level: "sensitive",
    input: z.object({ folder: path, provider: z.enum(["bitpull", "cloudflare", "vercel"]) }).strict(),
    routes: ["POST /api/sites/publish"],
    run: (a, call) => call("POST /api/sites/publish", a),
  },
  {
    name: "create_site_service",
    description: "Create a database (Supabase or Neon) or Redis (Upstash) for a site folder, on the person's connected account, or with instant: true a free temporary one the person claims (Neon, Upstash; deleted after 72 hours unless claimed). Its address and keys go to the folder's .env.local; only their names are returned.",
    level: "sensitive",
    input: z.object({ folder: path, provider: z.enum(["supabase", "neon", "upstash"]), instant: z.boolean().optional() }).strict(),
    routes: ["POST /api/sites/service"],
    run: (a, call) => call("POST /api/sites/service", a),
  },
  {
    name: "claim_database",
    description: "Open a new link to claim the temporary Neon database of a site folder into the person's own Neon account (each link lasts 15 minutes).",
    level: "sensitive",
    input: z.object({ folder: path }).strict(),
    routes: ["POST /api/sites/claim"],
    run: (a, call) => call("POST /api/sites/claim", a),
  },

  // ---- only ever the person: the AI can open the page, the last step stays theirs ----------------------
  {
    name: "open_payment_page",
    description: "Open the secure payment page for a plan or a recharge. The person pays there, or not.",
    level: "sensitive",
    input: z.object({ product: z.enum(["base", "pro", "max", "recharge"]), amountEur: z.number().int().min(5).max(500).optional() }).strict(),
    routes: ["POST /api/checkout", "POST /api/open"],
    run: async (a, call) => {
      const { url } = await call("POST /api/checkout", a);
      return call("POST /api/open", { url });
    },
  },
  {
    name: "open_account_page",
    description: "Open the account page on the website, where the person manages password, plan and access.",
    level: "sensitive",
    input: None,
    routes: ["POST /api/open"],
    run: (_a, call) => call("POST /api/open", { url: "https://bitpull.cloud/account" }),
  },
];

/** Routes no AI reaches, each with its reason. A new route must be an action or be listed here. */
export const NOT_FOR_AI: Record<string, string> = {
  "POST /api/connectors/account/save": "A service's keys are typed by the person in Connectors, never by an AI (it would see them).",
  "POST /api/connectors/account/remove": "Only the person disconnects a service: it takes its keys away from every project and site using them.",
  "GET /api/approvals": "The person's own approvals, shown in the app: an AI waits for them, it never sees or answers them.",
  "POST /api/approvals/request": "Only the MCP server asks, for a step that needs the person's click; never an action of its own.",
  "POST /api/approvals/wait": "Only the MCP server waits for the person's answer; never an action of its own.",
  "POST /api/approvals/answer": "The person's click.",
  "GET /api/remote/requests": "Browsers asking to use this computer: shown to the person, never to an AI.",
  "POST /api/remote/requests/answer": "Only the person allows a browser to use this computer (an AI that could do it would open the computer to anyone).",
  "POST /api/skills/read": "The page's skill editor reads the files; the AI writes with skill_save.",
  "GET /api/skills/share": "The Skills page's switch: whether BitPull's skills are linked into Claude Code, Codex and other agents.",
  "POST /api/skills/share": "The person's own switch on the Skills page: it changes other programs' folders, so only the person turns it.",
  "POST /api/skills/improve": "The person's \"Improve with AI\" button: the improvement is shown to them before saving.",
  "POST /api/skills/unpublish": "Taking a skill back from the catalog: the person's own choice, in the Skills page.",
  "GET /api/skills/mine": "The person's published skills, for the Skills page.",
  "POST /api/skills/rate": "The person's own stars for a skill they installed, given in the Skills page.",
  "GET /api/skills/ratings": "The stars the person gave, shown in the Skills page.",
  "POST /api/skills/report": "Reporting a skill to BitPull is the person's own judgement, in the Skills page.",
  "POST /api/skills/item": "The Skills page's detail view of a catalog skill (skills_search covers the AI).",
  "POST /api/skills/check-updates": "Runs by itself every 12 hours; skill_update updates one.",
  "POST /api/skills/update-preview": "The Skills page shows an update's differences to the person before they take it.",
  "POST /api/kaggle/connect": "The Kaggle token is the person's own, typed by them in the guided window after reading Kaggle's limits, and kept on this computer.",
  "POST /api/kaggle/use": "Which of their Kaggle accounts to use is the person's own choice: an AI that could change it would get round Kaggle's weekly limit.",
  "POST /api/kaggle/disconnect": "Only the person disconnects their Kaggle account.",
  "POST /api/kaggle/test": "The person's \"Try it\" button after connecting; an assistant runs real work with kaggle_run.",
  "POST /api/kaggle/forget": "Tidying the list of runs, in the panel.",
  "POST /api/lab/token": "The Hugging Face token is the person's own, typed by them in the Models tab and kept on this computer.",
  "POST /api/hooks/service-secret": "Pasting Slack's or Linear's signing secret is the person's own step, in Projects › Agents.",
  "POST /api/hooks/approve": "Approving an agent file again after it changed is the person's own reading, in Projects › Agents.",
  "GET /api/chats/answering": "Which chats are still waiting for an answer: for the page that shows them.",
  "POST /api/voice/natural": "The page's spoken conversation: which natural voices this computer has.",
  "POST /api/voice/natural/install": "The person installs the natural voices from the voice menu (install_tool covers installs for an AI).",
  "POST /api/voice/speak": "Reads an answer aloud for the page's spoken conversation; an AI makes speech with the tts task.",
  "GET /api/rented/status": "The model picker's view of the rented GPUs started from this computer.",
  "POST /api/rented/start": "Starting a rented GPU spends the person's bought credits: their own choice, in the model picker (an AI asks with rented: true and checks the price first).",
  "POST /api/rented/stop": "Cancelling a rented GPU's start, from the model picker.",
  "POST /api/rented/leave": "Leaving a rented GPU (its minutes stop), from the model picker: the person's own button.",
  "GET /api/rented/unrestricted": "Whether the person turned 18+ models on: their own choice, shown in the model picker.",
  "POST /api/rented/unrestricted": "Only the person turns 18+ models on, confirming they are an adult and accepting the rules: never an AI.",
  "POST /api/ui/window-theme": "The page's own colours for the window's bar; not a setting.",
  "POST /api/voice/mic-reset": "The person's own microphone permission, asked again after they refused it.",
  "POST /api/voice/mic-settings": "Opens the system's microphone settings for the person.",
  "POST /api/pc/list": "The person browsing their own computer from their page (a phone's Choose a file); an AI uses list_files and read_file in the authorised folders.",
  "POST /api/pc/read": "The person attaching a file of their computer from their page; an AI uses read_file in the authorised folders.",
  "GET /api/usage-stats": "Sending anonymous usage statistics is the person's own choice: only they turn it on or off, in the panel.",
  "POST /api/usage-stats": "Sending anonymous usage statistics is the person's own choice: only they turn it on or off, in the panel.",
  "POST /api/accounts/connect": "The person pastes their own key for a hosting or database account in the app: an AI never handles those keys.",
  "GET /api/preview/state": "The preview's state, for the editor's page; AIs read the page itself with the bitpull_preview MCP tool and the agent's look action.",
  "POST /api/preview/phone": "The QR code the person scans with Expo Go on their own phone; an AI tells them to press On the phone.",
  "POST /api/preview/alive": "The editor's page checking, after a restart, whether a project's site still answers before starting it again; AIs open previews with the preview_open action of bitpull_preview.",
  "POST /api/preview/snippet": "Shows a page the model wrote in the chat: the person's click on its Preview button.",
  "POST /api/chat-page/state": "The chat's own preview asking which page to show; the AI shows one with chat_page_show.",
  "POST /api/preview/command": "Reached through the preview_* MCP tools (look, click, type, scroll, screenshot) and the agent's own actions.",
  "POST /api/preview/logs": "Read by the preview_* MCP tools, which add the page's new errors to their answers.",
  "POST /api/preview/serve": "Starting a server is a command on the computer: the person's click in the editor, or the agent's serve action with its approvals.",
  "POST /api/preview/stop": "Stopping a server is the person's click in the editor's preview.",
  "GET /api/ws/ports": "Ports of the person's own servers, shown in their editor: read-only, and nothing an AI should act on.",
  "POST /api/logout": "Logging out is the person's own step.",
  "GET /api/account": "The app's own check of the account behind the page (the cover when it is not confirmed).",
  "POST /api/relogin": "Logging in again is the person's own step, approved on the website.",
  "POST /api/docker/memory": "Raising Docker's memory restarts Docker Desktop: only after the person's click in the panel.",
  "POST /api/video/media/pc": "A file of the computer the person chose by hand from their phone; an AI adds files with media_add.",
  "POST /api/video/studio/picture": "Small pictures for the Video page's own lists.",
  "POST /api/video/studio/sync": "Whether files leave this computer by themselves is only the person's choice.",
  "POST /api/video/studio/estimate": "The Video page's own time estimate; an AI uses video_resources.",
  "GET /api/video/studio/prefs": "The person's remembered choice for the Video page.",
  "POST /api/video/studio/start": "Starting the Video page's AI is the person's click: it is an AI itself, paid in credits.",
  "POST /api/video/studio/state": "The Video page reading its own chat.",
  "POST /api/video/studio/send": "The person's own message in the Video page's chat.",
  "POST /api/video/studio/answer": "The person's yes or no to the Video page's AI.",
  "POST /api/video/studio/stop": "Only the person stops the Video page's AI.",
  "POST /api/video/live": "The page drawing the live preview; an AI reads video_status, in few words.",
  "POST /api/video/studio/continue": "The person's own click on Continue or Go ahead.",
  "GET /api/agents": "The pages' own list of every agent; an AI uses project_agents, schedule and cloud_agents, which say more.",
  "POST /api/video/engine": "The person's own choice on the Video page; an AI gives engine to video_render, which remembers it.",
  "POST /api/video/studio/models": "The list of models of the Video page's own menu.",
  "POST /api/video/studio/model": "Which model works on a video, and is paid, is the person's choice.",
  "POST /api/projects/model": "Which model works in a conversation, and is paid, is the person's choice.",
  "POST /api/video/studio/place": "Where a video is made is the person's choice.",
  "GET /api/assets/categories": "Counts for the filters of the Resources page; the AI searches with video_assets_search.",
  "POST /api/assets/previews": "The pictures are made when a resource is published (video_asset_publish); the button only shows them again first.",
  "POST /api/assets/unpublish": "Taking a published resource out of the shared list is the person's decision, by hand.",
  "POST /api/assets/remove": "Deleting a resource from this computer is the person's decision, by hand.",
  "POST /api/assets/report": "A report is the person's own judgement of someone else's work: never sent by an AI.",
  "POST /api/open": "Any web address: the AI reaches only the two pages above.",
  "POST /api/ask": "A question to a model, not a setting.",
  "POST /api/chat": "The conversation itself.",
  "POST /api/chat/cancel": "The conversation itself.",
  "GET /api/teams": "Shared groups show other people and their computers: the person reads them in the panel.",
  "POST /api/teams": "Making a group of people is the person's own step.",
  "POST /api/teams/join": "Joining other people's computers is the person's own step.",
  "POST /api/teams/offer": "Offering a computer to other people is the person's own step.",
  "POST /api/teams/lending": "A group's lending is the person's own step.",
  "POST /api/video/media/upload": "Files dropped or chosen on the Video page by the person; an AI adds files with media_add.",
  "GET /api/video/file": "Pictures, sounds and videos shown on the Video page; an AI reads the files themselves.",
  "POST /api/lending/notice-seen": "The notice that lending is on is read by the person; an AI turns lending off with set_lending_rules.",
  "POST /api/teams/invite": "Invitations go to people the person chooses.",
  "POST /api/teams/leave": "Leaving or removing people is the person's own step.",
  "POST /api/teams/start": "It uses other people's computers: the person starts it.",
  "POST /api/teams/rules": "A group's rules: the person who manages it decides them.",
  "POST /api/teams/role": "Who manages a group: the person who made it decides.",
  "POST /api/teams/sso": "A group's company login: managed by the person in the panel.",
  "POST /api/teams/sso/save": "A group's company login: it holds a client secret the person pastes.",
  "POST /api/teams/memory": "A group's rules for the AI: read and changed by the people in the panel.",
  "POST /api/teams/memory/add": "A group's rules for the AI: written by the people in the panel.",
  "POST /api/teams/memory/approve": "A group's rules for the AI: approved by its creator or an administrator.",
  "POST /api/teams/memory/remove": "A group's rules for the AI: removed by the people in the panel.",
  "POST /api/teams/sso/save-saml": "A group's company login with SAML: IT pastes its identity provider's addresses and certificate.",
  "POST /api/teams/sso/verify": "A group's company login: managed by the person in the panel.",
  "POST /api/teams/sso/remove": "A group's company login: managed by the person in the panel.",
  "POST /api/teams/sso/required": "A group's company login: managed by the person in the panel.",
  "POST /api/teams/sso/scim-token": "A secret for the company's directory: made by the person in the panel.",
  "POST /api/teams/join-sso": "Joining a group offers one of the person's computers: their own step.",
  "POST /api/teams/audit": "A group's activity log: for the people who manage it, in the panel.",
  "POST /api/teams/usage": "A group's usage: for the people who manage it, in the panel.",
  "POST /api/teams/seats": "Paying for seats is the person's own step.",
  "GET /api/computer": "Using the computer is shown and set by the person in the panel only.",
  "POST /api/computer": "Turning on BitPull using the computer, or choosing who sees the screen, is the person's own choice: never an AI's.",
  "GET /api/rating": "Whether the panel may ask the person how they find BitPull: the panel's own question.",
  "POST /api/rating": "The person's own rating of BitPull, given by them in the panel: never by an AI.",
  "GET /api/computer/circle": "Whether the desktop app shows the blue circle of Volo on Windows and Linux: asked by the app itself.",
  "GET /api/computer/apps": "The list of open apps for the person's own request on Windows and Linux: shown in the panel only.",
  "POST /api/computer/task": "A request that acts in the person's apps on Windows and Linux is written by the person in the panel, never started by an AI.",
  "POST /api/computer/task/stop": "Stopping the person's own request is a button in the panel.",
  "POST /api/ui/session": "Lets the page load its own files; not a setting.",
  "GET /api/projects/docs": "Projects' own list, shown in its @ menu.",
  "POST /api/projects/agents": "Projects' own list of agent files.",
  "POST /api/projects/agents/new": "Projects' own button: writes a first agent file the person edits.",
  "POST /api/projects/agents/start": "Projects have their own approvals.",
  "GET /api/hooks": "The person's webhooks, shown in Projects.",
  "POST /api/hooks/new": "A webhook lets others start an agent here: the person's own step.",
  "POST /api/hooks/remove": "The person's webhooks, managed in Projects.",
  "POST /api/projects/docs/add": "Projects' own setting: the person adds documentation there.",
  "POST /api/projects/docs/remove": "Projects' own setting: the person removes documentation there.",
  "GET /api/ide/vscode": "A setting of the person's editor.",
  "POST /api/ide/vscode/start": "A setting of the person's editor.",
  "POST /api/ide/vscode/settings": "A setting of the person's editor.",
  "POST /api/ide/vscode/command": "The editor's own link to VS Code, not an action.",
  "POST /api/ide/vscode/events": "The editor's own link to VS Code, not an action.",
  "POST /api/ide/vscode/model": "The editor's own link to VS Code, not an action.",
  "POST /api/ide/vscode/theme": "The editor's own link to VS Code, not an action.",
  "POST /api/update/seen": "The person has read a notice.",
  "GET /api/update/safe": "Asked by the desktop app before it installs an update; not for an AI.",
  "POST /api/ide/vscode/drop": "The editor's own link to VS Code, not an action.",
  "POST /api/ide/vscode/import/preview": "A setting of the person's editor.",
  "POST /api/ide/vscode/import": "Installs extensions that run code: the person's own step.",
  "GET /api/ide/lsp": "A setting of the person's editor.",
  "POST /api/ide/lsp": "A setting of the person's editor.",
  "GET /api/ide/import": "A setting of the person's editor.",
  "POST /api/ide/import/preview": "A setting of the person's editor.",
  "GET /api/ide/completion": "A setting of the person's editor.",
  "POST /api/ide/completion": "A setting of the person's editor.",
  "POST /api/ide/completion/install": "A setting of the person's editor.",
  "POST /api/lab/examples": "The person's documents, chosen by them in the training window; the AI trains with lab_train.",
  "POST /api/lab/places": "The training window's second step; the AI has lab_quote.",
  "POST /api/lab/compare": "The person tries the new version against the old one.",
  "GET /api/lab/discover": "The first page of the Models tab; the AI has setup, lab_search and lab_files.",
  "POST /api/connectors/google-setup": "Google's page where the person makes their own client.",
  "POST /api/connectors/google-client": "The person's own Google client, pasted by them.",
  "GET /api/chat/tools": "The switches of the chat's + menu.",
  "POST /api/chat/search-key": "The person's own key, pasted by them.",
  "GET /api/ide/search": "The state of a notice in the chat; the AI is told by find_code itself.",
  "POST /api/ide/search/on": "The button of a notice in the chat; the AI has start_app and download_model.",
  "POST /api/ide/complete": "The editor's own typing help, not an action.",
  "POST /api/ide/next-edit": "The editor's own Tab suggestion, not an action.",
  "POST /api/projects/shell": "A command the person types with \"!\": never the model's.",
  "POST /api/projects/compact": "The conversation itself.",
  "POST /api/projects/export": "The person saving their own conversation as a file.",
  "POST /api/projects/pr-description": "A pull request description for the person's Git panel, copied by them; AIs write it with their own model.",
  "POST /api/cloud/snapshot/delete": "The person deleting one of their saved cloud environments from their page.",
  "POST /api/projects/autopilot": "The person starting a pull request's autopilot from their Git panel; it pushes to GitHub with their account.",
  "POST /api/projects/autopilot/list": "The person following their pull request autopilots.",
  "POST /api/projects/autopilot/stop": "The person stopping a pull request autopilot.",
  "POST /api/projects/best-of": "The person sending one request to several models at once from their page (Best of N); AIs start one agent at a time.",
  "POST /api/projects/best-of/list": "The person comparing the agents of a Best of N on their page.",
  "POST /api/projects/best-of/pick": "The person choosing which agent's work to keep; the others are discarded.",
  "POST /api/terminal/suggest": "Cmd+K in the person's own terminal: the command is only written on their line, never run.",
  "POST /api/stats": "The person's own statistics, shown on their page (/usage); kept on this computer only.",
  "POST /api/projects/aside": "The conversation itself.",
  "POST /api/projects/rename": "The conversation itself.",
  "POST /api/projects/context": "The conversation itself.",
  "POST /api/quick/commands": "The composer's own menu.",
  "POST /api/quick/expand": "The composer's own commands, run by the person.",
  "POST /api/quick/trust": "Lets a project's custom command run its commands: only the person says yes.",
  "GET /api/quick/keymap": "The composer's own keys.",
  "GET /api/icon-themes": "The editor's file icon themes: how files look, not a setting of the app.",
  "POST /api/extensions/search": "The editor's extensions: the person browses them.",
  "GET /api/extensions/installed": "The editor's extensions.",
  "POST /api/extensions/install": "Downloads an extension: only the person decides.",
  "POST /api/extensions/uninstall": "Removes an extension: only the person decides.",
  "GET /api/extensions/contributions": "The editor's extensions.",
  "POST /api/extensions/theme": "The editor's colour themes.",
  "POST /api/mcp/search": "Integrations: only the person browses and adds them.",
  "POST /api/connectors/address": "Connectors by address, with a key: only the person adds them.",
  "GET /api/collab": "Working together: only the person shares a folder or joins one.",
  "POST /api/collab/share": "Working together: only the person shares a folder with other people.",
  "POST /api/collab/join": "Working together: only the person joins someone else's folder.",
  "POST /api/collab/stop": "Working together: only the person stops sharing.",
  "POST /api/collab/approve": "Working together: only the person lets a guest in.",
  "POST /api/collab/do": "Working together: the shared editor of the person.",
  "POST /api/collab/events": "Working together: the shared editor of the person.",
  "GET /api/mcp": "Integrations: only the person manages them.",
  "POST /api/mcp/add": "Adds an integration with the person's keys: only the person does it.",
  "POST /api/mcp/update": "Integrations: only the person changes them.",
  "POST /api/mcp/test": "Integrations: only the person tests them.",
  "POST /api/debug/configs": "Run and Debug: the person's own debugging, never an AI's.",
  "POST /api/debug/start": "Run and Debug: runs the person's program; only the person starts it.",
  "POST /api/debug/state": "Run and Debug: the person's own debugging.",
  "POST /api/debug/action": "Run and Debug: the person's own debugging.",
  "POST /api/debug/breakpoints": "Run and Debug: the person's own debugging.",
  "POST /api/debug/scopes": "Run and Debug: the person's own debugging.",
  "POST /api/debug/variables": "Run and Debug: the person's own debugging.",
  "POST /api/debug/evaluate": "Run and Debug: evaluates code in the person's program; only the person does it.",
  "POST /api/drop": "What the person drops on the app's window, told by the desktop app.",
  "POST /api/terminal/file": "A file the person picks for their own terminal: only the person does it.",
  "POST /api/drop/folder": "Authorising a dropped folder is the person's click in the window that asks.",
  "GET /api/chats": "Saved conversations stay in the page.",
  "POST /api/chats/groups/save": "Saved conversations stay in the page.",
  "POST /api/chats/groups/delete": "Saved conversations stay in the page.",
  "POST /api/chats/move": "Saved conversations stay in the page.",
  "POST /api/schedule/seen": "The person reading their own notifications.",
  "GET /api/voice": "The person's microphone, used only by their own click.",
  "POST /api/voice/transcribe": "The person's microphone, used only by their own click.",
  "POST /api/chats/get": "Saved conversations stay in the page.",
  "POST /api/chats/save": "Saved conversations stay in the page.",
  "POST /api/chats/delete": "Saved conversations stay in the page.",
  "GET /api/assistant": "The rule itself: an AI must never change who confirms.",
  "POST /api/assistant/settings": "The rule itself: an AI must never change who confirms.",
  "POST /api/assistant/confirm": "The person's click.",
  "POST /api/assistant/reject": "The person's click.",
  "POST /api/assistant/undo": "The person's click.",
  "POST /api/assistant/grants": "The person's own consent: given and taken back only by them.",
  "POST /api/update/later": "The person's own reminder.",
  "POST /api/update/occasion": "The person's own reminder.",
  "POST /api/browser/approve": "Joining a browser is the person's own click, after comparing the code.",
  "POST /api/browser/deny": "Joining a browser is the person's own click, after comparing the code.",
  "POST /api/browser/unlink": "Joining a browser is the person's own click, after comparing the code.",
  "POST /api/browser/show-extension": "Installing the extension is the person's own doing, in their browser.",
  "POST /api/assistant/revoke": "The person's own consent: given and taken back only by them.",
  "GET /api/projects/log": "Projects have their own approvals.",
  "POST /api/projects/restore-points": "Projects' own list of restore points.",
  "POST /api/projects/restore": "Going back is the person's own click.",
  "POST /api/projects/commit-message": "Projects' own button: the person writes or keeps the message.",
  "POST /api/projects/resolve-conflict": "Projects' own button: the person sees the result and accepts it.",
  "POST /api/projects/mode": "Projects have their own approvals.",
  "GET /api/projects/subagents": "Projects' own setting: which models sub-agents work with.",
  "POST /api/projects/subagents": "Projects' own setting: the person chooses which models sub-agents work with.",
  "POST /api/projects/limits": "Projects have their own approvals.",
  "POST /api/projects/approve": "Projects have their own approvals.",
  "POST /api/projects/continue": "Projects have their own approvals.",
  "POST /api/projects/original": "Projects have their own approvals.",
  "POST /api/projects/edit-selection": "Projects have their own approvals.",
  "POST /api/ws/create": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/add-files": "The person adding files of their computer to their project by hand (also from their phone); an AI writes files with its own tools in the authorised folders.",
  "POST /api/ws/upload": "The person adding a file from their page (a phone's photo) to their project by hand; an AI writes files with its own tools.",
  "POST /api/ws/git/status": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/diff": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/stage": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/unstage": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/commit": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/push": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/problems": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/hosting/remove-site": "The panel's own button for a BitPull site no folder here knows; an AI takes a site offline with unpublish_site, which the person confirms.",
  "POST /api/sites/forget": "Only tidies the panel's list after a site was deleted elsewhere; nothing for an AI to do.",
  "POST /api/ws/replace-text": "A text the person changed with their own double-click on the preview: it changes the site's file only by their action, never by an AI acting on the panel.",
  "POST /api/ws/image-place": "Where a picture the person chose with their own click on the preview goes: part of that gesture, like replace-text.",
  "POST /api/ws/replace-image": "A picture the person changed with their own click on the preview: an AI changes the project's files itself.",
  "POST /api/ws/history": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/version": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/preview": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/projects/undo": "Projects have their own approvals.",
  "POST /api/projects/close": "Projects have their own approvals.",
  "POST /api/projects/worktree/diff": "Projects have their own approvals.",
  "POST /api/projects/worktree/merge": "Projects have their own approvals.",
  "POST /api/projects/worktree/discard": "Projects have their own approvals.",
  "POST /api/projects/write": "Projects have their own approvals.",
  "GET /api/remote": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "POST /api/remote/settings": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "POST /api/remote/pair": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "POST /api/remote/remove": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "GET /api/cloud-copies": "What leaves this computer for BitPull's cloud is chosen only by the person, project by project: never by an AI.",
  "POST /api/cloud-copies": "What leaves this computer for BitPull's cloud is chosen only by the person, project by project: never by an AI.",
  "POST /api/cloud-copies/sync": "What leaves this computer for BitPull's cloud is chosen only by the person, project by project: never by an AI.",
  "POST /api/cloud-copies/adopt": "Only a cloud machine started by the person, with the key their phone gives it: never an AI.",
  "POST /api/cloud-copies/sync-all": "What leaves this computer for BitPull's cloud is chosen only by the person, project by project: never by an AI.",
  "GET /api/workspace": "The key of the person's saved work comes only from their own browser: never from an AI.",
  "POST /api/workspace/unlock": "The key of the person's saved work comes only from their own browser: never from an AI.",
  "GET /api/terminal": "The person's own terminal: an AI never opens it, turns it on or types in it.",
  "POST /api/terminal/settings": "The person's own terminal: an AI never opens it, turns it on or types in it.",
};

for (const a of APP_ACTIONS) appActionNames.add(a.name);
export const actionByName = (name: string) => APP_ACTIONS.find((a) => a.name === name);

/** What a task permission covers: the work on the computer. Never money, publishing, accounts or the app's rules. */
export const GRANTABLE = new Set(["write_file", "rename_file", "delete_file", "run_command", "browser_open", "browser_click", "browser_type", "browser_key", "chat_page_click", "chat_page_type"]);
/** A command that becomes the administrator always asks, whatever was granted. */
export const ELEVATED = /(^|[\s;&|(`])(sudo|doas|su|runas|pkexec)(\s|$)|Start-Process[^\n]*-Verb\s+RunAs/i;

export type Source = "own" | "paid" | "community";

/** The rule. Reading is free; a change needs a click unless Auto is on, and some things always do. */
export function decide(action: AppAction, args: unknown, source: Source, auto: boolean): "run" | "propose" {
  if (action.level === "read") return "run";
  if (action.level === "sensitive" || source === "community" || !auto || action.exposes?.(args)) return "propose";
  return "run";
}

/**
 * What an AI client connected through MCP (Claude Desktop, ChatGPT, Cursor…) may not do on its own: anything
 * sensitive, and anything that opens this computer or its files to others. Such a client may have been
 * tricked by a page or a file it read, so the person approves the step in the BitPull app first.
 */
export function mcpNeedsApproval(action: AppAction, args: unknown): boolean {
  if (action.level === "read") return false;
  if (action.level === "sensitive") return true;
  try {
    return action.exposes?.(args) === true;
  } catch {
    return true;
  }
}

export type ApprovalAnswer = "approve" | "deny" | "scripts";
export type ApprovalState = ApprovalAnswer | "pending" | "expired";

/** A step waiting for the person's click in the app, as the page shows it. */
export interface Approval {
  id: string;
  /** mcp: a tool an AI client called. template: the first start of a community template's code. */
  kind: "mcp" | "template";
  /** The action (its label in the app is act.<action>). */
  action?: string;
  /** What it was asked with, secrets masked, short. */
  args?: string;
  /** The AI client that asked, as it calls itself. */
  client?: string;
  folder?: string;
  title?: string;
  author?: string;
  created: number;
  expires: number;
}

/** Steps waiting for the person: each answered once, by a click in the app, or left to expire. */
export class ApprovalQueue {
  private items = new Map<string, { a: Approval; answer?: ApprovalAnswer; waiters: Set<() => void> }>();
  constructor(private now: () => number = Date.now) {}

  request(a: Omit<Approval, "id" | "created" | "expires">, ttlMs = 5 * 60_000): Approval {
    this.tidy();
    const created = this.now();
    const approval: Approval = { ...a, id: crypto.randomUUID(), created, expires: created + Math.max(1000, ttlMs) };
    if (approval.args && approval.args.length > 1500) approval.args = `${approval.args.slice(0, 1500)}…`;
    this.items.set(approval.id, { a: approval, waiters: new Set() });
    return approval;
  }

  /** What waits for an answer now, oldest first. */
  pending(): Approval[] {
    this.tidy();
    return [...this.items.values()].filter((x) => !x.answer && x.a.expires > this.now()).map((x) => x.a);
  }

  state(id: string): ApprovalState {
    const x = this.items.get(id);
    if (!x) return "expired";
    if (x.answer) return x.answer;
    return x.a.expires > this.now() ? "pending" : "expired";
  }

  /** The person's click. "scripts" is only for a template: run it, install scripts included. */
  answer(id: string, answer: unknown): { ok: true; answer: ApprovalAnswer } {
    const x = this.items.get(id);
    if (!x || x.answer || x.a.expires <= this.now()) throw new Error("approval_not_found");
    if (answer !== "approve" && answer !== "deny" && answer !== "scripts") throw new Error("invalid_request");
    x.answer = answer === "scripts" && x.a.kind !== "template" ? "approve" : answer;
    for (const w of x.waiters) w();
    return { ok: true, answer: x.answer };
  }

  /** The answer, or "pending" after `ms` (at most until it expires). */
  async wait(id: string, ms: number): Promise<ApprovalState> {
    const x = this.items.get(id);
    if (!x || this.state(id) !== "pending") return this.state(id);
    const left = Math.max(0, Math.min(ms, x.a.expires - this.now()));
    await new Promise<void>((done) => {
      const timer = setTimeout(finish, left);
      function finish() {
        clearTimeout(timer);
        x!.waiters.delete(finish);
        done();
      }
      x.waiters.add(finish);
    });
    return this.state(id);
  }

  private tidy() {
    const old = this.now() - 10 * 60_000;
    for (const [id, x] of this.items) if (x.a.expires < old) this.items.delete(id);
    while (this.items.size > 100) this.items.delete(this.items.keys().next().value!);
  }
}
