import { describe, expect, it } from "vitest";
import { parseRemote } from "../src/githosts.js";

// GitLab, Bitbucket and Azure DevOps like GitHub (gap analysis, 2026-12-11).
describe("git hosts", () => {
  it("reads the host from the origin address", () => {
    expect(parseRemote("git@github.com:me/app.git")).toEqual({ host: "github", path: "me/app" });
    expect(parseRemote("https://gitlab.com/group/sub/app.git")).toEqual({ host: "gitlab", path: "group/sub/app" });
    expect(parseRemote("git@gitlab.example.com:team/app.git")).toEqual({ host: "gitlab", path: "team/app", server: "gitlab.example.com" });
    expect(parseRemote("https://me@bitbucket.org/ws/app.git")).toEqual({ host: "bitbucket", path: "ws/app" });
    expect(parseRemote("https://acme@dev.azure.com/acme/Web%20Shop/_git/shop")).toEqual({ host: "azure", path: "acme/Web Shop/shop" });
    expect(parseRemote("git@ssh.dev.azure.com:v3/acme/Shop/shop")).toEqual({ host: "azure", path: "acme/Shop/shop" });
    expect(parseRemote("https://acme.visualstudio.com/Shop/_git/shop")).toEqual({ host: "azure", path: "acme/Shop/shop" });
    expect(parseRemote("https://example.org/x/y")?.host).toBe("other");
  });
});
