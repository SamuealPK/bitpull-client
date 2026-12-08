import { describe, expect, it } from "vitest";
import { wantedDockerMb, withWslMemory } from "../src/dockermemory.js";

// 2026-12-08: Docker Desktop on the owner's Windows PC had 2 GB; the app now sets it at install or update.
describe("Docker's memory on Windows", () => {
  it("leaves Windows at least 3 GB and gives Docker the rest, up to 85%", () => {
    expect(wantedDockerMb(16 * 1024)).toBe(13 * 1024);
    expect(wantedDockerMb(8 * 1024)).toBe(5 * 1024);
    expect(wantedDockerMb(4 * 1024)).toBe(2 * 1024);
  });

  it("writes its own memory= line, and never changes one the person wrote", () => {
    expect(withWslMemory("", 13)).toContain("[wsl2]\r\n# Set by BitPull");
    const withOther = withWslMemory("[wsl2]\nprocessors=4\n", 13)!;
    expect(withOther).toMatch(/\[wsl2\]\r\n# Set by BitPull[^\r]*\r\nmemory=13GB\r\nprocessors=4/);
    expect(withWslMemory(withOther, 10)).toContain("memory=10GB");
    expect(withWslMemory("[wsl2]\nmemory=4GB\n", 13)).toBeNull();
    expect(withWslMemory("[experimental]\nmemory=4GB\n", 13)).toContain("[wsl2]");
  });
});
