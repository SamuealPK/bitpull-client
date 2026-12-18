import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { hoursFor, renderPlaces, unpackFrames } from "../src/farrender.js";
import { REALISTIC_SCRIPT, RENDERALL_SCRIPT } from "../src/farscripts.js";
import { createFilm, filmStatus, makeVideo, makeVideos, readFilm, renderFilm, resumeFilms, saveFilm } from "../src/films.js";
import { PACKAGE } from "../src/kaggle.js";
import { PIP, realisticChoices, realisticForTests, realisticRun, startRealistic } from "../src/realistic.js";
import { planRender } from "../src/render.js";
import type { AgentContext } from "../src/tools.js";

/** "Make it realistic" and the places of a render (2026-12-16), with a stand-in Blender. */
let dir = "";
let folder = "";
let asked: any[] = [];
let jobs: Record<string, { status: string; video?: string; cost?: number; error?: string }> = {};
const NONE = { hasNvidia: false, freeDiskBytes: 100e9 };
const old = process.env.BITPULL_BLENDER;

function ctx(over: Record<string, unknown> = {}): AgentContext {
  return {
    config: { ...defaultConfig(), nodeId: "n1", folders: [dir] }, save: async () => {}, deviceHash: "x",
    client: {
      me: async () => ({ nodes: [], plan: "free" }), teams: async () => ({ teams: [] }), network: async () => ({ computersLending: 0 }), plans: async () => ({ plans: [] }),
      rentedTrainQuote: async () => ({ available: true, creditsPerHour: 30 }),
      aiVideoOptions: async (b: { scenes: number[] }) => ({ models: [{ id: "seed", name: "Seedance", follows: true, resolution: "480p", ok: true, credits: 12, lengths: b.scenes.map(() => 4) }, { id: "short", name: "Short", follows: true, resolution: "480p", ok: false, why: "length", longest: 2 }] }),
      aiVideo: async (b: unknown) => (asked.push(b), { id: `j${asked.length}`, status: "pending", estimate: 6 }),
      aiVideoStatus: async (id: string) => jobs[id] ?? { status: "done", video: Buffer.from("CLIP").toString("base64"), cost: 5 },
      ...over,
    },
  } as never;
}
const ended = async () => {
  for (let i = 0; i < 400; i++) {
    const r = await realisticRun(folder);
    if (r && !["making", "assembling"].includes(r.state)) return r;
    await new Promise((x) => setTimeout(x, 25));
  }
  throw new Error("never ended");
};

beforeEach(async () => {
  realisticForTests(10);
  asked = [];
  jobs = {};
  dir = realpathSync(mkdtempSync(join(tmpdir(), "bp-real-")));
  process.env.BITPULL_VIDEOS_DIR = join(dir, "videos");
  process.env.BITPULL_MEDIA_DIR = join(dir, "media");
  // Writes what BitPull's scripts would: a clip, the frames of a clip, or the whole video.
  const fake = join(dir, "blender.mjs");
  writeFileSync(fake, `#!${process.execPath}
import fs from "node:fs"; import path from "node:path";
const last = process.argv.at(-1);
if (process.argv.includes("--python-expr")) {
  fs.writeFileSync(process.env.BITPULL_PACKED, "PACKED");
  console.log("BITPULL_INFO " + JSON.stringify({ frameStart: 1, frameEnd: 24, fps: 24, width: 640, height: 360, engine: "CYCLES", unbaked: [], missing: [], libraries: [], packed: process.env.BITPULL_PACKED }));
  process.exit(0);
}
const a = JSON.parse(last.startsWith("{") ? last : fs.readFileSync(last, "utf8"));
if (a.pictures) { for (const [, out] of a.pictures) fs.writeFileSync(out, "SMALL"); process.exit(0); }
if (a.movie) for (let i = 1; i <= a.frames; i++) fs.writeFileSync(path.join(a.out, "frame_" + String(i).padStart(4, "0") + ".jpg"), "R");
else fs.writeFileSync(a.out, JSON.stringify(a));
`);
  chmodSync(fake, 0o755);
  process.env.BITPULL_BLENDER = fake;
  const made = await createFilm({ title: "Cat", brief: "A cat runs.", seconds: 2 } as never);
  folder = made.folder;
  const film = await readFilm(folder);
  film.shots = ["s1", "s2"].map((id) => ({ id, title: `Scene ${id}`, file: `shots/${id}.blend`, status: "rendered" as const }));
  await saveFilm(folder, film);
  for (const id of ["s1", "s2"]) {
    const d = join(folder, "shots", `${id}-render`, "frames");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(folder, "shots", `${id}.blend`), "B");
    for (let i = 1; i <= 24; i++) writeFileSync(join(d, `frame_${String(i).padStart(4, "0")}.png`), "P");
  }
});
afterEach(() => {
  if (old === undefined) delete process.env.BITPULL_BLENDER;
  else process.env.BITPULL_BLENDER = old;
  delete process.env.BITPULL_VIDEOS_DIR;
  delete process.env.BITPULL_MEDIA_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe("make it realistic", () => {
  it("carries the same scripts as the images of the rented machines", () => {
    expect(RENDERALL_SCRIPT).toBe(readFileSync(join(__dirname, "../../../scripts/blender/renderall.py"), "utf8"));
    expect(REALISTIC_SCRIPT).toBe(readFileSync(join(__dirname, "../../../scripts/trainer/realistic.py"), "utf8"));
    // Kaggle's door refuses a package written in another way.
    for (const p of PIP) expect(p).toMatch(PACKAGE);
  });

  it("offers the paid models with the whole price and the open one where it can run", async () => {
    const c = await realisticChoices(ctx(), folder, NONE);
    expect(c).toMatchObject({ ready: true, scenes: [{ id: "s1", seconds: 1 }, { id: "s2", seconds: 1 }] });
    expect(c.paid[0]).toMatchObject({ id: "seed", credits: 12 });
    expect(Object.fromEntries(c.open.places.map((p) => [p.place, p.why ?? p.creditsPerHour]))).toEqual({ mine: "nvidia", kaggle: "connect", rented: 30 });
    rmSync(join(folder, "shots", "s2-render"), { recursive: true });
    expect((await realisticChoices(ctx(), folder, NONE)).ready).toBe(false);
    await expect(startRealistic(ctx(), folder, { model: "seed" }, NONE)).rejects.toThrow("realistic_needs_render");
  });

  it("makes every scene following its render, as many frames as it had, beside the first video", async () => {
    await makeVideo(folder, { look: "render" });
    await startRealistic(ctx(), folder, { model: "seed", note: "at sunset" }, NONE);
    await expect(startRealistic(ctx(), folder, { model: "seed" }, NONE)).rejects.toThrow("realistic_running");
    const r = await ended();
    expect(r).toMatchObject({ state: "done", spent: 10 });
    expect(asked).toHaveLength(2);
    expect(asked[0]).toMatchObject({ model: "seed", seconds: 4, resolution: "480p" });
    expect(asked[0].prompt).toContain("at sunset");
    expect(asked[0].firstFrame).toBeUndefined();
    // The clip sent is as long as the video asked, the last picture held.
    expect(JSON.parse(Buffer.from(asked[0].clip.split(",")[1], "base64").toString()).total).toBe(4 * (await readFilm(folder)).format.fps);
    expect(readdirSync(join(folder, "shots", "s1-realistic"))).toHaveLength(24);
    const st = await filmStatus(folder);
    expect(st.video).toMatch(/cat\.mp4$/);
    expect(st.realistic).toMatch(/cat-realistic\.mp4$/);
    expect(JSON.parse(readFileSync(st.realistic!, "utf8")).shots).toEqual([join(folder, "shots/s1-realistic"), join(folder, "shots/s2-realistic")]);
    expect(JSON.parse(readFileSync(st.video!, "utf8")).shots[0]).toContain("s1-render");
  });

  it("stopped halfway: what is ready stays and a clip already being made is not paid twice", async () => {
    jobs.j2 = { status: "failed", error: "busy" };
    await startRealistic(ctx(), folder, { model: "seed" }, NONE);
    expect(await ended()).toMatchObject({ state: "failed", error: expect.stringContaining("realistic_failed") });
    const before = asked.length;
    await startRealistic(ctx(), folder, { model: "seed" }, NONE);
    expect((await ended()).state).toBe("done");
    // Only the scene that failed was asked again.
    expect(asked.length - before).toBe(1);
    await expect(startRealistic(ctx(), folder, { model: "short" }, NONE)).rejects.toThrow("realistic_too_long");
    // Not enough credits for every scene: none is started.
    const asks = asked.length;
    const poor = ctx({ aiVideoOptions: async () => ({ usable: 7, models: [{ id: "seed", name: "S", follows: true, resolution: "480p", ok: true, credits: 12, lengths: [4, 4] }] }) });
    await expect(startRealistic(poor, folder, { model: "seed" }, NONE)).rejects.toThrow("realistic_credits");
    expect(asked).toHaveLength(asks);
    // Two starts at the same moment: one run.
    const both = await Promise.allSettled([startRealistic(ctx(), folder, { model: "seed" }, NONE), startRealistic(ctx(), folder, { model: "seed" }, NONE)]);
    expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    await ended();
    await expect(startRealistic(ctx(), folder, { model: "open", place: "mine" }, NONE)).rejects.toThrow("realistic_place_nvidia");
  });
});

/** A rented machine: what is sent to it, and frames.tar with the frames it is told to make. */
function machine(make: (asked: { ranges: [number, number][] }[]) => [number, number][]) {
  const seen: any[] = [];
  const sent: { name: string; ranges: [number, number][] }[][] = [];
  let next = 0;
  const jobs = new Map<string, { status: string; result?: unknown; cost?: number }>();
  const tar = (files: [number, number][]) => {
    const src = mkdtempSync(join(dir, "tar-"));
    for (const [n, f] of files) {
      mkdirSync(join(src, String(n)), { recursive: true });
      writeFileSync(join(src, String(n), `frame_${String(f).padStart(4, "0")}.png`), "NEW");
    }
    execFileSync("tar", ["-cf", join(src, "frames.tar"), "-C", src, ...new Set(files.map(([n]) => String(n)))]);
    return readFileSync(join(src, "frames.tar")).toString("base64");
  };
  return {
    seen, sent, jobs, tar,
    client: {
      heartbeat: async () => ({}), createFile: async (bytes: number) => ({ id: `f${++next}`, bytes, parts: 1, partBytes: 1e6, urls: ["http://x.test/put"] }), jobReceived: async () => ({}), cancelJob: async (id: string) => (seen.push(["cancel", id]), {}),
      submitJob: async (_k: string, spec: unknown) => {
        const id = `job-${++next}`;
        seen.push(spec);
        jobs.set(id, { status: "done", cost: 7, result: { exitCode: 0, outputs: { "frames.tar": tar(make([])), "result.json": Buffer.from(JSON.stringify({ timeOver: true })).toString("base64") } } });
        return { id, status: "queued" };
      },
      getJob: async (id: string) => ({ id, ...jobs.get(id)! }),
    },
  };
}
const rendered = async () => {
  for (let i = 0; i < 400; i++) {
    const r = (await filmStatus(folder)).run;
    if (r && !["rendering", "assembling"].includes(r.state)) return r;
    await new Promise((x) => setTimeout(x, 25));
  }
  throw new Error("never ended");
};

describe("a render on a rented machine", () => {
  const put = globalThis.fetch;
  beforeEach(() => void (globalThis.fetch = (async () => new Response("", { headers: { etag: "x" } })) as typeof fetch));
  afterEach(() => void (globalThis.fetch = put));
  const range = (n: number, a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => [n, a + i] as [number, number]);

  it("keeps the frames made when the time is over, and the next render makes only the others", async () => {
    let turn = 0;
    const m = machine(() => (++turn === 1 ? [...range(0, 1, 24), ...range(1, 1, 10)] : range(0, 11, 24)));
    const c = ctx(m.client);
    c.config.folders = [folder];
    await renderFilm(c, folder, { placement: "rented", maxCredits: 60 });
    const first = await rendered();
    expect(first.state).toBe("failed");
    expect(first.error).toContain("far_time_over");
    expect(m.seen[0]).toMatchObject({ rented: true, trainer: true, timeoutSec: Math.round(1.6 * 3600) });
    expect(readdirSync(join(folder, "shots/s2-render/frames"))).toHaveLength(10);
    await renderFilm(c, folder, { placement: "rented", maxCredits: 60 });
    const second = await rendered();
    expect(second.state, second.error).toBe("done");
    // The first scene was complete: one scene sent, with the frames from 11 on.
    expect((m.seen[1] as { files: string[] }).files).toHaveLength(1);
    expect(readdirSync(join(folder, "shots/s2-render/frames"))).toHaveLength(24);
  });

  it("goes on after BitPull was closed, without sending it again", async () => {
    const m = machine(() => []);
    m.jobs.set("job-old", { status: "done", cost: 7, result: { exitCode: 0, outputs: { "frames.tar": m.tar([...range(0, 1, 24), ...range(1, 1, 24)]) } } });
    const ranges = [[1, 24]];
    writeFileSync(join(folder, ".bitpull-render.json"), JSON.stringify({ folder, state: "rendering", far: "job:job-old", hours: 1, pid: 999_999_9, startedAt: new Date().toISOString(), shots: [{ id: "s1", state: "rendering", frames: 24, framesDone: 0, ranges }, { id: "s2", state: "rendering", frames: 24, framesDone: 0, ranges }] }));
    await resumeFilms(ctx(m.client));
    expect(await rendered()).toMatchObject({ state: "done" });
    expect(m.seen).toEqual([]);
    expect(readFileSync(join(folder, "shots/s1-render/frames/frame_0001.png"), "utf8")).toBe("NEW");
  });

  it("puts both versions together again, and only the first while the second is not complete", async () => {
    await startRealistic(ctx(), folder, { model: "seed" }, NONE);
    await ended();
    expect((await makeVideos(folder)).realistic).toMatch(/cat-realistic\.mp4$/);
    const film = await readFilm(folder);
    delete film.shots[0]!.realistic;
    await saveFilm(folder, film);
    expect((await makeVideos(folder)).realistic).toBeNull();
  });
});

describe("where a render runs", () => {
  it("lists only what the person has, with the price or why not", async () => {
    const places = await renderPlaces(ctx({
      me: async () => ({ nodes: [{ id: "n1", online: true, inNetwork: true, capacity: { containers: true, memoryMb: 8000 } }] }),
      teams: async () => ({ teams: [{ id: "t1", name: "Studio", rules: {}, computers: [{ id: "a", mine: false, online: true }, { id: "n1", mine: true, online: true }] }, { id: "t2", name: "Alone", rules: {}, computers: [{ id: "n1", mine: true, online: true }] }] }),
      network: async () => ({ computersLending: 5 }),
    }));
    expect(places.map((p) => [p.place, p.ok, p.why ?? null])).toEqual([["mine", true, null], ["group", true, null], ["auto", true, null], ["rented", true, null]]);
    expect(places[1]).toMatchObject({ teamId: "t1", computers: 1 });
  });

  it("plans one machine for the cloud, with a limit, and a group for free", async () => {
    process.env.BITPULL_BLENDER = "none";
    const file = join(folder, "shots/s1.blend");
    const c = ctx({ teams: async () => ({ teams: [{ id: "t1", name: "Studio", computers: [{ name: "PC", mine: false, online: true }] }] }) });
    c.config.folders = [folder];
    const cloud = await planRender(c, { file, frames: "1-48", placement: "rented", maxCredits: 45 });
    // Less than its start and half an hour of work: said before anything is sent.
    await expect(planRender(c, { file, frames: "1-48", placement: "rented", maxCredits: 5 })).rejects.toThrow(/at least 27 credits/);
    expect(hoursFor(45, 30)).toBeCloseTo(1.1);
    expect(cloud).toMatchObject({ where: "rented", parts: [[1, 48]], maxCredits: 45, price: { creditsPerGpuHour: 30 } });
    const group = await planRender(c, { file, frames: "1-48", placement: "group" });
    expect(group).toMatchObject({ where: "group", teamId: "t1", maxCredits: 0, ownComputers: ["PC"] });
    expect(group.parts.length).toBeGreaterThan(1);
  });

  it("takes only frames from what comes back", async () => {
    const src = join(dir, "t");
    mkdirSync(join(src, "0"), { recursive: true });
    writeFileSync(join(src, "0", "frame_0001.png"), "x");
    execFileSync("tar", ["-cf", join(dir, "frames.tar"), "-C", src, "0/frame_0001.png"]);
    expect(await unpackFrames(join(dir, "frames.tar"), [join(dir, "out")])).toEqual([1]);
    expect(existsSync(join(dir, "out", "frame_0001.png"))).toBe(true);
    writeFileSync(join(src, "0", "evil.sh"), "x");
    execFileSync("tar", ["-cf", join(dir, "frames.tar"), "-C", src, "0/frame_0001.png", "0/evil.sh"]);
    await expect(unpackFrames(join(dir, "frames.tar"), [join(dir, "out")])).rejects.toThrow(/unexpected names/);
  });
});
