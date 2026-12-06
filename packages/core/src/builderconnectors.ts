/**
 * Builder connectors of Crea con BitPull (owner's decision, 2026-12-05): while it builds, the AI can READ the person's
 * Notion pages, Figma designs, Linear issues, GitHub repositories… like Lovable's chat connectors. Not the app
 * connectors (appconnectors.ts: keys the published app uses) and not the desktop's MCP connectors
 * (apps/agent/src/connectorcatalog.ts, where these entries come from: remote MCP servers over HTTPS).
 *
 * The person's login (OAuth token) or personal token stays in THEIR BROWSER (IndexedDB of bitpull.cloud). It passes
 * through BitPull's server only for each request (services/coordinator/src/mcprelay.ts), never stored, never logged.
 *
 * Names are brand names (never translated); `reads` is one line in English, like the app connectors' descriptions.
 */

/** "oauth": the person logs in to the service (OAuth 2.1, PKCE, the client registered on its own); "key": a personal
 * token pasted once; "open": public documentation, nothing to log in to; "google": Google Drive read DIRECTLY by the
 * browser (Google Identity Services, scope drive.file, and Google's Picker: only the files the person chooses), not
 * an MCP server, and off until the server has GOOGLE_PICKER_CLIENT_ID and GOOGLE_PICKER_API_KEY (/public/google-drive). */
export type BuilderConnectorAuth = "oauth" | "key" | "open" | "google";

export interface BuilderConnector {
  id: string;
  name: string;
  /** The remote MCP server (streamable HTTP, HTTPS only); for "google", Google Drive's API (called by the browser). */
  url: string;
  auth: BuilderConnectorAuth;
  /** Brand colour for the letter icon (no logos are copied). */
  color: string;
  /** What the AI can read there, in English (one line). */
  reads: string;
  /** Words and addresses in a message that mean "use this service" (the name is always one). */
  mentions: string[];
  /** For "key": the header that carries it, what goes before it, and where the person makes one. */
  header?: string;
  prefix?: string;
  keyUrl?: string;
  /** The service's own site, when the address above is not it (Google Drive). */
  website?: string;
}

/** Checked against the desktop's list (live on 2026-12-02); the browser flow itself is new on 2026-12-05. */
export const BUILDER_CONNECTORS_CHECKED = "2026-12-05";

export const BUILDER_CONNECTORS: BuilderConnector[] = [
  { id: "notion", name: "Notion", url: "https://mcp.notion.com/mcp", auth: "oauth", color: "#111111", reads: "Pages, databases and notes: briefs, texts, menus, price lists.", mentions: ["notion.so", "notion.site"] },
  { id: "figma", name: "Figma", url: "https://mcp.figma.com/mcp", auth: "oauth", color: "#f24e1e", reads: "Designs and frames: layout, colours, fonts and texts to copy.", mentions: ["figma.com"] },
  { id: "linear", name: "Linear", url: "https://mcp.linear.app/mcp", auth: "oauth", color: "#5e6ad2", reads: "Issues, projects and their descriptions: what to build next.", mentions: ["linear.app"] },
  { id: "github", name: "GitHub", url: "https://api.githubcopilot.com/mcp", auth: "key", header: "Authorization", prefix: "Bearer ", keyUrl: "https://github.com/settings/personal-access-tokens", color: "#24292f", reads: "Repositories, files, issues and pull requests.", mentions: ["github.com"] },
  { id: "atlassian", name: "Atlassian", url: "https://mcp.atlassian.com/v1/mcp", auth: "oauth", color: "#0052cc", reads: "Jira issues and Confluence pages.", mentions: ["jira", "confluence", "atlassian.net"] },
  { id: "zapier", name: "Zapier", url: "https://mcp.zapier.com/api/mcp/mcp", auth: "oauth", color: "#ff4f00", reads: "Google Docs, Drive, Sheets and thousands of apps you enable in Zapier.", mentions: ["google docs", "google drive", "google sheets", "docs.google.com", "drive.google.com"] },
  { id: "asana", name: "Asana", url: "https://mcp.asana.com/mcp", auth: "oauth", color: "#f06a6a", reads: "Tasks, projects and their notes.", mentions: ["asana.com"] },
  { id: "monday", name: "monday.com", url: "https://mcp.monday.com/mcp", auth: "oauth", color: "#ff3d57", reads: "Boards, items and updates.", mentions: ["monday"] },
  { id: "airtable", name: "Airtable", url: "https://mcp.airtable.com/mcp", auth: "oauth", color: "#18bfff", reads: "Bases and tables: products, prices, lists to show.", mentions: ["airtable.com"] },
  { id: "canva", name: "Canva", url: "https://mcp.canva.com/mcp", auth: "oauth", color: "#00c4cc", reads: "Designs and brand kits: colours, fonts, texts.", mentions: ["canva.com"] },
  { id: "sentry", name: "Sentry", url: "https://mcp.sentry.dev/mcp", auth: "oauth", color: "#362d59", reads: "Errors of your apps, with where they happen.", mentions: ["sentry.io"] },
  { id: "stripe", name: "Stripe", url: "https://mcp.stripe.com/", auth: "oauth", color: "#635bff", reads: "Products, prices and Stripe's documentation.", mentions: ["stripe.com"] },
  { id: "supabase", name: "Supabase", url: "https://mcp.supabase.com/mcp", auth: "oauth", color: "#3ecf8e", reads: "Your projects' tables and schema.", mentions: ["supabase.co", "supabase.com"] },
  { id: "vercel", name: "Vercel", url: "https://mcp.vercel.com/", auth: "oauth", color: "#000000", reads: "Projects, deployments and their logs.", mentions: ["vercel.app", "vercel.com"] },
  { id: "hubspot", name: "HubSpot", url: "https://app.hubspot.com/mcp/v1/http", auth: "key", header: "Authorization", prefix: "Bearer ", keyUrl: "https://developers.hubspot.com/docs/apps/private-apps", color: "#ff7a59", reads: "Contacts, companies and deals.", mentions: ["hubspot.com"] },
  { id: "context7", name: "Context7", url: "https://mcp.context7.com/mcp", auth: "open", color: "#059669", reads: "Up-to-date docs of libraries and frameworks.", mentions: [] },
  { id: "deepwiki", name: "DeepWiki", url: "https://mcp.deepwiki.com/mcp", auth: "open", color: "#2563eb", reads: "Explanations of public GitHub repositories.", mentions: ["deepwiki.com"] },
  { id: "cloudflare-docs", name: "Cloudflare Docs", url: "https://docs.mcp.cloudflare.com/mcp", auth: "open", color: "#f38020", reads: "Cloudflare's documentation (Workers, D1, R2…).", mentions: ["cloudflare"] },
  // Google Drive directly (2026-12-05): Docs as text, Sheets as CSV, Slides as text, text files; only the files the
  // person chooses in Google's Picker (scope drive.file). The token stays in the browser and nothing passes through BitPull.
  { id: "google-drive", name: "Google Drive", url: "https://www.googleapis.com/drive/v3/", auth: "google", website: "https://drive.google.com", color: "#1a73e8", reads: "Docs, Sheets, Slides and files you choose: read as text.", mentions: ["google drive", "google docs", "google doc", "google sheets", "google sheet", "google slides", "docs.google.com", "drive.google.com"] },
  { id: "astro-docs", name: "Astro Docs", url: "https://mcp.docs.astro.build/mcp", auth: "open", color: "#bc52ee", reads: "Astro's documentation.", mentions: [] },
];

/** Limits the browser and the relay share. */
export const BUILDER_CONNECTOR_LIMITS = {
  /** Calls the builder AI may make to the services in one message. */
  callsPerTurn: 6,
  /** Rounds of "ask → read → ask again" in one message. */
  roundsPerTurn: 3,
  /** Text kept from one answer, and from all of them together, for the AI (characters). */
  resultChars: 15_000,
  contextChars: 60_000,
  /** Tools offered to the AI at once. */
  toolsPerTurn: 40,
  /** Connectors added by address (any public HTTPS MCP server). */
  custom: 10,
  /** Changes the AI may ask to make in one message (create an issue, a page, a comment…): each one is confirmed by the
   * person in the chat before it is sent, and a deleting one twice. */
  writesPerTurn: 3,
} as const;

/** The catalogue as the page needs it (/public/builder-connectors). */
export const builderConnectorsPublic = () => ({ checked: BUILDER_CONNECTORS_CHECKED, connectors: BUILDER_CONNECTORS, limits: BUILDER_CONNECTOR_LIMITS });

/** Whether an address is one of the catalogue's MCP servers. */
export const builderConnectorByUrl = (url: string) => BUILDER_CONNECTORS.find((c) => c.url === url) ?? null;
