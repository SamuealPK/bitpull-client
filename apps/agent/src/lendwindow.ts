import { preventSleep } from "./awake.js";
import type { Config } from "./config.js";
import { onAcPower } from "./worker.js";

/**
 * Lending for a while (owner's request, 2026-11-28: "share my computer for the next 24 hours, I won't use it
 * but it stays on"): lending on, at any hour and even while the computer looks in use, until a moment; then
 * the rules from before come back by themselves. If asked, the computer stays awake the whole time (a laptop
 * only while plugged in, so a battery is never drained).
 */
export interface LendWindow {
  until: string;
  stayAwake: boolean;
  restore: { enabled: boolean; paused: boolean; idleMinutes: number; hours: [number, number] | null };
}

/** Longest a window may last: a week. */
export const MAX_WINDOW_HOURS = 168;

export function startWindow(cfg: Config, o: { hours?: number; until?: string; stayAwake?: boolean }, now = new Date()): LendWindow {
  const end = o.until ? new Date(o.until) : new Date(now.getTime() + (o.hours ?? 24) * 3600_000);
  if (!Number.isFinite(end.getTime()) || end.getTime() <= now.getTime()) throw new Error("window_end_in_past");
  if (end.getTime() - now.getTime() > MAX_WINDOW_HOURS * 3600_000) throw new Error("window_too_long");
  const l = cfg.lending;
  // A window started on top of another keeps the rules from before the first one.
  const restore = l.window?.restore ?? { enabled: l.enabled, paused: l.paused, idleMinutes: l.idleMinutes, hours: l.hours };
  l.window = { until: end.toISOString(), stayAwake: o.stayAwake !== false, restore };
  l.enabled = true;
  l.paused = false;
  l.idleMinutes = 0;
  l.hours = null;
  return l.window;
}

/** Back to the rules from before; false when there was no window. */
export function endWindow(cfg: Config): boolean {
  const w = cfg.lending.window;
  if (!w) return false;
  Object.assign(cfg.lending, w.restore);
  cfg.lending.window = null;
  release();
  return true;
}

let awake: (() => void) | null = null;
function release() {
  awake?.();
  awake = null;
}

/** Each minute: ends a window whose time came, and holds the computer awake while one asks it. */
export async function checkWindow(cfg: Config, save: () => Promise<void>, now = new Date(), power: () => Promise<boolean | null> = onAcPower): Promise<"none" | "active" | "ended"> {
  const w = cfg.lending.window;
  if (!w) {
    release();
    return "none";
  }
  if (now.getTime() >= new Date(w.until).getTime()) {
    endWindow(cfg);
    await save();
    return "ended";
  }
  const plugged = (await power()) !== false;
  if (w.stayAwake && plugged) awake ??= preventSleep();
  else release();
  return "active";
}
