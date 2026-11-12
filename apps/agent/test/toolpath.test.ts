import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loginShellPath, needsNode, notFound, PORTABLE_NODE, requiredNode, withPath } from "../src/toolpath.js";

describe("programs found however the app was opened", () => {
  it("knows which commands need Node.js", () => {
    for (const c of ["npm run dev", "npx vite", "pnpm dev", "yarn start", "PORT=3000 npm start", "node server.js", "npm.cmd run dev"]) expect(needsNode(c), c).toBe(true);
    for (const c of ["python -m http.server", "php -S localhost:8000", "hugo server", "ruby app.rb"]) expect(needsNode(c), c).toBe(false);
  });

  it("reads the Node.js version the project asks for", () => {
    const dir = mkdtempSync(join(tmpdir(), "bp-node-"));
    expect(requiredNode(dir)).toEqual([20, 19]);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ engines: { node: ">=22.12.0" } }));
    expect(requiredNode(dir)).toEqual([22, 12]);
  });

  it("recognises 'command not found' on every system", () => {
    expect(notFound("/bin/sh: npm: command not found", 127)).toBe(true);
    expect(notFound("'npm' is not recognized as an internal or external command,", 1)).toBe(true);
    expect(notFound("Error: build failed", 1)).toBe(false);
  });

  it("passes the current PATH to programs, whatever its spelling", () => {
    expect(withPath({ Path: "C:\\old" }).Path).toBe(process.env.PATH);
    expect(withPath({ HOME: "/x" }).PATH).toBe(process.env.PATH);
  });

  it("asks the shell for its PATH and ignores what the profile prints", async () => {
    if (process.platform === "win32") return;
    const dirs = await loginShellPath("/bin/sh");
    expect(dirs === null || dirs.every((d) => !d.includes("__BITPULL_PATH__"))).toBe(true);
    expect(await loginShellPath("/no/such/shell", 1000)).toBeNull();
  });

  it("has a checked download for every system the app runs on", () => {
    for (const t of ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win-x64", "win-arm64"]) expect(PORTABLE_NODE.sha256[t]).toMatch(/^[0-9a-f]{64}$/);
  });
});
