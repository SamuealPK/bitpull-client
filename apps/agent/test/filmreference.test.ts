import { mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { checkVideo, filmStatusText, referencePictures, sceneOfPicture } from "../src/films.js";
import type { ProjectOptions } from "../src/projects.js";
import { whatFor } from "../src/realistic.js";
import { withThisComputer } from "../src/render.js";
import { computersText } from "../src/tools.js";

// The video "Motociclista" (2026-12-25): it was finished, but grey, unlike its reference, silent, and called free.
const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });
const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

function folder(more: object = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-ref-")));
  for (const d of ["previews", "shots", "output"]) mkdirSync(join(root, d));
  writeFileSync(join(root, "ref.png"), "reference");
  writeFileSync(join(root, "previews", "s1.png"), "preview");
  writeFileSync(join(root, "film.json"), JSON.stringify({ version: 1, title: "Moto", brief: "A moto.", references: [{ path: join(root, "ref.png"), role: "character" }], sounds: [], changes: [], updated: "", format: { width: 480, height: 854, fps: 24, seconds: 1 }, shots: [{ id: "s1", title: "Ride", seconds: 1, status: "planned" }], ...more }));
  return root;
}

async function agent(root: string, replies: string[], see: () => string, client: object = {}) {
  const heard: string[] = [];
  const looks: { content: string; images: string[] }[] = [];
  const model: ProjectOptions["model"] = async (r) => {
    heard.push(r.messages.at(-1)!.content);
    return { content: replies.shift() ?? '{"action":"done","message":"finished"}', cost: 1.5 };
  };
  const aiChat = async (r: any) => { looks.push(r.messages[0]); return { content: see(), cost: 0.5 }; };
  const config = { ...defaultConfig(), folders: [root], controlToken: "t", controlPort: 0, language: "en" };
  const server = await startControlServer({ config, client: { aiChat, ...client }, save: async () => {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "large", creditsPerMillion: 20 }), notify: () => {} } });
  servers.push(server);
  const api = async (path: string, body: unknown) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json() as Promise<any>;
  const { id } = await api("/api/projects/open", { folder: root, model: "m", placement: "auto", mode: "auto", paid: true, remoteConfirmed: true, background: true });
  const run = async (text: string) => {
    await api("/api/projects/send", { id, text });
    for (let i = 0; i < 400; i++) { const v = await api("/api/projects/state", { id }); if (["done", "error", "stopped"].includes(v.status)) return v; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error("too long");
  };
  return { api, id, run, heard, looks };
}
const act = (o: object) => JSON.stringify(o);

describe("a video follows its reference", () => {
  it("compares a preview with the reference, side by side", async () => {
    const root = folder();
    const a = await agent(root, [act({ action: "view_image", path: "previews/s1.png" }), act({ action: "view_image", path: "ref.png" })], () => "DIFFERENCES: a mannequin");
    await a.run("go");
    expect(a.looks[0]!.images).toEqual(["preview", "reference"].map((x) => Buffer.from(x).toString("base64")));
    expect(a.looks[0]!.content).toContain("DIFFERENCES");
    // The reference itself is described alone.
    expect(a.looks[1]!.images).toHaveLength(1);
  });

  it("holds back, once, a render when no reference was seen, and says to tell the person", async () => {
    const root = folder();
    const a = await agent(root, [act({ action: "view_image", path: "ref.png" }), act({ action: "video_render" }), act({ action: "video_render" })], () => "");
    await a.run("go");
    expect(a.heard[1]).toContain("tell them now");
    expect(a.heard[2]).toContain("were not seen yet");
    expect(a.heard[3]).not.toContain("were not seen yet");
  });

  it("does not hold back a render when the reference was seen", async () => {
    const a = await agent(folder(), [act({ action: "view_image", path: "ref.png" }), act({ action: "video_render" })], () => "a black motorcycle");
    await a.run("go");
    expect(a.heard[2]).not.toContain("were not seen yet");
  });

  it("leaves out references of motion and files that are gone", async () => {
    const root = folder({ references: [{ path: "ref.png", role: "style" }, { path: "gone.png", role: "style" }, { path: "ref.png", role: "motion" }] });
    expect((await referencePictures(root)).map((r) => r.path)).toEqual([join(root, "ref.png")]);
  });

  it("with many references compares three at a time, the subject always, none left out, each with its role and note", async () => {
    const names = ["moto", "street", "light", "taxi", "only2"];
    const root = folder({
      references: [{ path: "street.png", role: "setting" }, { path: "moto.png", role: "character", note: "only the jacket" }, { path: "light.png", role: "style" }, { path: "taxi.png", role: "object" }, { path: "only2.png", role: "style", shot: "s2" }],
      shots: [{ id: "s1", title: "Ride", seconds: 1 }, { id: "s2", title: "Stop", seconds: 1 }],
    });
    for (const n of names) writeFileSync(join(root, `${n}.png`), n);
    writeFileSync(join(root, "previews", "s2_30.png"), "preview2");
    const look = act({ action: "view_image", path: "previews/s1.png" });
    const a = await agent(root, [look, act({ action: "video_render" }), look, act({ action: "view_image", path: "previews/s2_30.png" })], () => "DIFFERENCES: none");
    await a.run("go");
    const shown = a.looks.map((l) => l.images.slice(1).map((x) => Buffer.from(x, "base64").toString()));
    expect(shown[0]).toHaveLength(3);
    expect(shown.every((l) => l[0] === "moto" || l.includes("moto"))).toBe(true);
    expect(new Set([...shown[0]!, ...shown[1]!])).toEqual(new Set(["moto", "street", "light", "taxi"]));
    expect(shown[2]).toContain("only2");
    expect(a.looks[0]!.content).toContain("Picture 2: reference for the character; the person wrote: only the jacket.");
    // One was still unseen: the render waits, and names it.
    expect(a.heard[2]).toContain("were not seen yet");
  });

  it("tells the realistic version what each picture is for", () => {
    expect(whatFor([{ role: "character", note: "the jacket" }, { role: "setting" }])).toBe("Reference pictures, in order: 1, the main subject and its clothes (the jacket); 2, the place.");
    expect(whatFor([])).toBe("");
  });

  it("knows which scene a picture shows", () => {
    const shots = [{ id: "s1" }, { id: "s10" }];
    expect(sceneOfPicture("/v/previews/s1.png", shots)).toBe("s1");
    expect(sceneOfPicture("/v/previews/s10_120.png", shots)).toBe("s10");
    expect(sceneOfPicture("/v/shots/s1-render/frames/frame_0001.png", shots)).toBe("s1");
    expect(sceneOfPicture("/v/previews/all.png", shots)).toBeNull();
  });
});

describe("what a video cost and lacks is said", () => {
  it("counts the agent's credits over the whole conversation", async () => {
    const a = await agent(folder(), ['{"action":"done","message":"plan"}', act({ action: "video_check" })], () => "x");
    await a.run("plan it");
    await a.run("ok");
    expect(a.heard.join("\n")).toMatch(/cost the person [3-9][\d.]* credits so far/);
  });

  it("never sets a limit above the person's credits", async () => {
    const a = await agent(folder(), [], () => "x", { me: async () => ({ balance: "7.9" }) });
    expect((await a.api("/api/projects/state", { id: a.id })).limits.credits).toBe(7);
  });

  it("says that a video is silent, or older than its scenes, and what is built before the first render", async () => {
    const root = folder({ video: "output/moto.mp4" });
    writeFileSync(join(root, "output", "moto.mp4"), "x");
    writeFileSync(join(root, "shots", "s1.blend"), "x");
    utimesSync(join(root, "output", "moto.mp4"), 1000, 1000);
    const said = await checkVideo(root);
    expect(said).toContain("This video is silent");
    expect(said).toContain("This is the video of before: s1");
    expect(await filmStatusText(folder())).toContain("1 scenes planned, 0 of them built");
  });
});

describe("the picture the person sees is the one that was made", () => {
  it("puts AgX on the frames only once", () => {
    for (const [f, name] of [["src/films.ts", "ASSEMBLE"], ["src/aimark.ts", "WATERMARK_VIDEO"], ["src/aimark.ts", "FRAMES"], ["src/render.ts", "VIDEO"]] as const) {
      const script = new RegExp(`const ${name} = \`([\\s\\S]*?)\`;`).exec(src(f))![1]!;
      expect(script, name).toContain('view_transform = "Standard"');
      expect(script, name).toMatch(/strips|contact/);
    }
  });

  it("makes previews with the same Eevee settings as the render", () => {
    const engine = /export const SET_ENGINE = `\n([\s\S]*?)`;/.exec(src("src/blenderlocal.ts"))![1]!.trim();
    expect(src("ui/film-lib/bitpull_film/render.py")).toContain(engine);
  });

  it("lists every function of the library in its README, so that the code is not read for them", () => {
    const readme = src("ui/film-lib/bitpull_film/README.md");
    for (const m of ["geo", "anim", "render", "compat", "assets", "audit"]) {
      for (const d of src(`ui/film-lib/bitpull_film/${m}.py`).matchAll(/^def ([a-z]\w*)\(/gm)) {
        if (["main", "bitpull_engine", "bitpull_free_lights"].includes(d[1]!)) continue;
        expect(readme, `${m}.${d[1]}`).toContain(`${m}.${d[1]}(`);
      }
    }
  });
});

describe("a computer that is busy is not one that cannot", () => {
  const node = { id: "me", name: "Mac", online: true, inNetwork: true, capacity: null };
  const lending = { ...defaultConfig().lending, containers: false, serveModels: false };
  it("reads this computer as it is now, not as the network last saw it", async () => {
    const [n] = await withThisComputer({ config: { ...defaultConfig(), nodeId: "me", lending: { ...lending, enabled: true } } } as never, [node]);
    expect(n!.capacity).toBeTruthy();
  });
  it("leaves out a computer whose person turned it off", async () => {
    const [n] = await withThisComputer({ config: { ...defaultConfig(), nodeId: "me", lending: { ...lending, enabled: false } } } as never, [node]);
    expect(n!.capacity).toBeNull();
  });
  it("says which computers make the quick version", () => {
    const c = { cpus: 4, memoryMb: 4096, nativeBlender: "5.3.1" };
    expect(computersText([{ ...node, capacity: { ...c, eevee: true } }] as never)[0]).toContain("Eevee: yes");
    expect(computersText([{ ...node, capacity: c }] as never)[0]).toContain("Eevee: not tried yet");
  });
});
