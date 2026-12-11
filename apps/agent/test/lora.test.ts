import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { modelName, ollamaModel, trainingData } from "../src/lora.js";

// A model that learns the project's code, trained on this computer only (gap analysis, 2026-12-11).
describe("private LoRA", () => {
  it("takes only tracked code without keys, and makes the Ollama model from base + adapter", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-lora-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    await writeFile(join(dir, "app.ts"), "export const answer = 42;\n".repeat(200));
    await writeFile(join(dir, "secret.ts"), "const k = 'sk-abcdefghijklmnopqrstuvwxyz123456';\n");
    await writeFile(join(dir, "package-lock.json"), "{}");
    await writeFile(join(dir, "notes.bin"), "x");
    execFileSync("git", ["add", "."], { cwd: dir });
    const d = await trainingData(dir, { chunk: 1000 });
    expect(d.files).toBe(1);
    expect(d.lines.length).toBe(6);
    expect(JSON.parse(d.lines[0]!).text).toContain("<file app.ts>");
    expect(modelName("/home/me/My Shop", "qwen2.5-coder:1.5b")).toMatch(/^qwen2\.5-coder-my-shop-[0-9a-f]{6}:lora$/);
    const calls: { url: string; body: unknown }[] = [];
    const http = (async (u: URL, init?: RequestInit) => {
      calls.push({ url: String(u), body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return new Response("{}", { status: u.pathname.startsWith("/api/blobs") ? 201 : 200 });
    }) as unknown as typeof fetch;
    await ollamaModel("http://127.0.0.1:11434", "m:lora", "qwen2.5-coder:1.5b", Buffer.from("GGUF"), http);
    expect(calls[0]!.url).toMatch(/\/api\/blobs\/sha256:[0-9a-f]{64}$/);
    expect(calls[1]!.body).toMatchObject({ model: "m:lora", from: "qwen2.5-coder:1.5b", adapters: { "adapter.gguf": expect.stringMatching(/^sha256:/) } });
  });
});
