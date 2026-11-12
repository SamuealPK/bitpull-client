import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bitpullHome } from "./config.js";
import type { AgentContext } from "./tools.js";

/**
 * Optional, anonymous usage statistics (owner's decision, 2026-11-12). Off until the person turns them on
 * in the control panel. When on, the app counts how many times each feature is used (the name of a panel
 * action, an MCP tool or a command, never what was written, read or sent) and once in a while sends today's
 * counts to the server under a random install id, without the account, so BitPull learns which features
 * are used. Turning them off stops it at once; turning them on again makes a new id.
 */

const FILE = "usage.json";
const NAME = /^[A-Za-z0-9 _./:-]{1,80}$/;
const SEND_EVERY_MS = 30 * 60_000;

type Today = { day: string; counts: Record<string, number> };

const today = () => new Date().toISOString().slice(0, 10);
const path = (home?: string) => join(home ?? bitpullHome(), FILE);

function read(home?: string): Today {
  try {
    const t = JSON.parse(readFileSync(path(home), "utf8")) as Today;
    if (t && t.day === today() && t.counts && typeof t.counts === "object") return t;
  } catch {
    // No file yet, or from another day: start again.
  }
  return { day: today(), counts: {} };
}

export const usageOn = (ctx: AgentContext) => ctx.config.usageStats?.enabled === true && !!ctx.config.usageStats.install;

/** Counts one use of a feature, by name only. Does nothing while the statistics are off. */
export function countUse(ctx: AgentContext, name: string) {
  if (!usageOn(ctx) || !NAME.test(name)) return;
  try {
    const t = read(ctx.home);
    if (Object.keys(t.counts).length >= 300 && !(name in t.counts)) return;
    t.counts[name] = Math.min((t.counts[name] ?? 0) + 1, 100_000);
    writeFileSync(path(ctx.home), JSON.stringify(t), { mode: 0o600 });
  } catch {
    // Statistics never get in the way of the app.
  }
}

/** Sends today's counts. Counts of a day are sent again as they grow; the server keeps the highest. */
export async function sendUsage(ctx: AgentContext): Promise<boolean> {
  if (!usageOn(ctx)) return false;
  const t = read(ctx.home);
  if (!Object.keys(t.counts).length) return false;
  const res = await fetch(new URL("/public/usage", ctx.config.coordinatorUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ install: ctx.config.usageStats!.install, day: t.day, counts: t.counts }),
    signal: AbortSignal.timeout(10_000),
  });
  return res.ok;
}

/** In the app that stays open: sends now and then, while the statistics are on. */
export function startUsageReports(ctx: AgentContext): () => void {
  const timer = setInterval(() => void sendUsage(ctx).catch(() => false), SEND_EVERY_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** Turns the statistics on (with a new random id) or off (forgetting the id and today's counts). */
export async function setUsageStats(ctx: AgentContext, enabled: boolean) {
  ctx.config.usageStats = enabled ? { enabled: true, install: ctx.config.usageStats?.install ?? randomUUID() } : { enabled: false };
  if (!enabled) {
    try {
      writeFileSync(path(ctx.home), JSON.stringify({ day: today(), counts: {} }), { mode: 0o600 });
    } catch {
      // Nothing to forget.
    }
  }
  await ctx.save();
  return { enabled };
}
