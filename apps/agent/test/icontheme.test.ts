import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { bitpullHome } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { listIconThemes } from "../src/iconthemes.js";

/** The explorer's file icons: VS Code's icon theme format, Seti by default, replaceable. */
const UI = join(__dirname, "..", "ui");

async function loadTheme(manifest: object | string) {
  const files: Record<string, string> = {
    "/ui/icon-themes/language-ids.json": readFileSync(join(UI, "icon-themes", "language-ids.json"), "utf8"),
    "/ui/theme.json": typeof manifest === "string" ? manifest : JSON.stringify(manifest),
  };
  const head: unknown[] = [];
  const document = {
    head: { appendChild: (n: unknown) => head.push(n) },
    createElement: (tag: string) => ({ tag, style: {} as Record<string, string>, dataset: {}, children: [] as unknown[], appendChild(n: unknown) { this.children.push(n); }, setAttribute() {}, textContent: "", className: "" }),
    querySelectorAll: () => [],
  };
  const fetch = async (url: string) => {
    const path = new URL(url).pathname;
    return { ok: path in files, status: path in files ? 200 : 404, json: async () => JSON.parse(files[path]!) };
  };
  const window: Record<string, any> = {};
  runInNewContext(readFileSync(join(UI, "icon-theme.js"), "utf8"), { window, document, fetch, location: { href: "http://127.0.0.1/ide" }, URL });
  await window.BitPullIcons.load("http://127.0.0.1/ui/theme.json");
  return { icons: window.BitPullIcons, head };
}

const SETI = readFileSync(join(UI, "icon-themes", "seti", "vs-seti-icon-theme.json"), "utf8");

describe("file icons", () => {
  it("are resolved as VS Code does: exact name, then extensions from the longest, then language, then default", async () => {
    const { icons } = await loadTheme({
      iconDefinitions: { def: {}, name: {}, dts: {}, ts: {}, lang: {}, lightName: {} },
      file: "def",
      fileNames: { "Special.TS": "name" },
      fileExtensions: { "d.ts": "dts", ts: "ts" },
      languageIds: { rust: "lang" },
      light: { fileNames: { "special.ts": "lightName" } },
    });
    expect(icons.resolve("special.ts")).toBe("name");
    expect(icons.resolve("SPECIAL.ts")).toBe("name");
    expect(icons.resolve("types.d.ts")).toBe("dts");
    expect(icons.resolve("main.TS")).toBe("ts");
    // No extension in the theme: the language that VS Code gives to ".rs" files.
    expect(icons.resolve("build.rs")).toBe("lang");
    expect(icons.resolve("Cargo.lock")).toBe("def");
    // The light theme's own associations come first there.
    expect(icons.resolve("special.ts", true)).toBe("lightName");
    expect(icons.resolve("types.d.ts", true)).toBe("dts");
  });

  it("Seti, VS Code's own, gives the icons Cursor shows", async () => {
    const { icons } = await loadTheme(SETI);
    const seti = JSON.parse(SETI);
    expect(icons.resolve("build.rs")).toBe(seti.languageIds.rust);
    expect(icons.resolve("index.html")).toBe(seti.languageIds.html);
    expect(icons.resolve("tauri.conf.json")).toBe(seti.languageIds.json);
    expect(icons.resolve("cart.ts")).toBe(seti.languageIds.typescript);
    expect(icons.resolve("App.tsx")).toBe(seti.languageIds.typescriptreact);
    expect(icons.resolve("Dockerfile")).toBe(seti.languageIds.dockerfile);
    expect(icons.resolve(".gitignore")).toBe(seti.languageIds.ignore);
    expect(icons.resolve("README.md")).toBe(seti.fileNames["readme.md"]);
    expect(icons.resolve("no-such-kind.zzz")).toBe(seti.file);
    // A glyph of the font, in its colour, with its own font family on the page.
    const el = icons.element("build.rs");
    const def = seti.iconDefinitions[seti.languageIds.rust];
    expect(el.textContent).toBe(String.fromCodePoint(parseInt(def.fontCharacter.slice(1), 16)));
    expect(el.style.color).toBe(def.fontColor);
    expect(el.style.fontFamily).toMatch(/bp-icons-\d+-seti/);
  });
});

describe("the person's own icon themes", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
    rmSync(join(bitpullHome(), "icon-themes"), { recursive: true, force: true });
  });

  it("are found in ~/.bitpull/icon-themes, as a VS Code extension or a plain manifest", async () => {
    const ext = join(bitpullHome(), "icon-themes", "material");
    mkdirSync(join(ext, "dist"), { recursive: true });
    writeFileSync(join(ext, "package.json"), JSON.stringify({ displayName: "Material Icon Theme", contributes: { iconThemes: [{ id: "material-icon-theme", label: "Material Icon Theme", path: "./dist/material-icons.json" }] } }));
    writeFileSync(join(ext, "dist", "material-icons.json"), JSON.stringify({ iconDefinitions: { a: { iconPath: "./icons/a.svg" } }, file: "a" }));
    const plain = join(bitpullHome(), "icon-themes", "mine");
    mkdirSync(plain, { recursive: true });
    writeFileSync(join(plain, "theme.json"), JSON.stringify({ iconDefinitions: {}, file: "x" }));
    writeFileSync(join(plain, "notes.json"), JSON.stringify({ hello: 1 }));
    expect(await listIconThemes()).toEqual([
      { id: "material/material-icon-theme", label: "Material Icon Theme", manifest: "/ui/user-icon-themes/material/dist/material-icons.json" },
      { id: "mine/theme.json", label: "mine", manifest: "/ui/user-icon-themes/mine/theme.json" },
    ]);
  });

  it("their files are served only to the app's page, only from that folder, and pictures never run", async () => {
    const dir = join(bitpullHome(), "icon-themes", "mine");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    writeFileSync(join(dir, "page.html"), "<script>alert(1)</script>");
    writeFileSync(join(bitpullHome(), "secret.json"), "{}");
    const config = { folders: [], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" } };
    const server = await startControlServer({ config, client: {} } as never, {} as never, 0);
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await fetch(`${base}/ui/user-icon-themes/mine/a.svg`)).status).toBe(401);
    const session = await fetch(`${base}/api/ui/session`, { method: "POST", headers: { "x-bitpull-token": "t" } });
    const cookie = (session.headers.get("set-cookie") ?? "").split(";")[0]!;
    const svg = await fetch(`${base}/ui/user-icon-themes/mine/a.svg`, { headers: { cookie } });
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-security-policy")).toContain("sandbox");
    expect(svg.headers.get("content-type")).toBe("image/svg+xml");
    expect((await fetch(`${base}/ui/user-icon-themes/mine/page.html`, { headers: { cookie } })).status).toBe(404);
    expect((await fetch(`${base}/ui/user-icon-themes/mine/..%2F..%2Fsecret.json`, { headers: { cookie } })).status).toBe(404);
    expect((await fetch(`${base}/ui/user-icon-themes/../secret.json`, { headers: { cookie } })).status).not.toBe(200);
    const list = await fetch(`${base}/api/icon-themes`, { headers: { "x-bitpull-token": "t" } });
    expect(((await list.json()) as { themes: unknown[] }).themes).toEqual([]);
  });

  it("the bundled theme, its font and its licences ship with the app", () => {
    for (const f of ["seti/seti.woff", "seti/vs-seti-icon-theme.json", "seti/LICENSE-vscode.txt", "seti/LICENSE-seti-ui.md", "codicons/codicon.ttf", "codicons/LICENSE-CC-BY-4.0.txt", "language-ids.json"]) {
      expect(readFileSync(join(UI, "icon-themes", f)).length).toBeGreaterThan(100);
    }
    const build = readFileSync(join(__dirname, "..", "build.mjs"), "utf8");
    expect(build).toContain('"icon-theme.js"');
    expect(build).toContain("icon-themes");
    void mkdtempSync;
  });
});
