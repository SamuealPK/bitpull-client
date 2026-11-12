import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JavaScript module of the build
import { optionalNatives } from "../bundle-plugins.mjs";

describe("the app as it is really built", () => {
  it("sends WebSocket frames of any size: the bundled library must not crash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bitpull-bundle-"));
    const entry = join(dir, "entry.cjs");
    const out = join(dir, "out.cjs");
    const library = join(__dirname, "../../../node_modules/ws/lib/buffer-util.js");
    writeFileSync(entry, `const { mask } = require(${JSON.stringify(library)}); const b = Buffer.alloc(4096, 7); mask(b, Buffer.from([1, 2, 3, 4]), Buffer.alloc(4096), 0, 4096); console.log("sent");`);
    await build({ entryPoints: [entry], outfile: out, bundle: true, platform: "node", format: "cjs", plugins: [optionalNatives] });
    expect(execFileSync(process.execPath, [out], { encoding: "utf8" }).trim()).toBe("sent");
  });
});
