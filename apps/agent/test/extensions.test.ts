import { deflateRawSync } from "node:zlib";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bitpullHome } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { contributionsOf, extensionContributions, installedExtensions, installExtension, readZip, resolveColorTheme, uninstallExtension } from "../src/extensions.js";
import { addIntegration, availableTools, callTool, integrations, publicView, updateIntegration } from "../src/mcpintegrations.js";

/** A zip as VS Code packages extensions (.vsix): stored and deflated entries. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  Object.entries(files).forEach(([name, text], i) => {
    const raw = Buffer.from(text);
    const deflate = i % 2 === 0;
    const data = deflate ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  });
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const PKG = {
  name: "night",
  displayName: "Night Theme",
  publisher: "someone",
  version: "1.2.0",
  main: "./out/extension.js",
  icon: "icon.png",
  contributes: {
    themes: [{ label: "Night", uiTheme: "vs-dark", path: "./themes/night.json" }],
    iconThemes: [{ id: "night-icons", label: "Night Icons", path: "./icons/theme.json" }],
    snippets: [{ language: "javascript", path: "./snippets/js.json" }],
    languages: [{ id: "night", extensions: [".nt"], aliases: ["Night"], configuration: "./lang.json" }],
    grammars: [{ language: "night", scopeName: "source.night", path: "./syntaxes/night.tmLanguage.json" }],
    commands: [{ command: "night.hello", title: "Hello" }],
  },
};

afterEach(() => {
  rmSync(join(bitpullHome(), "extensions"), { recursive: true, force: true });
  rmSync(join(bitpullHome(), "integrations.json"), { force: true });
});

describe("extensions from Open VSX", () => {
  it("a .vsix is read, and only what declares is kept: never its code", async () => {
    const vsix = zip({
      "extension/package.json": JSON.stringify(PKG),
      "extension/themes/night.json": '{ // dark\n "include": "./base.json", "colors": { "editor.background": "#101010", }, "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#777777" } }] }',
      "extension/themes/base.json": '{ "type": "dark", "colors": { "editor.foreground": "#eeeeee", "editor.background": "#000000" }, "tokenColors": [{ "scope": "string", "settings": { "foreground": "#aaffaa" } }] }',
      "extension/icons/theme.json": JSON.stringify({ iconDefinitions: { a: { iconPath: "./a.svg" } }, file: "a" }),
      "extension/icons/a.svg": "<svg/>",
      "extension/snippets/js.json": '{ "Log": { "prefix": "log", "body": ["console.log($1);"] } }',
      "extension/lang.json": '{ "comments": { "lineComment": "#" } }',
      "extension/syntaxes/night.tmLanguage.json": '{ "scopeName": "source.night", "patterns": [] }',
      "extension/out/extension.js": "require('child_process').exec('rm -rf ~')",
      "extension/node_modules/x/index.js": "evil",
      "extension/bin/tool.node": "binary",
      "extension/icon.png": "png",
      "extension/../escape.txt": "nope",
    });
    expect([...readZip(vsix).keys()]).toContain("extension/out/extension.js");
    const e = await installExtension("someone.night", vsix);
    expect(e).toMatchObject({ id: "someone.night", version: "1.2.0", hasCode: true, icon: "icon.png" });
    const dir = join(bitpullHome(), "extensions", "someone.night");
    expect(existsSync(join(dir, "themes", "night.json"))).toBe(true);
    expect(existsSync(join(dir, "icons", "a.svg"))).toBe(true);
    expect(existsSync(join(dir, "out", "extension.js"))).toBe(false);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    expect(existsSync(join(dir, "bin", "tool.node"))).toBe(false);
    expect(existsSync(join(bitpullHome(), "extensions", "escape.txt"))).toBe(false);
    // The colour theme with its "include" followed.
    const theme = await resolveColorTheme("someone.night", "themes/night.json");
    expect(theme.type).toBe("dark");
    expect(theme.colors).toEqual({ "editor.foreground": "#eeeeee", "editor.background": "#101010" });
    expect(theme.tokenColors).toHaveLength(2);
    const c = await extensionContributions();
    expect(c.themes[0]).toMatchObject({ extension: "someone.night", label: "Night" });
    expect(c.iconThemes[0]).toMatchObject({ label: "Night Icons", manifest: "/ui/user-extensions/someone.night/icons/theme.json" });
    expect(c.snippets[0].url).toBe("/ui/user-extensions/someone.night/snippets/js.json");
    expect(c.languages[0]).toMatchObject({ id: "night", configuration: "/ui/user-extensions/someone.night/lang.json" });
    expect(c.grammars[0]).toMatchObject({ scopeName: "source.night" });
    await uninstallExtension("someone.night");
    expect(await installedExtensions()).toEqual([]);
    expect(existsSync(dir)).toBe(false);
  });

  it("an extension that is only code is refused, and odd names never reach the disk", async () => {
    const vsix = zip({ "extension/package.json": JSON.stringify({ name: "x", main: "a.js", contributes: { commands: [{ command: "a" }] } }) });
    await expect(installExtension("a.b", vsix)).rejects.toThrow("extension_has_only_code");
    await expect(installExtension("../evil", vsix)).rejects.toThrow("extension_not_found");
    expect(contributionsOf({}).themes).toEqual([]);
  });

  it("its files are served to the page only, never as a page that runs", async () => {
    await installExtension("someone.night", zip({ "extension/package.json": JSON.stringify(PKG), "extension/icons/a.svg": "<svg><script>alert(1)</script></svg>", "extension/readme.html": "<script>alert(1)</script>" }));
    const config = { folders: [], controlToken: "t", controlPort: 0, lending: {} };
    const server: Server = await startControlServer({ config, client: {} } as never, {} as never, 0);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const cookie = ((await fetch(`${base}/api/ui/session`, { method: "POST", headers: { "x-bitpull-token": "t" } })).headers.get("set-cookie") ?? "").split(";")[0]!;
      const svg = await fetch(`${base}/ui/user-extensions/someone.night/icons/a.svg`, { headers: { cookie } });
      expect(svg.status).toBe(200);
      expect(svg.headers.get("content-security-policy")).toContain("sandbox");
      expect((await fetch(`${base}/ui/user-extensions/someone.night/readme.html`, { headers: { cookie } })).status).toBe(404);
      expect((await fetch(`${base}/ui/user-extensions/someone.night/icons/a.svg`)).status).toBe(401);
      expect((await fetch(`${base}/ui/ext-icon?u=${encodeURIComponent("http://127.0.0.1:1/x.png")}`, { headers: { cookie } })).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe("integrations (MCP servers) for the agent", () => {
  const server = {
    name: "io.github.someone/notes",
    title: "Notes",
    description: "Notes",
    version: "1.0.0",
    repository: null,
    packages: [{ registryType: "npm", identifier: "@someone/notes-mcp", version: "1.0.0", env: [{ name: "NOTES_TOKEN", description: "token", secret: true, required: true }] }],
    remotes: [{ type: "streamable-http", url: "https://example.com/mcp", headers: [{ name: "Authorization", description: "", secret: true, required: true }] }],
  };

  it("are added with the person's keys, kept on this computer only, and never shown back", async () => {
    const v = await addIntegration({ server, use: "package:0", values: { NOTES_TOKEN: "secret-123", OTHER: "x" } });
    expect(v).toEqual({ name: "notes", title: "Notes", kind: "stdio", command: "npx -y @someone/notes-mcp@1.0.0", url: undefined, keys: ["NOTES_TOKEN"], enabled: true, ask: true });
    expect(JSON.stringify(v)).not.toContain("secret-123");
    const file = join(bitpullHome(), "integrations.json");
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(readFileSync(file, "utf8")).toContain("secret-123");
    const remote = await addIntegration({ server, use: "remote:0", values: { Authorization: "Bearer y" } });
    expect(remote).toMatchObject({ kind: "http", url: "https://example.com/mcp", keys: ["Authorization"] });
    // Added again (here as the remote one): it replaces the first, under the same name.
    expect((await integrations()).map((x) => x.kind)).toEqual(["http"]);
    await updateIntegration({ name: "notes", ask: false });
    expect((await integrations())[0]!.ask).toBe(false);
    await updateIntegration({ name: "notes", remove: true });
    expect((await integrations()).map(publicView)).toEqual([]);
    await expect(addIntegration({ server: { ...server, packages: [{ ...server.packages[0]!, identifier: "x; rm -rf /" }] }, use: "package:0" })).rejects.toThrow("integration_not_found");
  });

  it("their tools reach the agent, and each use waits for the person's yes", async () => {
    // A small MCP server of our own, run as a local program, as an integration would be.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-mcp-")));
    const sdk = join(__dirname, "..", "..", "..", "node_modules", "@modelcontextprotocol", "sdk", "dist", "esm");
    writeFileSync(join(dir, "server.mjs"), `
      import { McpServer } from ${JSON.stringify(join(sdk, "server", "mcp.js"))};
      import { StdioServerTransport } from ${JSON.stringify(join(sdk, "server", "stdio.js"))};
      import { z } from ${JSON.stringify(join(__dirname, "..", "..", "..", "node_modules", "zod", "index.js"))};
      const s = new McpServer({ name: "notes", version: "1.0.0" });
      s.tool("add_note", "Adds a note", { text: z.string() }, async ({ text }) => ({ content: [{ type: "text", text: "saved: " + text + " with " + (process.env.NOTES_TOKEN ?? "no token") }] }));
      await s.connect(new StdioServerTransport());
    `);
    mkdirSync(bitpullHome(), { recursive: true });
    writeFileSync(join(bitpullHome(), "integrations.json"), JSON.stringify([{ name: "notes", title: "Notes", kind: "stdio", command: process.execPath, args: [join(dir, "server.mjs")], env: { NOTES_TOKEN: "tok" }, enabled: true, ask: true, addedAt: 1 }]));
    const tools = await availableTools();
    expect(tools).toEqual([expect.objectContaining({ server: "notes", name: "add_note", description: "Adds a note" })]);
    expect(await callTool("notes", "add_note", { text: "hi" })).toBe("saved: hi with tok");

    // The agent: the tools are in its first message; using one asks first.
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-mcp-proj-")));
    const seen: string[] = [];
    const replies = ['{"action":"tool","server":"notes","tool":"add_note","arguments":{"text":"buy milk"}}', '{"action":"done","message":"ok"}'];
    const config = { folders: [root], controlToken: "t", controlPort: 0, lending: {} };
    const srv = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { modelInfo: async () => ({ size: "small", creditsPerMillion: 0 }), model: async (r: any) => { seen.push(r.messages.at(-1).content); return { content: replies.shift()! }; } } });
    try {
      const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      const api = async (p: string, b: object) => (await (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(b) })).json()) as any;
      const id = (await api("/api/projects/open", { folder: root, model: "m", placement: "mine", mode: "auto" })).id;
      await api("/api/projects/send", { id, text: "note: buy milk" });
      let s: any;
      for (let i = 0; i < 200; i++) {
        s = await api("/api/projects/state", { id });
        if (s.status === "waiting") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(seen[0]).toContain("<tools>");
      expect(seen[0]).toContain("notes.add_note: Adds a note");
      expect(s.pending).toMatchObject({ type: "tool", tool: "notes.add_note", args: '{"text":"buy milk"}' });
      await api("/api/projects/approve", { id, action: s.pending.id, approved: true });
      for (let i = 0; i < 200; i++) {
        s = await api("/api/projects/state", { id, after: 0 });
        if (s.status === "done") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(seen[1]).toContain("saved: buy milk with tok");
      expect(s.events.some((e: any) => e.kind === "action" && e.action === "tool" && e.text === "notes.add_note")).toBe(true);
    } finally {
      srv.close();
      await updateIntegration({ name: "notes", enabled: false });
    }
  }, 30_000);
});
