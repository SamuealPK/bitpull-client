import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { machine, readParts, screenChat, screenModels } from "../src/computeruse.js";
import type { AgentContext } from "../src/tools.js";

/** BitPull using the computer (2026-12-17): where a picture of the screen may go. */
let engine: Server;
let url = "";
let models = ["qwen3-vl:4b", "qwen2.5-coder:1.5b"];
const seen: any[] = [];
beforeAll(async () => {
  machine.memory = () => 16 * 1024 ** 3;
  engine = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: models.map((name) => ({ name })) }));
      seen.push(JSON.parse(b));
      res.end(JSON.stringify({ message: { content: "click 10 20" }, prompt_eval_count: 900, eval_count: 4, done: true }));
    });
  });
  await new Promise<void>((r) => engine.listen(0, "127.0.0.1", () => r()));
  url = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
});
afterAll(() => engine.close());

const ctx = (o: { company?: object[]; paid?: object[]; model?: string; asked?: any[] } = {}): AgentContext =>
  ({
    config: { ...defaultConfig(), ollamaUrl: url, computerUse: { enabled: true, model: o.model ?? "auto" } },
    save: async () => undefined,
    client: {
      companyModels: async () => ({ company: "Acme", outside: true, models: o.company ?? [] }),
      aiModels: async () => ({ models: o.paid ?? [] }),
      aiChat: async (b: unknown) => (o.asked?.push(b), { content: "paid answer", cost: 0.4, usage: { inputTokens: 1000, outputTokens: 5 } }),
      models: async () => ({ models: [{ model: "community-vl", nodes: 9 }] }),
    },
  }) as unknown as AgentContext;

const shot = { role: "user", content: [{ type: "text", text: "What do I click?" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } }] };

describe("BitPull using the computer: where the screen goes", () => {
  it("prefers a model on this computer, then the company's, then a fast paid one; never the community's", async () => {
    const paid = [{ id: "big", name: "Claude Opus", modality: "chat" }, { id: "fast", name: "Gemini Flash", modality: "chat" }, { id: "pic", name: "Images", modality: "image" }];
    const company = [{ id: "company:qwen3.6:27b", name: "Qwen 3.6 27B", ready: true }, { id: "company:gpt-oss:20b", name: "gpt-oss", ready: true }];
    const list = await screenModels(ctx({ company, paid }));
    expect(list.map((m) => [m.place, m.id])).toEqual([["here", "qwen3-vl:4b"], ["company", "company:qwen3.6:27b"], ["paid", "fast"], ["paid", "big"]]);
    expect(list.some((m) => m.id === "community-vl")).toBe(false);
  });

  it("answers on this computer with the picture, without any job or server", async () => {
    const r = await screenChat(ctx(), { messages: [{ role: "system", content: "Be brief." }, shot] });
    expect(r).toMatchObject({ content: "click 10 20", cost: 0, model: { place: "here" } });
    expect(seen.at(-1).messages[1]).toMatchObject({ role: "user", content: "What do I click?", images: ["iVBORw0KGgo="] });
  });

  it("uses the model chosen in the panel, and a paid one says what it cost", async () => {
    models = [];
    const asked: any[] = [];
    const r = await screenChat(ctx({ paid: [{ id: "fast", name: "Gemini Flash", modality: "chat" }], model: "fast", asked }), { messages: [{ role: "system", content: "Be brief." }, shot] });
    expect(r).toMatchObject({ content: "paid answer", cost: 0.4, model: { place: "paid", id: "fast" } });
    expect(asked[0]).toMatchObject({ system: "Be brief.", messages: [{ role: "user", images: ["iVBORw0KGgo="] }] });
    await expect(screenChat(ctx(), { messages: [shot] })).rejects.toThrow("computer_no_model");
    models = ["qwen3-vl:4b"];
  });

  it("tells the answer as it comes, which the brain reads as a stream", async () => {
    models = ["qwen3-vl:4b"];
    const words: string[] = [];
    const r = await screenChat(ctx(), { messages: [shot] }, undefined, (t) => words.push(t));
    expect(words.join("")).toBe(r.content);
  });

  it("never fetches a picture from an address: only pictures inside the message", () => {
    expect(() => readParts({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }] }] })).toThrow("computer_image_not_inline");
  });
});

describe("BitPull's local address for the screen", () => {
  it("answers the brain in OpenAI's chunks, with BitPull's local key only, and only while the switch is on", async () => {
    const { startControlServer } = await import("../src/control.js");
    const { localApiKey } = await import("../src/config.js");
    models = ["qwen3-vl:4b"];
    const c = ctx();
    Object.assign(c.config, { controlToken: "tok", controlPort: 0, lending: { ...c.config.lending, sandbox: "auto" }, computerUse: { enabled: false, model: "auto" } });
    const server = await startControlServer(c, {} as never, 0);
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const ask = (key: string) => fetch(`${base}/v1/computer/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ model: "auto", stream: true, max_tokens: 200, messages: [shot] }) });
      expect((await ask("wrong")).status).toBe(401);
      expect((await ask(localApiKey(c.config))).status).toBe(403);
      c.config.computerUse!.enabled = true;
      const res = await ask(localApiKey(c.config));
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const events = (await res.text()).split("\n\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6));
      expect(events.at(-1)).toBe("[DONE]");
      const parsed = events.slice(0, -1).map((e) => JSON.parse(e));
      expect(parsed.map((e) => e.choices?.[0]?.delta?.content ?? "").join("")).toBe("click 10 20");
      expect(parsed.at(-1)).toMatchObject({ choices: [{ finish_reason: "stop" }], usage: { prompt_tokens: 900 }, bitpull: { place: "here", cost: 0 } });
    } finally {
      server.close();
    }
  });
});
