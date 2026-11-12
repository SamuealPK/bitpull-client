import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startControlServer } from "../src/control.js";
import { launchTemplate, parseJsonc } from "../src/debug.js";

/** Run and Debug in Projects: configurations, breakpoints, stepping, variables, console, stopping. */
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(terminal = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-debug-")));
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: {}, terminal: { enabled: terminal } };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body: object) => {
    const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  /** Waits for an event, as the page does with its long requests. */
  const until = async (id: string, kind: string, after = 0) => {
    const end = Date.now() + 15_000;
    let cursor = after;
    for (;;) {
      const v = (await api("/api/debug/state", { id, after: cursor, wait: 2000 })).body;
      const hit = v.events.find((e: any) => e.kind === kind);
      if (hit) return { v, hit };
      cursor = v.next;
      if (Date.now() > end) throw new Error(`no ${kind}: ${JSON.stringify(v).slice(0, 300)}`);
    }
  };
  return { root, api, until };
}

describe("launch configurations", () => {
  it("read launch.json with comments and trailing commas, then what the project shows", async () => {
    const d = await start();
    mkdirSync(join(d.root, ".vscode"));
    writeFileSync(join(d.root, ".vscode", "launch.json"), `{
      // made by VS Code
      "version": "0.2.0",
      "configurations": [
        { "type": "node", "request": "launch", "name": "Server", "program": "\${workspaceFolder}/server.js", "args": ["--port", "1"], },
        { "type": "chrome", "request": "launch", "name": "Browser" }, /* not here */
        { "type": "debugpy", "request": "launch", "name": "Py", "module": "app" },
      ],
    }`);
    writeFileSync(join(d.root, "package.json"), JSON.stringify({ main: "index.js", scripts: { test: "vitest", build: "tsc" } }));
    writeFileSync(join(d.root, "index.js"), "");
    const r = (await d.api("/api/debug/configs", { folder: d.root })).body;
    expect(r.configs.map((c: any) => `${c.name}|${c.type}|${c.request}|${c.source}`)).toEqual([
      "Server|node|launch|launch.json",
      "Py|python|launch|launch.json",
      "Debug index.js|node|launch|found",
      "npm run test|node|run|found",
      "npm run build|node|run|found",
    ]);
    expect(parseJsonc(r.template)).toEqual({ version: "0.2.0", configurations: [expect.objectContaining({ type: "node", program: "${workspaceFolder}/server.js" }), expect.objectContaining({ type: "debugpy", module: "app" })] });
    expect(launchTemplate([])).toContain("Launch Program");
  });

  it("only in an authorised folder, and only with the terminal turned on", async () => {
    expect((await (await start()).api("/api/debug/configs", { folder: tmpdir() })).body.error).toBe("project_folder_not_authorised");
    const off = await start(false);
    writeFileSync(join(off.root, "a.js"), "1");
    const r = await off.api("/api/debug/start", { folder: off.root, config: { name: "a", type: "node", request: "launch", program: "${workspaceFolder}/a.js" } });
    expect(r.body.error).toBe("terminal_off");
  });
});

describe("debugging a Node.js program", () => {
  it("stops at a breakpoint, shows the stack and variables, evaluates, steps, prints, and ends", async () => {
    const d = await start();
    const file = join(d.root, "app.js");
    writeFileSync(file, ["function add(a, b) {", "  const sum = a + b;", "  return sum;", "}", "const items = { x: 1, list: [1, 2] };", "console.log('before');", "const r = add(2, 3);", "console.log('result', r);", ""].join("\n"));
    const started = await d.api("/api/debug/start", { folder: d.root, config: { name: "app", type: "node", request: "launch", program: "${workspaceFolder}/app.js" }, breakpoints: { "app.js": [3] } });
    expect(started.status).toBe(200);
    const id = started.body.id;
    const { v, hit } = await d.until(id, "paused");
    expect(hit.reason).toBe("breakpoint");
    expect(hit.frames[0]).toMatchObject({ name: "add", path: file, line: 3 });
    expect(hit.frames[1]).toMatchObject({ line: 7 });
    const scopes = (await d.api("/api/debug/scopes", { id, frame: "0" })).body.variables;
    expect(scopes[0].name).toBe("Local");
    const locals = (await d.api("/api/debug/variables", { id, ref: scopes[0].ref })).body.variables;
    expect(locals.map((x: any) => `${x.name}=${x.value}`)).toEqual(expect.arrayContaining(["a=2", "b=3", "sum=5"]));
    expect((await d.api("/api/debug/evaluate", { id, frame: "0", expression: "sum * 10" })).body.value).toBe("50");
    expect((await d.api("/api/debug/evaluate", { id, frame: "1", expression: "items" })).body.ref).toBeTruthy();
    await d.api("/api/debug/action", { id, action: "stepOut" });
    const step = await d.until(id, "paused", v.next);
    // Back in the caller: on its line, or the next one (as VS Code shows it too).
    expect([7, 8]).toContain(step.hit.frames[0].line);
    expect(step.hit.frames[0].name).not.toBe("add");
    await d.api("/api/debug/action", { id, action: "continue" });
    await d.until(id, "ended", step.v.next);
    const all = (await d.api("/api/debug/state", { id, after: 0 })).body;
    const out = all.events.filter((e: any) => e.kind === "output").map((e: any) => e.text).join("");
    expect(out).toContain("result 5");
  }, 30_000);

  it("breakpoints can change while it runs, and Stop ends the program", async () => {
    const d = await start();
    writeFileSync(join(d.root, "loop.js"), ["let i = 0;", "setInterval(() => {", "  i++;", "}, 50);", ""].join("\n"));
    const id = (await d.api("/api/debug/start", { folder: d.root, config: { name: "loop", type: "node", request: "launch", program: "${workspaceFolder}/loop.js" } })).body.id;
    const bp = (await d.api("/api/debug/breakpoints", { id, path: "loop.js", lines: [3] })).body.breakpoints;
    expect(bp).toEqual([{ line: 3, verified: true }]);
    const { v } = await d.until(id, "paused");
    expect((await d.api("/api/debug/breakpoints", { id, path: "../outside.js", lines: [1] })).body.error).toBe("path_outside_folder");
    await d.api("/api/debug/action", { id, action: "stop" });
    await d.until(id, "ended", v.next);
  }, 30_000);
});

describe("debugging Python", () => {
  const hasDebugpy = (() => {
    try {
      execFileSync(process.platform === "win32" ? "python" : "python3", ["-c", "import debugpy"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  })();

  it("says plainly when debugpy is missing", async () => {
    if (hasDebugpy) return;
    const d = await start();
    writeFileSync(join(d.root, "main.py"), "print(1)\n");
    const r = await d.api("/api/debug/start", { folder: d.root, config: { name: "py", type: "python", request: "launch", program: "${workspaceFolder}/main.py" } });
    expect(r.body.error).toBe("debug_needs_debugpy");
  }, 30_000);

  it.skipIf(!hasDebugpy)("stops at a breakpoint and shows the variables", async () => {
    const d = await start();
    writeFileSync(join(d.root, "main.py"), "def add(a, b):\n    s = a + b\n    return s\n\nprint(add(2, 3))\n");
    const id = (await d.api("/api/debug/start", { folder: d.root, config: { name: "py", type: "python", request: "launch", program: "${workspaceFolder}/main.py" }, breakpoints: { "main.py": [3] } })).body.id;
    const { hit } = await d.until(id, "paused");
    expect(hit.frames[0]).toMatchObject({ name: "add", line: 3 });
    const scopes = (await d.api("/api/debug/scopes", { id, frame: hit.frames[0].id })).body.variables;
    const vars = (await d.api("/api/debug/variables", { id, ref: scopes[0].ref })).body.variables;
    expect(vars.map((x: any) => `${x.name}=${x.value}`)).toEqual(expect.arrayContaining(["a=2", "b=3", "s=5"]));
    await d.api("/api/debug/action", { id, action: "continue" });
    await d.until(id, "ended");
  }, 40_000);
});
