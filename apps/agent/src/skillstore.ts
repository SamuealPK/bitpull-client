import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, readlink, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { bitpullHome, isInside } from "./config.js";
import { frontmatter, listSkills } from "./quick.js";
import { ToolError, type AgentContext } from "./tools.js";
import type { CatalogItem } from "./client.js";
import { chatTurn } from "./chats.js";
import { uiAsset } from "./uiassets.js";

/**
 * The person's skills, managed in the app (owner's request, 2026-11-30): installed from BitPull's catalog,
 * created, edited, improved, removed, published, kept up to date by themselves.
 *
 * They live in ~/.bitpull/skills/<name>/ like any skill of the person. skills-installed.json says where each
 * came from (the catalog, or BitPull itself) and the fingerprint of its files when installed: a skill changed
 * by hand is never overwritten by an update, the person is asked.
 */

export interface InstalledEntry {
  /** The catalog's id ("gh:anthropics/skills/skills/pdf", "u:<user>/<name>"), or "bitpull:<name>". */
  id: string;
  from: "catalog" | "bitpull";
  version: string;
  /** Fingerprint of the files as installed. */
  hash: string;
  by?: string;
  /** The catalog's kind of source: "official" (a company's own collection), "author", "popular", "community". */
  kind?: string;
  hasCommands?: boolean;
  installedAt: number;
  /** A newer version seen in the catalog, kept for the person when theirs was changed by hand. */
  update?: string;
}

const MAX_FILES = 60;
const MAX_BYTES = 5_000_000;
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const skillsDir = () => join(bitpullHome(), "skills");
const manifestFile = () => join(bitpullHome(), "skills-installed.json");
const safeRel = (p: string) => /^[\w][\w .@+-]*(\/[\w][\w .@+-]*)*$/.test(p) && !p.split("/").includes("..");

export async function manifest(): Promise<Record<string, InstalledEntry>> {
  try {
    const raw = JSON.parse(await readFile(manifestFile(), "utf8")) as unknown;
    return raw && typeof raw === "object" ? (raw as Record<string, InstalledEntry>) : {};
  } catch {
    return {};
  }
}
async function saveManifest(m: Record<string, InstalledEntry>) {
  await mkdir(bitpullHome(), { recursive: true });
  await writeFile(manifestFile(), JSON.stringify(m, null, 2), { mode: 0o600 });
}

/** Every file of a skill's folder, by relative path (text only; at most MAX_FILES). */
async function readFolder(dir: string): Promise<Record<string, Buffer>> {
  const out: Record<string, Buffer> = {};
  const walk = async (d: string, depth: number) => {
    if (depth > 4) return;
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (Object.keys(out).length >= MAX_FILES) return;
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile()) out[relative(dir, p).split(sep).join("/")] = await readFile(p);
    }
  };
  await walk(dir, 0);
  return out;
}
const fingerprint = (files: Record<string, Buffer>) => {
  const h = createHash("sha256");
  for (const k of Object.keys(files).sort()) h.update(k).update("\0").update(files[k]!).update("\0");
  return h.digest("hex");
};

/** Writes a skill's files into its folder, replacing what was there. */
async function writeFolder(name: string, files: Record<string, Buffer>) {
  const dir = join(skillsDir(), name);
  await rm(dir, { recursive: true, force: true });
  for (const [rel, data] of Object.entries(files)) {
    const p = join(dir, rel);
    if (!isInside(dir, p)) throw new ToolError("skill_bad_files");
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
  }
  return dir;
}

/** Whether a skill was changed by hand since it was installed. */
async function changed(name: string, entry: InstalledEntry) {
  return fingerprint(await readFolder(join(skillsDir(), name))) !== entry.hash;
}

/** The installed skills (the person's, the projects' are in the projects), with where they came from. */
export async function installedSkills(ctx: AgentContext) {
  const m = await manifest();
  const all = await listSkills(ctx.config);
  const out = [];
  for (const k of all) {
    const name = k.name;
    const entry = m[name];
    const mine = !relative(skillsDir(), k.file).startsWith("..");
    out.push({
      name,
      description: k.description,
      from: entry?.from ?? (k.from ? k.from : mine ? "own" : k.source),
      ...(entry ? { id: entry.id, version: entry.version, by: entry.by ?? (entry.from === "bitpull" ? "BitPull" : undefined), modified: await changed(name, entry), update: entry.update ?? null, hasCommands: !!entry.hasCommands } : {}),
      // Only the person's own folder is managed here; other tools' skills are shown, and changed in their place.
      editable: mine,
      onlyPerson: k.disableModelInvocation,
    });
  }
  return { skills: out };
}

/** Installs (or reinstalls, for an update) a skill of the catalog: its files come from GitHub or from BitPull. */
/**
 * Commands a skill runs by itself when an agent loads it (Claude Code's "```!" blocks and "!`command`"): decided
 * here, on the files themselves, never taken from the catalog's word.
 */
const COMMANDS = /```!|!`[^`\n]+`/;
export function skillRunsCommands(files: Record<string, Buffer>): boolean {
  return Object.values(files).some((v) => !v.includes(0) && COMMANDS.test(v.toString("utf8")));
}

/** A catalog skill's files, downloaded and checked, without writing anything. */
async function catalogFiles(item: CatalogItem): Promise<Record<string, Buffer>> {
  const files: Record<string, Buffer> = {};
  if (item.content) {
    for (const [rel, text] of Object.entries(item.content)) if (safeRel(rel)) files[rel] = Buffer.from(text);
  } else if (item.download) {
    if (!/^https:\/\/raw\.githubusercontent\.com\//.test(item.download.base)) throw new ToolError("skill_bad_source");
    const list = item.download.files.filter((f) => safeRel(f.path)).slice(0, MAX_FILES);
    if (list.reduce((n, f) => n + f.size, 0) > MAX_BYTES) throw new ToolError("skill_too_large");
    for (const f of list) {
      const res = await fetch(`${item.download.base}${f.path.split("/").map(encodeURIComponent).join("/")}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new ToolError(`skill_download_failed: ${f.path}`);
      files[f.path] = Buffer.from(await res.arrayBuffer());
    }
  }
  if (!files["SKILL.md"]) throw new ToolError("skill_needs_skill_md");
  return files;
}

export async function installSkill(ctx: AgentContext, body: unknown, o: { replace?: boolean; item?: CatalogItem; files?: Record<string, Buffer> } = {}) {
  const { id } = z.object({ id: z.string().min(3).max(300) }).parse(body);
  const item = o.item ?? (await ctx.client.skillItem(id));
  const name = item.name.replace(/:/g, "-").toLowerCase();
  if (!NAME.test(name)) throw new ToolError("skill_bad_name");
  const m = await manifest();
  const dir = join(skillsDir(), name);
  const exists = await stat(join(dir, "SKILL.md")).then(() => true, () => false);
  if (exists && !o.replace && m[name]?.id !== id) throw new ToolError("skill_exists");
  const files = o.files ?? (await catalogFiles(item));
  await writeFolder(name, files);
  m[name] = { id, from: "catalog", version: item.version, hash: fingerprint(files), by: item.by, kind: item.kind, hasCommands: item.hasCommands || skillRunsCommands(files), installedAt: Date.now() };
  await saveManifest(m);
  await ctx.client.skillInstalled(id).catch(() => undefined);
  return { name, version: item.version };
}

/** Removes one of the person's skills. One that came with BitPull is not put back by itself. */
export async function uninstallSkill(ctx: AgentContext, body: unknown) {
  const { name } = z.object({ name: z.string().regex(NAME) }).parse(body);
  const dir = join(skillsDir(), name);
  if (!(await stat(dir).then((s) => s.isDirectory(), () => false))) throw new ToolError("skill_not_found");
  await rm(dir, { recursive: true, force: true });
  const m = await manifest();
  if (m[name]?.from === "bitpull") {
    ctx.config.skillsRemoved = [...new Set([...(ctx.config.skillsRemoved ?? []), name])];
    await ctx.save();
  }
  delete m[name];
  await saveManifest(m);
  return { ok: true };
}

/** A skill's text files, for the editor. */
export async function readSkillFiles(body: unknown) {
  const { name } = z.object({ name: z.string().regex(NAME) }).parse(body);
  const files = await readFolder(join(skillsDir(), name));
  if (!files["SKILL.md"]) throw new ToolError("skill_not_found");
  const text: Record<string, string> = {};
  for (const [k, v] of Object.entries(files)) if (!v.includes(0)) text[k] = v.toString("utf8");
  return { name, files: text };
}

/** Creates or changes one of the person's skills (its text files). */
export async function saveSkill(body: unknown) {
  const b = z.object({ name: z.string().regex(NAME), files: z.record(z.string().max(200), z.string().max(1_000_000)) }).parse(body);
  const skill = b.files["SKILL.md"];
  if (!skill) throw new ToolError("skill_needs_skill_md");
  if (Object.keys(b.files).length > MAX_FILES || !Object.keys(b.files).every(safeRel)) throw new ToolError("skill_bad_files");
  const { data } = frontmatter(skill);
  if (typeof data.description !== "string" || data.description.trim().length < 10) throw new ToolError("skill_needs_description");
  const dir = join(skillsDir(), b.name);
  // Files of the skill the editor does not show (images, binaries) stay.
  const kept = await readFolder(dir);
  const files: Record<string, Buffer> = {};
  for (const [k, v] of Object.entries(kept)) if (v.includes(0)) files[k] = v;
  for (const [k, v] of Object.entries(b.files)) files[k] = Buffer.from(v);
  await writeFolder(b.name, files);
  return { ok: true, name: b.name };
}

/** Publishes one of the person's skills in BitPull's catalog, for everyone. */
export async function publishSkill(ctx: AgentContext, body: unknown) {
  const b = z.object({ name: z.string().regex(NAME), author: z.string().trim().max(40).optional() }).parse(body);
  const { files } = await readSkillFiles({ name: b.name });
  return ctx.client.skillPublish({ name: b.name, ...(b.author ? { author: b.author } : {}), files });
}

/**
 * Updates from the catalog, run at start and every 12 hours. By itself only a skill of an official collection
 * (a company's own repository), not changed by hand, whose new version runs no command the old one did not
 * (2026-12-07: an author could otherwise send everyone a harmful update, and these skills are linked into Claude
 * Code, Codex and other agents). Every other update waits: the person sees the differences and takes it or not.
 */
export async function checkSkillUpdates(ctx: AgentContext, o: { apply?: string } = {}) {
  const m = await manifest();
  const done: string[] = [];
  const waiting: string[] = [];
  for (const [name, e] of Object.entries(m)) {
    if (e.from !== "catalog" || (o.apply && o.apply !== name)) continue;
    const item = await ctx.client.skillItem(e.id).catch(() => null);
    if (!item || item.version === e.version) continue;
    let files: Record<string, Buffer> | undefined;
    if (!o.apply) {
      const official = item.kind === "official" && !(await changed(name, e));
      files = official ? await catalogFiles(item).catch(() => undefined) : undefined;
      const byItself = official && !!files && (!!e.hasCommands || !skillRunsCommands(files));
      if (!byItself) {
        if (e.update !== item.version) {
          e.update = item.version;
          waiting.push(name);
        }
        continue;
      }
    }
    await installSkill(ctx, { id: e.id }, { replace: true, item, files }).then(() => done.push(name), () => undefined);
  }
  if (waiting.length) await saveManifest({ ...(await manifest()), ...Object.fromEntries(waiting.map((n) => [n, m[n]!])) });
  return { updated: done, waiting };
}

/** What an update would change in a skill's SKILL.md, for the person to read before taking it. */
export async function skillUpdatePreview(ctx: AgentContext, body: unknown) {
  const { name } = z.object({ name: z.string().regex(NAME) }).parse(body);
  const e = (await manifest())[name];
  if (!e || e.from !== "catalog") throw new ToolError("skill_not_found");
  const item = await ctx.client.skillItem(e.id);
  const files = await catalogFiles(item);
  const current = (await readFolder(join(skillsDir(), name)))["SKILL.md"]?.toString("utf8") ?? "";
  const next = files["SKILL.md"]!.toString("utf8");
  const before = new Set(Object.keys(await readFolder(join(skillsDir(), name))));
  return {
    name,
    version: item.version,
    by: item.by,
    official: item.kind === "official",
    current,
    next,
    otherFiles: Object.keys(files).filter((f) => f !== "SKILL.md" && !before.has(f)),
    addsCommands: !e.hasCommands && skillRunsCommands(files),
    runsCommands: skillRunsCommands(files),
  };
}

/**
 * The skills that come with BitPull, copied the first time (and updated with the app while unchanged by hand).
 * One the person removed is never put back.
 */
export async function seedBundledSkills(ctx: AgentContext) {
  const index = await uiAsset("bundled-skills/index.json");
  if (!index) return { added: [] };
  const list = (JSON.parse(index.toString("utf8")) as { skills: { name: string; version: string }[] }).skills;
  const m = await manifest();
  const added: string[] = [];
  for (const s of list) {
    if (!NAME.test(s.name) || (ctx.config.skillsRemoved ?? []).includes(s.name)) continue;
    const e = m[s.name];
    const exists = await stat(join(skillsDir(), s.name, "SKILL.md")).then(() => true, () => false);
    // Someone's own skill with the same name stays theirs.
    if (exists && !e) continue;
    if (e && e.from !== "bitpull") continue;
    const text = await uiAsset(`bundled-skills/${s.name}/SKILL.md`);
    if (!text) continue;
    const files = { "SKILL.md": text };
    // By its words, not only by its number (2026-12-23): make-film was rewritten three times with the number left at 1,
    // and nobody ever received the new one.
    if (e && (e.hash === fingerprint(files) || (await changed(s.name, e)))) continue;
    await writeFolder(s.name, files);
    m[s.name] = { id: `bitpull:${s.name}`, from: "bitpull", version: s.version, hash: fingerprint(files), by: "BitPull", installedAt: Date.now() };
    added.push(s.name);
  }
  if (added.length) await saveManifest(m);
  return { added };
}

/** Whether a skill of the person's folder came from the catalog (its commands then need the person's approval). */
export async function fromCatalog(file: string): Promise<boolean> {
  const rel = relative(skillsDir(), file);
  if (rel.startsWith("..")) return false;
  const name = rel.split(sep)[0]!;
  return (await manifest())[name]?.from === "catalog";
}

/** A skill's instructions (or one of its files) for the chat's AI, as the Projects agent gets them. */
export async function useSkill(ctx: AgentContext, body: unknown) {
  const b = z.object({ name: z.string().min(1).max(80), arguments: z.string().max(4000).optional(), file: z.string().max(300).optional() }).parse(body);
  const skill = (await listSkills(ctx.config)).find((k) => k.name === b.name);
  if (!skill) throw new ToolError("skill_not_found");
  if (skill.disableModelInvocation) throw new ToolError("skill_person_only");
  if (b.file) {
    const p = join(skill.dir, b.file);
    if (!isInside(skill.dir, p) || p === skill.dir) throw new ToolError("skill_bad_files");
    return { text: await readFile(p, "utf8").catch(() => { throw new ToolError("skill_file_not_found"); }) };
  }
  const { expandSkill } = await import("./quick.js");
  const { prompt } = await expandSkill(ctx.config, { name: b.name, args: b.arguments });
  const files = Object.keys(await readFolder(skill.dir)).filter((f) => f !== "SKILL.md");
  return { text: prompt, ...(files.length ? { otherFiles: files } : {}) };
}

/** The skills the chat's AI may load, by name and what each is for. */
export async function skillsForModel(ctx: AgentContext): Promise<string> {
  const list = (await listSkills(ctx.config).catch(() => [])).filter((k) => !k.disableModelInvocation);
  let room = 6000;
  const lines: string[] = [];
  for (const k of list) {
    const line = `- ${k.name}: ${k.description.replace(/\s+/g, " ").slice(0, 300)}`;
    if (line.length > room) break;
    room -= line.length;
    lines.push(line);
  }
  return lines.length ? `Skills (instructions for kinds of work; load one with use_skill when it fits, then follow it):\n${lines.join("\n")}` : "";
}

/**
 * "Improve with AI": the model proposes a better SKILL.md; the page shows the differences and the person keeps
 * it or not. Nothing is written here.
 */
export async function improveSkill(ctx: AgentContext, body: unknown) {
  const b = z.object({ name: z.string().regex(NAME), model: z.string().min(1).max(200), paid: z.boolean().optional(), rented: z.boolean().optional(), placement: z.enum(["auto", "mine"]).optional(), wish: z.string().max(2000).optional() }).parse(body);
  const { files } = await readSkillFiles({ name: b.name });
  const guide = (await uiAsset("bundled-skills/skill-creator/SKILL.md"))?.toString("utf8") ?? "";
  const prompt = [
    "Improve this skill. Follow the guide below. Keep what works; fix a vague description (what it does AND when to use it), missing steps, contradictions and length. Keep the same name.",
    b.wish ? `What the person wants changed: ${b.wish}` : "",
    "Answer with the complete new SKILL.md only, between a line ---SKILL--- and a line ---END---, then one short paragraph saying what you changed.",
    `<guide>\n${guide}\n</guide>`,
    `<skill-md>\n${files["SKILL.md"]}\n</skill-md>`,
  ].filter(Boolean).join("\n\n");
  const r = (await chatTurn(ctx, { model: b.model, paid: !!b.paid, ...(b.rented ? { rented: true } : {}), task: "chat", placement: b.placement ?? "auto", messages: [{ role: "user", content: prompt }] })) as { content?: string; cost?: number };
  const text = String(r.content ?? "");
  const m = /---SKILL---\s*\n([\s\S]*?)\n---END---/.exec(text);
  if (!m) throw new ToolError("skill_improve_failed");
  return { proposal: m[1]!.trim() + "\n", note: text.slice(text.indexOf("---END---") + 9).trim().slice(0, 2000), current: files["SKILL.md"], cost: r.cost ?? 0 };
}

/**
 * BitPull's skills in the other agents too (owner's request, 2026-11-30: on by default, the person can turn it
 * off). Each skill of ~/.bitpull/skills gets a link in the skills folder of Claude Code (~/.claude), Codex
 * (~/.codex) and the agents of the open standard (~/.agents), only for the tools installed here. A link, never a
 * copy: edits and updates count everywhere at once, and a removed skill disappears there too. A folder with the
 * same name that is not ours is never touched. Catalog skills that run commands are not shared: there, BitPull's
 * approval would not be asked.
 */
const SHARE_TOOLS = [".claude", ".codex", ".agents"] as const;
const otherHome = () => process.env.BITPULL_OTHER_TOOLS_HOME ?? homedir();

export async function shareSkills(ctx: AgentContext) {
  const on = ctx.config.skillsShare !== false;
  const m = await manifest();
  const want = new Map<string, string>();
  const withCommands: string[] = [];
  for (const e of await readdir(skillsDir(), { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !NAME.test(e.name)) continue;
    const dir = join(skillsDir(), e.name);
    if (!(await stat(join(dir, "SKILL.md")).then(() => true, () => false))) continue;
    if (m[e.name]?.from === "catalog" && m[e.name]?.hasCommands) {
      withCommands.push(e.name);
      continue;
    }
    if (on) want.set(e.name, dir);
  }
  const tools: string[] = [];
  for (const t of SHARE_TOOLS) {
    const root = join(otherHome(), t);
    if (!(await stat(root).then((x) => x.isDirectory(), () => false))) continue;
    tools.push(t);
    const base = join(root, "skills");
    // Our links that are no longer wanted (turned off, skill removed, now with commands) go away.
    for (const e of await readdir(base, { withFileTypes: true }).catch(() => [])) {
      if (!e.isSymbolicLink()) continue;
      const p = join(base, e.name);
      const to = resolve(base, await readlink(p).catch(() => ""));
      if (isInside(skillsDir(), to) && to !== skillsDir() && want.get(e.name) !== to) await unlink(p).catch(() => undefined);
    }
    for (const [name, dir] of want) {
      const p = join(base, name);
      if (await lstat(p).then(() => true, () => false)) continue; // ours already, or theirs: left as it is
      await mkdir(base, { recursive: true });
      await symlink(dir, p, platform() === "win32" ? "junction" : "dir").catch(() => undefined);
    }
  }
  return { on, tools, shared: on ? [...want.keys()] : [], notShared: withCommands };
}

/** Turns sharing with the other agents on or off. */
export async function setShareSkills(ctx: AgentContext, body: unknown) {
  const { on } = z.object({ on: z.boolean() }).parse(body);
  ctx.config.skillsShare = on;
  await ctx.save();
  return shareSkills(ctx);
}
