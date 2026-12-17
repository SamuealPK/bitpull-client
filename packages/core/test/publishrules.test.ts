import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Owner's rule, 2026-12-16: nothing reaches people by itself. A tag only prepares a draft; "Publish the version",
// started by hand after the owner's second yes, makes it public.
describe("publication rules", () => {
  const dir = join(__dirname, "../../../.github/workflows");
  const read = (f: string) => readFileSync(join(dir, f), "utf8");
  const trigger = (s: string) => /^on:\n([\s\S]*?)(?=^\S)/m.exec(s)![1]!.replace(/^\s*#.*$/gm, "");
  it("no workflow started by a push or a tag makes anything public", () => {
    for (const f of readdirSync(dir)) {
      const s = read(f).replace(/^\s*#.*$/gm, "");
      if (!/^\s+push:/m.test(trigger(read(f)))) continue;
      // Blender's job image is the exception: lending computers ask for it by a fixed version.
      if (f === "blender-image.yml") continue;
      expect(s, f).not.toMatch(/--draft=false|npm publish|mcp-publisher publish|git push|push: true|gh workflow run/);
    }
    expect(read("release.yml")).toContain("--draft --target main");
  });
  it("one workflow publishes a version, only by hand and only from a tag, and starts the rest", () => {
    const s = read("publish-version.yml");
    expect(trigger(s).trim()).toBe("workflow_dispatch:");
    expect(s).toContain("if: github.ref_type == 'tag'");
    for (const w of ["npm-publish.yml", "client-export.yml", "rented-node-image.yml", "trainer-image.yml"]) expect(s).toContain(w);
  });
});
