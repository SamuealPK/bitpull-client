import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { APP_ACTIONS, mcpNeedsApproval } from "../src/actions.js";
import { ACTION_LINES, GROUP_INSTEAD, GROUP_RETURNS, PARAM_WORDS } from "../src/mcpdocs.js";
import { appActionOf, createMcpServer, MCP_GROUPS, MCP_INSTRUCTIONS, MCP_OLD_NAMES, MCP_STANDALONE, mcpToolNeedsApproval, type McpApprover } from "../src/mcp.js";

/** Every tool the MCP server listed up to 0.1.58: each must still be reachable. */
const OLD_TOOLS = [
      "ask_ai_model", "ask_group_model", "ask_open_model", "bitpull_add_model_folder", "bitpull_authorize_folder", "bitpull_chat_models", "bitpull_check_updates", "bitpull_claim_database", "bitpull_cloud_agent_message", "bitpull_cloud_agent_start", "bitpull_cloud_agent_status", "bitpull_cloud_agent_stop", "bitpull_cloud_agents", "bitpull_cloud_bring_back", "bitpull_cloud_github", "bitpull_cloud_quote", "bitpull_community_templates", "bitpull_connect_account_page", "bitpull_connect_tool", "bitpull_connector_add", "bitpull_connector_reconnect", "bitpull_connectors", "bitpull_create_site_service", "bitpull_disconnect_account", "bitpull_download_model", "bitpull_file_limits", "bitpull_group_preview", "bitpull_group_ready", "bitpull_group_reserve", "bitpull_groups", "bitpull_hosted_sites", "bitpull_hub_files", "bitpull_install", "bitpull_integrations", "bitpull_language", "bitpull_lend_for_a_while", "bitpull_login", "bitpull_logout", "bitpull_my_sites", "bitpull_network", "bitpull_new_project", "bitpull_project_agent_message", "bitpull_project_agent_start", "bitpull_project_agent_status", "bitpull_project_agent_stop", "bitpull_project_agents", "bitpull_new_site", "bitpull_mobile_stores", "bitpull_lora_train", "bitpull_open_account_page", "bitpull_open_payment_page", "bitpull_pause_lending", "bitpull_php_machine_quote", "bitpull_plans", "bitpull_preview_job", "bitpull_publish_site", "bitpull_recheck_setup", "bitpull_remove_folder", "bitpull_remove_model_folder", "bitpull_remove_repo", "bitpull_schedule", "bitpull_schedule_delete", "bitpull_schedule_run", "bitpull_schedule_save", "bitpull_search_hub", "bitpull_set_ai_limits", "bitpull_quiet_lending", "bitpull_set_language", "bitpull_set_lending_rules", "bitpull_set_network", "bitpull_setup_status", "bitpull_share_group", "bitpull_site_accounts", "bitpull_site_domain_add", "bitpull_site_domain_check", "bitpull_site_domain_remove", "bitpull_site_info", "bitpull_site_job", "bitpull_site_rollback", "bitpull_site_security_check", "bitpull_site_stats", "bitpull_site_stats_switch", "bitpull_site_versions", "bitpull_start_app", "bitpull_start_group", "bitpull_start_preview", "bitpull_status", "bitpull_stop_group", "bitpull_stop_lending_window", "bitpull_template_copy", "bitpull_template_publish", "bitpull_unpublish_site", "bitpull_updates", "bitpull_use_connector", "bitpull_videos", "bitpull_video_new", "bitpull_video_info", "bitpull_video_change", "bitpull_video_references", "bitpull_video_render", "bitpull_video_places", "bitpull_video_status", "bitpull_video_wait", "bitpull_video_stop", "bitpull_video_check", "bitpull_video_resources", "bitpull_video_assets_search", "bitpull_video_asset_info", "bitpull_video_asset_get", "bitpull_video_assets_mine", "bitpull_video_asset_use", "bitpull_video_asset_save", "bitpull_video_asset_publish", "bitpull_video_asset_rate", "bitpull_video_library_search", "bitpull_video_library_take", "bitpull_video_sounds_search", "bitpull_video_sound_take", "bitpull_video_voice", "bitpull_video_subtitles", "bitpull_video_web_export", "bitpull_video_brand", "bitpull_video_timeline", "bitpull_video_realistic", "bitpull_video_dub", "bitpull_video_check_ai_mark", "bitpull_video_model_from_pictures", "bitpull_video_publish_social", "bitpull_video_music", "bitpull_make_video", "bitpull_media_add", "bitpull_media_update", "bitpull_media_remove", "bitpull_web_project_open", "bitpull_web_project_sync", "bitpull_web_projects", "fetch_files", "generate_image_ai", "job_status", "list_ai_models", "list_group_models", "list_open_models", "my_balance", "prepare_publish", "preview_click", "preview_look", "preview_open", "preview_screenshot", "preview_scroll", "preview_type", "publish_repo", "read_manifest", "rented_gpu_quote", "bitpull_lab_models", "bitpull_lab_search", "bitpull_lab_files", "bitpull_lab_download", "bitpull_lab_train", "bitpull_lab_quote", "bitpull_lab_finish", "bitpull_lab_lend", "bitpull_lab_remove", "run_job", "save_job_files", "bitpull_cancel_job", "search_repos", "use_open_model",
      // Blender renders (0.1.60): new actions of bitpull_jobs, with the names they would have had as tools.
      "bitpull_render_plan", "bitpull_render", "bitpull_render_status", "bitpull_render_stop",
      // The person's own Kaggle account (0.1.67).
      "bitpull_kaggle", "bitpull_kaggle_connect", "bitpull_kaggle_run", "bitpull_kaggle_stop",
      // BitPull Studio (2026-12-19): paid models straight away, and the Director.
      "bitpull_video_studio", "bitpull_video_studio_status", "bitpull_video_director", "bitpull_video_audio",
      // All of Studio for a video, its tracks, and one library with the browser (2026-12-25).
      "bitpull_video_studio_tool", "bitpull_video_studio_take", "bitpull_video_mix", "bitpull_video_studio_library",
      // Automatic updates on or off (1.68.0).
      "bitpull_auto_update",
      // Leaving a rented GPU before its 10 quiet minutes (after 1.68.0).
      "rented_gpu_leave",
      // The project index, for other assistants too.
      "bitpull_find_code",
      // Apps with their own server on a rented machine (1.68.0).
      "bitpull_use_machine",
      // Models without refusals (1.68.0).
      "bitpull_lab_unfilter_places", "bitpull_lab_unfilter", "bitpull_lab_stop",
      // The engines of the open models (1.79.0).
      "bitpull_lab_watch", "bitpull_engines", "bitpull_engine_update",
      // BitPull Stretch, and the models on the disk (1.75.0).
      "bitpull_models_stored", "bitpull_models_remove", "bitpull_stretch_models", "bitpull_stretch_start", "bitpull_stretch_stop", "bitpull_stretch_lend",
];

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** A stand-in for the BitPull app: it records which routes the MCP server reached. */
async function fakeApp() {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "job-1", status: "running" }));
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  return { seen, port: (server.address() as AddressInfo).port };
}

async function mcpWith(port: number, approve?: McpApprover, extra: Record<string, unknown> = {}) {
  const home = mkdtempSync(join(tmpdir(), "bp-mcptools-home-"));
  const ctx: any = { config: { controlPort: port, controlToken: "local-control-token-1234567890", ...extra }, client: {}, save: async () => undefined, home };
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createMcpServer(ctx, { approve }).connect(serverSide);
  const ai = new Client({ name: "Some AI", version: "0.0.0" });
  await ai.connect(clientSide);
  return { ai, ctx, home };
}
const textOf = (r: any) => (r.content as { text: string }[])[0]!.text;

describe("MCP tools grouped by domain (from 0.1.59)", () => {
  it("lists at most 25 tools, none of the old grouped names, each action listed in its description", async () => {
    const { ai } = await mcpWith(1);
    const { tools } = await ai.listTools();
    expect(tools.length).toBeLessThanOrEqual(25);
    expect(tools.map((t) => t.name).sort()).toEqual([...MCP_STANDALONE, ...MCP_GROUPS.map((g) => g.tool)].sort());
    for (const g of MCP_GROUPS) {
      const tool = tools.find((t) => t.name === g.tool)!;
      const actions = (tool.inputSchema.properties as any).action.enum as string[];
      expect(actions.length, g.tool).toBe(g.old.length);
      for (const a of actions) expect(tool.description, `${g.tool} ${a}`).toMatch(new RegExp(`\\n- ${a}(\\([^)]*\\))?: `));
      // A grouped tool is read-only only when all its actions are.
      // Deleting or removing something is never presented as harmless.
      if (g.old.some((o) => /(^|_)(delete|remove|unpublish)(_|$)/.test(o))) expect(tool.annotations?.destructiveHint, g.tool).toBe(true);
      if (tool.annotations?.readOnlyHint) expect(g.old.every((o) => appActionOf(o)?.level !== "sensitive")).toBe(true);
    }
    // The instructions name only tools that exist.
    const names = new Set(tools.map((t) => t.name));
    for (const named of MCP_INSTRUCTIONS.match(/\bbitpull_[a-z_]+/g) ?? []) expect(names.has(named), named).toBe(true);
    await ai.close();
  });

  // What assistants and the catalogues that rate the server (Glama, LobeHub) read: nothing missing, nothing cut (2026-12-16).
  it("explains every parameter, cuts no line, and says what each grouped tool returns and which tool to use instead", async () => {
    const { ai } = await mcpWith(1);
    const { tools } = await ai.listTools();
    const names = new Set(tools.map((t) => t.name));
    const problems: string[] = [];
    for (const t of tools) {
      for (const [k, v] of Object.entries((t.inputSchema.properties ?? {}) as Record<string, { description?: string }>)) if (!v.description?.trim()) problems.push(`${t.name}.${k} has no description`);
      for (const line of t.description!.split("\n")) if (/…( \[waits[^\]]*\])?$/.test(line)) problems.push(`${t.name}: cut line: ${line.slice(0, 80)}`);
      for (const named of t.description!.match(/\b(?:bitpull|ask)_[a-z_]+[a-z]\b/g) ?? []) if (!names.has(named)) problems.push(`${t.name} names ${named}, which does not exist`);
    }
    for (const g of MCP_GROUPS) {
      const tool = tools.find((t) => t.name === g.tool)!;
      if (!GROUP_RETURNS[g.tool]) problems.push(`${g.tool} does not say what it returns`);
      if (!GROUP_INSTEAD[g.tool]) problems.push(`${g.tool} does not say which tool to use instead`);
      const params = Object.keys(tool.inputSchema.properties as object);
      for (const k of Object.keys(PARAM_WORDS[g.tool] ?? {})) if (!params.includes(k)) problems.push(`mcpdocs: ${g.tool} has no parameter ${k}`);
    }
    const old = new Set(MCP_GROUPS.flatMap((g) => g.old));
    for (const k of Object.keys(ACTION_LINES)) if (!old.has(k)) problems.push(`mcpdocs: no action ${k}`);
    expect(problems).toEqual([]);
    // A tool that can write files is never presented as read-only.
    expect(tools.find((t) => t.name === "job_status")!.annotations?.readOnlyHint).toBe(false);
    await ai.close();
  });

  it("searches the code by meaning only in folders the person authorised", async () => {
    const { ai } = await mcpWith(1, undefined, { folders: [] });
    const r = await ai.callTool({ name: "bitpull_projects", arguments: { action: "find_code", folder: "/etc", query: "passwords" } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("not authorised");
    await ai.close();
  });
  it("offers a quick guide and the list of actions as resources, with nothing personal", async () => {
    const { ai, home } = await mcpWith(1);
    expect((await ai.listResources()).resources.map((r) => r.uri).sort()).toEqual(["bitpull://actions", "bitpull://guide"]);
    const read = async (uri: string) => String((await ai.readResource({ uri })).contents.map((c) => ("text" in c ? c.text : ""))[0]);
    expect(await read("bitpull://guide")).toContain("https://bitpull.cloud/llms.txt");
    const actions = await read("bitpull://actions");
    for (const name of [...MCP_STANDALONE, ...MCP_GROUPS.map((g) => g.tool)]) expect(actions).toContain(name);
    for (const text of [actions, await read("bitpull://guide")]) expect(text).not.toMatch(new RegExp(`local-control-token|${home}`));
    await ai.close();
  });

  it("reaches every old tool through a tool and an action", async () => {
    const { ai } = await mcpWith(1);
    const tools = new Map((await ai.listTools()).tools.map((t) => [t.name, t]));
    expect(new Set(OLD_TOOLS).size).toBe(OLD_TOOLS.length);
    expect([...MCP_OLD_NAMES.keys()].sort()).toEqual([...OLD_TOOLS].sort());
    for (const old of OLD_TOOLS) {
      const to = MCP_OLD_NAMES.get(old)!;
      const tool = tools.get(to.tool);
      expect(tool, old).toBeTruthy();
      if (to.action) expect((tool!.inputSchema.properties as any).action.enum, old).toContain(to.action);
      else expect(to.tool).toBe(old);
    }
    // Every panel action open to AI apps is placed, under its old name.
    for (const a of APP_ACTIONS.filter((x) => x.mcp !== false)) expect(MCP_OLD_NAMES.has(a.mcp || `bitpull_${a.name}`), a.name).toBe(true);
    await ai.close();
  });

  it("asks the person for every (tool, action) whose old tool asked", () => {
    const cases: unknown[] = [{}, { enabled: true }, { containers: true }, { serveModels: true }, { paused: false }, { paused: true }, { shared: true }, { shared: false }, { inNetwork: true }, { maxCpus: 2 }];
    let gated = 0;
    for (const a of APP_ACTIONS.filter((x) => x.mcp !== false)) {
      const to = MCP_OLD_NAMES.get(a.mcp || `bitpull_${a.name}`)!;
      for (const args of cases) {
        expect(mcpToolNeedsApproval(to.tool, to.action, args), `${to.tool} ${to.action} ${JSON.stringify(args)}`).toBe(mcpNeedsApproval(a, args));
        if (mcpNeedsApproval(a, args)) gated++;
      }
    }
    expect(gated).toBeGreaterThan(20);
    // A tool that keeps an old name, called without action, is that old tool.
    expect(mcpToolNeedsApproval("bitpull_groups", undefined, { shared: true })).toBe(false);
    expect(mcpToolNeedsApproval("bitpull_sites", "publish_site", {})).toBe(true);
    expect(mcpToolNeedsApproval("bitpull_lending", "lend_for_a_while", {})).toBe(true);
    expect(mcpToolNeedsApproval("bitpull_lending", "set_ai_limits", {})).toBe(false);
  });

  it("runs sensitive actions only after approval, and checks each action's own parameters", async () => {
    const app = await fakeApp();
    const asked: string[] = [];
    let answer: "approved" | "denied" = "denied";
    const { ai } = await mcpWith(app.port, async ({ action }) => (asked.push(action.name), answer));

    // A missing parameter is named, and nothing is asked or run.
    const missing = await ai.callTool({ name: "bitpull_sites", arguments: { action: "publish_site", folder: "/tmp/site" } });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toMatch(/publish_site.*missing parameter "provider"/);
    const noAction = await ai.callTool({ name: "bitpull_sites", arguments: { folder: "/tmp/site" } });
    expect(noAction.isError).toBe(true);
    expect(asked).toEqual([]);

    for (const [tool, args] of [
      ["bitpull_sites", { action: "publish_site", folder: "/tmp/site", provider: "bitpull" }],
      ["bitpull_sites", { action: "unpublish_site", folder: "/tmp/site" }],
      ["bitpull_projects", { action: "template_publish", folder: "/tmp/site", title: "Site", description: "A site of mine" }],
      ["bitpull_account", { action: "open_payment_page", product: "pro" }],
      ["bitpull_account", { action: "open_account_page" }],
      ["bitpull_lending", { action: "lend_for_a_while", hours: 2 }],
      ["bitpull_setup", { action: "install", tool: "docker" }],
      ["bitpull_groups", { action: "share_group", shared: true }],
      ["bitpull_repos", { action: "remove_repo", id: "x" }],
      ["bitpull_connectors", { action: "use_connector", folder: "/tmp/site", service: "stripe" }],
    ] as const) {
      const r = await ai.callTool({ name: tool, arguments: args });
      expect(r.isError, `${tool} ${args.action}`).toBe(true);
      expect(textOf(r)).toMatch(/denied/);
      expect(asked.at(-1)).toBe(args.action);
    }
    expect(app.seen).toEqual([]);

    // Reading asks nobody; a default action stands for the old tool of the same name.
    const before = asked.length;
    expect((await ai.callTool({ name: "bitpull_groups", arguments: {} })).isError).toBeFalsy();
    expect((await ai.callTool({ name: "bitpull_schedule", arguments: {} })).isError).toBeFalsy();
    expect((await ai.callTool({ name: "bitpull_sites", arguments: { action: "site_info", folder: "/tmp/site" } })).isError).toBeFalsy();
    expect(asked.length).toBe(before);
    expect(app.seen).toEqual(["GET /api/groups", "GET /api/schedule", "POST /api/sites/info"]);

    answer = "approved";
    expect((await ai.callTool({ name: "bitpull_sites", arguments: { action: "publish_site", folder: "/tmp/site", provider: "bitpull" } })).isError).toBeFalsy();
    expect(app.seen.at(-1)).toBe("POST /api/sites/publish");
    await ai.close();
  });

  it("answers old names from a cached list, and counts uses under the old name", async () => {
    const app = await fakeApp();
    const { ai, home } = await mcpWith(app.port, async () => "approved", { usageStats: { enabled: true, install: "test-install" } });
    expect((await ai.callTool({ name: "bitpull_site_info", arguments: { folder: "/tmp/site" } })).isError).toBeFalsy();
    expect((await ai.callTool({ name: "bitpull_preview_job", arguments: { id: "job-1" } })).isError).toBeFalsy();
    expect((await ai.callTool({ name: "bitpull_projects", arguments: { action: "preview_job", id: "job-1" } })).isError).toBeFalsy();
    expect(app.seen).toEqual(["POST /api/sites/info", "POST /api/preview/auto/job", "POST /api/preview/auto/job"]);
    // A name that never existed is still unknown.
    expect((await ai.callTool({ name: "bitpull_nothing", arguments: {} })).isError).toBe(true);
    const counts = JSON.parse(readFileSync(join(home, "usage.json"), "utf8")).counts;
    expect(counts).toMatchObject({ "mcp:bitpull_site_info": 1, "mcp:bitpull_preview_job": 2 });
    expect(Object.keys(counts).some((k) => k === "mcp:bitpull_projects" || k === "mcp:bitpull_sites")).toBe(false);
    await ai.close();
  });
});
