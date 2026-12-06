import { describe, expect, it } from "vitest";
import { remoteBlocked } from "../src/remote.js";

describe("routes a paired phone may not reach", () => {
  it("are blocked however the path is written", () => {
    for (const p of ["/api/remote/pair", "/api/drop", "/./api/remote/pair", "/%2e/api/remote/settings", "/x/../api/remote", "//api/remote", "/api//remote/pair", "/API/Remote", "/api/remote?x=1", "api/remote", "/a\\..\\api/drop", "/%2"])
      expect(remoteBlocked(p), p).toBe(true);
    for (const p of ["/", "/api/status", "/api/chats?x=1", "/ui/app.js", "/api/remoteish"]) expect(remoteBlocked(p), p).toBe(false);
  });
});
