import { expect, it } from "vitest";
import { connectorEntries, connectorsPublic, connectorWords } from "../src/index.js";

const LANGS = ["zh", "hi", "es", "ar", "fr", "bn", "pt", "ru", "id", "de", "it"];

it("every connector has its line in every language, and no line is left over", () => {
  const english = connectorEntries();
  const want = [...english.map((c) => c.id), ...english.filter((c) => c.secrets.length && c.mcp).map((c) => `${c.id}+`)].sort();
  for (const lang of LANGS) {
    const words = connectorWords(lang)!;
    expect([...words.keys()].sort(), lang).toEqual(want);
    for (const [id, text] of words) expect(text.length, `${lang} ${id}`).toBeGreaterThan(3);
    // A service's own words that are the same in every language must sit on the right line.
    for (const [id, word] of [["neon", "Postgres"], ["pinecone", /./], ["opencage", /./], ["bluesky", "Bluesky"], ["google-analytics", "GA4"], ["serpapi", "JSON"], ["astro-docs", "Astro"], ["jira+", "Confluence"], ["upstash-qstash", "HTTP"], ["auth0", "Okta"], ["ipinfo", "IP"], ["netlify", "Netlify"]] as const) expect(words.get(id), `${lang} ${id}`).toMatch(word);
  }
});

it("the list comes in the language asked, English when unknown, with the English words still found", () => {
  const it_ = connectorsPublic("it").connectors.find((c) => c.id === "stripe")!;
  expect(it_.description).toBe("Pagamenti online, abbonamenti e fatture.");
  expect(it_.mcp!.reads).toContain("documentazione di Stripe");
  expect(it_.aliases).toContain("Online payments, subscriptions and invoices.");
  expect(connectorsPublic("it").connectors.find((c) => c.id === "figma")!.mcp!.reads).toContain("Design");
  expect(connectorsPublic("__proto__").connectors).toEqual(connectorsPublic().connectors);
});
