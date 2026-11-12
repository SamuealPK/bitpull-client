import { z } from "zod";
import { TaskInput } from "./schedule.js";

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
  run: (args: any, call: RouteCall) => Promise<unknown>;
  /** MCP tool name; false when a tool of its own already does this, even with the app closed. */
  mcp?: string | false;
  /** Opens this computer or its files to other people: never automatic. */
  exposes?: (args: any) => boolean;
  /** The values it would change, from the app's status. */
  current?: (args: any, status: any) => Record<string, unknown>;
  /** What puts things back, given the values before. */
  undo?: (args: any, before: Record<string, unknown>) => { action: string; args: unknown } | null;
}

const Limit = z.object({ requests: z.number().int().min(0).nullable(), tokens: z.number().int().min(0).nullable() }).strict();
const None = z.object({}).strict();
const path = z.string().min(1).max(1000).describe("Absolute path of the folder");

const LendingRules = z
  .object({
    enabled: z.boolean().optional().describe("Master switch for lending"),
    maxCpus: z.number().min(0.25).max(256).optional(),
    maxMemoryMb: z.number().int().min(256).max(4_194_304).optional(),
    gpu: z.enum(["none", "consumer", "high", "datacenter"]).optional().describe("GPU class lent, by video memory"),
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
const read = (name: string, description: string, route: string, mcp: string | false = `bitpull_${name}`): AppAction => ({ name, description, level: "read", input: None, routes: [route], mcp, run: (_a, call) => call(route) });

export const APP_ACTIONS: AppAction[] = [
  // ---- reading -----------------------------------------------------------------------------------
  read("app_status", "State of this computer: account, credits, lending rules, what it offers, folders, computers.", "GET /api/status", false),
  read("groups", "Groups of the person's computers and the models a group can run.", "GET /api/groups"),
  read("network", "The person's computers, and which are in their network.", "GET /api/network", false),
  read("chat_models", "Models that can really be used now, and why others cannot.", "GET /api/chat/models"),
  read("setup", "What lending needs on this computer, and what is installed.", "GET /api/setup", false),
  read("doctor", "Full check of this computer, with problems in plain words.", "GET /api/doctor", false),
  read("updates", "Installed and latest version of the app.", "GET /api/update"),
  read("integrations", "AI tools on this computer, and whether they use BitPull.", "GET /api/integrations"),
  read("language", "Language of the app.", "GET /api/language"),
  read("plans", "Plans and prices.", "GET /api/plans"),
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
    description: "Start Docker or Ollama when installed but not running.",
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
    description: "Delete a scheduled task.",
    level: "change",
    input: z.object({ id: z.string().uuid() }).strict(),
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
  {
    name: "new_site",
    description: "Create a new website project in ~/BitPull Sites (a small Vite site, or React), authorise its folder and return it with a first request for the coding agent.",
    level: "change",
    input: z.object({ name: z.string().min(1).max(80), description: z.string().max(4000).optional(), template: z.enum(["static", "react"]).optional() }).strict(),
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
    name: "publish_site",
    description: "Publish a site folder on the person's own Cloudflare or Vercel account (builds it first when it has a build step). Puts it on the internet: the person confirms. Returns the job; follow it with site_job until it gives the address.",
    level: "sensitive",
    input: z.object({ folder: path, provider: z.enum(["cloudflare", "vercel"]) }).strict(),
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
  "GET /api/usage-stats": "Sending anonymous usage statistics is the person's own choice: only they turn it on or off, in the panel.",
  "POST /api/usage-stats": "Sending anonymous usage statistics is the person's own choice: only they turn it on or off, in the panel.",
  "POST /api/accounts/connect": "The person pastes their own key for a hosting or database account in the app: an AI never handles those keys.",
  "GET /api/preview/state": "The preview's state, for the editor's page; AIs read the page itself with the preview_* MCP tools and the agent's look action.",
  "POST /api/preview/snippet": "Shows a page the model wrote in the chat: the person's click on its Preview button.",
  "POST /api/preview/command": "Reached through the preview_* MCP tools (look, click, type, scroll, screenshot) and the agent's own actions.",
  "POST /api/preview/logs": "Read by the preview_* MCP tools, which add the page's new errors to their answers.",
  "POST /api/preview/serve": "Starting a server is a command on the computer: the person's click in the editor, or the agent's serve action with its approvals.",
  "POST /api/preview/stop": "Stopping a server is the person's click in the editor's preview.",
  "GET /api/ws/ports": "Ports of the person's own servers, shown in their editor: read-only, and nothing an AI should act on.",
  "POST /api/logout": "Logging out is the person's own step.",
  "POST /api/open": "Any web address: the AI reaches only the two pages above.",
  "POST /api/ask": "A question to a model, not a setting.",
  "POST /api/chat": "The conversation itself.",
  "POST /api/chat/cancel": "The conversation itself.",
  "GET /api/teams": "Shared groups show other people and their computers: the person reads them in the panel.",
  "POST /api/teams": "Making a group of people is the person's own step.",
  "POST /api/teams/join": "Joining other people's computers is the person's own step.",
  "POST /api/teams/offer": "Offering a computer to other people is the person's own step.",
  "POST /api/teams/lending": "Lending is off until the person turns it on.",
  "POST /api/teams/invite": "Invitations go to people the person chooses.",
  "POST /api/teams/leave": "Leaving or removing people is the person's own step.",
  "POST /api/teams/start": "It uses other people's computers: the person starts it.",
  "POST /api/ui/session": "Lets the page load its own files; not a setting.",
  "POST /api/projects/shell": "A command the person types with \"!\": never the model's.",
  "POST /api/projects/compact": "The conversation itself.",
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
  "GET /api/projects": "Projects have their own approvals.",
  "GET /api/projects/log": "Projects have their own approvals.",
  "POST /api/projects/open": "Projects have their own approvals.",
  "POST /api/projects/state": "Projects have their own approvals.",
  "POST /api/projects/send": "Projects have their own approvals.",
  "POST /api/projects/mode": "Projects have their own approvals.",
  "POST /api/projects/limits": "Projects have their own approvals.",
  "POST /api/projects/approve": "Projects have their own approvals.",
  "POST /api/projects/continue": "Projects have their own approvals.",
  "POST /api/projects/stop": "Projects have their own approvals.",
  "POST /api/projects/original": "Projects have their own approvals.",
  "POST /api/projects/edit-selection": "Projects have their own approvals.",
  "POST /api/ws/tree": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/read": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/write": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/create": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/rename": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/delete": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/search": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/status": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/diff": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/stage": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/unstage": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/commit": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/git/push": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/problems": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/history": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/version": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/ws/preview": "The person's own editor, on their own folder: files and git change only by their click, never by an AI acting on the panel.",
  "POST /api/projects/undo": "Projects have their own approvals.",
  "POST /api/projects/close": "Projects have their own approvals.",
  "GET /api/remote": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "POST /api/remote/settings": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "POST /api/remote/pair": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "POST /api/remote/remove": "Phones are added and removed only by the person, on the computer itself: never by an AI.",
  "GET /api/terminal": "The person's own terminal: an AI never opens it, turns it on or types in it.",
  "POST /api/terminal/settings": "The person's own terminal: an AI never opens it, turns it on or types in it.",
};

export const actionByName = (name: string) => APP_ACTIONS.find((a) => a.name === name);

export type Source = "own" | "paid" | "community";

/** The rule. Reading is free; a change needs a click unless Auto is on, and some things always do. */
export function decide(action: AppAction, args: unknown, source: Source, auto: boolean): "run" | "propose" {
  if (action.level === "read") return "run";
  if (action.level === "sensitive" || source === "community" || !auto || action.exposes?.(args)) return "propose";
  return "run";
}
