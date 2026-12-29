import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { backendHere, downloadModel, finishVersion, labModels, lendable, modelFiles, notLent, prepareData, quantOf, removeVersion, searchModels, setLend, soupConfig } from "../src/modellab.js";

// The Models tab (2026-12-12): Hugging Face, Soup's config, versions, finishing and lending.
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });

/** Hugging Face and Ollama, as far as the Models tab talks to them. */
function fakes() {
  const ollama: string[] = [];
  const http = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/api/models?search=")) return json([{ id: "Qwen/Qwen2.5-0.5B-Instruct-GGUF", downloads: 12000, tags: ["gguf", "license:apache-2.0"] }, { id: "x/research-gguf", downloads: 5, tags: ["license:cc-by-nc-4.0"] }]);
    if (u.endsWith("/api/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF")) return json({ cardData: { license: "apache-2.0", base_model: "Qwen/Qwen2.5-0.5B-Instruct" }, tags: [] });
    if (u.includes("/api/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF/tree/main")) return json([{ path: "qwen2.5-0.5b-instruct-q4_k_m.gguf", lfs: { oid: "a".repeat(64), size: 400_000_000 } }, { path: "README.md", size: 10 }]);
    if (u.endsWith("/api/pull")) return new Response(JSON.stringify({ status: "pulling", total: 10, completed: 10 }) + "\n" + JSON.stringify({ status: "success" }) + "\n");
    if (u.endsWith("/api/copy")) {
      ollama.push(JSON.parse(String(init!.body)).destination);
      return new Response("");
    }
    if (u.endsWith("/api/delete")) {
      ollama.push(`deleted ${JSON.parse(String(init!.body)).model}`);
      return new Response("");
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { http, ollama };
}

describe("Models tab", () => {
  it("knows which licences can be lent and reads quantizations from file names", () => {
    expect(lendable("apache-2.0")).toBe(true);
    expect(lendable("MIT")).toBe(true);
    expect(lendable("cc-by-nc-4.0")).toBe(false);
    expect(lendable(null)).toBe(false);
    expect(quantOf("qwen2.5-7b-instruct-q4_k_m.gguf")).toBe("Q4_K_M");
    expect(quantOf("model-IQ3_XS.gguf")).toBe("IQ3_XS");
    expect(quantOf("model-f16.gguf")).toBe("F16");
  });

  it("writes only keys Soup knows, by backend", () => {
    const mlx = soupConfig({ base: "Qwen/Qwen2.5-0.5B-Instruct", data: "/d/train.jsonl", task: "sft", epochs: 3, output: "/d/out", backend: "mlx" });
    expect(mlx).toContain("backend: mlx");
    expect(mlx).toContain("quantization: none");
    expect(mlx).toContain('train: "/d/train.jsonl"');
    const cuda = soupConfig({ base: "a/b", data: "/d.jsonl", task: "dpo", epochs: 99, output: "/o", backend: "cuda" });
    expect(cuda).not.toContain("backend:");
    expect(cuda).toContain("quantization: 4bit");
    expect(cuda).toContain("epochs: 20");
    expect(cuda).toContain("lr: 5e-6");
    expect(backendHere(false, "darwin", "arm64")).toBe("mlx");
    expect(backendHere(true, "linux", "x64")).toBe("cuda");
    expect(backendHere(false, "win32", "x64")).toBe("cpu");
  });

  it("checks the data: JSONL, at least 10 rows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-lab-"));
    try {
      await writeFile(join(dir, "few.jsonl"), '{"text":"a"}\n');
      await expect(prepareData(join(dir, "few.jsonl"), join(dir, "out"))).rejects.toThrow("lab_data_too_small");
      await writeFile(join(dir, "bad.jsonl"), Array(12).fill("not json").join("\n"));
      await expect(prepareData(join(dir, "bad.jsonl"), join(dir, "out"))).rejects.toThrow("lab_data_not_jsonl");
      await writeFile(join(dir, "ok.jsonl"), Array(12).fill('{"messages":[{"role":"user","content":"hi"},{"role":"assistant","content":"hello"}]}').join("\n"));
      expect((await prepareData(join(dir, "ok.jsonl"), join(dir, "out"))).rows).toBe(12);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("downloads for the person a model kept for the group: both stay, each with its name", async () => {
    const { http } = fakes();
    const ask = { ollamaUrl: "http://o.test", repo: "Qwen/Qwen2.5-0.5B-Instruct-GGUF", file: "qwen2.5-0.5b-instruct-q4_k_m.gguf" };
    const group = await downloadModel({ ...ask, scope: "group" }, http);
    const mine = await downloadModel({ ...ask, scope: "me" }, http);
    expect(group.model.name).toBe("qwen2-5-0-5b-instruct");
    expect(mine.model).toMatchObject({ name: "qwen2-5-0-5b-instruct-me", scope: "me" });
    await expect(downloadModel({ ...ask, scope: "me" }, http)).rejects.toThrow("lab_name_taken");
    for (let i = 0; i < 50 && (await labModels()).some((m) => m.versions[0]!.status === "running"); i++) await new Promise((r) => setTimeout(r, 20));
    for (const m of await labModels()) await removeVersion({ ollamaUrl: "http://o.test", id: m.id, n: 1 }, http);
    expect(await labModels()).toEqual([]);
  });

  it("searches, downloads for the person, finishes, lends only when allowed, and deletes", async () => {
    const { http, ollama } = fakes();
    const found = await searchModels("qwen", http);
    expect(found[0]).toMatchObject({ repo: "Qwen/Qwen2.5-0.5B-Instruct-GGUF", license: "apache-2.0", lendable: true });
    expect(found[1]!.lendable).toBe(false);
    const files = await modelFiles("Qwen/Qwen2.5-0.5B-Instruct-GGUF", http);
    expect(files).toMatchObject({ trainBase: "Qwen/Qwen2.5-0.5B-Instruct", files: [{ quant: "Q4_K_M", bytes: 400_000_000 }] });
    const { model } = await downloadModel({ ollamaUrl: "http://ollama.test", repo: "Qwen/Qwen2.5-0.5B-Instruct-GGUF", file: "qwen2.5-0.5b-instruct-q4_k_m.gguf", name: "My Qwen" }, http);
    // The download runs in the background.
    for (let i = 0; i < 50 && (await labModels())[0]?.versions[0]?.status === "running"; i++) await new Promise((r) => setTimeout(r, 20));
    const m = (await labModels()).find((x) => x.id === model.id)!;
    expect(m).toMatchObject({ name: "my-qwen", current: 1, trainBase: "Qwen/Qwen2.5-0.5B-Instruct", versions: [{ n: 1, status: "ready", finished: true, ollama: "lab-my-qwen:v1" }] });
    expect(ollama).toEqual(["lab-my-qwen:v1", "lab-my-qwen:latest"]);
    // Not lent until the owner says so.
    expect([...(await notLent())]).toEqual(expect.arrayContaining(["lab-my-qwen:v1", "lab-my-qwen:latest"]));
    await setLend(m.id, true);
    expect((await notLent()).has("lab-my-qwen:latest")).toBe(false);
    await finishVersion({ ollamaUrl: "http://ollama.test", id: m.id, n: 1 }, http);
    await expect(downloadModel({ ollamaUrl: "http://ollama.test", repo: "Qwen/Qwen2.5-0.5B-Instruct-GGUF", file: "qwen2.5-0.5b-instruct-q4_k_m.gguf", name: "my qwen" }, http)).rejects.toThrow("lab_name_taken");
    expect(await removeVersion({ ollamaUrl: "http://ollama.test", id: m.id, n: 1 }, http)).toBeNull();
    expect(ollama).toContain("deleted lab-my-qwen:latest");
    expect(await labModels()).toEqual([]);
  });
});
