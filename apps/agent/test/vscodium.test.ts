import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlServer } from "../src/control.js";
import { editorPaths, vscodeImport, vscodeKeybindings, vscodeSettings } from "../src/importide.js";
import { editorNote } from "../src/projects.js";
import { VscodeBridge } from "../src/vscodebridge.js";
import { buildNls, vscodiumDoor, vscodiumTarget, vscodiumUrl, VSCODE_LOCALES, VSCODIUM } from "../src/vscodium.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});
const listen = (s: Server) => new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as AddressInfo).port)));

describe("the real VS Code (VSCodium) in Projects", () => {
  it("has a verified download for each system it supports, and none for Windows on ARM", () => {
    expect(vscodiumTarget("darwin", "arm64")).toBe("darwin-arm64");
    expect(vscodiumTarget("linux", "x64", false)).toBe("linux-x64");
    expect(vscodiumTarget("linux", "arm64", true)).toBe("alpine-arm64");
    expect(vscodiumTarget("win32", "x64")).toBe("win32-x64");
    expect(vscodiumTarget("win32", "arm64")).toBeNull();
    expect(vscodiumTarget("freebsd", "x64")).toBeNull();
    for (const sha of Object.values(VSCODIUM.sha256)) expect(sha).toMatch(/^[0-9a-f]{64}$/);
    expect(vscodiumUrl("darwin-arm64")).toBe(`https://github.com/VSCodium/vscodium/releases/download/${VSCODIUM.version}/vscodium-reh-web-darwin-arm64-${VSCODIUM.version}.tar.gz`);
  });

  it("is reached only through BitPull's door: the secret path, this computer's names, and the code added by the door", async () => {
    const seen: { url?: string; cookie?: string }[] = [];
    const inner = http.createServer((req, res) => {
      seen.push({ url: req.url, cookie: req.headers.cookie });
      res.end("vscode");
    });
    servers.push(inner);
    const innerPort = await listen(inner);
    let doorPort = 0;
    const door = vscodiumDoor({ inner: () => innerPort, token: () => "tok123", secret: () => "s3cret", port: () => doorPort });
    servers.push(door);
    doorPort = await listen(door);
    const get = (path: string, host = `127.0.0.1:${doorPort}`) =>
      new Promise<{ status: number; body: string }>((ok) => {
        http.get({ host: "127.0.0.1", port: doorPort, path, headers: { host } }, (r) => {
          let body = "";
          r.on("data", (c) => (body += c));
          r.on("end", () => ok({ status: r.statusCode!, body }));
        });
      });
    expect((await get("/")).status).toBe(404);
    expect((await get("/s3cretx/")).status).toBe(404);
    expect((await get("/s3cret/", "evil.example:80")).status).toBe(404);
    expect(seen).toHaveLength(0);
    expect(await get("/s3cret/")).toEqual({ status: 200, body: "vscode" });
    expect(await get("/s3cret?x=1", `localhost:${doorPort}`)).toEqual({ status: 200, body: "vscode" });
    expect(seen[0]).toEqual({ url: "/s3cret/", cookie: "vscode-tkn=tok123" });
  });

  it("the bridge hands commands to VS Code when it waits, keeps the import for when it opens, and remembers what is open", async () => {
    const b = new VscodeBridge();
    expect(b.connected).toBe(false);
    b.setup({ type: "apply", settings: { "editor.fontSize": 14 } });
    expect(b.pendingSetup).toEqual({ type: "apply", settings: { "editor.fontSize": 14 } });
    const waiting = b.poll(5000);
    expect(b.connected).toBe(true);
    b.setup({ type: "apply", extensions: ["esbenp.prettier-vscode"] });
    expect(await waiting).toEqual({ type: "apply", extensions: ["esbenp.prettier-vscode"] });
    b.send({ type: "open", folder: "/p", path: "a.ts", line: 3 });
    expect(await b.poll(10)).toEqual({ type: "open", folder: "/p", path: "a.ts", line: 3 });
    expect(await b.poll(10)).toBeNull();
    b.event({ type: "active", path: "a.ts", line: 4, selection: "x".repeat(30_000), folder: "/p" });
    expect(b.current).toMatchObject({ path: "a.ts", line: 4, folder: "/p" });
    expect(b.current.selection).toHaveLength(20_000);
    b.event({ type: "applied", done: { settings: 1, extensions: 1, of: 2, keybindings: 0 } });
    expect(b.eventsAfter(1).map((e) => e.type)).toEqual(["applied"]);
  });

  it("the bridge sends each project's commands to that project's window, others to any window", async () => {
    const b = new VscodeBridge();
    const one = b.poll(5000, "/p/one");
    const two = b.poll(5000, "/p/two/");
    b.send({ type: "open", folder: "/p/two", path: "b.ts" });
    expect(await two).toEqual({ type: "open", folder: "/p/two", path: "b.ts" });
    // Nobody waiting for /p/three: it waits for that window, the other one does not take it.
    b.send({ type: "drop", paths: ["/x.png"] }, "/p/three");
    b.send({ type: "theme", dark: false });
    expect(await one).toEqual({ type: "theme", dark: false });
    expect(await b.poll(10, "/p/one")).toBeNull();
    expect(await b.poll(10, "/p/three")).toEqual({ type: "drop", paths: ["/x.png"] });
    // A window of an older bridge (no folder) still gets the commands.
    const old = b.poll(5000);
    b.send({ type: "reload", folder: "/p/four", path: "c.ts" });
    expect(await old).toEqual({ type: "reload", folder: "/p/four", path: "c.ts" });
  });

  it("the bridge's addresses need the bridge's own token, and the dashboard's token does not open them", async () => {
    const config = { folders: [], controlToken: "dash-token", controlPort: 0, lending: {} };
    const server = await startControlServer({ config, client: {}, save: async () => {} } as never, {} as never, 0);
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await fetch(`${base}/bridge/setup`)).status).toBe(401);
    expect((await fetch(`${base}/bridge/setup`, { headers: { "x-bitpull-bridge": "dash-token" } })).status).toBe(401);
    expect((await fetch(`${base}/bridge/setup`, { headers: { "x-bitpull-token": "dash-token" } })).status).toBe(401);
    // The page's VS Code status needs the dashboard's token.
    expect((await fetch(`${base}/api/ide/vscode`)).status).toBe(401);
    const st = await (await fetch(`${base}/api/ide/vscode`, { headers: { "x-bitpull-token": "dash-token" } })).json();
    expect(st).toMatchObject({ enabled: false, url: null });
  });

  it("the person's open file goes with a message, never a file with credentials, and keys in the selection are masked", () => {
    expect(editorNote({ path: "src/a.ts", line: 3, selection: "const x = 1" })).toContain("src/a.ts, line 3");
    expect(editorNote({ path: ".env", line: 1, selection: "KEY=1" })).toBe("");
    expect(editorNote({ path: "a.ts", selection: "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" })).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(editorNote(undefined)).toBe("");
  });
});

describe("import from Cursor into the real VS Code", () => {
  it("brings settings but never those that may hold keys, nor Cursor's own", () => {
    const out = vscodeSettings({
      "editor.fontSize": 14,
      "python.defaultInterpreterPath": "/usr/bin/python3",
      "github.copilot.enable": true,
      "cursor.cpp.enable": true,
      "someext.apiKey": "sk-123",
      "sonarlint.connectedMode.token": "t",
      "http.proxyAuthorization": "Basic x",
      "terminal.integrated.env.osx": { SECRET: "1" },
      "big.value": "x".repeat(5000),
    });
    expect(out).toEqual({ "editor.fontSize": 14, "python.defaultInterpreterPath": "/usr/bin/python3" });
  });

  it("brings the person's shortcuts, without Cursor's own commands", () => {
    expect(
      vscodeKeybindings([
        { key: "cmd+k", command: "workbench.action.quickOpen" },
        { key: "cmd+i", command: "composer.startComposerPrompt" },
        { key: "cmd+l", command: "-aichat.newchataction" },
        { key: "cmd+j", command: "editor.action.insertSnippet", args: { snippet: "x" }, when: "editorTextFocus" },
        "nonsense",
      ]),
    ).toEqual([
      { key: "cmd+k", command: "workbench.action.quickOpen" },
      { key: "cmd+j", command: "editor.action.insertSnippet", args: { snippet: "x" }, when: "editorTextFocus" },
    ]);
  });

  it("lists every extension of the editor (they run code in VS Code), except Cursor's and Microsoft's closed ones", async () => {
    const home = mkdtempSync(join(tmpdir(), "bp-vsimport-"));
    const p = editorPaths("cursor", platform(), home);
    mkdirSync(p.user, { recursive: true });
    writeFileSync(join(p.user, "settings.json"), '{ "editor.tabSize": 2, // mine\n "my.token": "x", }');
    const ext = (dir: string, pkg: object) => {
      mkdirSync(join(p.extensions, dir), { recursive: true });
      writeFileSync(join(p.extensions, dir, "package.json"), JSON.stringify(pkg));
    };
    ext("esbenp.prettier-vscode-11.0.0", { displayName: "Prettier" });
    ext("ms-python.python-2025.1.0-darwin-arm64", { displayName: "%displayName%" });
    ext("anysphere.cursorpyright-1.0.13", { displayName: "Cursor Pyright" });
    ext("github.copilot-chat-0.1.0", { displayName: "Copilot" });
    const r = await vscodeImport("cursor", home);
    expect(r.settings).toEqual({ "editor.tabSize": 2 });
    expect(r.extensions.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "esbenp.prettier-vscode", name: "Prettier" },
      { id: "ms-python.python", name: "ms-python.python" },
    ]);
  });
});

describe("VS Code in the person's language", () => {
  it("builds VS Code's words from the language pack, English where a word is missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bp-nls-"));
    mkdirSync(join(dir, "out"));
    writeFileSync(join(dir, "out", "nls.keys.json"), JSON.stringify([["vs/a", ["k1", "k2"]], ["vs/b", ["k3"]]]));
    writeFileSync(join(dir, "out", "nls.messages.json"), JSON.stringify(["One", "Two", "Three"]));
    const pack = join(dir, "pack");
    mkdirSync(join(pack, "translations"), { recursive: true });
    writeFileSync(join(pack, "translations", "main.i18n.json"), JSON.stringify({ contents: { "vs/a": { k1: "Uno" }, "vs/b": { k3: "Tre" } } }));
    expect(await buildNls(dir, pack, "it")).toBe('globalThis._VSCODE_NLS_MESSAGES=["Uno","Two","Tre"];globalThis._VSCODE_NLS_LANGUAGE="it";');
    expect(VSCODE_LOCALES.zh).toEqual({ locale: "zh-cn", pack: "MS-CEINTL.vscode-language-pack-zh-hans" });
    expect(VSCODE_LOCALES.hi).toBeUndefined();
  });

  it("the door sends the language cookie and serves the translated words", async () => {
    const seen: string[] = [];
    const inner = http.createServer((req, res) => (seen.push(String(req.headers.cookie)), res.end("from vscode")));
    servers.push(inner);
    const innerPort = await listen(inner);
    let port = 0;
    const door = vscodiumDoor({ inner: () => innerPort, token: () => "t", secret: () => "s", port: () => port, locale: () => "it", nls: () => "NLS-IT" });
    servers.push(door);
    port = await listen(door);
    const body = await (await fetch(`http://127.0.0.1:${port}/s/stable-abc/static/out/nls.messages.js`)).text();
    expect(body).toBe("NLS-IT");
    await fetch(`http://127.0.0.1:${port}/s/`, { headers: { cookie: "vscode.nls.locale=en; other=1" } });
    expect(seen[0]).toBe("vscode-tkn=t; vscode.nls.locale=it; other=1");
  });
});
