import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/** How AI tools start BitPull's MCP server: the agent inside the app, or the CLI in development. */
export function mcpLaunch(): { command: string; args: string[] } {
  if (/bitpull-agent(\.exe)?$/i.test(process.execPath)) return { command: process.execPath, args: ["mcp"] };
  // Installed from npm ("npx bitpull" or "npm i -g bitpull"): the package's bundled script.
  if (/bitpull\.cjs$/i.test(process.argv[1] ?? "")) return { command: "npx", args: ["-y", "bitpull@latest", "mcp"] };
  return { command: "npx", args: ["tsx", join(process.cwd(), "apps/agent/src/cli.ts"), "mcp"] };
}

interface CliTool {
  id: string;
  name: string;
  kind: "cli";
  cli: string;
  args: (l: { command: string; args: string[] }) => string[];
}

interface JsonTool {
  id: string;
  name: string;
  kind: "json";
  file: string;
  /** Top-level key holding the servers. */
  key: "mcpServers" | "servers";
  /** Folder whose presence shows the tool is installed. */
  marker: string;
}

type Tool = CliTool | JsonTool;

/** AI tools that can use BitPull through MCP. Formats checked against each tool's documentation. */
export function knownTools(os = platform(), home = homedir()): Tool[] {
  const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  const claudeDesktopDir = os === "darwin" ? join(home, "Library", "Application Support", "Claude") : os === "win32" ? join(appData, "Claude") : null;
  const tools: Tool[] = [
    { id: "claude-code", name: "Claude Code", kind: "cli", cli: "claude", args: (l) => ["mcp", "add", "-s", "user", "bitpull", "--", l.command, ...l.args] },
    { id: "codex", name: "OpenAI Codex CLI", kind: "cli", cli: "codex", args: (l) => ["mcp", "add", "bitpull", "--", l.command, ...l.args] },
    { id: "cursor", name: "Cursor", kind: "json", file: join(home, ".cursor", "mcp.json"), key: "mcpServers", marker: join(home, ".cursor") },
    { id: "windsurf", name: "Windsurf", kind: "json", file: join(home, ".codeium", "windsurf", "mcp_config.json"), key: "mcpServers", marker: join(home, ".codeium", "windsurf") },
    { id: "gemini", name: "Gemini CLI", kind: "json", file: join(home, ".gemini", "settings.json"), key: "mcpServers", marker: join(home, ".gemini") },
    { id: "vscode", name: "VS Code (Copilot)", kind: "cli", cli: "code", args: (l) => ["--add-mcp", JSON.stringify({ name: "bitpull", type: "stdio", command: l.command, args: l.args })] },
  ];
  if (claudeDesktopDir) {
    tools.push({ id: "claude-desktop", name: "Claude Desktop", kind: "json", file: join(claudeDesktopDir, "claude_desktop_config.json"), key: "mcpServers", marker: claudeDesktopDir });
  }
  return tools;
}

const quote = (s: string) => (/[\s"'$`\\]/.test(s) ? `"${s.replace(/(["\\$`])/g, "\\$1")}"` : s);

async function onPath(cli: string): Promise<boolean> {
  try {
    await exec(platform() === "win32" ? "where" : "which", [cli], { timeout: 4000 });
    return true;
  } catch {
    return false;
  }
}

async function readJson(file: string): Promise<Record<string, any> | null | "invalid"> {
  if (!existsSync(file)) return null;
  const text = await readFile(file, "utf8");
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as Record<string, any>;
  } catch {
    return "invalid";
  }
}

export interface ToolStatus {
  id: string;
  name: string;
  installed: boolean;
  connected: boolean | null;
  /** Command or configuration to copy and use by hand. */
  manual: string;
  where?: string;
  problem?: "config_invalid";
}

export async function toolStatus(): Promise<ToolStatus[]> {
  const launch = mcpLaunch();
  const out: ToolStatus[] = [];
  for (const t of knownTools()) {
    if (t.kind === "cli") {
      out.push({ id: t.id, name: t.name, installed: await onPath(t.cli), connected: null, manual: [t.cli, ...t.args(launch)].map(quote).join(" ") });
    } else {
      const cfg = await readJson(t.file);
      const entry = { [t.key]: { bitpull: { command: launch.command, args: launch.args } } };
      out.push({
        id: t.id,
        name: t.name,
        installed: existsSync(t.marker),
        connected: cfg && cfg !== "invalid" ? !!cfg[t.key]?.bitpull : false,
        manual: JSON.stringify(entry, null, 2),
        where: t.file,
        ...(cfg === "invalid" ? { problem: "config_invalid" as const } : {}),
      });
    }
  }
  return out;
}

export class IntegrationError extends Error {}

/** Adds BitPull to an AI tool. JSON settings are backed up first and never overwritten if unreadable. */
export async function connectTool(id: string): Promise<{ restart: boolean }> {
  const tool = knownTools().find((t) => t.id === id);
  if (!tool) throw new IntegrationError("unknown tool");
  const launch = mcpLaunch();
  if (tool.kind === "cli") {
    if (!(await onPath(tool.cli))) throw new IntegrationError(`${tool.name} is not installed on this computer`);
    try {
      await exec(tool.cli, tool.args(launch), { timeout: 30_000 });
    } catch (err) {
      const msg = `${(err as { stderr?: string }).stderr ?? ""} ${(err as Error).message}`;
      if (/already exists/i.test(msg)) return { restart: true };
      throw new IntegrationError(msg.trim().split("\n").pop() ?? "failed");
    }
    return { restart: true };
  }
  const cfg = await readJson(tool.file);
  if (cfg === "invalid") throw new IntegrationError("config_invalid");
  const next = { ...(cfg ?? {}) };
  next[tool.key] = { ...(next[tool.key] ?? {}), bitpull: { command: launch.command, args: launch.args } };
  await mkdir(dirname(tool.file), { recursive: true });
  if (cfg) await copyFile(tool.file, `${tool.file}.bitpull-backup`);
  await writeFile(tool.file, JSON.stringify(next, null, 2) + "\n");
  return { restart: true };
}

// ---- programs that talk to the app's models through its OpenAI-compatible address -------------------
/** What a program needs to use the models: the app's local address and its key for /v1 only. */
export function openaiEnv(port: number, key: string, os = platform()): string {
  const url = `http://127.0.0.1:${port}/v1`;
  const vars: [string, string][] = [
    ["OPENAI_BASE_URL", url],
    ["OPENAI_API_BASE", url],
    ["OPENAI_API_KEY", key],
  ];
  return os === "win32" ? vars.map(([k, v]) => `$env:${k}="${v}"`).join("\n") : vars.map(([k, v]) => `export ${k}="${v}"`).join("\n");
}

/**
 * aider (a coding assistant for the terminal) with BitPull's models: three lines in ~/.aider.conf.yml.
 * A file that already sets any of them is never changed: the person gets the lines to copy instead.
 */
export async function connectAider(port: number, key: string, model: string, home = homedir()): Promise<{ file: string }> {
  const file = join(home, ".aider.conf.yml");
  const lines = [
    "# Added by BitPull (bitpull connect aider): the open models of the BitPull app on this computer.",
    `openai-api-base: http://127.0.0.1:${port}/v1`,
    `openai-api-key: ${key}`,
    `model: openai/${model}`,
  ];
  const now = await readFile(file, "utf8").catch(() => null);
  if (now !== null && /^\s*(openai-api-base|openai-api-key|model)\s*:/m.test(now)) {
    throw new IntegrationError(`${file} already chooses a model or a key. To use BitPull, put these lines there yourself:\n${lines.slice(1).join("\n")}`);
  }
  if (now !== null) await copyFile(file, `${file}.bitpull-backup`);
  await writeFile(file, `${now ? `${now.replace(/\n*$/, "\n\n")}` : ""}${lines.join("\n")}\n`, { mode: 0o600 });
  return { file };
}
