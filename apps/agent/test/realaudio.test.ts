import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { addMedia, createFilm, mediaById, readFilm, saveFilm } from "../src/films.js";
import { audioList, audioMake, audioQuote, audioRemove, audioUndo } from "../src/realaudio.js";
import type { AgentContext } from "../src/tools.js";

/** The video's sound with BitPull Studio, separately from the pictures (1.73.0). */
let dir = "";
let folder = "";
let made: Record<string, unknown>[] = [];
function ctx(over: Record<string, unknown> = {}): AgentContext {
  return {
    config: { ...defaultConfig(), nodeId: "n1", folders: [dir] }, save: async () => {}, deviceHash: "x",
    client: {
      studioQuote: async (i: { model: string }) => ({ credits: i.model === "elevenlabs-v4" ? 0.4 : 1.2, usable: 50 }),
      studioGenerate: async (i: Record<string, unknown>) => (made.push(i), { id: `job${made.length}`, status: "pending", estimate: 1 }),
      studioJob: async (id: string) => ({ id, status: "done", files: [{ kind: "audio", url: `https://v3.fal.media/${id}.mp3` }], cost: 0.4, error: null }),
      studioDownload: async () => Buffer.from("MP3"),
      ...over,
    },
  } as never;
}

beforeEach(async () => {
  made = [];
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bp-audio-")));
  process.env.BITPULL_VIDEOS_DIR = join(dir, "videos");
  process.env.BITPULL_MEDIA_DIR = join(dir, "media");
  folder = (await createFilm({ title: "Cat", brief: "A cat talks.", seconds: 4 } as never)).folder;
  const line = await addMedia(ctx(), { data: `data:audio/mpeg;base64,${Buffer.from("old").toString("base64")}`, fileName: "line.mp3", transcript: "Ciao, sono il gatto." }, { chosenByPerson: true });
  const film = await readFilm(folder);
  film.sounds.push({ mediaId: line.id, role: "voice", startSec: 0.5, volume: 1 });
  await saveFilm(folder, film);
});

describe("the video's sound with BitPull Studio", () => {
  it("lists the sounds, makes a voice again at the price approved, keeps the old one to put back", async () => {
    const list = await audioList(folder);
    expect(list.sounds).toEqual([expect.objectContaining({ index: 0, role: "voice", startSec: 0.5, words: "Ciao, sono il gatto.", replaced: false })]);
    const ask = { kind: "voice" as const, index: 0, text: "Ciao, sono il gatto di casa.", voice: "my:abc", language: "it", emotion: "happy" };
    expect(await audioQuote(ctx(), folder, ask)).toEqual({ credits: 0.4, usable: 50 });
    // Never above the most approved: nothing is made.
    await expect(audioMake(ctx(), folder, { ...ask, maxCredits: 0.1 })).rejects.toThrow("audio_price");
    expect(made).toHaveLength(0);
    const r = await audioMake(ctx(), folder, { ...ask, maxCredits: 0.4 }, { every: 1 });
    expect(made[0]).toMatchObject({ model: "elevenlabs-v4", text: "Ciao, sono il gatto di casa.", voice: "my:abc", language: "it", emotion: "happy" });
    expect(r.credits).toBe(0.4);
    const film = await readFilm(folder);
    expect(film.sounds[0]!.mediaId).toBe(r.mediaId);
    expect(film.sounds[0]!.original).toBeTruthy();
    expect((await mediaById(r.mediaId))!.transcript).toBe("Ciao, sono il gatto di casa.");
    expect((await audioList(folder)).sounds[0]!.replaced).toBe(true);
    // Put back, for free.
    await audioUndo(folder, 0);
    expect((await readFilm(folder)).sounds[0]!.mediaId).toBe(film.sounds[0]!.original);
    await expect(audioUndo(folder, 0)).rejects.toThrow("audio_nothing_to_undo");
  });

  it("adds music at a chosen second, can take it away; a voice is never asked of a sound that is not one", async () => {
    const r = await audioMake(ctx(), folder, { kind: "music", prompt: "soft piano", seconds: 20, startSec: 1, maxCredits: 2 }, { every: 1 });
    expect(made[0]).toMatchObject({ model: "elevenlabs-music", prompt: "soft piano", seconds: 20 });
    const film = await readFilm(folder);
    expect(film.sounds[1]).toMatchObject({ mediaId: r.mediaId, role: "music", startSec: 1, volume: 0.5 });
    await audioRemove(folder, 1);
    expect((await readFilm(folder)).sounds).toHaveLength(1);
    await expect(audioQuote(ctx(), folder, { kind: "voice", index: 3, text: "x", voice: "Rachel" })).rejects.toThrow("audio_not_a_voice");
    // A generation that fails says so; nothing is put in the film.
    await expect(audioMake(ctx({ studioJob: async (id: string) => ({ id, status: "failed", files: [], cost: 0, error: "refused" }) }), folder, { kind: "sound", prompt: "door", seconds: 2, startSec: 0, maxCredits: 2 }, { every: 1 })).rejects.toThrow("audio_failed");
    expect((await readFilm(folder)).sounds).toHaveLength(1);
  });
});
