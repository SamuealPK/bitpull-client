import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bitpullHome } from "../src/config.js";

// A whole training on this computer with stand-in programs: Unsloth where it can, otherwise Soup as before (2026-12-29).
const state = vi.hoisted(() => ({ card: null as null | { maker: string; name: string; vramMb?: number; torch: string[] }, fail: "", ran: 0 }));
vi.mock("../src/unslothtrain.js", async (real) => ({
  ...(await real<typeof import("../src/unslothtrain.js")>()),
  trainingCard: () => state.card,
  unslothState: async () => "ready",
  trainWithUnsloth: async (o: { out: string }) => {
    state.ran++;
    if (state.fail) throw new Error(state.fail);
    mkdirSync(o.out, { recursive: true });
    writeFileSync(join(o.out, "model.safetensors"), "unsloth");
  },
}));
const { trainHere, labModels, SOUP_VERSION } = await import("../src/modellab.js");

let ollama: Server, url = "", bytes = 1_000_000_000;
const created: { model: string; quantize?: string }[] = [];
const soup = join(bitpullHome(), "runtimes", "soup"), log = join(bitpullHome(), "soup.log");
beforeAll(async () => {
  ollama = createServer((q, s) => {
    const parts: Buffer[] = [];
    q.on("data", (c) => parts.push(c)).on("end", () => {
      if (q.url === "/api/create") created.push(JSON.parse(Buffer.concat(parts).toString()));
      s.end("{}");
    });
  });
  await new Promise<void>((ok) => ollama.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  mkdirSync(join(soup, "venv", "bin"), { recursive: true });
  for (const w of ["mlx", "train", "cuda", "cpu", "fast"]) writeFileSync(join(soup, `soup-${SOUP_VERSION}-${w}.ok`), "");
  writeFileSync(join(soup, "venv", "bin", "soup"), `#!/bin/sh\necho "$1" >> "${log}"\nif [ "$1" = merge ]; then while [ $# -gt 0 ]; do if [ "$1" = --output ]; then mkdir -p "$2"; echo soup > "$2/model.safetensors"; fi; shift; done; fi\nif [ "$1" = export ]; then echo gguf > "$PWD/m.gguf"; fi\n`);
  chmodSync(join(soup, "venv", "bin", "soup"), 0o755);
  const http = globalThis.fetch;
  vi.stubGlobal("fetch", (async (u: string | URL, i?: RequestInit) => {
    const s = String(u);
    if (!s.includes("huggingface.co")) return http(u, i);
    if (s.includes("/tree/")) return Response.json([{ type: "file", path: "model.safetensors", size: bytes, lfs: { oid: "a".repeat(64), size: bytes } }]);
    return Response.json({ sha: "b".repeat(40) });
  }) as typeof fetch);
});
afterAll(() => { vi.unstubAllGlobals(); ollama.close(); });
beforeEach(() => { created.length = 0; writeFileSync(log, ""); state.fail = ""; state.ran = 0; bytes = 1_000_000_000; });

async function train(id: string) {
  mkdirSync(join(bitpullHome(), "lab"), { recursive: true });
  writeFileSync(join(bitpullHome(), "lab", "models.json"), JSON.stringify([{ id, name: id, repo: "a/b", file: null, trainBase: "a/b", license: "mit", scope: "me", lend: false, current: null, versions: [], createdAt: "" }]));
  const data = join(bitpullHome(), "d.jsonl");
  writeFileSync(data, Array.from({ length: 12 }, () => '{"text":"x"}').join("\n"));
  const { task } = await trainHere({ ollamaUrl: url, id, data, hasNvidia: false, gpus: [] });
  for (let i = 0; i < 300 && task.state === "running"; i++) await new Promise((r) => setTimeout(r, 20));
  return { task, version: (await labModels()).find((m) => m.id === id)!.versions[0]!, soup: readFileSync(log, "utf8").split("\n").filter(Boolean) };
}

describe.skipIf(process.platform === "win32")("training on this computer", () => {
  it("uses Unsloth on a card it knows, and Ollama makes the smaller file", async () => {
    state.card = { maker: "amd", name: "AMD Radeon RX 9070", vramMb: 16_000, torch: [] };
    const r = await train("one");
    expect(r.task.error).toBeUndefined();
    expect(r.version.status).toBe("ready");
    expect(r.soup).toEqual([]);
    expect(created).toMatchObject([{ quantize: "q4_K_M" }]);
  });
  it("goes on with Soup when Unsloth cannot, and says why", async () => {
    state.card = { maker: "amd", name: "AMD Radeon RX 9070", vramMb: 16_000, torch: [] };
    state.fail = "no driver";
    const r = await train("two");
    expect(r.version.status).toBe("ready");
    expect(r.soup.slice(0, 2)).toEqual(["train", "merge"]);
    expect(r.task.lines.join("\n")).toContain("no driver");
  });
  it("does not leave a large model to the processor for days", async () => {
    state.card = { maker: "amd", name: "AMD Radeon RX 9070", vramMb: 16_000, torch: [] };
    state.fail = "out of memory";
    bytes = 16_000_000_000;
    const r = await train("three");
    expect(r.version.status).toBe("failed");
    expect(r.version.error).toContain("lab_card_failed");
    expect(r.soup).toEqual([]);
  });
  it("without such a card, trains as before", async () => {
    state.card = null;
    const r = await train("four");
    expect(r.version.status).toBe("ready");
    expect(state.ran).toBe(0);
    expect(r.soup.slice(0, 2)).toEqual(["train", "merge"]);
  });
});
