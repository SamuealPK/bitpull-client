import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlServer } from "../src/control.js";
import { contentPolicy, safeAssetPath, uiAsset, withNonce } from "../src/uiassets.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start() {
  const config = { folders: [], controlToken: "secret-token", controlPort: 0, lending: {} };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0);
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const ui = join(import.meta.dirname, "..", "ui");

describe("the dashboard's pages", () => {
  it("carry a strict content policy with a fresh nonce on every inline script", async () => {
    const base = await start();
    for (const path of ["/", "/ide"]) {
      const a = await fetch(base + path);
      const b = await fetch(base + path);
      const policy = a.headers.get("content-security-policy")!;
      expect(policy, path).toContain("default-src 'none'");
      // Projects may compile WebAssembly (VS Code's grammar engine), never JavaScript from text.
      expect(policy).toMatch(path === "/ide" ? /script-src 'self' 'nonce-[A-Za-z0-9+/=]{20,}' 'wasm-unsafe-eval'(;|$)/ : /script-src 'self' 'nonce-[A-Za-z0-9+/=]{20,}'(;|$)/);
      expect(policy.replace("'wasm-unsafe-eval'", "")).not.toContain("unsafe-eval");
      expect(policy).not.toMatch(/script-src[^;]*unsafe-inline/);
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).not.toBe(b.headers.get("content-security-policy"));
      const html = await a.text();
      const n = /'nonce-([^']+)'/.exec(policy)![1]!;
      const scripts = html.match(/<script[^>]*>/g) ?? [];
      expect(scripts.length).toBeGreaterThan(0);
      for (const s of scripts) expect(s, path).toMatch(new RegExp(`nonce="${n.replace(/[+/=]/g, "\\$&")}"|src=`));
      expect(a.headers.get("referrer-policy")).toBe("no-referrer");
    }
  });

  it("have no inline event handlers, which the policy would block", () => {
    for (const f of ["index.html", "ide.html"]) expect(readFileSync(join(ui, f), "utf8")).not.toMatch(/\son[a-z]+\s*=\s*["']/i);
  });

  it("the editor never turns text into HTML: no innerHTML or similar in its script", () => {
    const code = readFileSync(join(ui, "ide.js"), "utf8")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(code).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  });
});

describe("the editor's files", () => {
  it("are given only to a page that showed the app's key", async () => {
    const base = await start();
    expect((await fetch(`${base}/ui/ide.js`)).status).toBe(401);
    expect((await fetch(`${base}/ui/ide.js`, { headers: { cookie: "bp_ui=" + "a".repeat(48) } })).status).toBe(401);
    expect((await fetch(`${base}/api/ui/session`, { method: "POST", headers: { "x-bitpull-token": "wrong" } })).status).toBe(401);
    const session = await fetch(`${base}/api/ui/session`, { method: "POST", headers: { "x-bitpull-token": "secret-token" } });
    const cookie = session.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^bp_ui=[0-9a-f]{48}; Path=\/ui\/; HttpOnly; SameSite=Strict$/);
    const headers = { cookie: cookie.split(";")[0]! };
    const js = await fetch(`${base}/ui/ide.js`, { headers });
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("text/javascript");
    expect(js.headers.get("x-content-type-options")).toBe("nosniff");
    const loader = await fetch(`${base}/ui/monaco/vs/loader.js`, { headers });
    expect(loader.status).toBe(200);
    expect((await fetch(`${base}/ui/monaco/vs/editor/editor.main.css`, { headers })).status).toBe(200);
    for (const bad of ["/ui/../src/control.ts", "/ui/%2e%2e/package.json", "/ui/monaco/../../package.json", "/ui/i18n/../../package.json", "/ui/nothing.js"]) {
      expect([400, 401, 404], bad).toContain((await fetch(base + bad, { headers })).status);
    }
  });

  it("are kept by the webview: the page asks for them under the build's name, and unchanged files answer 304", async () => {
    const base = await start();
    const session = await fetch(`${base}/api/ui/session`, { method: "POST", headers: { "x-bitpull-token": "secret-token" } });
    const headers = { cookie: session.headers.get("set-cookie")!.split(";")[0]! };
    const html = await (await fetch(`${base}/ide`)).text();
    const src = /src = "(\/ui\/~[A-Za-z0-9_-]+\/)ide\.js"/.exec(html);
    expect(src, "ide.js under the build's name").not.toBeNull();
    expect(html).toContain(`"${src![1]}ide.css"`);
    expect(html).toContain('"/api/ui/session"');
    const kept = await fetch(`${base}${src![1]}ide.js`, { headers });
    expect(kept.status).toBe(200);
    expect(kept.headers.get("cache-control")).toContain("immutable");
    const plain = await fetch(`${base}/ui/ide.js`, { headers });
    expect(plain.headers.get("cache-control")).toBe("private, no-cache");
    const etag = plain.headers.get("etag")!;
    expect(etag).toMatch(/^"[\w-]+"$/);
    expect((await fetch(`${base}/ui/ide.js`, { headers: { ...headers, "if-none-match": etag } })).status).toBe(304);
  });

  it("accept only plain relative names", async () => {
    for (const ok of ["ide.js", "monaco/vs/loader.js", "monaco/vs/assets/json.worker-abc.js"]) expect(safeAssetPath(ok)).toBe(ok);
    for (const bad of ["../x", "a/../b", "/etc/passwd", "a//b", "./a", "a\\b", "a%2f", "", "a b"]) expect(safeAssetPath(bad), bad).toBeNull();
    expect(await uiAsset("../package.json")).toBeNull();
    expect(await uiAsset("ide.js")).not.toBeNull();
  });

  it("the policy allows the editor's workers and nothing from outside", () => {
    const p = contentPolicy("abc");
    expect(p).toContain("worker-src 'self' blob:");
    expect(p).toContain("connect-src 'self' ws://127.0.0.1:* ws://localhost:*");
    expect(p.replace(/http:\/\/localhost:\*/g, "")).not.toMatch(/https?:\/\//);
    // Frames only for the previews of sites and pages on this computer, nothing on the internet.
    expect(p).toContain("frame-src http://localhost:*");
    expect(contentPolicy("abc", { ide: true })).not.toMatch(/https:\/\//);
    expect(withNonce("<script>1</script><script src=x></script>", "N")).toBe('<script nonce="N">1</script><script src=x></script>');
  });
});
