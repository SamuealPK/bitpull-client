/**
 * Connectors in the desktop app (owner's decision, 2026-12-05): the SAME list as the website's (one per BitPull
 * account, packages/core/src/connectors.ts), with this computer's own MCP connectors (connectorcatalog.ts) merged
 * into the same cards: one card per service.
 *   - Keys for sites and apps (Stripe, Resend, OpenAI…): saved encrypted in the person's BitPull account
 *     (POST /v1/connectors); this computer sends them once, when the person types them, and never shows them again.
 *   - MCP servers for the agent of Projects (Notion, Figma, Linear…): the login stays on this computer, as before
 *     (mcpintegrations.ts).
 * Nothing here ever returns a key's value.
 */
import { connectorsPublic, type AppConnectorSecret } from "@bitpull/core";
import type { AccountConnectors } from "./client.js";
import { connectorList, integrations, updateIntegration } from "./mcpintegrations.js";
import { ToolError } from "./tools.js";

/** The desktop MCP catalogue's categories, in the account list's categories. */
const LOCAL_CATEGORY: Record<string, string> = {
  dev: "dev", design: "media", media: "media", docs: "dev", db: "backend", data: "analytics", work: "work", comm: "msg", meetings: "work",
  crm: "crm", pay: "pay", marketing: "social", cms: "other", search: "dev", auto: "work", files: "other",
};

export interface ConnectorCard {
  id: string;
  name: string;
  category: string;
  color: string;
  description: string;
  website?: string;
  docs?: string;
  popular?: number;
  aliases: string[];
  /** The keys it takes (names only): empty for a service that only has an MCP server. */
  secrets: AppConnectorSecret[];
  custom?: boolean;
  /** Saved in the person's BitPull account: the key NAMES, and in how many web projects it is used. */
  account: { secrets: string[]; projects: number } | null;
  /** This computer's MCP connector for the agent of Projects, when the service has one. */
  local: { id: string; auth: "oauth" | "key" | "open" | "google"; added: boolean; loggedIn?: boolean; keyUrl?: string } | null;
  connected: boolean;
}

type Client = { loggedIn: boolean; connectorsAccount(): Promise<AccountConnectors> };

/** Every service once, with what is connected in the account and on this computer. */
export async function connectorCards(client: Client, lang?: string) {
  const pub = connectorsPublic(lang);
  const local = await connectorList();
  let account: AccountConnectors | null = null;
  let accountError: string | null = null;
  if (client.loggedIn) {
    try {
      account = await client.connectorsAccount();
    } catch (err) {
      accountError = (err as { code?: string }).code ?? "offline";
    }
  }
  const saved = new Map((account?.connectors ?? []).map((c) => [c.id, c]));
  const localById = new Map(local.map((l) => [l.id, l]));
  const usedLocal = new Set<string>();
  const localOf = (l: (typeof local)[number] | undefined): ConnectorCard["local"] => {
    if (!l) return null;
    usedLocal.add(l.id);
    return { id: l.id, auth: l.auth, added: l.added, ...(l.loggedIn !== undefined ? { loggedIn: l.loggedIn } : {}), ...(l.keyUrl ? { keyUrl: l.keyUrl } : {}) };
  };
  const localOn = (l: ConnectorCard["local"]) => !!l?.added && ((l.auth !== "oauth" && l.auth !== "google") || !!l.loggedIn);
  const accOf = (id: string) => {
    const a = saved.get(id);
    return a ? { secrets: a.secrets ?? [], projects: a.projects?.length ?? 0 } : null;
  };
  // Google Drive: the website's is read by the browser (bxgoogle.js); this computer's own connector is added below.
  const cards: ConnectorCard[] = pub.connectors.filter((c) => c.mcp?.auth !== "google").map((c) => {
    const l = localOf(localById.get(c.id) ?? (c.mcp ? localById.get(c.mcp.id) : undefined));
    const account = accOf(c.id);
    return {
      id: c.id, name: c.name, category: c.category, color: c.color, description: c.description, website: c.website, docs: c.docs,
      ...(c.popular ? { popular: c.popular } : {}), aliases: c.aliases, secrets: c.secrets, account, local: l, connected: !!account || localOn(l),
    };
  });
  for (const l of local) {
    if (usedLocal.has(l.id)) continue;
    const lc = localOf(l);
    cards.push({ id: l.id, name: l.name, category: LOCAL_CATEGORY[l.category] ?? "dev", color: "#64748b", description: "", aliases: [], secrets: [], account: null, local: lc, connected: localOn(lc) });
  }
  // The person's own APIs, added by name in the account.
  for (const a of account?.connectors ?? []) {
    if (cards.some((c) => c.id === a.id)) continue;
    cards.push({ id: a.id, name: a.name, category: "other", color: "#64748b", description: "", aliases: [], secrets: (a.secrets ?? []).map((name) => ({ name })), custom: true, account: accOf(a.id), local: null, connected: true });
  }
  return { loggedIn: client.loggedIn, accountError, categories: pub.categories, popular: pub.popular, connectors: cards };
}

/** What an AI reads: compact, names only. */
export function connectorsForAi(view: Awaited<ReturnType<typeof connectorCards>>) {
  return {
    loggedIn: view.loggedIn,
    how: "use_connector writes a connected service's keys to a project's .env.local (you get only the variable names). Services with keys: connected in the person's BitPull account (Connectors). MCP connectors (mcp) are tools of the agent of Projects.",
    connectors: view.connectors.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      ...(c.secrets.length ? { keys: c.secrets.map((s) => `${s.name}${s.public ? " (public)" : ""}${s.optional ? " (optional)" : ""}`) } : {}),
      connected: c.connected,
      ...(c.account ? { inAccount: true } : {}),
      ...(c.local ? { mcp: c.local.added ? ((c.local.auth === "oauth" || c.local.auth === "google") && !c.local.loggedIn ? "needs_login" : "on") : "off" } : {}),
    })),
  };
}

/** Disconnects a card: its keys leave the account (and every project they were attached to); its MCP connector, this computer. */
export async function disconnectCard(client: Client & { connectorRemove(id: string): Promise<unknown> }, id: string, lang?: string) {
  const key = String(id ?? "");
  if (!key) throw new ToolError("invalid_request");
  const cards = (await connectorCards(client)).connectors;
  const card = cards.find((c) => c.id === key);
  if (!card) throw new ToolError("connector_not_found");
  if (card.account) await client.connectorRemove(card.id);
  if (card.local?.added) {
    const i = (await integrations()).find((x) => x.connector === card.local!.id || x.name === card.local!.id);
    if (i) await updateIntegration({ name: i.name, remove: true });
  }
  return connectorCards(client, lang);
}
