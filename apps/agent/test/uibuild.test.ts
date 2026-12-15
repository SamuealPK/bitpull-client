import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Every script of the dashboard ships in the app: a file left out answers 404 there (the Models tab showed "agent_down"). */
describe("the app's build", () => {
  it("packs every ui/*.js file", () => {
    const build = readFileSync(join(__dirname, "..", "build.mjs"), "utf8");
    const scripts = readdirSync(join(__dirname, "..", "ui")).filter((f) => f.endsWith(".js"));
    expect(scripts).toContain("modellab.js");
    for (const f of scripts) expect(build.includes(`["${f}", join(here, "ui", "${f}")]`) || new RegExp(`^(?!.*out\\.push\\(\\["${f.replace(".", "\\.")}"[^\\n]*"[^\\n]*\\.js",).*"${f.replace(".", "\\.")}"`, "m").test(build), f).toBe(true);
  });
});
