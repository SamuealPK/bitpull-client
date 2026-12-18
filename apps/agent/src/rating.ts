import type { CoordinatorClient } from "./client.js";
import { uiAsset } from "./uiassets.js";

/**
 * "How are you finding BitPull?" (owner's decision, 2026-12-18). The dashboard asks at most once a day after 3 hours
 * of active use (ui/rating.js) and sends the stars with where the person was and the seconds spent in each part of
 * the app since their last rating, as the parts' translation keys. Here they become the parts' English names and
 * minutes, and go to BitPull's server for the Super Admin. Names of parts only: never what was done in them.
 */
export interface RatingFromUi {
  score: number;
  comment?: string;
  feature: string;
  usage: Record<string, number>;
}

const KEY = /^(view\.[a-z]+|panel(:[a-z0-9_.-]{1,60})?|ide(:[a-z0-9_.-]{1,60})?)$/i;

/** "view.chat" → "Chat"; "panel:cu.title" → "Panel › Use my computer"; "ide:…" → "Projects › …". Unknown keys are dropped. */
export function partName(key: string, en: Record<string, string>): string | null {
  if (!KEY.test(key)) return null;
  const [area, sub] = key.split(":", 2) as [string, string | undefined];
  const name = (k: string) => (en[k] ?? k).replace(/\s+/g, " ").trim().slice(0, 60);
  if (area.startsWith("view.")) return name(area);
  const base = area === "ide" ? name("view.projects") : name("view.panel");
  return sub ? `${base} › ${name(sub)}` : base;
}

export function ratingBody(r: RatingFromUi, en: Record<string, string>, meta: { version: string; platform: string; language: string }) {
  const usage: Record<string, number> = {};
  let seconds = 0;
  for (const [key, s] of Object.entries(r.usage ?? {}).slice(0, 200)) {
    const part = partName(key, en);
    const secs = Math.max(0, Math.min(Number(s) || 0, 10 * 86_400));
    if (!part || !secs) continue;
    seconds += secs;
    usage[part] = (usage[part] ?? 0) + secs;
  }
  const minutes = Object.fromEntries(
    Object.entries(usage)
      .map(([k, s]) => [k, Math.round(s / 60)] as const)
      .filter(([, m]) => m > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40),
  );
  const os = meta.platform === "darwin" ? "macos" : meta.platform === "win32" ? "windows" : meta.platform === "linux" ? "linux" : "other";
  return {
    score: Math.round(r.score),
    ...(r.comment?.trim() ? { comment: r.comment.trim().slice(0, 1000) } : {}),
    feature: partName(r.feature, en) ?? name0(en),
    usage: minutes,
    minutes: Math.round(seconds / 60),
    version: meta.version.slice(0, 40),
    os,
    language: meta.language.slice(0, 8),
  };
}
const name0 = (en: Record<string, string>) => en["view.panel"] ?? "Panel";

export async function sendRating(client: CoordinatorClient, r: RatingFromUi, meta: { version: string; platform: string; language: string }) {
  const en = JSON.parse(String((await uiAsset("i18n/en.json")) ?? "{}")) as Record<string, string>;
  return client.rate(ratingBody(r, en, meta));
}
