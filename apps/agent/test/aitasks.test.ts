import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isShareable, modelsFor, OPEN_MODELS, supportsTask } from "@bitpull/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aiLimitReached, aiUsageTotals, imageSize, imageSteps, recordAiUsage, runAiTask, wavSeconds } from "../src/aitasks.js";
import { NO_AI_LIMITS } from "../src/config.js";

function wav(seconds: number, rate = 16_000): Buffer {
  const data = Buffer.alloc(seconds * rate * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

let ollama: Server;
let ollamaUrl = "";
beforeAll(async () => {
  process.env.BITPULL_HOME = await mkdtemp(join(tmpdir(), "bitpull-ai-"));
  ollama = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      if (req.url === "/api/embed") return res.end(JSON.stringify({ embeddings: body.input.map(() => [0.1, 0.2]), prompt_eval_count: 7 }));
      if (body.model === "qwen3.5:4b") {
        // A reasoning model: with think=false it answers; with reasoning on it may run out of tokens.
        if (body.think === false) return res.end(JSON.stringify({ message: { content: "Risposta diretta." }, prompt_eval_count: 38, eval_count: 4, done_reason: "stop" }));
        return res.end(JSON.stringify({ message: { content: "", thinking: "Sto ragionando…" }, prompt_eval_count: 38, eval_count: 1024, done_reason: "length" }));
      }
      if (body.think !== undefined && body.model === "old-model") return res.end(JSON.stringify({ error: '"old-model" does not support thinking' }));
      // Native tool calling: a model that calls a tool, and one that does not support tools.
      if (body.model === "tool-model") return res.end(JSON.stringify({ message: { content: "", tool_calls: body.tools ? [{ function: { name: body.tools[0].function.name, arguments: { path: "a.txt" } } }] : [] }, prompt_eval_count: 9, eval_count: 3 }));
      if (body.model === "no-tool-model" && body.tools) return res.end(JSON.stringify({ error: "registry.ollama.ai/library/no-tool-model does not support tools" }));
      if (body.model === "no-tool-model") return res.end(JSON.stringify({ message: { content: '{"action":"read_file","path":"a.txt"}' }, prompt_eval_count: 9, eval_count: 3 }));
      res.end(JSON.stringify({ message: { content: `seen ${body.messages[0].images?.length ?? 0} image(s)` }, prompt_eval_count: 10, eval_count: 5 }));
    });
  });
  await new Promise<void>((r) => ollama.listen(0, "127.0.0.1", r));
  ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
});
afterAll(() => ollama?.close());

describe("open model catalogue", () => {
  it("never lends models of someone else's cloud, and matches models to tasks", () => {
    for (const m of OPEN_MODELS) expect(isShareable(m.id), m.id).toBe(true);
    // Models of someone else's cloud would use the lender's own subscription: never lent.
    for (const bad of ["qwen3.6:cloud", "gpt-oss:120b-cloud"]) expect(isShareable(bad), bad).toBe(false);
    // Licences that limit commercial use: lent by the owner's decision (2026-11-09).
    for (const ok of ["FLUX.1-dev", "musicgen-small", "lfm3:8b"]) expect(isShareable(ok), ok).toBe(true);
    expect(supportsTask("Z-Image-Turbo", "image")).toBe(true);
    expect(supportsTask("Z-Image-Turbo", "chat")).toBe(false);
    expect(supportsTask("gemma4:e4b", "chat")).toBe(true);
    expect(supportsTask("qwen3-vl:4b", "chat")).toBe(true);
    expect(supportsTask("some-custom:7b", "chat")).toBe(true);
    expect(supportsTask("some-custom:7b", "image")).toBe(false);
    const mac = modelsFor("darwin-arm64", 8);
    expect(mac.find((m) => m.id === "ACE-Step-Music")?.available).toBe(false);
    expect(mac.find((m) => m.id === "Z-Image-Turbo")?.fits).toBe(false);
    expect(mac.find((m) => m.id === "kokoro-v1")).toMatchObject({ available: true, fits: true });
  });
});

describe("AI tasks on the lender's computer", () => {
  it("keeps image size and steps within what the engine supports", () => {
    expect(imageSize("1024x1024")).toBe("1024x1024");
    expect(imageSize("512x768")).toBe("512x768");
    expect(imageSize("9999x9999")).toBe("1536x1536");
    expect(imageSize("10x10")).toBe("64x64");
    expect(imageSize("big")).toBeUndefined();
    expect(imageSize(undefined)).toBeUndefined();
    expect(imageSteps(8)).toBe(8);
    expect(imageSteps(1e9)).toBe(50);
    expect(imageSteps(-3)).toBeUndefined();
    expect(imageSteps("x")).toBeUndefined();
    expect(imageSteps(undefined)).toBeUndefined();
  });

  it("reads WAV durations", () => {
    expect(wavSeconds(wav(3))).toBe(3);
    // A header that lies cannot make a long recording cost one second.
    const bigRate = wav(3);
    bigRate.writeUInt32LE(1_000_000_000, 28);
    expect(wavSeconds(bigRate)).toBeNull();
    const absurd = wav(3);
    absurd.writeUInt32LE(4_000_000, 24);
    absurd.writeUInt32LE(8_000_000, 28);
    expect(wavSeconds(absurd)).toBeNull();
    const shortData = wav(3);
    shortData.writeUInt32LE(2, 40);
    expect(wavSeconds(shortData)).toBe(3);
    expect(wavSeconds(Buffer.from("not audio at all, definitely not a wav file header"))).toBeNull();
  });

  it("runs embeddings and vision through Ollama and refuses the wrong task", async () => {
    const stop = new AbortController().signal;
    const e = await runAiTask({ model: "bge-m3", task: "embed", input: ["a", "b"] }, 30, ollamaUrl, stop);
    expect(e).toMatchObject({ ok: true, result: { embeddings: [[0.1, 0.2], [0.1, 0.2]] }, usage: { promptTokens: 7 } });
    const v = await runAiTask({ model: "qwen3-vl:4b", task: "vision", messages: [{ role: "user", content: "what?", images: ["aGk="] }] }, 30, ollamaUrl, stop);
    expect(v).toMatchObject({ ok: true, result: { content: "seen 1 image(s)" } });
    // Reasoning models answer directly by default; asked to reason, an answer cut short is not lost.
    const direct = await runAiTask({ model: "qwen3.5:4b", messages: [{ role: "user", content: "ciao" }] }, 30, ollamaUrl, stop);
    expect(direct).toMatchObject({ ok: true, result: { content: "Risposta diretta.", truncated: false } });
    const thought = await runAiTask({ model: "qwen3.5:4b", think: true, messages: [{ role: "user", content: "ciao" }] }, 30, ollamaUrl, stop);
    expect((thought.result as { content: string; truncated: boolean }).content).toContain("Sto ragionando");
    expect((thought.result as { truncated: boolean }).truncated).toBe(true);
    // Models or Ollama versions without a reasoning mode get the request without it.
    const old = await runAiTask({ model: "old-model", messages: [{ role: "user", content: "ciao" }] }, 30, ollamaUrl, stop);
    expect(old.ok).toBe(true);
    const wrong = await runAiTask({ model: "bge-m3", task: "image", prompt: "cat" }, 30, ollamaUrl, stop);
    expect(wrong.ok).toBe(false);
    expect(wrong.error).toMatch(/model_task_mismatch/);
  });

  it("stops offering models when the lender's daily, weekly or monthly limits are reached", async () => {
    const now = Date.now();
    expect(await aiLimitReached(NO_AI_LIMITS, now)).toBeNull();
    await recordAiUsage(1000, now - 2 * 24 * 3600_000); // two days ago: counts for the week, not the day
    await recordAiUsage(500, now);
    await recordAiUsage(500, now);
    expect(await aiUsageTotals(now)).toMatchObject({ day: { requests: 2, tokens: 1000 }, week: { requests: 3, tokens: 2000 } });
    expect(await aiLimitReached({ ...NO_AI_LIMITS, day: { requests: 3, tokens: null } }, now)).toBeNull();
    expect(await aiLimitReached({ ...NO_AI_LIMITS, day: { requests: 2, tokens: null } }, now)).toBe("day_requests");
    expect(await aiLimitReached({ ...NO_AI_LIMITS, week: { requests: null, tokens: 1500 } }, now)).toBe("week_tokens");
    expect(await aiLimitReached({ ...NO_AI_LIMITS, month: { requests: 3, tokens: null } }, now)).toBe("month_requests");
  });
});

describe("native tool calling on the computer that runs the model", () => {
  const tools = [{ name: "read_file", description: "read a file", parameters: { type: "object", properties: { path: { type: "string" } } } }];
  it("passes the tools to Ollama and sends back the calls; a model without tools answers in words instead", async () => {
    const stop = new AbortController().signal;
    const a = await runAiTask({ model: "tool-model", messages: [{ role: "user", content: "read a" }], tools }, 30, ollamaUrl, stop);
    expect(a.ok && (a.result as { toolCalls?: unknown }).toolCalls).toEqual([{ name: "read_file", arguments: { path: "a.txt" } }]);
    const b = await runAiTask({ model: "no-tool-model", messages: [{ role: "user", content: "read a" }], tools }, 30, ollamaUrl, stop);
    expect(b.ok).toBe(true);
    expect((b.result as { content: string; toolCalls?: unknown }).content).toContain('"action":"read_file"');
    expect((b.result as { toolCalls?: unknown }).toolCalls).toBeUndefined();
  });
});
