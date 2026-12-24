import { mkdtemp, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { addMedia, askChange, createFilm, filmStatus, filmStatusText, framesOfEngine, renderFilm, listFilms, listMedia, makeVideo, missingFrames, needsPerson, readFilm, removeMedia, saveFilm, setReferences, updateMedia, viewableFile } from "../src/films.js";
import { mkdir } from "node:fs/promises";
import type { AgentContext } from "../src/tools.js";

// Videos from a description and the person's own images and sounds (owner, 2026-12-08), like the short "Keep Warm".
describe("videos and the media library", () => {
  let ctx: AgentContext;
  let outside: string;
  beforeEach(async () => {
    const base = await mkdtemp(join(tmpdir(), "bp-films-"));
    process.env.BITPULL_MEDIA_DIR = join(base, "media");
    process.env.BITPULL_VIDEOS_DIR = join(base, "videos");
    outside = join(base, "elsewhere");
    ctx = { config: { ...defaultConfig(), folders: [join(base, "pictures")] }, client: {} as never, save: async () => {} };
  });
  const png = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;

  it("takes any length, a logo role, images put in the folder by hand, and asks which to use when none is linked (2026-12-09)", async () => {
    const odd = await createFilm({ title: "Short", brief: "A tiny one.", seconds: 7.5 });
    expect((await readFilm(odd.folder)).format.seconds).toBe(7.5);
    const long = await createFilm({ title: "Long", brief: "A long one.", seconds: 1800 });
    expect((await readFilm(long.folder)).format.seconds).toBe(1800);
    // An image copied straight into the library's folder joins the library by itself.
    await mkdir(join(process.env.BITPULL_MEDIA_DIR!, "images"), { recursive: true });
    await writeFile(join(process.env.BITPULL_MEDIA_DIR!, "images", "logo.png"), "png");
    const media = await listMedia();
    expect(media.map((m) => m.file)).toContain("logo.png");
    // A video with no reference asks which of the library's images to use.
    const ask = await createFilm({ title: "Ask", brief: "Something." });
    expect(ask.prompt).toContain("logo.png");
    expect(ask.prompt).toMatch(/ask the person in one question which of them to use/);
    const logo = await createFilm({ title: "Logo", brief: "With the logo.", references: [{ mediaId: media.find((m) => m.file === "logo.png")!.id, role: "logo" }] });
    expect(logo.prompt).toContain("- logo:");
  });

  it("never puts together a video with missing frames without saying which (2026-12-09)", async () => {
    const { folder } = await createFilm({ title: "Holes", brief: "Two shots." });
    const film = await readFilm(folder);
    film.shots = [{ id: "s1", title: "One", file: "shots/s1.blend", seconds: 0.25 }, { id: "s2", title: "Two", file: "shots/s2.blend" }];
    await saveFilm(folder, film);
    const dir = join(folder, "shots", "s1-render", "frames");
    await mkdir(dir, { recursive: true });
    for (const n of [1, 2, 4, 6]) await writeFile(join(dir, `frame_${String(n).padStart(4, "0")}.png`), "png");
    const missing = await missingFrames(folder);
    expect(missing).toEqual(["s1: frames 3, 5 missing", "s2: not rendered"]);
    await expect(makeVideo(folder)).rejects.toThrow(/s1: frames 3, 5 missing/);
    expect(await filmStatusText(folder)).toMatch(/No render started yet/);
  });

  it("keeps an image once and lets any number of videos use it", async () => {
    const chick = await addMedia(ctx, { data: png, fileName: "chick.png", note: "the main character" }, { chosenByPerson: true });
    const song = await addMedia(ctx, { data: `data:audio/mpeg;base64,${Buffer.from("mp3").toString("base64")}`, fileName: "song.mp3" }, { chosenByPerson: true });
    expect(chick.kind).toBe("image");
    expect(song.kind).toBe("audio");
    const a = await createFilm({ title: "Keep warm", brief: "A chick keeps a star warm.", references: [{ mediaId: chick.id, role: "character" }], sounds: [{ mediaId: song.id, role: "music", startSec: 0, volume: 0.8 }] });
    const b = await createFilm({ title: "Keep warm", brief: "The same chick, at dawn.", references: [{ mediaId: chick.id, role: "character" }] });
    expect(a.folder).not.toBe(b.folder);
    // The first request names the library's file and the person's note, for the AI to look at.
    expect(a.prompt).toContain("chick.png");
    expect(a.prompt).toContain("the main character");
    expect(a.prompt).toContain("make-film");
    // Any AI opened in the folder finds the method: AGENTS.md holds the skill, CLAUDE.md and GEMINI.md point to it.
    const { readFileSync } = await import("node:fs");
    const agents = readFileSync(join(a.folder, "AGENTS.md"), "utf8");
    expect(agents).toContain("bitpull video render");
    expect(agents).toContain("video_wait");
    // BitPull's tested Blender helpers are in every video folder (2026-12-09).
    expect(existsSync(join(a.folder, "src", "bitpull_film", "compat.py"))).toBe(true);
    expect(existsSync(join(a.folder, "src", "bitpull_film", "tests", "test_bitpull_film.py"))).toBe(true);
    expect(agents).toContain("Making a film by code");
    expect(readFileSync(join(a.folder, "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
    expect(readFileSync(join(a.folder, "GEMINI.md"), "utf8")).toContain("AGENTS.md");
    expect((await listFilms()).map((f) => f.uses).sort((x, y) => x.length - y.length)).toEqual([[chick.id], [chick.id, song.id]]);
    await updateMedia(chick.id, { name: "Pip" });
    expect((await listMedia()).find((m) => m.id === chick.id)?.name).toBe("Pip");
    // Deleting it says which videos used it.
    expect((await removeMedia(chick.id)).usedBy).toEqual(["Keep warm", "Keep warm"]);
  });

  it("refuses files that are not pictures or sounds, and paths outside authorised folders", async () => {
    await expect(addMedia(ctx, { data: png, fileName: "x.exe" }, { chosenByPerson: true })).rejects.toThrow("media_type_unsupported");
    await expect(addMedia(ctx, { path: join(outside, "a.png") })).rejects.toThrow(/not inside a folder you authorised/);
  });

  it("writes a change on one shot, at the point clicked, as a request that touches only that shot", async () => {
    const { folder } = await createFilm({ title: "Snow", brief: "Snow falls." });
    const film = await readFilm(folder);
    film.shots.push({ id: "s2", title: "Close-up", file: "shots/s2.blend", preview: "previews/s2.png" });
    await writeFile(join(folder, "film.json"), JSON.stringify(film));
    const c = await askChange(folder, { shot: "s2", text: "more snow on the beak", at: { x: 0.3, y: 1.7 } });
    expect(c.prompt).toContain("Change shot s2");
    expect(c.prompt).toContain("30% from the left and 100% from the top");
    expect(c.prompt).toContain("render only this shot");
    expect((await readFilm(folder)).changes[0]).toMatchObject({ shot: "s2", done: false, at: { x: 0.3, y: 1 } });
    await expect(askChange(folder, { shot: "s9", text: "x" })).rejects.toThrow(/video_shot_not_found/);
    // Not built yet: the page gets the first request to open it in Projects.
    expect((await filmStatus((await createFilm({ title: "New", brief: "x" })).folder)).prompt).toContain("Make the video");
  });

  it("shows the page only pictures, sounds and videos of the library and of the videos", async () => {
    const m = await addMedia(ctx, { data: png, fileName: "a.png" }, { chosenByPerson: true });
    const inside = join(process.env.BITPULL_MEDIA_DIR!, "images", m.file);
    expect(existsSync(inside)).toBe(true);
    expect((await viewableFile(inside))?.type).toBe("image/png");
    expect(await viewableFile(join(process.env.BITPULL_MEDIA_DIR!, "library.json"))).toBeNull();
    expect(await viewableFile("/etc/hosts")).toBeNull();
  });

  it("each video has its own references: images, videos and sounds, changed at any time and given to a correction", async () => {
    const add = async (name: string) => (await addMedia(ctx, { data: `data:application/octet-stream;base64,${Buffer.from(name).toString("base64")}`, fileName: name })).id;
    const [cat, walk, rain] = [await add("cat.png"), await add("walk.mov"), await add("rain.mp3")];
    expect((await listMedia()).find((m) => m.id === walk)).toMatchObject({ kind: "video", file: "walk.mov" });
    const { folder } = await createFilm({ title: "Refs", brief: "A cat walks.", references: [{ mediaId: cat, role: "character" }] });
    const other = await createFilm({ title: "Other", brief: "Nothing to do with it." });
    const film = await readFilm(folder);
    film.shots = [{ id: "s1", title: "One", file: "shots/s1.blend", seconds: 3 }, { id: "s2", title: "Two", file: "shots/s2.blend", seconds: 4 }];
    film.video = "output/refs.mp4";
    await saveFilm(folder, film);
    // The whole list, with a movement to follow in one scene only.
    const r = await setReferences(folder, { references: [{ mediaId: walk, role: "motion", shot: "s2" }], sounds: [{ mediaId: rain, role: "sound", startSec: 1, volume: 0.5 }] });
    expect(r.soundsChanged).toBe(true);
    expect(r.film.references).toEqual([{ mediaId: walk, role: "motion", shot: "s2" }]);
    expect((await readFilm(other.folder)).references).toEqual([]);
    expect((await setReferences(folder, { references: [] })).soundsChanged).toBe(false);
    await expect(setReferences(folder, { sounds: [{ mediaId: cat, role: "music", startSec: 0, volume: 1 }] })).rejects.toThrow("media_not_found");
    // A correction with its own references: they join the list, for that scene, and the AI is told to look at them.
    const c = await askChange(folder, { shot: "s2", text: "make it walk like this", references: [{ mediaId: walk, role: "motion" }], sounds: [{ mediaId: rain, role: "sound" }] });
    expect(c.prompt).toContain("walk.mov");
    expect(c.prompt).toContain("only for shot s2");
    const after = await readFilm(folder);
    expect(after.references).toEqual([{ mediaId: walk, role: "motion", shot: "s2" }]);
    expect(after.sounds.at(-1)).toMatchObject({ mediaId: rain, startSec: 3 });
    expect(after.changes).toHaveLength(1);
    // Deleted from the library: it leaves the list at the next change.
    await removeMedia(walk);
    expect((await setReferences(folder, { references: after.references })).film.references).toEqual([]);
  });

  it("writes each file down once, and joins the double entries of earlier versions without breaking the videos", async () => {
    const [a, b] = await Promise.all([addMedia(ctx, { data: png, fileName: "a.png", note: "the fox" }), addMedia(ctx, { data: png, fileName: "b.png" })]);
    expect((await listMedia()).map((m) => m.file).sort()).toEqual(["a.png", "b.png"]);
    const file = join(process.env.BITPULL_MEDIA_DIR!, "library.json");
    await writeFile(file, JSON.stringify({ items: [{ ...a, id: "old1", note: undefined }, a, b] }));
    const { folder } = await createFilm({ title: "Old", brief: "x", references: [{ mediaId: "old1", role: "character" }] });
    const items = await listMedia();
    expect(items).toHaveLength(2);
    expect(items.find((m) => m.id === a.id)).toMatchObject({ note: "the fox", also: ["old1"] });
    expect((await filmStatus(folder)).prompt).toContain("the fox");
    expect((await removeMedia(a.id)).usedBy).toEqual(["Old"]);
    expect(await listMedia()).toHaveLength(1);
  });

  it("keeps the references an AI wrote by path and in its own words, and finds the finished video it named its way", async () => {
    const fox = await addMedia(ctx, { data: png, fileName: "fox.png" });
    const { folder } = await createFilm({ title: "Mine", brief: "x" });
    const file = join(process.env.BITPULL_MEDIA_DIR!, "images", "fox.png");
    await mkdir(join(folder, "output"), { recursive: true });
    await writeFile(join(folder, "output", "done.mp4"), "x");
    const raw = JSON.parse(await (await import("node:fs/promises")).readFile(join(folder, "film.json"), "utf8"));
    const refs = [{ path: "source/original.mp4", role: "plate", note: "the street" }, { path: file, role: "character", name: "Fox" }];
    const { sounds: _s, ...rest } = raw;
    await writeFile(join(folder, "film.json"), JSON.stringify({ ...rest, references: refs, output: "output/done.mp4" }));
    const st = await filmStatus(folder);
    expect(st.film.sounds).toEqual([]);
    expect(st.video).toMatch(/done\.mp4$/);
    expect(st.film.references).toEqual([refs[0], { ...refs[1], mediaId: fox.id }]);
    // Saved from the page: nothing is lost, the AI's own role included.
    const kept = (await setReferences(folder, { references: st.film.references })).film.references;
    expect(kept).toEqual([refs[0], { mediaId: fox.id, role: "character" }]);
    expect((await askChange(folder, { text: "warmer" })).prompt).toContain("warmer");
  });
});

describe("waiting for a render", () => {
  const busy = "Waiting for one of your computers: PC is busy with another job; Mac is busy with another job.";
  it("a scene next in line does not wake the AI; a computer that is off, or nothing going on, does", () => {
    expect(needsPerson([{ status: "running" }, { status: "queued", waiting: busy }])).toBe(false);
    expect(needsPerson([{ status: "queued", waiting: busy }])).toBe(true);
    expect(needsPerson([{ status: "running" }, { status: "queued", waiting: "Waiting for one of your computers: PC is busy with another job; Mac: offline." }])).toBe(true);
    expect(needsPerson([{ status: "queued", waiting: "PC can take it and should start it within a few seconds" }])).toBe(false);
  });
});

describe("Eevee or Cycles", () => {
  it("keeps the frames of each engine apart, and finds them again", async () => {
    const { mkdtemp, mkdir, readFile, readdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "bp-engine-"));
    const put = async (text: string) => { await mkdir(join(dir, "frames"), { recursive: true }); await writeFile(join(dir, "frames", "frame_0001.png"), text); };
    const now = () => readFile(join(dir, "frames", "frame_0001.png"), "utf8").catch(() => null);
    await put("cycles"); // made before 1.78.0: no file says whose
    await framesOfEngine(dir, "cycles");
    expect(await now()).toBe("cycles");
    await framesOfEngine(dir, "eevee");
    expect(await now()).toBeNull();
    await put("eevee");
    await framesOfEngine(dir, "cycles");
    expect(await now()).toBe("cycles");
    await framesOfEngine(dir, "eevee");
    expect(await now()).toBe("eevee");
    expect((await readdir(dir)).sort()).toEqual(["engine.txt", "frames", "frames-cycles"]);
  });

  it("refuses Eevee away from the person's own computers, before anything starts", async () => {
    const folder = await createFilm({ title: "Quick", brief: "x" } as never).then((r: any) => r.folder ?? r);
    const film = await readFilm(folder);
    await saveFilm(folder, { ...film, engine: "eevee", shots: [{ id: "s1", title: "a", file: "shots/s1.blend" }] });
    await expect(renderFilm({} as never, folder, { placement: "auto" })).rejects.toThrow("eevee_own_only");
  });
});
