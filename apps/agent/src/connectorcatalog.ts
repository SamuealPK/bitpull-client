/**
 * Connectors people know (Higgsfield, Notion, Linear, Figma, Stripe, Supabase…): remote MCP servers that
 * BitPull connects with the person's own login (OAuth, a click in the browser), a key, or nothing.
 *
 * Each address was checked live on 2026-12-02 (an MCP "initialize" answered, or asked for a login that
 * BitPull can do on its own: dynamic client registration). Servers that need an app registered by BitPull
 * first (Slack, Zoom, Box…) are left out until one exists. Any other server: "Add by address", or the
 * official MCP registry search.
 */
/** google: Google's own servers, which want an app registered with Google (googleapps.ts). */
export type ConnectorAuth = "oauth" | "key" | "open" | "google";
export interface Connector {
  id: string;
  name: string;
  category: string;
  url: string;
  auth: ConnectorAuth;
  /** For "key": the header that carries it, what goes before it, and where the person makes one. */
  header?: string;
  prefix?: string;
  keyUrl?: string;
  /** For "google": what is asked for, no more. */
  scope?: string;
}
export const CONNECTORS_CHECKED = "2026-12-02";
export const CONNECTOR_CATEGORIES = ["dev", "design", "media", "docs", "db", "data", "work", "comm", "meetings", "crm", "pay", "marketing", "cms", "search", "auto", "files"] as const;
// Google's own MCP servers, checked live on 2026-12-29; the permissions are those of Google's guides.
const G = "https://www.googleapis.com/auth/";
export const CONNECTORS: Connector[] = [
  { id: "gmail", name: "Gmail", category: "comm", url: "https://gmailmcp.googleapis.com/mcp/v1", auth: "google", scope: `${G}gmail.modify` },
  { id: "google-calendar", name: "Google Calendar", category: "work", url: "https://calendarmcp.googleapis.com/mcp/v1", auth: "google", scope: `${G}calendar.calendarlist.readonly ${G}calendar.events` },
  { id: "google-drive", name: "Google Drive", category: "files", url: "https://drivemcp.googleapis.com/mcp/v1", auth: "google", scope: `${G}drive.readonly ${G}drive.file` },
  {"id":"airtable","name":"Airtable","category":"db","url":"https://mcp.airtable.com/mcp","auth":"oauth"},
  {"id":"apify","name":"Apify","category":"search","url":"https://mcp.apify.com","auth":"oauth"},
  {"id":"asana","name":"Asana","category":"work","url":"https://mcp.asana.com/mcp","auth":"open"},
  {"id":"astro-docs","name":"Astro Docs","category":"docs","url":"https://mcp.docs.astro.build/mcp","auth":"open"},
  {"id":"atlassian","name":"Atlassian","category":"dev","url":"https://mcp.atlassian.com/v1/mcp","auth":"oauth"},
  {"id":"attio","name":"Attio","category":"crm","url":"https://mcp.attio.com/mcp","auth":"oauth"},
  {"id":"audioscrape","name":"Audioscrape","category":"docs","url":"https://mcp.audioscrape.com","auth":"oauth"},
  {"id":"aws-knowledge","name":"AWS Knowledge","category":"dev","url":"https://knowledge-mcp.global.api.aws","auth":"open"},
  {"id":"bgpt","name":"BGPT","category":"data","url":"https://bgpt.pro/mcp/mcp","auth":"open"},
  {"id":"buildkite","name":"Buildkite","category":"dev","url":"https://mcp.buildkite.com/mcp","auth":"oauth"},
  {"id":"calendly","name":"Calendly","category":"work","url":"https://mcp.calendly.com","auth":"oauth"},
  {"id":"canva","name":"Canva","category":"design","url":"https://mcp.canva.com/mcp","auth":"oauth"},
  {"id":"circleback","name":"Circleback","category":"meetings","url":"https://circleback.ai/api/mcp","auth":"oauth"},
  {"id":"clickup","name":"ClickUp","category":"work","url":"https://mcp.clickup.com/mcp","auth":"oauth"},
  {"id":"close-crm","name":"Close CRM","category":"crm","url":"https://mcp.close.com/mcp","auth":"oauth"},
  {"id":"cloudflare-browser","name":"Cloudflare Browser","category":"search","url":"https://browser.mcp.cloudflare.com/mcp","auth":"oauth"},
  {"id":"cloudflare-builds","name":"Cloudflare Builds","category":"dev","url":"https://builds.mcp.cloudflare.com/mcp","auth":"oauth"},
  {"id":"cloudflare-docs","name":"Cloudflare Docs","category":"docs","url":"https://docs.mcp.cloudflare.com/mcp","auth":"open"},
  {"id":"cloudflare-observability","name":"Cloudflare Observability","category":"dev","url":"https://observability.mcp.cloudflare.com/mcp","auth":"oauth"},
  {"id":"cloudflare-radar","name":"Cloudflare Radar","category":"data","url":"https://radar.mcp.cloudflare.com/mcp","auth":"oauth"},
  {"id":"cloudflare-workers","name":"Cloudflare Workers","category":"dev","url":"https://bindings.mcp.cloudflare.com/mcp","auth":"oauth"},
  {"id":"cloudinary","name":"Cloudinary","category":"media","url":"https://asset-management.mcp.cloudinary.com/mcp","auth":"oauth"},
  {"id":"contentful","name":"Contentful","category":"cms","url":"https://mcp.contentful.com/mcp","auth":"oauth"},
  {"id":"context7","name":"Context7","category":"docs","url":"https://mcp.context7.com/mcp","auth":"open"},
  {"id":"cortex","name":"Cortex","category":"dev","url":"https://mcp.cortex.io/mcp","auth":"oauth"},
  {"id":"deepwiki","name":"DeepWiki","category":"docs","url":"https://mcp.deepwiki.com/mcp","auth":"open"},
  {"id":"dodo-payments","name":"Dodo Payments","category":"pay","url":"https://mcp.dodopayments.com/mcp","auth":"oauth"},
  {"id":"dropbox","name":"Dropbox","category":"files","url":"https://mcp.dropbox.com/mcp","auth":"oauth"},
  {"id":"egnyte","name":"Egnyte","category":"files","url":"https://mcp-server.egnyte.com/mcp","auth":"oauth"},
  {"id":"exa-search","name":"Exa Search","category":"search","url":"https://mcp.exa.ai/mcp","auth":"open"},
  {"id":"fathom","name":"Fathom","category":"meetings","url":"https://api.fathom.ai/mcp","auth":"oauth"},
  {"id":"figma","name":"Figma","category":"design","url":"https://mcp.figma.com/mcp","auth":"oauth"},
  {"id":"find-a-domain","name":"Find-A-Domain","category":"work","url":"https://api.findadomain.dev/mcp","auth":"open"},
  {"id":"firecrawl","name":"Firecrawl","category":"search","url":"https://mcp.firecrawl.dev/mcp","auth":"open"},
  {"id":"fireflies","name":"Fireflies.ai","category":"meetings","url":"https://api.fireflies.ai/mcp","auth":"oauth"},
  {"id":"gamma","name":"Gamma","category":"design","url":"https://mcp.gamma.app/mcp","auth":"oauth"},
  {"id":"github","name":"GitHub","category":"dev","url":"https://api.githubcopilot.com/mcp","auth":"key","header":"Authorization","prefix":"Bearer ","keyUrl":"https://github.com/settings/personal-access-tokens"},
  {"id":"globalping","name":"Globalping","category":"dev","url":"https://mcp.globalping.dev/mcp","auth":"oauth"},
  {"id":"google-big-query","name":"Google Big Query","category":"data","url":"https://bigquery.googleapis.com/mcp","auth":"key","header":"X-Goog-Api-Key","prefix":"","keyUrl":"https://console.cloud.google.com/apis/credentials"},
  {"id":"google-compute-engine","name":"Google Compute Engine","category":"dev","url":"https://compute.googleapis.com/mcp","auth":"key","header":"X-Goog-Api-Key","prefix":"","keyUrl":"https://console.cloud.google.com/apis/credentials"},
  {"id":"google-gke","name":"Google GKE","category":"dev","url":"https://container.googleapis.com/mcp","auth":"key","header":"X-Goog-Api-Key","prefix":"","keyUrl":"https://console.cloud.google.com/apis/credentials"},
  {"id":"google-maps","name":"Google Maps","category":"data","url":"https://mapstools.googleapis.com/mcp","auth":"key","header":"X-Goog-Api-Key","prefix":"","keyUrl":"https://console.cloud.google.com/apis/credentials"},
  {"id":"granola","name":"Granola","category":"meetings","url":"https://mcp.granola.ai/mcp","auth":"oauth"},
  {"id":"higgsfield","name":"Higgsfield","category":"media","url":"https://mcp.higgsfield.ai/mcp","auth":"oauth"},
  {"id":"hubspot","name":"HubSpot","category":"crm","url":"https://app.hubspot.com/mcp/v1/http","auth":"key","header":"Authorization","prefix":"Bearer ","keyUrl":"https://developers.hubspot.com/docs/apps/private-apps"},
  {"id":"hugging-face","name":"Hugging Face","category":"dev","url":"https://hf.co/mcp","auth":"open"},
  {"id":"instant","name":"Instant","category":"dev","url":"https://mcp.instantdb.com/mcp","auth":"oauth"},
  {"id":"intercom","name":"Intercom","category":"comm","url":"https://mcp.intercom.com/mcp","auth":"oauth"},
  {"id":"invidio","name":"Invidio","category":"media","url":"https://mcp.invideo.io/mcp","auth":"oauth"},
  {"id":"jam","name":"Jam","category":"dev","url":"https://mcp.jam.dev/mcp","auth":"oauth"},
  {"id":"javadocs","name":"Javadocs","category":"dev","url":"https://www.javadocs.dev/mcp","auth":"open"},
  {"id":"klaviyo","name":"Klaviyo","category":"marketing","url":"https://mcp.klaviyo.com/mcp","auth":"oauth"},
  {"id":"linear","name":"Linear","category":"work","url":"https://mcp.linear.app/mcp","auth":"oauth"},
  {"id":"mailchimp","name":"Mailchimp","category":"marketing","url":"https://mcp.mailchimp.com/mcp","auth":"oauth"},
  {"id":"make","name":"Make","category":"auto","url":"https://mcp.make.com","auth":"oauth"},
  {"id":"manifold","name":"Manifold","category":"data","url":"https://api.manifold.markets/v0/mcp","auth":"open"},
  {"id":"mercado-pago","name":"Mercado Pago","category":"pay","url":"https://mcp.mercadopago.com/mcp","auth":"oauth"},
  {"id":"meta-ads-by-pipeboard","name":"Meta Ads by Pipeboard","category":"marketing","url":"https://mcp.pipeboard.co/meta-ads-mcp","auth":"oauth"},
  {"id":"miro","name":"Miro","category":"design","url":"https://mcp.miro.com/","auth":"oauth"},
  {"id":"monday","name":"monday.com","category":"work","url":"https://mcp.monday.com/mcp","auth":"oauth"},
  {"id":"morningstar","name":"MorningStar","category":"data","url":"https://mcp.morningstar.com/mcp","auth":"oauth"},
  {"id":"mux","name":"Mux","category":"media","url":"https://mcp.mux.com","auth":"oauth"},
  {"id":"neon","name":"Neon","category":"dev","url":"https://mcp.neon.tech/mcp","auth":"oauth"},
  {"id":"netlify","name":"Netlify","category":"dev","url":"https://netlify-mcp.netlify.app/mcp","auth":"oauth"},
  {"id":"notion","name":"Notion","category":"work","url":"https://mcp.notion.com/mcp","auth":"oauth"},
  {"id":"octagon","name":"Octagon","category":"data","url":"https://mcp.octagonagents.com/mcp","auth":"oauth"},
  {"id":"openzeppelin-cairo-contracts","name":"OpenZeppelin Cairo Contracts","category":"dev","url":"https://mcp.openzeppelin.com/contracts/cairo/mcp","auth":"open"},
  {"id":"openzeppelin-solidity-contracts","name":"OpenZeppelin Solidity Contracts","category":"dev","url":"https://mcp.openzeppelin.com/contracts/solidity/mcp","auth":"open"},
  {"id":"openzeppelin-stellar-contracts","name":"OpenZeppelin Stellar Contracts","category":"dev","url":"https://mcp.openzeppelin.com/contracts/stellar/mcp","auth":"open"},
  {"id":"openzeppelin-stylus-contracts","name":"OpenZeppelin Stylus Contracts","category":"dev","url":"https://mcp.openzeppelin.com/contracts/stylus/mcp","auth":"open"},
  {"id":"otter","name":"Otter.ai","category":"meetings","url":"https://mcp.otter.ai/mcp","auth":"oauth"},
  {"id":"parallel-search-mcp","name":"Parallel Search","category":"search","url":"https://search-mcp.parallel.ai/mcp","auth":"oauth"},
  {"id":"parallel-task-mcp","name":"Parallel Task","category":"search","url":"https://task-mcp.parallel.ai/mcp","auth":"oauth"},
  {"id":"paypal","name":"PayPal","category":"pay","url":"https://mcp.paypal.com/mcp","auth":"oauth"},
  {"id":"pipedream","name":"Pipedream","category":"auto","url":"https://remote.mcp.pipedream.net","auth":"oauth"},
  {"id":"plaid","name":"Plaid","category":"pay","url":"https://api.dashboard.plaid.com/mcp/mcp","auth":"oauth"},
  {"id":"polar-signals","name":"Polar Signals","category":"dev","url":"https://api.polarsignals.com/api/mcp/","auth":"oauth"},
  {"id":"port-io","name":"Port IO","category":"dev","url":"https://mcp.port.io/v1","auth":"oauth"},
  {"id":"posthog","name":"PostHog","category":"data","url":"https://mcp.posthog.com/mcp","auth":"oauth"},
  {"id":"postman","name":"Postman","category":"dev","url":"https://mcp.postman.com/mcp","auth":"oauth"},
  {"id":"prisma-postgres","name":"Prisma Postgres","category":"db","url":"https://mcp.prisma.io/mcp","auth":"oauth"},
  {"id":"ramp","name":"Ramp","category":"pay","url":"https://ramp-mcp-remote.ramp.com/mcp","auth":"oauth"},
  {"id":"read-ai","name":"Read AI","category":"meetings","url":"https://api.read.ai/mcp","auth":"oauth"},
  {"id":"replicate","name":"Replicate","category":"media","url":"https://mcp.replicate.com/mcp","auth":"oauth"},
  {"id":"resemble-ai","name":"Resemble AI","category":"docs","url":"https://mcp.resemble.ai/mcp","auth":"open"},
  {"id":"sanity","name":"Sanity","category":"cms","url":"https://mcp.sanity.io","auth":"oauth"},
  {"id":"searchapi","name":"SearchAPI","category":"search","url":"https://www.searchapi.io/mcp","auth":"oauth"},
  {"id":"semgrep","name":"Semgrep","category":"dev","url":"https://mcp.semgrep.ai/mcp","auth":"oauth"},
  {"id":"sentry","name":"Sentry","category":"dev","url":"https://mcp.sentry.dev/mcp","auth":"oauth"},
  {"id":"simplescraper","name":"Simplescraper","category":"work","url":"https://mcp.simplescraper.io/mcp","auth":"oauth"},
  {"id":"square","name":"Square","category":"pay","url":"https://mcp.squareup.com/mcp","auth":"oauth"},
  {"id":"stripe","name":"Stripe","category":"pay","url":"https://mcp.stripe.com/","auth":"oauth"},
  {"id":"supabase","name":"Supabase","category":"db","url":"https://mcp.supabase.com/mcp","auth":"oauth"},
  {"id":"telnyx","name":"Telnyx","category":"comm","url":"https://api.telnyx.com/v2/mcp","auth":"open"},
  {"id":"thoughtspot","name":"ThoughtSpot","category":"data","url":"https://agent.thoughtspot.app/mcp","auth":"oauth"},
  {"id":"tl-dv","name":"tl;dv","category":"meetings","url":"https://mcp.tldv.io/mcp","auth":"oauth"},
  {"id":"todoist","name":"Todoist","category":"work","url":"https://ai.todoist.net/mcp","auth":"oauth"},
  {"id":"vercel","name":"Vercel","category":"dev","url":"https://mcp.vercel.com/","auth":"oauth"},
  {"id":"webflow","name":"Webflow","category":"cms","url":"https://mcp.webflow.com/mcp","auth":"oauth"},
  {"id":"wix","name":"Wix","category":"cms","url":"https://mcp.wix.com/mcp","auth":"oauth"},
  {"id":"wolfram","name":"Wolfram","category":"work","url":"https://agenttools.wolfram.com/mcp","auth":"open"},
  {"id":"zapier","name":"Zapier","category":"auto","url":"https://mcp.zapier.com/api/mcp/mcp","auth":"oauth"},
  {"id":"zenable","name":"Zenable","category":"dev","url":"https://mcp.zenable.app/","auth":"oauth"},
];
