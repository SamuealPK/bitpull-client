/**
 * Hooks of the agent, as Cursor's: commands of the person that run around what the agent does.
 *
 *   ~/.bitpull/hooks.json          the person's own, for every project (trusted)
 *   <project>/.bitpull/hooks.json  the project's, run only after the person said yes to that exact content
 *
 * {
 *   "beforeCommand": [{ "command": "./scripts/check-command.sh" }],   // exit code ≠ 0 blocks the command
 *   "afterFileEdit": [{ "command": "npx prettier --write {path}" }],  // after each file the agent writes
 *   "stop":          [{ "command": "npm test" }]                      // when the agent finishes
 * }
 * {path} is the changed file (quoted for the shell); the agent's command is in BITPULL_COMMAND for beforeCommand.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { bitpullHome } from "./config.js";

const Hook = z.object({ command: z.string().min(1).max(2000) });
const HooksFile = z.object({
  beforeCommand: z.array(Hook).max(10).optional(),
  afterFileEdit: z.array(Hook).max(10).optional(),
  stop: z.array(Hook).max(10).optional(),
});
export type HooksFile = z.infer<typeof HooksFile>;
export type HookEvent = keyof HooksFile;

export interface LoadedHooks {
  own: HooksFile;
  project: HooksFile;
  /** The project's file, its content hash, and whether the person already said yes to it. */
  projectFile: { text: string; hash: string } | null;
}

const read = async (file: string) => {
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return null;
  try {
    return { text, hooks: HooksFile.parse(JSON.parse(text)) };
  } catch {
    return { text, hooks: {} as HooksFile };
  }
};

export async function loadHooks(folder: string, home = bitpullHome()): Promise<LoadedHooks> {
  const own = await read(join(home, "hooks.json"));
  const project = await read(join(folder, ".bitpull", "hooks.json"));
  return {
    own: own?.hooks ?? {},
    project: project?.hooks ?? {},
    projectFile: project ? { text: project.text, hash: createHash("sha256").update(project.text).digest("hex") } : null,
  };
}

/** The commands of an event: the person's own, then the project's when trusted. */
export function hookCommands(h: LoadedHooks, event: HookEvent, trusted: boolean, path?: string): string[] {
  const quote = (p: string) => (process.platform === "win32" ? `"${p.replace(/"/g, "")}"` : `'${p.replace(/'/g, "'\\''")}'`);
  return [...(h.own[event] ?? []), ...(trusted ? (h.project[event] ?? []) : [])].map((x) => (path !== undefined ? x.command.split("{path}").join(quote(path)) : x.command));
}

export const hasProjectHooks = (h: LoadedHooks) => !!h.projectFile && Object.values(h.project).some((l) => l && l.length);
