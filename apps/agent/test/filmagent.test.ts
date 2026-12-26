import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/client.js";
import { startControlServer } from "../src/control.js";
import { filmLive, roomFor } from "../src/films.js";
import { commandRisk, passingProblem, videoTool, workNotes, type ProjectOptions } from "../src/projects.js";

// What stopped a 5-second film on 2026-12-23: a short memory, tools that did not exist, one busy answer, a question for
// every command, an invisible limit. And its live preview.
const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); delete process.env.BITPULL_TEST_FREE_DISK; });

const film = (shots: object[], more: object = {}) => ({ version: 1, title: "Fox", brief: "A fox.", references: [], sounds: [], changes: [], updated: "", format: { width: 640, height: 360, fps: 4, seconds: 2 }, shots, ...more });

async function start(replies: (string | Error | { content: string; toolCalls?: any[]; cutOff?: boolean })[], o: { shots?: object[]; waits?: number[] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-film-")));
  if (o.shots) writeFileSync(join(root, "film.json"), JSON.stringify(film(o.shots)));
  const asked: { messages: { role: string; content: string }[] }[] = [];
  const model: ProjectOptions["model"] = async (r) => {
    asked.push(JSON.parse(JSON.stringify({ messages: r.messages })));
    const next = replies.shift() ?? '{"action":"done","message":"finished"}';
    if (next instanceof Error) throw next;
    return typeof next === "string" ? { content: next } : next;
  };
  const config = { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" }, language: "en" };
  const server = await startControlServer({ config, client: {} } as never, {} as never, 0, { projects: { model, modelWaits: o.waits ?? [0.01, 0.01, 0.01, 0.01, 0.01], pageTimeoutMs: 60_000, modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }), notify: () => {}, keepAwake: () => () => {} } });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body: unknown) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: JSON.stringify(body) })).json() as Promise<any>;
  const open = (more: object = {}) => api("/api/projects/open", { folder: root, model: "m", placement: "auto", mode: "auto", paid: true, remoteConfirmed: true, background: true, ...more });
  const until = async (id: string, ok: (v: any) => boolean) => {
    for (let i = 0; i < 200; i++) { const v = await api("/api/projects/state", { id }); if (ok(v)) return v; await new Promise((r) => setTimeout(r, 25)); }
    throw new Error("too long");
  };
  return { root, api, asked, open, until };
}
const ended = (v: any) => !["running", "waiting"].includes(v.status) && v.total > 1;

describe("an agent that makes a film", () => {
  it("asks a busy model again by itself, and says so", async () => {
    const p = await start([new ApiError(503, "provider_busy"), new ApiError(429, "provider_busy")]);
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "go" });
    const v = await p.until(s.id, ended);
    expect(v.status).toBe("done");
    expect(v.events.filter((e: any) => e.code === "model_wait")).toHaveLength(2);
  });

  it("goes on after a long pause of the model and one drop of the network (2026-12-26)", async () => {
    const paused = () => new ApiError(503, "provider_paused");
    const p = await start([paused(), paused(), paused(), paused(), new TypeError("fetch failed")], { waits: [0.01, 0.01, 0.01, 0.01] });
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "go" });
    expect((await p.until(s.id, ended)).status).toBe("done");
  });
  it("still ends when the network never comes back", async () => {
    const p = await start(Array.from({ length: 6 }, () => new TypeError("fetch failed")), { waits: [0.01, 0.01, 0.01] });
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "go" });
    expect((await p.until(s.id, ended)).status).toBe("error");
  });

  it("asks for smaller parts when an action was cut, instead of the same long file again", async () => {
    const p = await start([
      { content: "", cutOff: true },
      { content: "", toolCalls: [{ name: "write_file", arguments: { path: "a.py", content: "one" } }], cutOff: true },
    ]);
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "go" });
    const v = await p.until(s.id, ended);
    expect(v.status).toBe("done");
    expect(readFileSync(join(p.root, "a.py"), "utf8")).toBe("one");
    expect(p.asked[1]!.messages.at(-1)!.content).toMatch(/cut off.*append_file/s);
    expect(p.asked[2]!.messages.at(-1)!.content).toMatch(/another action was cut off/);
    expect(p.asked.flatMap((a) => a.messages).every((m) => m.content)).toBe(true);
    // Cut every time: it ends, it does not go on paying.
    const q = await start(Array.from({ length: 9 }, () => ({ content: "", cutOff: true })));
    const t = await q.open();
    await q.api("/api/projects/send", { id: t.id, text: "go" });
    expect((await q.until(t.id, ended)).status).toBe("error");
    expect(q.asked).toHaveLength(4);
  });

  it("stops with the reason when the person must act, or when the model never answers", async () => {
    const p = await start([new ApiError(402, "insufficient_credits")]);
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "go" });
    expect((await p.until(s.id, ended)).events.filter((e: any) => e.code === "model_wait")).toHaveLength(0);
    const q = await start(Array.from({ length: 9 }, () => new ApiError(503, "provider_unavailable")));
    const t = await q.open();
    await q.api("/api/projects/send", { id: t.id, text: "go" });
    const v = await q.until(t.id, ended);
    expect(v.status).toBe("error");
    expect(q.asked).toHaveLength(4);
    expect(v.events.at(-1)).toMatchObject({ kind: "error", code: "provider_unavailable" });
  });

  it("waits for a model paused on BitPull's side, says it once, and goes on by itself or with another model", async () => {
    const p = await start(Array.from({ length: 8 }, () => new ApiError(503, "provider_paused")), { waits: Array(12).fill(0.01) });
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "go" });
    const v = await p.until(s.id, ended);
    expect(v.status).toBe("done");
    expect(p.asked).toHaveLength(9);
    expect(v.events.filter((e: any) => e.code === "model_paused")).toHaveLength(1);
    // Waiting for a long time: another model is asked at once.
    const q = await start([new ApiError(503, "provider_paused")], { waits: [600] });
    const t = await q.open();
    await q.api("/api/projects/send", { id: t.id, text: "go" });
    await q.until(t.id, (x) => x.events.some((e: any) => e.code === "model_paused"));
    await q.api("/api/projects/model", { id: t.id, model: "other", paid: true, remoteConfirmed: true });
    expect((await q.until(t.id, ended)).status).toBe("done");
  });

  it("tells a passing problem from one that is not", () => {
    expect([new ApiError(503, "x"), new ApiError(429, "x"), new TypeError("fetch failed")].map(passingProblem)).toEqual([true, true, true]);
    expect([new ApiError(402, "x"), new ApiError(400, "x"), new TypeError("x is not a function")].map(passingProblem)).toEqual([false, false, false]);
  });

  it("remembers a long file with a paid model, says where it was cut, and does not send it twice", async () => {
    const read = '{"action":"read_file","path":"big.txt"}';
    const p = await start([read, read]);
    writeFileSync(join(p.root, "big.txt"), Array.from({ length: 40_000 }, (_, i) => `line ${i + 1} ${"x".repeat(20)}`).join("\n"));
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "read" });
    await p.until(s.id, ended);
    const first = p.asked[1]!.messages.at(-1)!.content;
    expect(first.length).toBeGreaterThan(900_000);
    expect(first).toMatch(/the file goes on\. Read the rest with start_line \d+/);
    expect(p.asked[2]!.messages.at(-1)!.content).toContain("has not changed since you read it");
  });

  it("shortens the conversation by itself when the model or the credits cannot take so much text", async () => {
    const read = '{"action":"read_file","path":"big.txt"}';
    const p = await start([read, new ApiError(400, "context_too_long"), new ApiError(402, "needs_paid_credits")]);
    writeFileSync(join(p.root, "big.txt"), Array.from({ length: 30_000 }, (_, i) => `line ${i + 1} ${"x".repeat(20)}`).join("\n"));
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "read" });
    const v = await p.until(s.id, ended);
    // All of it was read (over 800,000 characters), and the work ended well.
    expect(p.asked[1]!.messages.at(-1)!.content.length).toBeGreaterThan(800_000);
    expect(v.status).toBe("done");
    expect(v.events.filter((e: any) => e.kind === "error")).toEqual([]);
    const sent = (i: number) => p.asked[i]!.messages.reduce((n, m) => n + m.content.length, 0);
    expect(sent(p.asked.length - 1)).toBeLessThan(sent(1) / 3);
  });

  it("puts several long results in one message the server accepts", async () => {
    const p = await start([{ content: "", toolCalls: [{ name: "read_file", arguments: { path: "a.txt" } }, { name: "read_file", arguments: { path: "b.txt" } }] }]);
    for (const f of ["a", "b"]) writeFileSync(join(p.root, `${f}.txt`), Array.from({ length: 28_000 }, (_, i) => `${f} ${i + 1} ${"x".repeat(20)}`).join("\n"));
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "read" });
    await p.until(s.id, ended);
    const got = p.asked[1]!.messages.at(-1)!.content;
    expect(got.length).toBeGreaterThan(900_000);
    expect(got.length).toBeLessThanOrEqual(1_000_000);
    expect(got).toContain("too many results in one step");
  });

  it("goes on by itself after the plan was approved, and never before", async () => {
    const say = (m: string) => JSON.stringify({ action: "done", message: m });
    const p = await start([say("Here is the plan. Shall I?"), say("I will continue later."), say("Stopped again.")], { shots: [{ id: "s1", title: "One", file: "shots/s1.blend", seconds: 1 }] });
    const s = await p.open();
    await p.api("/api/projects/send", { id: s.id, text: "make it" });
    await p.until(s.id, ended);
    expect(p.asked).toHaveLength(1);
    await p.api("/api/projects/send", { id: s.id, text: "yes, to the end" });
    await p.until(s.id, (v) => ended(v) && p.asked.length > 1);
    expect(p.asked.length).toBe(3);
    expect(p.asked[2]!.messages.at(-1)!.content).toContain("not the person");
  });

  it("accepts the video tools whatever way they are called, and does not ask for one that is not there", async () => {
    expect(videoTool({ action: "video_assets_search", q: "fox" })).toEqual({ action: "video_tool", name: "video_assets_search", arguments: { q: "fox" } });
    expect(videoTool({ action: "tool", server: "bitpull", tool: "bitpull_video", arguments: { action: "video_sounds_search", folder: "/x", q: "wind" } })).toEqual({ action: "video_tool", name: "video_sounds_search", arguments: { q: "wind" } });
    expect(videoTool({ action: "tool", server: "bitpull", tool: "bitpull_video", arguments: { action: "video_status" } })).toEqual({ action: "video_status" });
    expect(videoTool({ action: "tool", server: "github", tool: "list" })).toEqual({ action: "tool", server: "github", tool: "list" });
    const p = await start(['{"action":"tool","server":"nowhere","tool":"x","arguments":{}}']);
    const s = await p.open({ mode: "ask" });
    await p.api("/api/projects/send", { id: s.id, text: "go" });
    const v = await p.until(s.id, (x) => x.status !== "running" && x.total > 1);
    expect(v.status).toBe("done");
    expect(p.asked[1]!.messages.at(-1)!.content).toContain('no integration called "nowhere"');
  });

  it("does not ask for a command because of the folder's name", () => {
    const same = (a: string, b: string) => expect(commandRisk(a), a).toEqual(commandRisk(b));
    same('cd "/Users/x/BitPull Videos/fox" && blender -b --factory-startup -P src/build.py -- s1', 'cd "/Users/x/my Videos/fox" && blender -b --factory-startup -P src/build.py -- s1');
    same("ls /Users/x/BitPull\\ Videos/fox", "ls /Users/x/my\\ Videos/fox");
    // BitPull's own commands and settings still do.
    expect(commandRisk("bitpull logout").reason).toBe("system");
    expect(commandRisk("cat ~/.bitpull/agent.json").reason).toBe("system");
    expect(commandRisk("bitpull video render && bitpull logout").reason).toBe("system");
  });

  it("keeps its notes and the scenes through a shortened conversation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bp-notes-"));
    expect(await workNotes(dir)).toBe("");
    writeFileSync(join(dir, "NOTES.md"), "The fox is orange.");
    writeFileSync(join(dir, "film.json"), JSON.stringify(film([{ id: "s1", title: "One", file: "shots/s1.blend", seconds: 1, status: "rendered" }])));
    expect(await workNotes(dir)).toMatch(/The fox is orange\.[\s\S]*s1 rendered 1s One/);
  });
});

describe("the live preview", () => {
  it("shows each scene as it takes shape, in the order of the frames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bp-live-"));
    mkdirSync(join(dir, "shots", "s1-render", "frames"), { recursive: true });
    mkdirSync(join(dir, "previews"));
    writeFileSync(join(dir, "shots", "s1.blend"), "b");
    for (const n of ["0001", "9999", "10000"]) writeFileSync(join(dir, "shots", "s1-render", "frames", `frame_${n}.png`), "p");
    writeFileSync(join(dir, "previews", "s2.png"), "p");
    writeFileSync(join(dir, "film.json"), JSON.stringify(film([{ id: "s1", title: "One", file: "shots/s1.blend", seconds: 1 }, { id: "s2", title: "Two", file: "shots/s2.blend", seconds: 1 }])));
    const v = await filmLive(dir);
    expect(v.scenes.map((s) => [s.id, s.state, s.done, s.total])).toEqual([["s1", "built", 3, 4], ["s2", "planned", 0, 4]]);
    expect(v.scenes[0]!.frames.map((f) => f.split("_").at(-1))).toEqual(["0001.png", "9999.png", "10000.png"]);
    expect(v.scenes[1]!.still).toContain("s2.png");
    expect(v.frames).toEqual({ done: 3, total: 8 });
  });

  it("a scene written without its file does not break the live view, and the chat knows it is a video", async () => {
    const p = await start([], { shots: [{ id: "s1", title: "One", seconds: 1, status: "planned" }, { title: "Two", seconds: 1 }] });
    const v = await filmLive(p.root);
    expect(v.scenes.map((s) => [s.id, s.state])).toEqual([["s1", "planned"], ["s2", "planned"]]);
    const s = await p.open();
    expect((await p.api("/api/projects/state", { id: s.id })).film).toBe(true);
    const q = await start([]);
    expect((await q.api("/api/projects/state", { id: (await q.open()).id })).film).toBe(false);
  });

  it("refuses before hours of work when the disk cannot hold the pictures", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bp-disk-"));
    const f = film([{ id: "s1", title: "One", file: "shots/s1.blend", seconds: 3600 }]) as never as Parameters<typeof roomFor>[1];
    process.env.BITPULL_TEST_FREE_DISK = String(6 * 1024 ** 3);
    await expect(roomFor(dir, f, f.shots)).rejects.toThrow("video_disk_full");
    process.env.BITPULL_TEST_FREE_DISK = String(500 * 1024 ** 3);
    await expect(roomFor(dir, f, f.shots)).resolves.toBeUndefined();
  });

  it("the instructions tell of one approval and of long films, and of Kaggle only by the person's choice", () => {
    const skill = readFileSync(new URL("../ui/bundled-skills/make-film/SKILL.md", import.meta.url), "utf8");
    expect(skill).toContain("## Long films");
    expect(skill).toContain("Kaggle is not for ordinary videos");
    expect(skill).toContain("never send it there again on your own");
  });
});
