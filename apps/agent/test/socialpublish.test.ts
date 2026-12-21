import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { postInstagram, postTikTok, postYouTube, signedDescription } from "../src/socialpublish.js";

// Videos published on TikTok, Instagram and YouTube from the person's computer (gap analysis, 2026-12-11).
describe("social publishing", () => {
  it("uploads straight to each service, marked as made with AI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-social-"));
    const file = join(dir, "v.mp4");
    await writeFile(file, Buffer.alloc(1000, 1));
    const calls: { url: string; init?: RequestInit }[] = [];
    const http = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("uploadType=resumable")) return new Response("{}", { status: 200, headers: { location: "https://upload.example/yt" } });
      if (url === "https://upload.example/yt") return new Response(JSON.stringify({ id: "abc" }));
      if (url.endsWith("creator_info/query/")) return new Response(JSON.stringify({ data: { privacy_level_options: ["SELF_ONLY"] } }));
      if (url.endsWith("video/init/")) return new Response(JSON.stringify({ data: { publish_id: "p1", upload_url: "https://upload.example/tt" } }));
      if (url === "https://upload.example/tt") return new Response("", { status: 201 });
      if (url.endsWith("/42/media")) return new Response(JSON.stringify({ id: "c1", uri: "https://rupload.example/c1" }));
      if (url === "https://rupload.example/c1") return new Response(JSON.stringify({ success: true }));
      if (url.includes("c1?fields=status_code")) return new Response(JSON.stringify({ status_code: "FINISHED" }));
      if (url.endsWith("media_publish")) return new Response(JSON.stringify({ id: "m1" }));
      if (url.includes("m1?fields=permalink")) return new Response(JSON.stringify({ permalink: "https://instagram.com/reel/x" }));
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    expect(await postYouTube("t", { file, title: "My video" }, http)).toBe("https://youtu.be/abc");
    expect(JSON.parse(String(calls[0]!.init!.body)).status).toMatchObject({ privacyStatus: "private", containsSyntheticMedia: true });
    expect(await postTikTok("t", { file, title: "My video", privacy: "public" }, http)).toBe("tiktok:private");
    const init = calls.find((c) => c.url.endsWith("video/init/"))!;
    expect(JSON.parse(String(init.init!.body)).post_info).toMatchObject({ privacy_level: "SELF_ONLY", is_aigc: true });
    expect(await postInstagram("t", "42", { file, title: "My video" }, http, async () => {})).toBe("https://instagram.com/reel/x");
  });
});

describe("posts say where they were made (owner's visibility plan, 2026-12-21)", () => {
  it("starts the description with the signature and its link, in the language asked, once, unless turned off", () => {
    expect(signedDescription({ description: "My first film" })).toBe("Made with BitPull Studio · bitpull.cloud/studio #BitPullStudio\n\nMy first film");
    expect(signedDescription({})).toBe("Made with BitPull Studio · bitpull.cloud/studio #BitPullStudio");
    expect(signedDescription({ description: "Il mio film", language: "it" })).toBe("Fatto con BitPull Studio · bitpull.cloud/studio #BitPullStudio\n\nIl mio film");
    expect(signedDescription({ description: "Made with BitPull Studio · bitpull.cloud/studio — again" })).toBe("Made with BitPull Studio · bitpull.cloud/studio — again");
    expect(signedDescription({ description: "Nothing added", signature: false })).toBe("Nothing added");
  });
});
