import { mkdtempSync, realpathSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AsAsked, personAsked } from "../src/consent.js";
import { findActions, runAppAction } from "../src/appactions.js";
import { startControlServer } from "../src/control.js";
import { videoTool } from "../src/projects.js";
import { isFar, kagglePurpose, KAGGLE_RENDER, RENDER_PLACES, usesBlender } from "../src/farrender.js";

// The app's functions from any point: Projects, the Video page, Volo (2026-12-23).
const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function start(replies: string[], client: object = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-app-")));
  const asked: { messages: { content: string }[] }[] = [];
  const model = async (r: any) => (asked.push(JSON.parse(JSON.stringify({ messages: r.messages }))), { content: replies.shift() ?? '{"action":"done","message":"ok"}' });
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, language: "en", computerUse: { enabled: true } };
  const server = await startControlServer({ config, client } as never, {} as never, 0, { projects: { model, modelInfo: async () => ({ size: "medium", creditsPerMillion: 4 }) } } as never);
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body?: unknown, key = "t") => (await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": "t", authorization: `Bearer ${key}` }, ...(body ? { body: JSON.stringify(body) } : {}) })).json() as Promise<any>;
  const until = async <T>(get: () => Promise<T>, ok: (v: T) => boolean) => {
    for (let i = 0; i < 200; i++) { const v = await get(); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error("too long");
  };
  return { root, asked, api, until };
}
const studio = () => {
  const made: unknown[] = [];
  return { made, client: { studioQuote: async () => ({ credits: 12, usable: 100 }), studioGenerate: async (b: unknown) => (made.push(b), { id: "g1", status: "running", estimate: 12 }) } };
};

describe("the app's functions", () => {
  it("are found by words, with their arguments; the chat's own page and the rule itself are not there", () => {
    expect(findActions("studio video")).toMatch(/video_studio: [\s\S]*arguments: \{/);
    expect(findActions("bitpull_video_director")).toMatch(/^What costs[^\n]*\n\nvideo_director: /);
    expect(findActions("")).not.toMatch(/chat_page_|grant_task_permission/);
  });

  it("run by the chat's rule: reading at once, credits only with a yes, nothing read by a stranger's model", async () => {
    const calls: string[] = [];
    const call = async (r: string) => (calls.push(r), { ok: true, token: "secret", credits: 5 });
    const no = async () => { throw new Error("asked"); };
    expect(await runAppAction({ name: "lab_models" }, call, { source: "own", auto: false, ask: no })).toBe('{"ok":true,"credits":5}');
    expect(await runAppAction({ name: "lab_models" }, call, { source: "community", auto: true, ask: no })).toMatch(/^error/);
    const what: unknown[] = [];
    expect(await runAppAction({ name: "video_studio", arguments: { prompt: "fox" } }, call, { source: "own", auto: true, ask: async (s) => (what.push(s.what), false) })).toMatch(/refused/);
    expect(what).toEqual(["✦ 5"]);
    expect(calls).not.toContain("POST /api/studio/generate");
    expect(await runAppAction({ name: "nothing_here" }, call, { source: "own", auto: true, ask: no })).toMatch(/no action/);
    expect(await runAppAction({ name: "video_new" }, call, { source: "own", auto: true, ask: no, readOnly: true })).toMatch(/error|plan mode/);
  });

  it("are understood however the model calls them", () => {
    expect(videoTool({ action: "video_studio", quote: true })).toEqual({ action: "app", name: "video_studio", arguments: { quote: true } });
    expect(videoTool({ action: "tool", server: "bitpull", tool: "bitpull_video_director", arguments: { request: "x" } })).toEqual({ action: "app", name: "video_director", arguments: { request: "x" } });
    expect(videoTool({ action: "tool", server: "github", tool: "read_file", arguments: {} })).toMatchObject({ action: "tool" });
    expect(videoTool({ action: "read_file", path: "a" })).toEqual({ action: "read_file", path: "a" });
  });

  it("work from an agent of Projects, also in Auto: the price is shown, then it goes on", async () => {
    const s = studio();
    const p = await start(['{"action":"app","name":"video_studio","arguments":{"prompt":"fox"}}'], s.client);
    const o = await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "auto", mode: "auto", paid: true, remoteConfirmed: true });
    await p.api("/api/projects/send", { id: o.id, text: "a fox" });
    const v = await p.until(() => p.api("/api/projects/state", { id: o.id }), (x) => !!x.pending);
    expect(v.pending).toMatchObject({ type: "tool", app: "video_studio" });
    expect(v.pending.args).toMatch(/✦ 12/);
    expect(s.made).toHaveLength(0);
    await p.api("/api/projects/approve", { id: o.id, action: v.pending.id, approved: true });
    await p.until(() => p.api("/api/projects/state", { id: o.id }), (x) => x.status === "done");
    expect(s.made).toHaveLength(1);
  });

  it("work from Volo: its local key, the yes in the app, and a no", async () => {
    const s = studio();
    const p = await start([], s.client);
    expect(await p.api("/v1/computer/app", { find: "studio" }, "wrong")).toMatchObject({ error: {} });
    expect((await p.api("/v1/computer/app", { find: "studio video" })).result).toMatch(/video_studio/);
    for (const answer of ["deny", "approve"]) {
      const asked = p.api("/v1/computer/app", { name: "video_studio", arguments: { prompt: "fox" } });
      const a = await p.until(() => p.api("/api/approvals"), (x) => x.approvals.length > 0);
      expect(a.approvals[0]).toMatchObject({ action: "video_studio", client: "BitPull Volo" });
      await p.api("/api/approvals/answer", { id: a.approvals[0].id, answer });
      expect((await asked).result).toMatch(answer === "deny" ? /refused/ : /g1/);
    }
    expect(s.made).toHaveLength(1);
  });

  it("the person's own words are the yes: only theirs, only for that, once", async () => {
    const said = ["Fai un video di una volpe con Studio e poi pubblicalo", "sì"];
    expect(personAsked("fai un video di una volpe", said)).toBe(true);
    expect(personAsked("Sì!", said)).toBe(true);
    expect(personAsked("video", said)).toBe(false);
    expect(personAsked("compra tutto adesso", said)).toBe(false);
    expect(personAsked("", said)).toBe(false);
    expect(personAsked("制作一个狐狸视频", ["请制作一个狐狸视频吧"])).toBe(true);
    expect(personAsked("make a video of the fox", ["ok make the video of a fox now"])).toBe(false);
    expect(personAsked("make a video of the fox", ["ok make the video of a fox now"], true)).toBe(true);
    const a = new AsAsked();
    expect(a.allows("video_studio", { p: 1 }, "sì", said)).toBe(true);
    expect(a.allows("video_studio", { p: 1 }, "sì", said)).toBe(false);
    for (const n of ["delete_file", "run_command", "open_payment_page", "lend_for_a_while", "authorize_folder"]) expect(a.allows(n, {}, "sì", said)).toBe(false);
  });

  it("an agent goes on without a question when the person wrote it, and asks when only an AI did", async () => {
    const step = '{"action":"app","name":"video_studio","arguments":{"prompt":"fox"},"asked":"make a fox video"}';
    const s = studio();
    const p = await start([step], s.client);
    const o = await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "auto", mode: "auto", paid: true, remoteConfirmed: true });
    await p.api("/api/projects/send", { id: o.id, text: "Please make a fox video now" });
    const v = await p.until(() => p.api("/api/projects/state", { id: o.id }), (x) => x.status === "done" || !!x.pending);
    expect(v.pending).toBeNull();
    expect(s.made).toHaveLength(1);
    expect(v.events.find((e: any) => e.code === "as_asked").text).toBe("✦ 12");
    const q = await start([step], s.client);
    const w = await q.api("/api/projects/open", { folder: q.root, model: "m", placement: "auto", mode: "auto", paid: true, remoteConfirmed: true });
    await q.api("/api/projects/send", { id: w.id, text: "Please make a fox video now", byAi: true });
    await q.until(() => q.api("/api/projects/state", { id: w.id }), (x) => !!x.pending);
    expect(s.made).toHaveLength(1);
  });

  it("Volo too, by what it heard", async () => {
    const s = studio();
    const p = await start([], s.client);
    const r = await p.api("/v1/computer/app", { name: "video_studio", arguments: { prompt: "fox" }, asked: "make a fox video", said: ["ok, make a fox video"] });
    expect(r.result).toMatch(/g1/);
  });

  it("start an agent of Projects from outside, and follow it", async () => {
    const p = await start([]);
    const call = async (r: string, b?: unknown) => p.api(r.split(" ")[1]!, r.startsWith("GET") ? undefined : b);
    const o = { source: "own" as const, auto: true, ask: async () => true };
    const made = JSON.parse(await runAppAction({ name: "project_agent_start", arguments: { folder: p.root, request: "hello", model: "m", paid: true } }, call, o));
    expect(made.status).toBe("running");
    const end = await p.until(async () => JSON.parse(await runAppAction({ name: "project_agent_status", arguments: { id: made.id } }, call, o)), (x) => x.status === "done");
    expect(end.last.length).toBeGreaterThan(0);
  });
});

describe("Kaggle with Blender", () => {
  it("only with the person's word; an AI's list of places does not have it; the work says what it is", () => {
    expect(RENDER_PLACES).not.toContain("kaggle");
    expect(isFar("kaggle")).toBe(true);
    expect(() => kagglePurpose("kaggle", undefined)).toThrow("kaggle_render_purpose");
    expect(() => kagglePurpose("kaggle", true)).not.toThrow();
    expect(() => kagglePurpose("mine", undefined)).not.toThrow();
    expect(usesBlender("import bpy\n")).toBe(true);
    expect(usesBlender("import torch", ["bpy==5.0"])).toBe(true);
    expect(usesBlender("import torch")).toBe(false);
    expect(KAGGLE_RENDER).toContain("download.blender.org");
  });
});
