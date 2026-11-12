import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deleteChat, deleteGroup, getChat, listChats, listGroups, moveChat, saveChat, saveGroup } from "../src/chats.js";
import { deleteTask, loadSchedule, markSeen, nextTime, saveTask, Scheduler, scheduleOverview } from "../src/schedule.js";
import { describeWhen, parseAt, parseWhen } from "../src/schedulecli.js";
import { decide, installCommand, installedBy } from "../src/selfupdate.js";
import { transcribe } from "../src/voice.js";

const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe("scheduled tasks: when they run", () => {
  // Monday 9 November 2026, 10:30 on this computer's clock.
  const now = new Date(local(2026, 11, 9, 10, 30));
  it("once: at its time, and never again once it is past", () => {
    expect(nextTime({ type: "once", at: local(2026, 11, 24, 9) }, now)).toBe(local(2026, 11, 24, 9));
    expect(nextTime({ type: "once", at: local(2026, 11, 1, 9) }, now)).toBeNull();
  });
  it("every hour, every day, Monday to Friday, every week", () => {
    expect(nextTime({ type: "hourly", minute: 15 }, now)).toBe(local(2026, 11, 9, 11, 15));
    expect(nextTime({ type: "hourly", minute: 45 }, now)).toBe(local(2026, 11, 9, 10, 45));
    expect(nextTime({ type: "daily", time: "09:00" }, now)).toBe(local(2026, 11, 10, 9));
    expect(nextTime({ type: "daily", time: "18:00" }, now)).toBe(local(2026, 11, 9, 18));
    // Friday evening: the next weekday is Monday.
    expect(nextTime({ type: "weekdays", time: "08:30" }, new Date(local(2026, 11, 13, 20)))).toBe(local(2026, 11, 16, 8, 30));
    // Sunday = 0.
    expect(nextTime({ type: "weekly", day: 0, time: "10:00" }, now)).toBe(local(2026, 11, 15, 10));
    expect(nextTime({ type: "weekly", day: 1, time: "11:00" }, now)).toBe(local(2026, 11, 9, 11));
  });
});

describe("scheduled tasks: saved, changed, run", () => {
  it("are created and changed by whoever asks, and say who it was", async () => {
    const t = await saveTask({ title: "Stand-up", kind: "reminder", when: { type: "daily", time: "09:00" } }, "mcp");
    expect(t).toMatchObject({ title: "Stand-up", by: "mcp", enabled: true, runs: 0 });
    expect(t.nextAt).toBeGreaterThan(Date.now());
    const off = await saveTask({ id: t.id, enabled: false }, "chat");
    expect(off).toMatchObject({ enabled: false, nextAt: null, by: "chat" });
    await expect(saveTask({ title: "x", kind: "run", prompt: " ", when: { type: "daily", time: "09:00" } })).rejects.toThrow("task_needs_prompt");
    await expect(saveTask({ title: "x", kind: "reminder", when: { type: "once", at: Date.now() - 60_000 } })).rejects.toThrow("task_time_past");
    await expect(saveTask({ title: "x", kind: "reminder", when: { type: "daily", time: "25:00" } })).rejects.toThrow();
    await expect(saveTask({ id: randomUUID(), title: "y" })).rejects.toThrow("task_not_found");
    await deleteTask(t.id);
    await expect(deleteTask(t.id)).rejects.toThrow("task_not_found");
  });

  it("two AIs saving at the same moment both keep their task", async () => {
    const [a, b] = await Promise.all([
      saveTask({ title: "A", kind: "reminder", when: { type: "daily", time: "07:00" } }),
      saveTask({ title: "B", kind: "reminder", when: { type: "daily", time: "08:00" } }),
    ]);
    const ids = (await loadSchedule()).tasks.map((t) => t.id);
    expect(ids).toContain(a.id);
    expect(ids).toContain(b.id);
    await deleteTask(a.id);
    await deleteTask(b.id);
  });

  it("a reminder that is due notifies once; a single time is then completed", async () => {
    const at = Date.now() + 60_000;
    const t = await saveTask({ title: "Call Anna", kind: "reminder", prompt: "About the contract", when: { type: "once", at } });
    const shown: string[][] = [];
    let clock = at - 1000;
    const s = new Scheduler({} as never, { notify: (a, b) => shown.push([a, b]), now: () => clock, everyMs: 0 });
    expect(await s.tick()).toEqual([]);
    clock = at + 1000;
    expect(await s.tick()).toEqual([t.id]);
    expect(shown).toEqual([["Call Anna", "About the contract"]]);
    const after = (await loadSchedule()).tasks.find((x) => x.id === t.id)!;
    expect(after).toMatchObject({ enabled: false, nextAt: null, runs: 1, last: { status: "done" } });
    expect(after.last?.late).toBeUndefined();
    expect(await s.tick()).toEqual([]);
    const { notices } = await scheduleOverview();
    expect(notices.some((n) => n.taskId === t.id && n.body === "About the contract")).toBe(true);
    await markSeen("all");
    expect((await scheduleOverview()).notices).toEqual([]);
    await deleteTask(t.id);
  });

  it("a prompt is answered by a model into a new chat; one missed while the app was closed says it was late", async () => {
    const t = await saveTask({ title: "News", kind: "run", prompt: "Five points about AI", model: { id: "qwen3.5:4b", name: "Qwen" }, when: { type: "hourly", minute: 0 } });
    let clock = t.nextAt! + 3 * 3600_000; // three hours later: the app was closed
    const s = new Scheduler({} as never, { answer: async () => ({ content: "1. …", cost: 2, modelName: "Qwen" }), notify: () => {}, now: () => clock, everyMs: 0 });
    await s.tick();
    const after = (await loadSchedule()).tasks.find((x) => x.id === t.id)!;
    expect(after.last).toMatchObject({ status: "done", late: true, cost: 2 });
    // Runs once for the missed hours, then at the next hour from now.
    expect(after.nextAt).toBeGreaterThan(clock);
    expect(after.enabled).toBe(true);
    const chat = await getChat(after.last!.chatId!);
    expect(chat.title).toBe("⏰ News");
    expect(chat.messages).toEqual([
      { role: "user", content: "Five points about AI" },
      { role: "assistant", content: "1. …", modelName: "Qwen", cost: 2 },
    ]);
    // A failure is kept on the card and in the notification, and the next time stays.
    const bad = new Scheduler({} as never, { answer: async () => { throw new Error("No open model is online on the network right now."); }, notify: () => {}, now: () => clock, everyMs: 0 });
    const r = await bad.run(t.id);
    expect(r).toMatchObject({ ok: false, last: { status: "failed" } });
    expect((await scheduleOverview()).notices.at(-1)).toMatchObject({ failed: true });
    await deleteChat(after.last!.chatId!);
    await deleteTask(t.id);
    await markSeen("all");
  });
});

describe("bitpull schedule", () => {
  const now = new Date(local(2026, 11, 9, 10, 30));
  it("reads times as people write them", () => {
    expect(parseAt("2026-11-24 09:00", now)).toBe(local(2026, 11, 24, 9));
    expect(parseAt("2026-11-24T09:05", now)).toBe(local(2026, 11, 24, 9, 5));
    expect(parseAt("11:00", now)).toBe(local(2026, 11, 9, 11));
    expect(parseAt("09:00", now)).toBe(local(2026, 11, 10, 9));
    expect(() => parseAt("tomorrow", now)).toThrow("Cannot read");
  });
  it("reads the repetitions", () => {
    expect(parseWhen(["--daily", "9:00"])).toEqual({ type: "daily", time: "09:00" });
    expect(parseWhen(["--weekdays", "08:30"])).toEqual({ type: "weekdays", time: "08:30" });
    expect(parseWhen(["--weekly", "Friday", "17:00"])).toEqual({ type: "weekly", day: 5, time: "17:00" });
    expect(parseWhen(["--hourly", "15"])).toEqual({ type: "hourly", minute: 15 });
    expect(parseWhen(["x"])).toBeUndefined();
    expect(() => parseWhen(["--hourly", "75"])).toThrow();
    expect(() => parseWhen(["--weekly", "someday", "10:00"])).toThrow();
    expect(describeWhen({ type: "weekly", day: 1, time: "09:00" })).toBe("every Monday at 09:00");
  });
});

describe("groups of conversations", () => {
  it("hold conversations, can be pinned, and leave them in Recents when deleted", async () => {
    const g = await saveGroup({ title: "Website" });
    expect(g).toMatchObject({ title: "Website", pinned: false });
    expect((await saveGroup({ id: g.id, pinned: true })).pinned).toBe(true);
    await expect(saveGroup({ title: "  " })).rejects.toThrow();
    const id = randomUUID();
    await saveChat({ id, title: "SEO", updatedAt: 5, messages: [] });
    await moveChat({ id, group: g.id });
    expect((await listChats()).find((c) => c.id === id)?.group).toBe(g.id);
    // The groups' file is not a conversation.
    expect((await listChats()).every((c) => typeof c.id === "string" && c.id.length === 36)).toBe(true);
    // Saved again without saying (the terminal, a phone's answer): it stays where the person put it.
    await saveChat({ id, title: "SEO 2", updatedAt: 6, messages: [] });
    expect((await getChat(id)).group).toBe(g.id);
    await expect(moveChat({ id, group: randomUUID() })).rejects.toThrow("group_not_found");
    await deleteGroup(g.id);
    expect((await listGroups()).some((x) => x.id === g.id)).toBe(false);
    expect((await getChat(id)).group).toBeUndefined();
    await deleteChat(id);
  });
});

describe("the npm command updates itself", () => {
  it("only a global install does, by the manager that made it", () => {
    expect(installedBy("/usr/local/lib/node_modules/bitpull/bitpull.cjs")).toBe("npm");
    expect(installedBy("C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\bitpull\\bitpull.cjs")).toBe("npm");
    expect(installedBy("/Users/a/Library/pnpm/global/5/node_modules/bitpull/bitpull.cjs")).toBe("pnpm");
    expect(installedBy("/Users/a/.bun/install/global/node_modules/bitpull/bitpull.cjs")).toBe("bun");
    expect(installedBy("/Users/a/.npm/_npx/123/node_modules/bitpull/bitpull.cjs")).toBeNull();
    expect(installedBy("/Applications/BitPull.app/Contents/MacOS/bitpull-agent")).toBeNull();
    expect(installedBy("/Users/a/BitPull/apps/agent/src/cli.ts")).toBeNull();
    expect(installCommand("npm", "0.1.38")).toEqual(["npm", "install", "-g", "bitpull@0.1.38"]);
  });
  it("installs a newer version once, then says how it went", () => {
    const now = 1_000_000_000;
    const first = decide("0.1.37", { latest: "0.1.38", checkedAt: now }, now, "npm");
    expect(first.install).toBe("0.1.38");
    expect(first.say).toBeUndefined();
    // Not again for the same version.
    expect(decide("0.1.37", first.state, now + 1000, "npm").install).toBeUndefined();
    // Started again with the new version: one line, once.
    const ok = decide("0.1.38", first.state, now + 60_000, "npm");
    expect(ok.say).toBe("BitPull updated to 0.1.38.");
    expect(decide("0.1.38", ok.state, now + 120_000, "npm").say).toBeUndefined();
    // Still the old version long after: the command to run instead.
    const failed = decide("0.1.37", first.state, now + 3600_000, "npm");
    expect(failed.say).toContain("npm install -g bitpull@latest");
    expect(decide("0.1.37", failed.state, now + 7200_000, "npm").say).toBeUndefined();
    // Nothing newer: nothing to do.
    expect(decide("0.1.38", { latest: "0.1.38" }, now, "npm")).toMatchObject({ install: undefined, say: undefined });
  });
});

describe("the chat's microphone", () => {
  const ctx = { config: { ollamaUrl: "http://127.0.0.1:1" }, client: { models: async () => ({ models: [] }) } } as never;
  const wav = (seconds: number) => {
    const n = Math.round(16000 * seconds);
    const b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVE", 8); b.write("fmt ", 12);
    b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    return b.toString("base64");
  };
  it("pays for nothing when nothing was said, and says when no model can listen", async () => {
    expect(await transcribe(ctx, { audio: wav(0.1) })).toEqual({ text: "", where: "none", cost: 0 });
    await expect(transcribe(ctx, { audio: wav(2), language: "it" })).rejects.toThrow("voice_no_model");
    await expect(transcribe(ctx, { audio: Buffer.alloc(100).toString("base64") })).rejects.toThrow("voice_bad_audio");
  });
});
