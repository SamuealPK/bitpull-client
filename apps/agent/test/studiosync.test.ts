import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { addMedia, listMedia } from "../src/films.js";
import { studioBring, studioLibrary, studioShare, studioSyncTick } from "../src/studiosync.js";

// One library of the account: the Video page of the app and Studio in the browser (owner, 2026-12-25).
const ID = "11111111-1111-4111-8111-111111111111";
const old = process.env.BITPULL_HOME;
let root: string, kept: any[], downloads: number, ctx: any;
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bp-ss-")));
  Object.assign(process.env, { BITPULL_HOME: join(root, "home"), BITPULL_MEDIA_DIR: join(root, "media"), BITPULL_VIDEOS_DIR: join(root, "videos") });
  kept = [];
  downloads = 0;
  mkdirSync(join(root, "videos", "moto", "output"), { recursive: true });
  writeFileSync(join(root, "videos", "moto", "output", "moto.mp4"), "MP4");
  writeFileSync(join(root, "videos", "moto", "film.json"), JSON.stringify({ version: 1, title: "Moto", brief: "x", references: [], sounds: [], changes: [], shots: [], updated: "", video: "output/moto.mp4", format: { width: 480, height: 854, fps: 24, seconds: 3 } }));
  const jobs = [
    { id: ID, status: "done", model: "suno", prompt: "Soft piano", createdAt: "2026-12-25T10:00:00Z", files: [{ kind: "audio", url: "https://x.example/a.mp3" }] },
    { id: ID.replace("1", "2"), status: "done", model: "computer", prompt: "Moto", createdAt: "2026-12-25T09:00:00Z", files: [{ kind: "video", url: "https://x.example/b.mp4" }] },
    { id: ID.replace("1", "3"), status: "pending", model: "kling", prompt: "Later", createdAt: "2026-12-25T08:00:00Z", files: [] },
  ];
  ctx = { config: defaultConfig(), client: { loggedIn: true, studioPutFile: async () => `upload:${ID}/0`, studioKeep: async (b: any) => (kept.push(b), { id: `k${kept.length}` }), studioJobs: async () => ({ items: jobs }), studioJob: async () => jobs[0], studioDownload: async () => (downloads++, Buffer.from("sound")) } };
});
afterEach(() => {
  if (old === undefined) delete process.env.BITPULL_HOME;
  else process.env.BITPULL_HOME = old;
  delete process.env.BITPULL_MEDIA_DIR;
  delete process.env.BITPULL_VIDEOS_DIR;
});

describe("the Video page and Studio in the browser are one library", () => {
  it("lists what Studio made, not what this computer sent, and brings a result here once", async () => {
    expect((await studioLibrary(ctx)).items).toEqual([expect.objectContaining({ id: ID, kind: "audio", name: "Soft piano", mediaId: null })]);
    const m = await studioBring(ctx, { id: ID });
    expect((await studioBring(ctx, { id: ID })).id).toBe(m.id);
    expect(downloads).toBe(1);
    expect((await studioLibrary(ctx)).items[0]!.mediaId).toBe(m.id);
  });

  it("nothing leaves the computer until the person turns it on; then once, and again only when it changes", async () => {
    await addMedia(ctx, { data: `data:image/png;base64,${Buffer.from("p").toString("base64")}`, fileName: "bike.png" }, { chosenByPerson: true });
    await studioBring(ctx, { id: ID });
    await studioSyncTick(ctx);
    expect(kept).toEqual([]);
    ctx.config.studioSync = true;
    expect((await studioSyncTick(ctx)).sent.map((s) => s.name).sort()).toEqual(["Moto", "bike"]);
    // Nothing of this computer's folders is told; what came from Studio does not go back.
    expect(JSON.stringify(kept)).not.toContain(root);
    expect((await studioSyncTick(ctx)).sent).toEqual([]);
    writeFileSync(join(root, "videos", "moto", "output", "moto.mp4"), "MP4 longer");
    expect((await studioSyncTick(ctx)).sent.map((s) => s.name)).toEqual(["Moto"]);
    expect(kept[2].source).toBe(kept.find((k) => k.name === "Moto").source);
    expect((await listMedia()).length).toBe(2);
  });

  it("a file Studio refuses is not uploaded again every few minutes", async () => {
    let puts = 0;
    ctx.config.studioSync = true;
    ctx.client.studioPutFile = async () => (puts++, `upload:${ID}/0`);
    ctx.client.studioKeep = async () => { throw new Error("studio_keep_full"); };
    expect((await studioSyncTick(ctx)).skipped).toEqual([{ name: "Moto", why: "studio_keep_full" }]);
    await studioSyncTick(ctx);
    expect(puts).toBe(1);
    // By hand the reason reaches the person.
    await expect(studioShare(ctx, { folder: join(root, "videos", "moto") })).rejects.toThrow("studio_keep_full");
  });

  it("one video or file sent by hand, also with the switch off", async () => {
    expect((await studioShare(ctx, { folder: join(root, "videos", "moto") })).sent).toHaveLength(1);
    expect(kept[0]).toMatchObject({ kind: "video", name: "Moto", bytes: 3, contentType: "video/mp4" });
    expect(existsSync(join(root, "home", "studio-sync.json"))).toBe(true);
    await expect(studioShare(ctx, { mediaId: "nope" })).rejects.toThrow("media_not_found");
  });
});
