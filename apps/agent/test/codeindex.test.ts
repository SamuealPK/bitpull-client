import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chunksOf, CodeIndex, indexFile, type Embed } from "../src/codeindex.js";

// A stand-in for the embedding model: one dimension per topic word, so "meaning" is predictable.
const TOPICS = ["login", "password", "invoice", "payment", "chart", "color"];
function fakeEmbed(calls: string[][] = []): Embed {
  return async (texts) => {
    calls.push(texts);
    return texts.map((t) => {
      const low = t.toLowerCase();
      return TOPICS.map((w) => (low.split(w).length - 1) + 0.01);
    });
  };
}

function project() {
  const dir = mkdtempSync(join(tmpdir(), "bp-index-"));
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
  writeFileSync(join(dir, "src", "auth.ts"), "export function checkLogin(user, password) {\n  // login: compare the password hash\n}\n");
  writeFileSync(join(dir, "src", "billing.py"), "def make_invoice(order):\n    # invoice and payment\n    pass\n");
  writeFileSync(join(dir, "src", "chart.js"), "export const chartColor = 'blue'; // chart color\n");
  writeFileSync(join(dir, ".env"), "PASSWORD=secret login login login\n");
  writeFileSync(join(dir, "node_modules", "x", "index.js"), "login login login");
  return dir;
}

describe("the project's index", () => {
  it("cuts files into overlapping pieces", () => {
    const text = Array.from({ length: 130 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(chunksOf(text).map((c) => [c.start, c.end])).toEqual([[1, 80], [65, 130]]);
    expect(chunksOf("   \n  ")).toEqual([]);
  });

  it("finds files by meaning, never reads credentials or dependencies", async () => {
    const dir = project();
    const home = mkdtempSync(join(tmpdir(), "bp-index-home-"));
    const calls: string[][] = [];
    const ix = new CodeIndex(dir, fakeEmbed(calls), "fake", indexFile(dir, home));
    const hits = await ix.search("where is the login checked");
    expect(hits[0]!.path).toBe("src/auth.ts");
    expect((await ix.search("payment of an invoice"))[0]!.path).toBe("src/billing.py");
    const sent = calls.flat().join("\n");
    expect(sent).not.toContain("secret");
    expect(sent).not.toContain("node_modules");
  });

  it("reads again only the files that changed, and forgets removed ones", async () => {
    const dir = project();
    const home = mkdtempSync(join(tmpdir(), "bp-index-home-"));
    const calls: string[][] = [];
    const file = indexFile(dir, home);
    await new CodeIndex(dir, fakeEmbed(calls), "fake", file).update();
    const first = calls.flat().filter((t) => t.startsWith("search_document")).length;
    expect(first).toBe(3);

    // A new index object reads what was saved: nothing changed, nothing is sent again.
    calls.length = 0;
    const ix = new CodeIndex(dir, fakeEmbed(calls), "fake", file);
    await ix.update();
    expect(calls).toEqual([]);

    writeFileSync(join(dir, "src", "chart.js"), "export const chartColor = 'red'; // chart color login\n");
    utimesSync(join(dir, "src", "chart.js"), new Date(), new Date(Date.now() + 5000));
    rmSync(join(dir, "src", "billing.py"));
    await ix.update();
    expect(calls.flat().map((t) => t.split("\n")[0])).toEqual(["search_document: src/chart.js"]);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(Object.keys(saved.files).sort()).toEqual(["src/auth.ts", "src/chart.js"]);
  });

  it("starts again from nothing when the model changes", async () => {
    const dir = project();
    const home = mkdtempSync(join(tmpdir(), "bp-index-home-"));
    const file = indexFile(dir, home);
    await new CodeIndex(dir, fakeEmbed(), "model-a", file).update();
    const calls: string[][] = [];
    await new CodeIndex(dir, fakeEmbed(calls), "model-b", file).update();
    expect(calls.flat().length).toBe(3);
  });
});
