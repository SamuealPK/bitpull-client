import { mkdtemp, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { addMedia, askChange, createFilm, filmStatus, filmStatusText, listFilms, listMedia, makeVideo, missingFrames, readFilm, removeMedia, saveFilm, updateMedia, viewableFile } from "../src/films.js";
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
    await expect(addMedia(ctx, { data: png, fileName: "x.exe" }, { chosenByPerson: true })).rejects.toThrow(/Only images/);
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
});
