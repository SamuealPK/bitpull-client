import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { answering, listChats } from "./chats.js";
import type { AgentContext } from "./tools.js";

/**
 * Every agent of the app in one list (owner, 2026-12-24): Projects showed only its own, the Video page and the chat
 * none. The same list is in Projects' column and under "Agents" on every other page. Names and states only.
 */
export interface AppAgent {
  id: string;
  where: "project" | "video" | "chat" | "task" | "cloud" | "volo";
  title: string;
  /** Projects' own words for a state (pj.status.*), or the cloud's (cloud.st.*). */
  status: string;
  /** At work, or waiting for the person. */
  busy: boolean;
  updated: number;
  folder?: string;
  project?: string;
  parent?: string;
}

/** "paused" and "limit" wait for the person too: they are not finished. */
const BUSY = new Set(["running", "waiting", "paused", "limit"]);
const CLOUD_BUSY = new Set(["uploading", "starting", "setup", "running", "waiting", "autopilot"]);

export interface AgentSources {
  sessions: { id: string; folder: string; title?: string; status: string; updated: number; parent?: string }[];
  tasks: { id: string; title: string; since: number }[];
  volo: { text: string; running: boolean } | null;
}

/** The cloud's list is asked at most twice a minute, and never holds the others back. */
let cloud: { at: number; user: unknown; list: AppAgent[] } = { at: 0, user: null, list: [] };
let asking: Promise<void> | null = null;
function cloudAgents(ctx: AgentContext): AppAgent[] {
  if (!ctx.client.loggedIn) return [];
  const user = ctx.config.token;
  if (cloud.user !== user) cloud = { at: 0, user, list: [] };
  if (!asking && Date.now() - cloud.at > 30_000)
    asking = Promise.resolve()
      .then(() => ctx.client.cloud("GET", ""))
      .then((r) => {
        const agents = ((r as { agents?: { id: string; title?: string; status: string; updated?: number | string; createdAt?: number | string; workspace?: boolean; editor?: object }[] }).agents ?? [])
          // A machine opened in the browser or for an editor is no agent: once it is off there is nothing to open or close (2026-12-25).
          .filter((a) => CLOUD_BUSY.has(a.status) || !(a.workspace || a.editor));
        cloud = { at: Date.now(), user, list: agents.map((a) => ({ id: a.id, where: "cloud", title: a.title ?? "", status: a.status, busy: CLOUD_BUSY.has(a.status), updated: new Date(a.updated ?? a.createdAt ?? 0).getTime() || 0 })) };
      })
      .catch(() => void (cloud = { ...cloud, at: Date.now() }))
      .finally(() => (asking = null));
  return cloud.list;
}

export async function allAgents(ctx: AgentContext, o: AgentSources): Promise<{ agents: AppAgent[] }> {
  const out: AppAgent[] = o.sessions.map((s) => ({
    id: s.id,
    where: existsSync(join(s.folder, "film.json")) ? "video" : "project",
    title: s.title ?? "",
    status: s.status,
    busy: BUSY.has(s.status),
    updated: s.updated,
    folder: s.folder,
    project: basename(s.folder),
    ...(s.parent ? { parent: s.parent } : {}),
  }));
  if (answering.size) {
    const names = new Map((await listChats().catch(() => [])).map((c) => [c.id, c.title]));
    for (const [id, a] of answering) out.push({ id, where: "chat", title: names.get(id) ?? "", status: "running", busy: true, updated: a.since });
  }
  for (const t of o.tasks) out.push({ id: t.id, where: "task", title: t.title, status: "running", busy: true, updated: t.since });
  if (o.volo?.running) out.push({ id: "volo", where: "volo", title: o.volo.text.slice(0, 120), status: "running", busy: true, updated: Date.now() });
  out.push(...cloudAgents(ctx));
  // Those waiting for the person first, then those at work, then the others, newest first.
  const rank = (a: AppAgent) => (a.status === "waiting" ? 0 : a.busy ? 1 : 2);
  return { agents: out.sort((a, b) => rank(a) - rank(b) || b.updated - a.updated) };
}
