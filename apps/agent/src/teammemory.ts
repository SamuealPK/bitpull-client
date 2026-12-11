import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentContext } from "./tools.js";
import { bitpullHome } from "./config.js";

/**
 * Team memory (gap analysis, 2026-12-11): the approved rules of the shared groups the person is in, followed by their
 * AI agent in every project. Fetched at most every 10 minutes and kept in ~/.bitpull/team-rules.json, so the agent
 * has them also offline.
 */
const file = () => join(bitpullHome(), "team-rules.json");
let fetchedAt = 0;

export async function refreshTeamRules(ctx: AgentContext): Promise<void> {
  if (!ctx.config.token || Date.now() - fetchedAt < 10 * 60_000) return;
  fetchedAt = Date.now();
  const r = await ctx.client.teamMemory().catch(() => null);
  if (!r) return;
  await mkdir(bitpullHome(), { recursive: true });
  await writeFile(file(), JSON.stringify(r.teams), { mode: 0o600 });
}

/** The rules as instructions for the model (empty when there are none). */
export async function teamRulesText(): Promise<{ from: string; text: string }[]> {
  try {
    const teams = JSON.parse(await readFile(file(), "utf8")) as { name: string; rules: string[] }[];
    return teams.filter((t) => t.rules?.length).map((t) => ({ from: `your team "${t.name}" (approved rules for every member)`, text: t.rules.map((r) => `- ${r}`).join("\n") }));
  } catch {
    return [];
  }
}
