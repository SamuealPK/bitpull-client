import { exec } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { authorisedFolder, bitpullHome, type Config } from "./config.js";
import { commandRisk } from "./projects.js";
import { ToolError } from "./tools.js";

/**
 * Custom commands of the composer ("skills"), written as Markdown: the file's name is the command,
 * a YAML header configures it, the body is the prompt sent to the model.
 *
 *   ~/.bitpull/skills/<name>/SKILL.md          the person's, in every project
 *   <project>/.bitpull/skills/<name>/SKILL.md  the project's, shared through git
 *   .bitpull/commands/<a>/<b>.md               older format: /a:b
 *   .bitpull/plugins/<p>/skills/<name>/SKILL.md  /p:name, also found by its short name
 *
 * With the same name the person's beats the project's, and a skill beats an older command.
 *
 * The same skills written for other tools are read too, so whoever comes from them finds theirs (2026-11-30):
 *   <project>/.claude/skills, <project>/.agents/skills, ~/.claude/skills, ~/.agents/skills
 * below BitPull's own folders of the same kind.
 */

export interface Skill {
  name: string;
  description: string;
  whenToUse?: string;
  argumentHint?: string;
  arguments: string[];
  source: "user" | "project" | "plugin" | "command";
  /** Written for another tool: "claude" or "agents" (their folders, read as they are). */
  from?: "claude" | "agents";
  plugin?: string;
  /** Only the person can run it (deploy, commit, messages). */
  disableModelInvocation: boolean;
  /** False: only the model may use it; not in the menu. */
  userInvocable: boolean;
  model?: string;
  file: string;
  dir: string;
}

const SKILL_FILE = "SKILL.md";
const MAX_SKILL_BYTES = 200_000;
/** The description the model reads to decide by itself, as in the format it comes from. */
const DESCRIPTION_CHARS = 1536;
const SHELL_SECONDS = 30;
const SHELL_OUTPUT = 20_000;

/** A small YAML header: `key: value`, `key: [a, b]` and lists of `- item`. Enough for skills. */
export function frontmatter(text: string): { data: Record<string, string | string[] | boolean>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string | string[] | boolean> = {};
  let listKey: string | null = null;
  for (const raw of m[1]!.split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, "");
    if (!line.trim()) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      (data[listKey] as string[]).push(unquote(item[1]!));
      continue;
    }
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv as unknown as [string, string, string];
    listKey = null;
    if (!value) {
      data[key] = [];
      listKey = key;
    } else if (/^\[.*\]$/.test(value)) data[key] = value.slice(1, -1).split(",").map((v) => unquote(v.trim())).filter(Boolean);
    else if (value === "true" || value === "false") data[key] = value === "true";
    else data[key] = unquote(value);
  }
  return { data, body: text.slice(m[0].length) };
}
const unquote = (v: string) => v.replace(/^(["'])(.*)\1$/, "$2");

async function isDir(p: string) {
  return (await stat(p).catch(() => null))?.isDirectory() ?? false;
}

async function readSkill(file: string, name: string, source: Skill["source"], plugin?: string): Promise<Skill | null> {
  const st = await stat(file).catch(() => null);
  if (!st?.isFile() || st.size > MAX_SKILL_BYTES) return null;
  const { data } = frontmatter(await readFile(file, "utf8"));
  const str = (k: string) => (typeof data[k] === "string" ? (data[k] as string) : undefined);
  const list = (k: string) => (Array.isArray(data[k]) ? (data[k] as string[]) : typeof data[k] === "string" ? (data[k] as string).split(/\s+/).filter(Boolean) : []);
  const own = str("name")?.trim();
  const finalName = plugin ? `${plugin}:${own || name}` : own || name;
  if (!/^[a-z0-9][a-z0-9:_-]{0,63}$/i.test(finalName)) return null;
  return {
    name: finalName,
    description: [str("description"), str("when_to_use")].filter(Boolean).join(" ").slice(0, DESCRIPTION_CHARS),
    whenToUse: str("when_to_use"),
    argumentHint: str("argument-hint"),
    arguments: list("arguments"),
    source,
    ...(plugin ? { plugin } : {}),
    disableModelInvocation: data["disable-model-invocation"] === true,
    userInvocable: data["user-invocable"] !== false,
    model: str("model"),
    file,
    dir: join(file, ".."),
  };
}

async function skillsIn(root: string, source: Skill["source"], plugin?: string, from?: Skill["from"]): Promise<Skill[]> {
  const base = join(root, "skills");
  if (!(await isDir(base))) return [];
  const out: Skill[] = [];
  for (const e of await readdir(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const s = await readSkill(join(base, e.name, SKILL_FILE), e.name, source, plugin);
    if (s) out.push(from ? { ...s, from } : s);
  }
  return out;
}

/** Skill folders of other tools, in the project and the person's home, weakest first. */
async function otherToolsSkills(project: string | null): Promise<Skill[]> {
  // Tests point it elsewhere: they never read the person's own folders.
  const home = process.env.BITPULL_OTHER_TOOLS_HOME ?? homedir();
  const out: Skill[] = [];
  for (const [dir, from] of [[".agents", "agents"], [".claude", "claude"]] as const) {
    if (project) out.push(...(await skillsIn(join(project, dir), "project", undefined, from)));
    out.push(...(await skillsIn(join(home, dir), "user", undefined, from)));
  }
  return out;
}

/** Older format: every Markdown file of commands/ is a command; sub-folders become "a:b". */
async function commandsIn(root: string): Promise<Skill[]> {
  const base = join(root, "commands");
  if (!(await isDir(base))) return [];
  const out: Skill[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > 3) return;
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.name.endsWith(".md")) {
        const name = relative(base, p).slice(0, -3).split(sep).join(":");
        const s = await readSkill(p, name, "command");
        if (s) out.push(s);
      }
    }
  };
  await walk(base, 0);
  return out;
}

async function pluginsIn(root: string): Promise<Skill[]> {
  const base = join(root, "plugins");
  if (!(await isDir(base))) return [];
  const out: Skill[] = [];
  for (const e of await readdir(base, { withFileTypes: true })) if (e.isDirectory() && /^[a-z0-9][a-z0-9_-]*$/i.test(e.name)) out.push(...(await skillsIn(join(base, e.name), "plugin", e.name)));
  return out;
}

/** Every custom command for a folder (or only the person's, with no folder), read fresh each time. */
export async function listSkills(cfg: Config, folder?: string): Promise<Skill[]> {
  const user = bitpullHome();
  const project = folder ? await authorisedFolder(cfg, folder) : null;
  const projectRoot = project ? join(project, ".bitpull") : null;
  // From the weakest to the strongest: a later one with the same name wins.
  const layers = [
    ...(await otherToolsSkills(project)),
    ...(projectRoot ? await commandsIn(projectRoot) : []),
    ...(await commandsIn(user)),
    ...(projectRoot ? await pluginsIn(projectRoot) : []),
    ...(await pluginsIn(user)),
    ...(projectRoot ? await skillsIn(projectRoot, "project") : []),
    ...(await skillsIn(user, "user")),
  ];
  const byName = new Map<string, Skill>();
  for (const s of layers) byName.set(s.name, s);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Words of the arguments; quotes keep words together ("hello world" is one). */
export function splitArgs(args: string): string[] {
  const out: string[] = [];
  for (const m of args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

function runShell(command: string, cwd: string): Promise<string> {
  const risk = commandRisk(command);
  if (risk.level === "blocked") return Promise.reject(new ToolError(`skill_command_blocked: ${command.slice(0, 200)}`));
  return new Promise((resolve, reject) => {
    exec(command, { cwd, timeout: SHELL_SECONDS * 1000, maxBuffer: 2_000_000, windowsHide: true }, (err, stdout, stderr) => {
      // As in the format it comes from: if a command fails, the whole skill is cancelled.
      if (err) return reject(new ToolError(`skill_command_failed: ${command.slice(0, 200)}`));
      resolve(`${stdout}${stderr}`.slice(0, SHELL_OUTPUT).trimEnd());
    });
  });
}

/** A project's custom command runs commands: the person says yes once, and again whenever its text changes. */
export class SkillTrustError extends ToolError {
  constructor(
    readonly skill: string,
    readonly commands: string[],
  ) {
    super("skill_needs_trust");
  }
}
const trustFile = () => join(bitpullHome(), "trusted-skills.json");
const fingerprint = (file: string, text: string) => createHash("sha256").update(file).update("\0").update(text).digest("hex");
async function trusted(): Promise<string[]> {
  try {
    const list = JSON.parse(await readFile(trustFile(), "utf8")) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
/** The person trusts this custom command as it is written now. */
export async function trustSkill(cfg: Config, opts: { folder?: string; name: string }): Promise<void> {
  const skill = await findSkill(cfg, opts.folder, opts.name);
  const list = await trusted();
  const mark = fingerprint(skill.file, await readFile(skill.file, "utf8"));
  if (list.includes(mark)) return;
  await mkdir(bitpullHome(), { recursive: true });
  await writeFile(trustFile(), JSON.stringify([...list, mark].slice(-500)), { mode: 0o600 });
}

async function findSkill(cfg: Config, folder: string | undefined, name: string): Promise<Skill> {
  const skills = await listSkills(cfg, folder);
  const short = name.includes(":") ? null : skills.filter((s) => s.plugin && s.name.split(":")[1] === name);
  const skill = skills.find((s) => s.name === name) ?? (short && short.length === 1 ? short[0] : undefined);
  if (!skill || !skill.userInvocable) throw new ToolError("unknown_command");
  return skill;
}

/**
 * The prompt of a custom command: its body with the arguments put in ($ARGUMENTS, $ARGUMENTS[0], $0,
 * $name) and the output of its shell lines (!`command` and ```! blocks), run in the project's folder.
 * "@path" stays in the text: the project's agent attaches those files as with any message.
 */
export async function expandSkill(cfg: Config, opts: { folder?: string; name: string; args?: string; sessionId?: string }): Promise<{ prompt: string; skill: Skill }> {
  const skill = await findSkill(cfg, opts.folder, opts.name);
  const raw = await readFile(skill.file, "utf8");
  const { body } = frontmatter(raw);
  const folder = opts.folder ? await authorisedFolder(cfg, opts.folder) : null;
  const args = (opts.args ?? "").trim();
  const words = splitArgs(args);
  let used = false;
  let text = body
    .replace(/\$\{BITPULL_SKILL_DIR\}/g, skill.dir)
    .replace(/\$\{BITPULL_PROJECT_DIR\}/g, folder ?? "")
    .replace(/\$\{BITPULL_SESSION_ID\}/g, opts.sessionId ?? "");
  const ESC = "\u0000DOLLAR\u0000";
  text = text.replace(/\\\$/g, ESC);
  text = text.replace(/\$ARGUMENTS\[(\d+)\]/g, (_m, i: string) => ((used = true), words[Number(i)] ?? ""));
  text = text.replace(/\$ARGUMENTS\b/g, () => ((used = true), args));
  text = text.replace(/\$(\d+)\b/g, (_m, i: string) => ((used = true), words[Number(i)] ?? ""));
  skill.arguments.forEach((n, i) => {
    text = text.replace(new RegExp(`\\$${n.replace(/[^\w-]/g, "")}\\b`, "g"), () => ((used = true), words[i] ?? ""));
  });
  if (!used && args) text = `${text.trimEnd()}\n\nARGUMENTS: ${args}`;
  // Shell lines run before the prompt goes out, in the project's folder; with no folder there is none.
  const shellParts = [...text.matchAll(/```!\s*\n([\s\S]*?)```|!`([^`\n]+)`/g)];
  if (shellParts.length && !folder) throw new ToolError("skill_needs_folder");
  // A command that came with a project (or its plugins) runs commands only once the person has said yes
  // to it as it is written: a cloned repository cannot run anything by itself. The person's own are theirs.
  // A skill installed from the catalog is someone else's work even in the person's folder: it asks too.
  const own = !relative(bitpullHome(), skill.file).startsWith("..") && !(await (await import("./skillstore.js")).fromCatalog(skill.file));
  if (shellParts.length && !own && !(await trusted()).includes(fingerprint(skill.file, raw))) {
    throw new SkillTrustError(skill.name, shellParts.map((m) => (m[1] ?? m[2] ?? "").trim()));
  }
  for (const m of shellParts) {
    const out = await runShell((m[1] ?? m[2] ?? "").trim(), folder!);
    text = text.replace(m[0], () => out);
  }
  text = text.split(ESC).join("$");
  return { prompt: text.trim(), skill };
}

export const skillLabel = (s: Skill) => ({
  name: s.name,
  description: s.description,
  argumentHint: s.argumentHint ?? "",
  source: s.source,
  ...(s.plugin ? { plugin: s.plugin } : {}),
  file: basename(s.dir) === "commands" ? basename(s.file) : relative(bitpullHome(), s.file).startsWith("..") ? s.file : `~/.bitpull/${relative(bitpullHome(), s.file)}`,
});
