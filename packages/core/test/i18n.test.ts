import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../../..");
const LANGUAGES = ["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "ru", "id", "de", "it"];
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

const sets = [
  { name: "app dashboard", dir: "apps/agent/ui/i18n" },
  { name: "app login screen", dir: "apps/desktop/dist/i18n" },
];

describe("translations", () => {
  for (const set of sets) {
    it(`${set.name}: every language has every string, with the same placeholders`, () => {
      const en = JSON.parse(readFileSync(join(root, set.dir, "en.json"), "utf8")) as Record<string, string>;
      for (const lang of LANGUAGES) {
        const file = join(root, set.dir, `${lang}.json`);
        expect(existsSync(file), `${set.dir}/${lang}.json missing`).toBe(true);
        const d = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
        expect(Object.keys(d), `${set.dir}/${lang}.json keys`).toEqual(Object.keys(en));
        for (const [k, v] of Object.entries(en)) expect(placeholders(d[k]!), `${lang} ${k}`).toEqual(placeholders(v));
      }
    });
  }
});
