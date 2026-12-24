import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Two elements with one id (2026-12-23): the Video page's chat was drawn inside a hidden button of the list, so whoever
// made a video there saw nothing at all.
describe("the pages' ids", () => {
  for (const page of ["index.html", "ide.html"]) {
    it(`${page} uses each id once`, () => {
      const html = readFileSync(new URL(`../ui/${page}`, import.meta.url), "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
      const seen = new Map<string, number>();
      for (const m of html.matchAll(/\sid="([^"]+)"/g)) seen.set(m[1]!, (seen.get(m[1]!) ?? 0) + 1);
      expect([...seen].filter(([, n]) => n > 1).map(([id]) => id)).toEqual([]);
    });
  }
});
