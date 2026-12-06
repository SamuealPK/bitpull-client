import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { chatTurn, deleteChat, getChat, keepReply, listChats, saveChat } from "../src/chats.js";
import { bitpullHome } from "../src/config.js";
import { chatModels } from "../src/tools.js";

describe("conversations", () => {
  it("are kept on this computer, readable only by its user, newest first", async () => {
    const a = randomUUID();
    const b = randomUUID();
    await saveChat({ id: a, title: "old", updatedAt: 1, messages: [{ role: "user", content: "ciao" }] });
    await saveChat({ id: b, title: "new", updatedAt: 2, messages: [] });
    expect((await listChats()).map((c) => c.title).slice(0, 2)).toEqual(["new", "old"]);
    expect((await getChat(a)).messages).toHaveLength(1);
    if (process.platform !== "win32") expect((await stat(join(bitpullHome(), "chats", `${a}.json`))).mode & 0o077).toBe(0);
    await deleteChat(a);
    expect((await listChats()).some((c) => c.id === a)).toBe(false);
    await deleteChat(b);
  });

  it("keep a phone's answer on this computer, unless the phone already said something after the question", async () => {
    const id = randomUUID();
    const q = { role: "user", content: "ciao" };
    await saveChat({ id, title: "t", updatedAt: 1, messages: [q] });
    // The phone was locked: the computer adds the answer itself.
    expect(await keepReply({ keepFor: { chat: id, after: 1, modelName: "Qwen" } }, { content: "salve", free: true })).toBe(true);
    expect((await getChat(id)).messages).toEqual([q, { role: "assistant", content: "salve", free: true, modelName: "Qwen" }]);
    // The phone stopped it or saved it first: nothing is added twice.
    expect(await keepReply({ keepFor: { chat: id, after: 1 } }, { content: "again" })).toBe(false);
    expect((await getChat(id)).messages).toHaveLength(2);
    // Only from a phone, and only for a real conversation.
    expect(await keepReply({}, { content: "x" })).toBe(false);
    expect(await keepReply({ keepFor: { chat: "../config", after: 1 } }, { content: "x" })).toBe(false);
    await deleteChat(id);
  });

  it("refuses a name that could reach another file", async () => {
    await expect(getChat("../config")).rejects.toThrow("invalid chat");
    await expect(saveChat({ id: "../../x", title: "t", updatedAt: 1, messages: [] })).rejects.toThrow("invalid chat");
  });

  it("sends paid models through the platform with the whole conversation", async () => {
    const aiChat = vi.fn(async () => ({ content: "ok", cost: 0.1 }));
    const r = await chatTurn({ client: { aiChat } } as never, { model: "m", paid: true, system: "s", messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] });
    expect(r).toMatchObject({ content: "ok", cost: 0.1 });
    expect(aiChat).toHaveBeenCalledWith({ model: "m", system: "s", messages: expect.arrayContaining([{ role: "assistant", content: "b" }]) });
  });
});

describe("rented GPUs in the chat's models", () => {
  const catalog = {
    available: true,
    freeSecondsLeft: 300,
    models: [
      { id: "llama3.3:70b", name: "Llama 3.3 70B", sizeGb: 42, unrestricted: false, allowedForYou: true, gpu: "2× RTX A6000", creditsPerMinute: 0.65, creditsPerMillionTokens: 13, machine: "off" as const, startMinutes: 4 },
      { id: "dolphin3:8b", name: "Dolphin 3 8B", sizeGb: 5, unrestricted: true, allowedForYou: false, gpu: "RTX A6000", creditsPerMinute: 0.23, creditsPerMillionTokens: 4.6, machine: "ready" as const, startMinutes: 0 },
      { id: "qwen3:32b", name: "Qwen 3 32B", sizeGb: 20, unrestricted: false, allowedForYou: true, gpu: "RTX A6000", creditsPerMinute: 0.23, creditsPerMillionTokens: 4.6, machine: "ready" as const, startMinutes: 0 },
    ],
  };
  const ctx = (me: object, cat: object | null = catalog) =>
    ({
      client: {
        groups: async () => ({ groups: [] }),
        models: async () => ({ models: [] }),
        aiModels: async () => ({ models: [] }),
        me: async () => ({ balance: 0, nodes: [], ...me }),
        rentedCatalog: async () => {
          if (!cat) throw new Error("not on this server");
          return cat;
        },
      },
    }) as never;

  it("take bought credits; the free minutes only on a machine already on; adults' models only with consent", async () => {
    const poor = await chatModels(ctx({ balance: 0, paidCredits: 0 }));
    expect(poor.rentedOn).toBe(true);
    expect(Object.fromEntries(poor.rented.map((m) => [m.id, m.available]))).toEqual({ "llama3.3:70b": false, "dolphin3:8b": false, "qwen3:32b": true });
    const rich = await chatModels(ctx({ balance: 50, paidCredits: 50 }));
    expect(Object.fromEntries(rich.rented.map((m) => [m.id, m.available]))).toEqual({ "llama3.3:70b": true, "dolphin3:8b": false, "qwen3:32b": true });
  });

  it("an older server, or rented GPUs off: no list and nothing breaks", async () => {
    const r = await chatModels(ctx({ balance: 50, paidCredits: 50 }, null));
    expect(r.rented).toEqual([]);
    expect(r.rentedOn).toBe(false);
  });
});

describe("the models the chat offers", () => {
  const node = (over = {}) => ({ id: "a", name: "Mac", online: true, reputation: 1, inNetwork: true, capacity: { models: [] }, ...over });
  const client = (o: { nodes?: unknown[]; me?: object; models?: { model: string; nodes: number }[]; paid?: object[]; groups?: object[] }) => ({
    groups: async () => ({ groups: o.groups ?? [] }),
    models: async () => ({ models: o.models ?? [] }),
    aiModels: async () => ({ models: o.paid ?? [] }),
    me: async () => ({ balance: 0, nodes: o.nodes ?? [], ...o.me }),
  });
  const list = (o: Parameters<typeof client>[0]) => chatModels({ client: client(o) } as never);
  const paid = [{ id: "gpt", name: "GPT", modality: "chat" }];

  it("a paid model cannot be chosen without credits that were really bought", async () => {
    expect((await list({ paid, me: { balance: 50, paidCredits: 0 } })).paid[0]).toMatchObject({ available: false });
    expect((await list({ paid, me: { balance: 50, paidCredits: 20, heldCredits: 50 } })).paid[0]).toMatchObject({ available: false });
    expect((await list({ paid, me: { balance: 50, paidCredits: 20 } })).paid[0]).toMatchObject({ available: true });
  });

  it("an image model needs enough for one image", async () => {
    const image = [{ id: "i", name: "I", modality: "image", creditsPerImage: 5 }];
    expect((await list({ paid: image, me: { balance: 3, paidCredits: 3 } })).paid[0]).toMatchObject({ available: false });
  });

  it("the person's own computers come first, and only what they really offer", async () => {
    const nodes = [node({ capacity: { models: ["qwen3.5:4b"] } }), node({ id: "b", online: false, capacity: { models: ["gemma4:12b"] } }), node({ id: "c", inNetwork: false, capacity: { models: ["glm-ocr"] } })];
    const r = await list({ nodes, models: [{ model: "qwen3.5:4b", nodes: 3 }, { model: "glm-ocr", nodes: 1 }] });
    expect(r.own.map((m) => m.model)).toEqual(["qwen3.5:4b"]);
    expect(r.network).toEqual([]);
  });

  it("what only this person offers is not shown as the community's", async () => {
    const r = await list({ nodes: [node({ inNetwork: false, capacity: { models: ["x:1b"] } })], models: [{ model: "x:1b", nodes: 1 }, { model: "y:1b", nodes: 2 }], me: { balance: 5 } });
    expect(r.network.map((m) => m.model)).toEqual(["y:1b"]);
    expect(r.network[0]).toMatchObject({ nodes: 2, available: true });
  });

  it("community models stay visible but cannot be used without credits", async () => {
    expect((await list({ models: [{ model: "y:1b", nodes: 2 }] })).network[0]).toMatchObject({ available: false });
  });

  it("a group counts only when it is ready, and the reason is reported", async () => {
    const group = (state: string) => [{ id: "g", model: "group:x", hostNodeId: "a", workers: ["b"], states: { a: { state } } }];
    expect((await list({ groups: group("waiting") })).own).toEqual([]);
    expect((await list({ groups: group("waiting"), nodes: [node()] })).status).toMatchObject({ groupState: "waiting", computersOnline: 1 });
    expect((await list({ groups: group("ready") })).own[0]).toMatchObject({ model: "group:x", group: true, available: true });
  });

  it("a shared group (several people's computers) is never the person's own: it is listed apart, with team set", async () => {
    const g = (model: string, teamId: string | null) => ({ id: model, model, teamId, hostNodeId: "a", workers: ["b"], states: { a: { state: "ready" } } });
    const r = await list({ groups: [g("group:shared", "t1"), g("group:mine", null)], models: [{ model: "group:shared", nodes: 1 }] });
    expect(r.own.map((m) => m.model)).toEqual(["group:mine"]);
    expect(r.network.map((m) => m.model)).toEqual(["group:shared"]);
    expect(r.network[0]).toMatchObject({ team: true, group: true, available: true });
  });
});

describe("attachments", () => {
  it("refuses what a job could not carry, before sending anything", async () => {
    const big = Buffer.alloc(9_000_000).toString("base64");
    await expect(chatTurn({ client: {} } as never, { model: "m", task: "vision", messages: [{ role: "user", content: "a" }], files: [big] })).rejects.toThrow("attachments_too_large");
  });

  it("accepts at most a few files", async () => {
    await expect(chatTurn({ client: {} } as never, { model: "m", task: "vision", messages: [{ role: "user", content: "a" }], files: Array(9).fill("eA==") })).rejects.toThrow();
  });
});
