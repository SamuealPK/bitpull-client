import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { copyTemplate, publishTemplate } from "../src/templates.js";

async function store() {
  let kept: Buffer | null = null;
  const server = createServer((req, res) => {
    if (req.method === "PUT") {
      const parts: Buffer[] = [];
      req.on("data", (c) => parts.push(c));
      req.on("end", () => ((kept = Buffer.concat(parts)), res.end("ok")));
      return;
    }
    res.end(kept ?? "");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/o`, close: () => server.close(), set: (b: Buffer) => (kept = b) };
}

describe("community templates in the app", () => {
  it("publishes only the sources, refuses a project with keys, and a copy lands in a new folder", async () => {
    const s = await store();
    const folder = await mkdtemp(join(tmpdir(), "bp-tplsrc-"));
    await writeFile(join(folder, "index.html"), "<h1>Bakery</h1>");
    await writeFile(join(folder, ".env"), "SECRET=1");
    await mkdir(join(folder, "node_modules", "x"), { recursive: true });
    await writeFile(join(folder, "node_modules", "x", "i.js"), "x");
    await mkdir(join(folder, "dist"));
    await writeFile(join(folder, "dist", "index.html"), "built");
    const made: unknown[] = [];
    const client = {
      templateCreate: async (b: unknown) => (made.push(b), { id: "11111111-1111-1111-1111-111111111111", upload: s.url }),
      templateReady: async () => ({}),
      templateDownload: async () => ({ title: "Bakery", description: "A bakery site", kind: "static", url: s.url }),
    };
    const r = await publishTemplate(client, folder, { title: "Bakery", description: "A bakery site for anyone" });
    expect(r.files).toBe(1);
    expect(made[0]).toMatchObject({ kind: "static", files: 1 });
    const parent = await mkdtemp(join(tmpdir(), "bp-tpldst-"));
    const c = await copyTemplate(client, "11111111-1111-1111-1111-111111111111", "My bakery", parent);
    expect(await readdir(c.folder)).toEqual(["index.html"]);
    expect(await readFile(join(c.folder, "index.html"), "utf8")).toBe("<h1>Bakery</h1>");
    expect(c.prompt).toContain("community template");
    // A project that leaks a key is not published.
    const stripe = ["sk", "live", "51HxYzAbCdEfGhIjKlMnOpQrSt"].join("_");
    await writeFile(join(folder, "app.js"), `const k = "${stripe}";`);
    await expect(publishTemplate(client, folder, { title: "Bakery", description: "A bakery site for anyone" })).rejects.toThrow(/security_check_failed/);
    // An archive with a link that points outside is refused.
    const evil = await mkdtemp(join(tmpdir(), "bp-evil-"));
    execFileSync("ln", ["-s", "/etc", join(evil, "etc")]);
    s.set(execFileSync("tar", ["-czf", "-", "-C", evil, "etc"]));
    await expect(copyTemplate(client, "11111111-1111-1111-1111-111111111111", "x", parent)).rejects.toThrow(/template_unsafe/);
    s.close();
  });
});
