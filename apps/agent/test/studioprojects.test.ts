import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { addMedia, createFilm, listMedia, readFilm, saveFilm } from "../src/films.js";
import { studioBoardBring, studioBoardItems, studioCharacterTake, studioPeople, studioPicture, studioShare, studioSyncTick, syncProject } from "../src/studiosync.js";

// The video as a project in Studio, and Studio's characters and boards in the app (owner, 2026-12-26).
const JOB = "11111111-1111-4111-8111-111111111111";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const env = ["BITPULL_HOME", "BITPULL_MEDIA_DIR", "BITPULL_VIDEOS_DIR", "BITPULL_BLENDER"];
const old = Object.fromEntries(env.map((k) => [k, process.env[k]]));
let root: string, folder: string, ctx: any, server: any, puts: any[], uploads: number;
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bp-sp-")));
  const fake = join(root, "blender.mjs");
  writeFileSync(fake, `#!${process.execPath}\nimport fs from "node:fs";\nconst last = process.argv.at(-1);\nconst a = JSON.parse(last.startsWith("{") ? last : fs.readFileSync(last, "utf8"));\nif (a.out) fs.writeFileSync(a.out, "CLIP");\n`);
  chmodSync(fake, 0o755);
  Object.assign(process.env, { BITPULL_HOME: join(root, "home"), BITPULL_MEDIA_DIR: join(root, "media"), BITPULL_VIDEOS_DIR: join(root, "videos"), BITPULL_BLENDER: fake });
  puts = [];
  uploads = 0;
  server = null;
  const had = new Set<string>();
  ctx = { config: defaultConfig(), client: {
    loggedIn: true,
    studioPutFile: async () => `upload:${JOB.slice(0, -4)}${String(1000 + uploads++)}/0`,
    studioKeep: async () => ({ id: "k" }),
    studioFilms: async () => ({ films: server ? [{ id: "f1", source: server.source, title: server.title, rev: server.rev }] : [] }),
    studioFilm: async () => structuredClone(server),
    studioFilmPut: async (b: any) => {
      puts.push(structuredClone(b));
      if (server && server.rev !== b.seen) return { id: "f1", rev: server.rev, need: [], changed: true };
      const all = [...b.scenes.map((s: any) => [`scene:${s.id}`, s]), ...b.sounds.map((s: any) => [`sound:${s.id}`, s])];
      const need = all.filter(([k, s]) => !s.ref && !had.has(k + s.print)).map(([k]) => k);
      if (need.length) return { id: null, rev: 0, need };
      for (const [k, s] of all) had.add(k + s.print);
      server = { ...b, id: "f1", rev: server?.rev ?? 0 };
      return { id: "f1", rev: server.rev, need: [] };
    },
    studioJob: async () => ({ id: JOB, status: "done", model: "suno", prompt: "Rain", files: [{ kind: "audio", url: "https://x.example/a.mp3" }] }),
    studioDownload: async () => PNG,
    studioTool: async () => ({ characters: [{ id: JOB, name: "Anna", note: "red coat", voice: "my:1", photos: ["https://x.example/1.png"], sheet: ["https://x.example/2.png"] }] }),
    studioBoards: async () => ({ boards: [{ id: "b1", name: "Ideas", updatedAt: "" }] }),
    studioBoard: async () => ({ id: "b1", name: "Ideas", data: { nodes: [{ type: "prompt", prompt: "a storm" }, { type: "media", kind: "image", url: "https://x.example/3.png?sig=1" }] } }),
  } };
  folder = (await createFilm({ title: "Moto", brief: "A bike.", seconds: 2 } as never)).folder;
  const m = await addMedia(ctx, { data: `data:audio/wav;base64,${Buffer.from("WAV").toString("base64")}`, fileName: "engine.wav" }, { chosenByPerson: true });
  const film = await readFilm(folder);
  film.shots = ["s1", "s2"].map((id) => ({ id, title: `Scene ${id}`, file: `shots/${id}.blend`, status: "rendered" as const }));
  film.sounds = [{ mediaId: m.id, role: "sound", startSec: 0, volume: 1, note: "mine", at: { shot: "s2", sec: 0.5 } }, { mediaId: m.id, role: "sound", startSec: 0, volume: 0.5 }];
  await saveFilm(folder, film);
  for (const id of ["s1", "s2"]) {
    const d = join(folder, "shots", `${id}-render`, "frames");
    mkdirSync(d, { recursive: true });
    for (let i = 1; i <= 24; i++) writeFileSync(join(d, `frame_${String(i).padStart(4, "0")}.png`), "P");
  }
});
afterEach(() => {
  for (const k of env) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
  rmSync(root, { recursive: true, force: true });
});
const strip = (s: any) => { const { print: _p, bytes: _b, ref: _r, ...x } = s; return x; };

describe("scenes, montage and tracks in Studio", () => {
  it("sends clips and sounds once, then only what changed, and nothing of this computer's folders", async () => {
    expect(await syncProject(ctx, folder, true)).toMatchObject({ id: "f1", sent: 4, took: false });
    expect(server.scenes.map((s: any) => [s.id, s.seconds, s.bytes])).toEqual([["s1", 1, 4], ["s2", 1, 4]]);
    expect(server.sounds.map((s: any) => s.id)).toEqual([expect.stringMatching(/#0$/), expect.stringMatching(/#1$/)]);
    expect(JSON.stringify(puts)).not.toContain(root);
    const n = puts.length;
    expect(await syncProject(ctx, folder, false)).toMatchObject({ sent: 0 });
    expect(puts).toHaveLength(n);
    writeFileSync(join(folder, "shots", "s1-render", "frames", "frame_0001.png"), "ANOTHER");
    expect(await syncProject(ctx, folder, false)).toMatchObject({ sent: 1 });
  });

  it("the browser's montage comes back, also with the switch off; what was changed here meanwhile is kept aside", async () => {
    await syncProject(ctx, folder, true);
    const [a, b] = server.sounds;
    // The first sound taken away, the second moved, one made in Studio added, scenes in another order.
    server = { ...server, rev: 1, timeline: [{ shot: "s2" }, { shot: "s1", cutStart: 0.2 }], sounds: [{ ...strip(b), volume: 0.2, at: { shot: "s1", sec: 0.1 } }, { id: `job:${JOB}/0`, name: "Rain", role: "ambience", volume: 0.3, startSec: 0, loop: true }] };
    expect(a.id).not.toBe(b.id);
    const mine = await readFilm(folder);
    mine.timeline = [{ shot: "s1" }];
    await saveFilm(folder, mine);
    const before = puts.length;
    await studioSyncTick(ctx);
    const f = await readFilm(folder);
    expect(f.timeline).toEqual([{ shot: "s2" }, { shot: "s1", cutStart: 0.2 }]);
    expect(f.sounds).toEqual([expect.objectContaining({ volume: 0.2, at: { shot: "s1", sec: 0.1 } }), expect.objectContaining({ role: "ambience", loop: true })]);
    expect((await listMedia()).map((x) => x.id)).toContain(f.sounds[1]!.mediaId);
    // With the switch off nothing leaves the computer.
    expect(puts).toHaveLength(before);
    const kept = readdirSync(join(folder, ".bitpull")).filter((x) => x.startsWith("montage-"));
    expect(JSON.parse(readFileSync(join(folder, ".bitpull", kept[0]!), "utf8")).timeline).toEqual([{ shot: "s1" }]);
    // Taken once; the next sending keeps each sound's name, so nothing is doubled.
    await syncProject(ctx, folder, true);
    expect(server.sounds.map((s: any) => s.id)).toEqual([b.id, `job:${JOB}/0`]);
    expect((await readFilm(folder)).sounds).toHaveLength(2);
  });

  it("a video being made is not sent half done", async () => {
    writeFileSync(join(folder, ".bitpull-realistic.json"), JSON.stringify({ folder, state: "making", model: "seed", name: "Seed", spent: 0, startedAt: new Date().toISOString(), shots: [{ id: "s1", state: "making" }], pid: process.pid }));
    const { realisticRun } = await import("../src/realistic.js");
    const state = (await realisticRun(folder))?.state;
    const r = await syncProject(ctx, folder, false);
    if (state === "making") expect(r).toBeNull();
    expect(state).toBe("making");
  });

  it("a project deleted in Studio is sent again only by hand", async () => {
    writeFileSync(join(folder, "output-x"), "");
    await syncProject(ctx, folder, true);
    server = null;
    expect(await syncProject(ctx, folder, false)).toBeNull();
    expect(server).toBeNull();
    const film = await readFilm(folder);
    mkdirSync(join(folder, "output"), { recursive: true });
    writeFileSync(join(folder, "output", "moto.mp4"), "MP4");
    await saveFilm(folder, { ...film, video: "output/moto.mp4" });
    expect(await studioShare(ctx, { folder })).toMatchObject({ project: { id: "f1" } });
    expect(existsSync(join(root, "home", "studio-films.json"))).toBe(true);
  });
});

describe("Studio's characters and boards in the app", () => {
  it("a character becomes the video's references once, with its voice; a board's picture comes into the library once", async () => {
    expect(await studioPeople(ctx)).toEqual({ characters: [{ id: JOB, name: "Anna", note: "red coat", voice: "my:1", pictures: 1, usable: true }], boards: [{ id: "b1", name: "Ideas", updatedAt: "" }] });
    const r = await studioCharacterTake(ctx, folder, JOB);
    expect(r).toMatchObject({ name: "Anna", voice: "my:1", references: [expect.any(String), expect.any(String)] });
    await studioCharacterTake(ctx, folder, JOB);
    expect((await readFilm(folder)).references).toEqual(r.references.map((mediaId) => ({ mediaId, role: "character", note: "Anna: red coat" })));
    expect(await studioBoardItems(ctx, "b1")).toMatchObject({ items: [{ n: 1, kind: "image" }], ideas: ["a storm"] });
    expect((await studioPicture(ctx, { board: "b1", n: 1 })).data).toMatch(/^data:image\/png;base64,/);
    const m = await studioBoardBring(ctx, "b1", 1);
    expect((await studioBoardBring(ctx, "b1", 1)).id).toBe(m.id);
    await expect(studioBoardBring(ctx, "b1", 0)).rejects.toThrow("media_not_found");
  });
});
