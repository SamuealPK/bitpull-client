import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ui = join(import.meta.dirname, "..", "ui");

// The dashboard page and the scripts that draw inside it. A colour variable that the theme
// never defines falls back to its default (often white), which made the "new version" note
// light text on a white box in the dark theme.
const pageFiles = ["index.html", "pcfiles.js", "quick.js", "skills.js", "modelpicker.js", "voice.js", "drop.js", "terminal.js"];

function defined(text: string): Set<string> {
  return new Set([...text.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]!));
}

describe("dashboard colours", () => {
  it("only use colour variables that the themes define", () => {
    const texts = pageFiles.map((f) => [f, readFileSync(join(ui, f), "utf8")] as const);
    const known = new Set(texts.flatMap(([, t]) => [...defined(t)]));
    const missing: string[] = [];
    for (const [file, text] of texts) {
      // An undefined variable is a problem when nothing themed stands behind it: no fallback,
      // or a fixed colour. A fallback to another variable or a size (var(--head, 67px)) is fine.
      for (const m of text.matchAll(/(?<!var\(--[a-z0-9-]+\s*,\s*)var\((--[a-z0-9-]+)\s*(\)|,\s*(#|rgb|hsl|white|black))/gi)) {
        if (!known.has(m[1]!)) missing.push(`${file}: ${m[1]}`);
      }
    }
    expect([...new Set(missing)]).toEqual([]);
  });
});
