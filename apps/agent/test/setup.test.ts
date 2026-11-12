import { delimiter } from "node:path";
import { describe, expect, it } from "vitest";
import { extendPath, installersFor, recommendedModel } from "../src/setup.js";

describe("set up this computer", () => {
  it("offers the official installer for each system and processor", () => {
    expect(installersFor("darwin", "arm64").docker?.url).toBe("https://desktop.docker.com/mac/main/arm64/Docker.dmg");
    expect(installersFor("darwin", "x64").docker?.url).toBe("https://desktop.docker.com/mac/main/amd64/Docker.dmg");
    expect(installersFor("darwin", "arm64")["apple-container"]?.kind).toBe("page");
    expect(installersFor("darwin", "x64")["apple-container"]).toBeUndefined();
    expect(installersFor("win32", "x64").ollama?.fileName).toBe("OllamaSetup.exe");
    expect(installersFor("linux", "x64").docker?.kind).toBe("command");
  });

  it("suggests a model that fits the memory", () => {
    expect(recommendedModel(32).name).toBe("qwen3.5:9b");
    expect(recommendedModel(8).name).toBe("qwen3.5:4b");
    expect(recommendedModel(4).name).toBe("qwen3-vl:2b");
  });

  it("finds tools installed outside the minimal PATH of apps opened by double-click", () => {
    const saved = process.env.PATH;
    process.env.PATH = "/usr/bin";
    extendPath();
    const dirs = process.env.PATH!.split(delimiter);
    if (process.platform === "darwin") expect(dirs).toEqual(expect.arrayContaining(["/usr/local/bin", "/opt/homebrew/bin"]));
    expect(dirs[0]).toBe("/usr/bin");
    process.env.PATH = saved;
  });
});

import { newerVersion } from "../src/control.js";

describe("app updates", () => {
  it("compares versions numerically", () => {
    expect(newerVersion("0.1.10", "0.1.9")).toBe(true);
    expect(newerVersion("0.1.3", "0.1.3")).toBe(false);
    expect(newerVersion("0.2.0", "0.1.99")).toBe(true);
    expect(newerVersion("0.1.2", "0.1.3")).toBe(false);
    expect(newerVersion("1.0", "0.9.9")).toBe(true);
  });
});

import { mkdtemp, readFile as readF, writeFile as writeF, mkdir as mkd } from "node:fs/promises";
import { tmpdir as tmpd } from "node:os";
import { join as joinP } from "node:path";
import { knownTools } from "../src/integrations.js";

describe("connect AI tools", () => {
  it("knows where each tool keeps its MCP settings", async () => {
    const home = await mkdtemp(joinP(tmpd(), "bp-home-"));
    const mac = knownTools("darwin", home);
    const byId = Object.fromEntries(mac.map((t) => [t.id, t]));
    expect((byId["cursor"] as any).file).toBe(joinP(home, ".cursor", "mcp.json"));
    expect((byId["windsurf"] as any).file).toBe(joinP(home, ".codeium", "windsurf", "mcp_config.json"));
    expect((byId["claude-desktop"] as any).file).toBe(joinP(home, "Library", "Application Support", "Claude", "claude_desktop_config.json"));
    expect((byId["claude-code"] as any).args({ command: "/x/bitpull-agent", args: ["mcp"] })).toEqual(["mcp", "add", "-s", "user", "bitpull", "--", "/x/bitpull-agent", "mcp"]);
    expect((byId["codex"] as any).args({ command: "/x/bitpull-agent", args: ["mcp"] })).toEqual(["mcp", "add", "bitpull", "--", "/x/bitpull-agent", "mcp"]);
    expect(knownTools("linux", home).some((t) => t.id === "claude-desktop")).toBe(false);
  });
});
