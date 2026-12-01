import { describe, expect, it } from "vitest";
import { managedOllamaExe, ollamaAsset, ollamaAssetUrl, OLLAMA_VERSION, sha256For } from "../src/ollama.js";

describe("Ollama put in place by BitPull", () => {
  it("picks Ollama's own package for each system", () => {
    expect(ollamaAsset("darwin", "arm64")).toMatchObject({ file: "ollama-darwin.tgz", kind: "tgz" });
    expect(ollamaAsset("darwin", "x64")!.file).toBe("ollama-darwin.tgz");
    expect(ollamaAsset("win32", "x64")).toMatchObject({ file: "OllamaSetup.exe", kind: "setup" });
    expect(ollamaAsset("linux", "x64")!.file).toBe("ollama-linux-amd64.tar.zst");
    expect(ollamaAsset("linux", "arm64")!.file).toBe("ollama-linux-arm64.tar.zst");
    expect(ollamaAsset("freebsd", "x64")).toBeNull();
    expect(ollamaAssetUrl("ollama-darwin.tgz")).toBe(`https://github.com/ollama/ollama/releases/download/v${OLLAMA_VERSION}/ollama-darwin.tgz`);
  });

  it("reads the checksum of the right file from Ollama's list", () => {
    const sums = "8b57aa00000000000000000000000000000000000000000000000000000000aa  ./OllamaSetup.exe\nc335802128e9ac33fc0599fa9da661c3d44fbe0dc0176bb6a2f4134386205942  ./ollama-darwin.tgz\n";
    expect(sha256For(sums, "ollama-darwin.tgz")).toBe("c335802128e9ac33fc0599fa9da661c3d44fbe0dc0176bb6a2f4134386205942");
    expect(sha256For(sums, "ollama-darwin")).toBeNull();
    expect(sha256For("", "ollama-darwin.tgz")).toBeNull();
  });

  it("finds nothing in a fresh home (tests never touch the real ~/.bitpull)", () => {
    expect(managedOllamaExe()).toBeNull();
  });
});
