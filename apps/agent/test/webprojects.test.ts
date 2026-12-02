import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { downloadWebProject, placeIn } from "../src/webprojects.js";

describe("projects made in the browser, brought to this computer", () => {
  it("keeps every file inside the folder", () => {
    expect(placeIn("/x/site", "css/a.css")).toBe("/x/site/css/a.css");
    for (const bad of ["../evil", "a/../../b", "", "a//b", "/"]) expect(placeIn("/x/site", bad)).toBeNull();
  });

  it("writes the files, the pictures and the chat (in .bitpull, never published), in a new folder", async () => {
    const parent = await mkdtemp(join(tmpdir(), "bp-web-"));
    const client = {
      webProjects: async () => ({ projects: [] }),
      webProject: async () => ({
        id: "11111111-2222-4333-8444-555555555555", name: "Pizzeria Bella", kind: "site" as const, site: "pizzeria-bella-1a2b", siteUrl: "https://pizzeria-bella-1a2b.x.workers.dev",
        chat: [{ role: "user", text: "fammi il sito" }, { role: "assistant", text: "Fatto", steps: ["index.html"] }],
        files: [{ path: "index.html", data: "<h1>Pizza</h1>", binary: false }, { path: "img/dot.png", data: Buffer.from("PNG").toString("base64"), binary: true }, { path: "../escape.txt", data: "no", binary: false }],
      }),
    };
    const r = await downloadWebProject(client, "11111111-2222-4333-8444-555555555555", parent);
    expect(r.folder).toBe(join(parent, "pizzeria-bella"));
    expect(r.files).toBe(2);
    expect(await readFile(join(r.folder, "index.html"), "utf8")).toBe("<h1>Pizza</h1>");
    expect(await readFile(join(r.folder, "img", "dot.png"), "utf8")).toBe("PNG");
    expect(await readFile(join(r.folder, ".bitpull", "web-chat.md"), "utf8")).toContain("## BitPull\n\nFatto");
    expect(JSON.parse(await readFile(join(r.folder, ".bitpull", "web-project.json"), "utf8")).site).toBe("pizzeria-bella-1a2b");
    // Again: a second folder, never written over.
    expect((await downloadWebProject(client, "11111111-2222-4333-8444-555555555555", parent)).folder).toBe(join(parent, "pizzeria-bella-2"));
  });
});
