import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { byWords, chunksOf, CodeIndex, indexFile, joined, kindOf, queryTerms, searchableFiles, type Embed } from "../src/codeindex.js";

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
    const { hits, index } = await ix.find("where is the login checked");
    expect(index).toBe("ready");
    expect(hits[0]!.path).toBe("src/auth.ts");
    expect((await ix.find("payment of an invoice")).hits[0]!.path).toBe("src/billing.py");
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
    const first = calls.flat().filter((t) => t.startsWith("title: ")).length;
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
    expect(calls.flat().map((t) => t.split("\n")[0])).toEqual(["title: src/chart.js | text: export const chartColor = 'red'; // chart color login"]);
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

  it("does not read a file again when only its date changed (another branch opened and closed)", async () => {
    const dir = project();
    const file = indexFile(dir, mkdtempSync(join(tmpdir(), "bp-index-home-")));
    const calls: string[][] = [];
    const ix = new CodeIndex(dir, fakeEmbed(calls), "fake", file);
    await ix.update();
    calls.length = 0;
    utimesSync(join(dir, "src", "auth.ts"), new Date(), new Date(Date.now() + 5000));
    await ix.update();
    expect(calls).toEqual([]);
  });

  it("works by words alone on a computer without the model, and says so", async () => {
    const dir = project();
    const ix = new CodeIndex(dir, async () => { throw new Error("no_index_model"); }, "fake", indexFile(dir, mkdtempSync(join(tmpdir(), "bp-index-home-"))));
    const r = await ix.find("where is the login checked");
    expect(r.index).toBe("words");
    expect(r.hits[0]!.path).toBe("src/auth.ts");
    expect(JSON.stringify(r)).not.toContain(".env");
  });

  it("answers while the first build goes on", async () => {
    const dir = project();
    let free = () => {};
    const slow: Embed = (t) => new Promise((r) => { free = () => r(t.map(() => [1, 1])); });
    const ix = new CodeIndex(dir, slow, "fake", indexFile(dir, mkdtempSync(join(tmpdir(), "bp-index-home-"))));
    const r = await ix.find("login password", 5, { waitMs: 30 });
    expect(r).toMatchObject({ index: "building", hits: [{ path: "src/auth.ts" }] });
    free();
  });

  it("serves an agent in its own copy: the words of the copy, the meaning of the project's one index, no removed file", async () => {
    const dir = project();
    const copy = project();
    rmSync(join(copy, "src", "billing.py"));
    writeFileSync(join(copy, "src", "newlogin.ts"), "export function newLogin() {} // login\n");
    const calls: string[][] = [];
    const ix = new CodeIndex(dir, fakeEmbed(calls), "fake", indexFile(dir, mkdtempSync(join(tmpdir(), "bp-index-home-"))));
    const paths = (await ix.find("login invoice", 10, { work: copy })).hits.map((h) => h.path);
    expect(paths).toContain("src/newlogin.ts");
    expect(paths).not.toContain("src/billing.py");
    expect(calls.flat().some((t) => t.includes("newLogin"))).toBe(false);
  });

  it("leaves out what git ignores, keeps new files and a project inside the project", async () => {
    const dir = project();
    const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "ignore" });
    git(dir, "init");
    writeFileSync(join(dir, ".gitignore"), "copies/\n.env\n");
    for (const d of ["copies", "inner"]) mkdirSync(join(dir, d));
    writeFileSync(join(dir, "copies", "auth.ts"), "login");
    writeFileSync(join(dir, "inner", "x.ts"), "login");
    git(join(dir, "inner"), "init");
    const paths = (await searchableFiles(dir)).map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["src/auth.ts", "inner/x.ts"]));
    expect(paths.some((p) => p.startsWith("copies/"))).toBe(false);
  });

  it("puts the code first: before tests, documents and translations, unless the question is about them", () => {
    expect(["src/a.ts", "test/a.ts", "src/a.test.ts", "tests/test_a.py", "README.md", "ui/i18n/it.json", "web/legal/it/terms.md", "package.json", "src/latest.ts"].map(kindOf))
      .toEqual(["code", "test", "test", "test", "doc", "data", "data", "config", "code"]);
    const at = (path: string) => ({ path, start: 1, end: 9 });
    const meaning = ["ui/i18n/it.json", "a.test.ts", "docs/x.md", "src/auth.ts"].map(at);
    expect(joined(meaning, [], "dove si controlla la password", 4)[0]!.path).toBe("src/auth.ts");
    expect(joined(meaning, [], "the Italian translation of the password error", 4)[0]!.path).toBe("ui/i18n/it.json");
    expect(joined(meaning, [], "the tests of the login", 4)[0]!.path).toBe("a.test.ts");
  });

  it("reads names as they are and in their parts, without the words that say nothing", () => {
    expect(queryTerms("where is the checkLogin hashed")).toEqual(["checklogin", "check", "login", "hash"]);
    expect(queryTerms("the of and")).toEqual([]);
    const files = [{ path: "a.ts", text: "const x = 1;" }, { path: "b.ts", text: "function checkLogin() {}" }];
    expect(byWords(files, "checkLogin").map((p) => p.path)).toEqual(["b.ts"]);
  });
});
