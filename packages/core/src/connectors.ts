/**
 * Connectors of Crea con BitPull, as ONE list per account (owner's decision, 2026-12-05): each service is one card,
 * whatever it is used for. A card can carry:
 *   - keys for apps and sites (appconnectors.ts): kept encrypted in the person's account, attached to projects;
 *   - an MCP server the building AI reads (builderconnectors.ts): its login stays in the person's browser.
 * Stripe, Notion, GitHub, Supabase… have both, so they are one card with one "Connect".
 *
 * The page gets this list at /public/connectors?lang=it. Names are brand names (never translated); descriptions are
 * in the page's language (connectorwords.ts), with a translated line for the category; search also uses each category's translated
 * synonyms (the page's i18n) and the English words below.
 */
import { APP_CONNECTORS, APP_CONNECTOR_CATEGORIES, APP_CONNECTOR_LIMITS, type AppConnector, type AppConnectorCategory } from "./appconnectors.js";
import { CONNECTOR_WORDS } from "./connectorwords.js";
import { BUILDER_CONNECTORS, BUILDER_CONNECTOR_LIMITS, BUILDER_CONNECTORS_CHECKED, type BuilderConnector } from "./builderconnectors.js";

/** The "Popular" order (owner's list, 2026-12-05): these come first, in this order; the rest follow by name. */
export const POPULAR_CONNECTORS = [
  "stripe", "supabase", "openai", "resend", "google-maps", "google-sheets", "github", "notion", "airtable", "twilio",
  "shopify", "paypal", "anthropic", "slack-bot", "figma", "linear", "mailchimp", "hubspot", "cloudinary", "algolia",
  "firebase", "google-gemini", "telegram-bot", "sentry", "vercel", "clerk", "posthog", "google-analytics", "canva", "zapier",
];

/** An MCP entry of the builder that is the same service as an app connector with another id. */
const MCP_SAME_AS: Record<string, string> = { atlassian: "jira" };
/** Categories of the services that only have an MCP server. */
const MCP_ONLY_CATEGORY: Record<string, AppConnectorCategory> = {
  figma: "media", canva: "media", zapier: "work", "google-drive": "work", atlassian: "work", context7: "dev", deepwiki: "dev", "cloudflare-docs": "dev", "astro-docs": "dev",
};
/** English words people search with, beyond the name, the description and the category (all languages: i18n). */
const ALIASES: Record<string, string[]> = {
  stripe: ["payments", "checkout", "cards", "subscriptions", "pay"],
  paypal: ["payments", "checkout", "pay"],
  supabase: ["database", "postgres", "auth", "backend"],
  firebase: ["database", "auth", "backend", "google"],
  openai: ["chatgpt", "gpt", "ai", "llm", "images"],
  anthropic: ["claude", "ai", "llm"],
  "google-gemini": ["gemini", "ai", "llm", "google"],
  resend: ["email", "mail", "newsletter", "smtp"],
  "google-maps": ["maps", "map", "places", "directions", "google"],
  "google-sheets": ["spreadsheet", "sheets", "excel", "google"],
  github: ["git", "code", "repository"],
  notion: ["notes", "docs", "wiki"],
  airtable: ["spreadsheet", "database", "table"],
  twilio: ["sms", "phone", "whatsapp", "messages"],
  shopify: ["shop", "store", "ecommerce", "products"],
  "slack-bot": ["chat", "messages", "team"],
  "slack-webhook": ["chat", "messages", "team"],
  figma: ["design", "mockup", "ui"],
  linear: ["issues", "tasks", "tickets"],
  mailchimp: ["newsletter", "email", "marketing"],
  hubspot: ["crm", "contacts", "sales"],
  cloudinary: ["images", "photos", "video", "upload"],
  algolia: ["search"],
  "telegram-bot": ["messages", "chat", "notifications"],
  sentry: ["errors", "monitoring", "bugs"],
  zapier: ["automation", "google docs", "google drive", "integrations"],
  canva: ["design", "graphics", "brand"],
  "google-drive": ["docs", "documents", "google docs", "slides", "spreadsheet", "files", "google"],
};

export interface ConnectorMcp {
  /** The builder catalogue's id (the browser keeps the login under it). */
  id: string;
  url: string;
  auth: BuilderConnector["auth"];
  reads: string;
  mentions: string[];
  header?: string;
  prefix?: string;
  keyUrl?: string;
}
export interface ConnectorEntry extends Omit<AppConnector, "hint" | "auth"> {
  /** How its keys are made ("key", "token"…), or null when it has no keys (an MCP server only). */
  auth: AppConnector["auth"] | null;
  /** Position in the "Popular" order (1 = first), when it is there. */
  popular?: number;
  aliases: string[];
  mcp?: ConnectorMcp;
}

const mcpOf = (b: BuilderConnector): ConnectorMcp => ({
  id: b.id, url: b.url, auth: b.auth, reads: b.reads, mentions: b.mentions,
  ...(b.header ? { header: b.header, prefix: b.prefix ?? "" } : {}),
  ...(b.keyUrl ? { keyUrl: b.keyUrl } : {}),
});
const rank = (id: string) => {
  const i = POPULAR_CONNECTORS.indexOf(id);
  return i < 0 ? {} : { popular: i + 1 };
};

/** Every service once: the app catalogue with each one's MCP server when it has one, then the MCP-only services. */
export function connectorEntries(): ConnectorEntry[] {
  const byApp = new Map<string, BuilderConnector>();
  for (const b of BUILDER_CONNECTORS) byApp.set(MCP_SAME_AS[b.id] ?? b.id, b);
  const out: ConnectorEntry[] = APP_CONNECTORS.map(({ hint: _h, ...c }) => {
    const b = byApp.get(c.id);
    return { ...c, ...rank(c.id), aliases: [...(ALIASES[c.id] ?? []), ...(b?.mentions ?? [])], ...(b ? { mcp: mcpOf(b) } : {}) };
  });
  const known = new Set(APP_CONNECTORS.map((c) => c.id));
  for (const b of BUILDER_CONNECTORS) {
    if (known.has(MCP_SAME_AS[b.id] ?? b.id)) continue;
    let site = b.website ?? "https://bitpull.cloud";
    if (!b.website) {
      try {
        site = new URL(b.url).origin.replace(/\/\/(mcp|api|docs)\./, "//");
      } catch {}
    }
    out.push({
      id: b.id, name: b.name, category: MCP_ONLY_CATEGORY[b.id] ?? "dev", color: b.color, website: site, docs: site, auth: null, secrets: [],
      description: b.reads.slice(0, 80), ...rank(b.id), aliases: [...(ALIASES[b.id] ?? []), ...b.mentions], mcp: mcpOf(b),
    });
  }
  return out;
}

/** The descriptions of a language by service ("id", and "id+" for what the AI reads), or null for English. */
const parsed = new Map<string, Map<string, string>>();
export function connectorWords(lang?: string | null): Map<string, string> | null {
  const text = lang && Object.hasOwn(CONNECTOR_WORDS, lang) ? CONNECTOR_WORDS[lang] : undefined;
  if (!text) return null;
  let m = parsed.get(lang!);
  if (!m) parsed.set(lang!, (m = new Map(text.split("\n").map((l) => [l.slice(0, l.indexOf("|")), l.slice(l.indexOf("|") + 1)]))));
  return m;
}
/** The same list in a language; the English line stays among the search words. */
function entriesIn(lang?: string | null): ConnectorEntry[] {
  const words = connectorWords(lang);
  if (!words) return connectorEntries();
  return connectorEntries().map((c) => {
    const reads = words.get(`${c.id}+`) ?? (c.secrets.length ? undefined : words.get(c.id));
    return { ...c, description: words.get(c.id) ?? c.description, aliases: [...c.aliases, c.description], ...(c.mcp && reads ? { mcp: { ...c.mcp, reads } } : {}) };
  });
}

/** The whole list as the page needs it (/public/connectors). */
export const connectorsPublic = (lang?: string | null) => ({
  checked: BUILDER_CONNECTORS_CHECKED,
  categories: APP_CONNECTOR_CATEGORIES,
  popular: POPULAR_CONNECTORS,
  connectors: entriesIn(lang),
  limits: { ...APP_CONNECTOR_LIMITS, builder: BUILDER_CONNECTOR_LIMITS },
});
