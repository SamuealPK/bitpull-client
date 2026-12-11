import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { configurations } from "../src/debug.js";

// Run and Debug for C/C++, C# and PHP (gap analysis, 2026-12-11).
describe("more debuggers", () => {
  it("reads lldb, coreclr, php and java launch configurations", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "bp-dbg-")));
    await mkdir(join(dir, ".vscode"));
    await writeFile(join(dir, ".vscode", "launch.json"), `{ // comments allowed
      "configurations": [
        { "name": "C", "type": "lldb", "request": "launch", "program": "\${workspaceFolder}/main" },
        { "name": "C#", "type": "coreclr", "request": "launch", "program": "bin/Debug/net8.0/app.dll" },
        { "name": "PHP", "type": "php", "request": "launch", "program": "index.php" },
        { "name": "Java", "type": "java", "request": "launch" }
      ] }`);
    const list = await configurations({ folders: [dir] } as never, dir);
    expect(list.filter((c) => c.source === "launch.json").map((c) => [c.name, c.type])).toEqual([["C", "cpp"], ["C#", "csharp"], ["PHP", "php"], ["Java", "java"]]);
  });
});
