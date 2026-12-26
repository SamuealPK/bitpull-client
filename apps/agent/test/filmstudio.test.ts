import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { readFilm, setReferences, setTimeline, syncSounds } from "../src/films.js";
import { mixSounds, studioCall, studioSpends, studioTake } from "../src/filmstudio.js";
import type { ProjectOptions } from "../src/projects.js";

// All of Studio for a video of this computer, with one approval (owner, 2026-12-25).
const servers: Server[] = [];
beforeEach(() => { process.env.BITPULL_MEDIA_DIR = mkdtempSync(join(tmpdir(), "bp-fs-media-")); });
afterEach(() => { for (const s of servers.splice(0)) s.close(); delete process.env.BITPULL_MEDIA_DIR; });

function folder(more: object = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-fs-")));
  for (const [id, n] of [["s1", 24], ["s2", 48]] as const) {
    mkdirSync(join(root, "shots", `${id}-render`, "frames"), { recursive: true });
    for (let i = 1; i <= n; i++) writeFileSync(join(root, "shots", `${id}-render`, "frames", `frame_${String(i).padStart(4, "0")}.png`), "x");
  }
  writeFileSync(join(root, "film.json"), JSON.stringify({ version: 1, title: "Moto", brief: "A moto.", references: [], sounds: [], changes: [], updated: "", format: { width: 480, height: 854, fps: 24, seconds: 3 }, shots: [{ id: "s1", title: "Ride", file: "shots/s1.blend" }, { id: "s2", title: "Brake", file: "shots/s2.blend" }], ...more }));
  return root;
}
const ID = "11111111-1111-4111-8111-111111111111";
function studio() {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const put: string[] = [];
  const client = {
    studioTool: async (name: string, args: Record<string, unknown>) => (calls.push({ name, args }), { id: ID, credits: 3 }),
    studioPutFile: async (b: Buffer, type: string) => (put.push(`${type}:${b.toString()}`), `upload:${ID}/0`),
    studioJob: async () => ({ id: ID, status: "done", files: [{ kind: "audio", url: "https://files.example/brake.mp3" }], cost: 3 }),
    studioDownload: async () => Buffer.from("sound"),
    me: async () => ({ balance: "500" }),
  };
  return { calls, put, client };
}
const ctxOf = (root: string, client: object) => ({ config: { ...defaultConfig(), folders: [root] }, client, save: async () => {} }) as never;

describe("Studio's tools on a video of this computer", () => {
  it("sends files of the folder by themselves, and spends nothing without a price", async () => {
    const root = folder();
    writeFileSync(join(root, "logo.png"), "logo");
    const s = studio();
    await studioCall(ctxOf(root, s.client), root, { tool: "studio_quote", arguments: { model: "auto", image: "logo.png", references: ["https://x.example/a.png"] } });
    expect(s.put).toEqual(["image/png:logo"]);
    expect(s.calls[0]!.args).toMatchObject({ image: `upload:${ID}/0`, references: ["https://x.example/a.png"] });
    await expect(studioCall(ctxOf(root, s.client), root, { tool: "studio_generate", arguments: { max_credits: 9999 } })).rejects.toThrow("maxCredits is needed");
    await studioCall(ctxOf(root, s.client), root, { tool: "studio_generate", arguments: { max_credits: 9999 }, maxCredits: 5 });
    expect(s.calls[1]!.args.max_credits).toBe(5);
    await expect(studioCall(ctxOf(root, s.client), root, { tool: "studio_quote", arguments: { image: "/etc/secret.png" } })).rejects.toThrow("not found");
  });

  it("knows what spends", () => {
    expect(studioSpends({ tool: "studio_voices" })).toBe(false);
    expect(studioSpends({ tool: "director_dub", arguments: { quote: true } })).toBe(false);
    expect(studioSpends({ tool: "director_dub" })).toBe(true);
    expect(studioSpends({ tool: "studio_actors", arguments: { action: "use" } })).toBe(true);
  });

  it("puts a sound on its action: it follows the scene when the cut changes, and the page does not lose the mix", async () => {
    const root = folder();
    const s = studio();
    const r = await studioTake(ctxOf(root, s.client), root, { id: ID, as: "sound", name: "Brake", shot: "s2", startSec: 0.5 });
    expect(r).toMatchObject({ ready: true, index: 0, startSec: 1.5 });
    await setTimeline(root, [{ shot: "s2" }, { shot: "s1" }]);
    await syncSounds(root);
    expect((await readFilm(root)).sounds[0]!.startSec).toBe(0.5);
    await mixSounds(root, [{ index: 0, fadeOut: 0.3, volume: 0.8 }]);
    const { mediaId } = (await readFilm(root)).sounds[0]!;
    await setReferences(root, { sounds: [{ mediaId, role: "sound", startSec: 0.5, volume: 0.6 }] });
    expect((await readFilm(root)).sounds[0]).toMatchObject({ volume: 0.6, fadeOut: 0.3, at: { shot: "s2", sec: 0.5 } });
    // Moved by hand: it stays where the person put it.
    await setReferences(root, { sounds: [{ mediaId, role: "sound", startSec: 2, volume: 0.6 }] });
    expect((await readFilm(root)).sounds[0]!.at).toBeUndefined();
    await mixSounds(root, [{ index: 0, remove: true }]);
    expect((await readFilm(root)).sounds).toEqual([]);
    await expect(mixSounds(root, [{ index: 4 }])).rejects.toThrow("No sound 4");
  });
});

describe("one approval for a video", () => {
  async function agent(root: string, replies: object[], client: object) {
    const heard: string[] = [];
    const script = [...replies];
    const model: ProjectOptions["model"] = async (r) => (heard.push(r.messages.at(-1)!.content), { content: JSON.stringify(script.shift() ?? { action: "done", message: "finished" }), cost: 0.1 });
    const config = { ...defaultConfig(), folders: [root], controlToken: "t", controlPort: 0, language: "en" };
    const server = await startControlServer({ config, client, save: async () => {} } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "large", creditsPerMillion: 20 }), notify: () => {} } });
    servers.push(server);
    const api = async (path: string, body: unknown) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json() as Promise<any>;
    const { id } = await api("/api/projects/open", { folder: root, model: "m", placement: "auto", mode: "auto", paid: true, remoteConfirmed: true, background: true });
    const until = async () => { for (let i = 0; i < 400; i++) { const v = await api("/api/projects/state", { id }); if (["done", "error", "stopped", "waiting"].includes(v.status)) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error("too long"); };
    const say = async (text: string) => { await api("/api/projects/send", { id, text }); return until(); };
    const answer = async (v: any, approved: boolean) => { await api("/api/projects/approve", { id, action: v.pending.id, approved }); return until(); };
    return { heard, say, answer };
  }
  const make = (maxCredits: number, more: object = {}) => ({ action: "app", name: "video_studio_tool", arguments: { tool: "studio_generate", arguments: { task: "sound", prompt: "tyres screech" }, maxCredits, ...more } });

  it("the yes to a plan with its price is the only question; over the price it asks again", async () => {
    const s = studio();
    const a = await agent(folder(), [{ action: "done", message: "Plan: 2 scenes, sounds. At most 20 credits. Go?" }, { action: "video_budget", credits: 20, what: "sounds", asked: "yes, go" }, make(12), make(7), make(5)], s.client);
    await a.say("make my video");
    const v = await a.say("yes, go");
    // 12 and 7 fit in 20; 5 more do not.
    expect(v.status).toBe("waiting");
    expect(v.pending.args).toContain("✦ 5");
    expect(s.calls.map((c) => c.args.max_credits)).toEqual([12, 7]);
    await a.answer(v, false);
    expect(s.calls).toHaveLength(2);
  });

  it("a price the person never read is asked, once", async () => {
    const s = studio();
    const a = await agent(folder(), [{ action: "done", message: "Plan: 2 scenes. Go?" }, { action: "video_budget", credits: 20, what: "sounds", asked: "yes, go" }, make(12)], s.client);
    await a.say("make my video");
    const v = await a.say("yes, go");
    expect(v.pending).toMatchObject({ tool: "video_budget" });
    expect(s.calls).toEqual([]);
    expect((await a.answer(v, true)).pending).toBeNull();
    expect(s.calls).toHaveLength(1);
  });

  it("people and faces are always the person's own yes", async () => {
    const s = studio();
    const a = await agent(folder(), [{ action: "done", message: "At most 50 credits. Go?" }, { action: "video_budget", credits: 50, what: "all", asked: "yes, go" }, make(5, { tool: "studio_actors", arguments: { action: "use", id: "x" } })], s.client);
    await a.say("make my video");
    expect((await a.say("yes, go")).status).toBe("waiting");
    expect(s.calls).toEqual([]);
  });

  it("never more than the person has", async () => {
    const s = studio();
    const a = await agent(folder(), [{ action: "done", message: "At most 900 credits. Go?" }, { action: "video_budget", credits: 900, what: "all", asked: "yes, go" }], s.client);
    await a.say("make my video");
    await a.say("yes, go");
    expect(a.heard.join("\n")).toContain("has only 500 credits");
  });

  it("the method tells the agent about every tool it has", () => {
    const skill = readFileSync(new URL("../ui/bundled-skills/make-film/SKILL.md", import.meta.url), "utf8");
    for (const t of ["video_budget", "video_audio", "video_realistic", "video_studio_tool", "video_studio_take", "video_mix", "studio_edit", "studio_voices"]) expect(skill, t).toContain(t);
  });
});
