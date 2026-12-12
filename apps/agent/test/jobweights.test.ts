import { describe, expect, it } from "vitest";
import { gitBlobSha1, neededWeightFile, weightsFrom, weightsVolume } from "../src/jobweights.js";
import { baseWeights, gpuFor } from "../src/modellab.js";
import { sandboxArgs, type Sandbox } from "../src/sandbox.js";

// Training on other computers (2026-12-12): the base model a job asks for, checked before a byte is downloaded.
const ok = { repo: "Qwen/Qwen2.5-0.5B-Instruct", revision: "a".repeat(40), files: [{ path: "model.safetensors", bytes: 1000, sha256: "b".repeat(64) }, { path: "config.json", bytes: 10, sha1: "c".repeat(40) }] };

describe("a training job's base model", () => {
  it("accepts only Hugging Face repos at a commit, safe paths and fingerprinted files", () => {
    expect(weightsFrom(ok)).toEqual(ok);
    expect(weightsFrom(undefined)).toBeUndefined();
    for (const bad of [
      { ...ok, repo: "../etc" },
      { ...ok, revision: "main" },
      { ...ok, files: [{ path: "../../.ssh/id_rsa", bytes: 1, sha256: "b".repeat(64) }] },
      { ...ok, files: [{ path: "/abs", bytes: 1, sha256: "b".repeat(64) }] },
      { ...ok, files: [{ path: "x.bin", bytes: 1 }] },
      { ...ok, files: [{ path: "x.bin", bytes: 200e9, sha256: "b".repeat(64) }] },
    ]) expect(() => weightsFrom(bad)).toThrow(/bad_job/);
    expect(weightsVolume(ok)).toMatch(/^bitpull-weights-[0-9a-f]{20}$/);
  });

  it("fingerprints small files as git does, and picks what training needs", () => {
    // git hash-object of "hello\n"
    expect(gitBlobSha1(Buffer.from("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
    expect(neededWeightFile("model-00001-of-00002.safetensors", true)).toBe(true);
    expect(neededWeightFile("model.safetensors.index.json", true)).toBe(true);
    expect(neededWeightFile("tokenizer.json", true)).toBe(true);
    expect(neededWeightFile("pytorch_model.bin", true)).toBe(false);
    expect(neededWeightFile("pytorch_model.bin", false)).toBe(true);
    expect(neededWeightFile("README.md", true)).toBe(false);
    expect(neededWeightFile("onnx/model.onnx", true)).toBe(false);
  });

  it("mounts the model read-only at /weights, and only a volume BitPull named", () => {
    const sb = { cli: "docker", runtime: "runc", isolation: "container" } as unknown as Sandbox;
    const spec = { image: "ghcr.io/samuealpk/bitpull-trainer:0.78.1", command: ["sh", "/opt/bitpull/train.sh"], cpus: 4, memoryMb: 16384, gpu: "none" };
    const args = sandboxArgs(sb, "job", "/w", { ...spec, weightsVolume: weightsVolume(ok) });
    expect(args).toContain(`${weightsVolume(ok)}:/weights:ro`);
    expect(args).toContain("none");
    expect(sandboxArgs(sb, "job", "/w", { ...spec, weightsVolume: "/etc:/x" }).join(" ")).not.toContain("/weights");
  });

  it("lists a base model's files at its commit and sizes the card it needs", async () => {
    const http = (async (url: string) => {
      if (url.endsWith("/api/models/Qwen/Qwen2.5-7B-Instruct")) return new Response(JSON.stringify({ sha: "d".repeat(40) }));
      if (url.includes("/tree/")) return new Response(JSON.stringify([
        { type: "file", path: "model-00001-of-00002.safetensors", size: 135, lfs: { oid: "e".repeat(64), size: 8e9 } },
        { type: "file", path: "model-00002-of-00002.safetensors", size: 135, lfs: { oid: "f".repeat(64), size: 7.2e9 } },
        { type: "file", path: "config.json", size: 600, oid: "1".repeat(40) },
        { type: "file", path: "README.md", size: 900, oid: "2".repeat(40) },
      ]));
      if (url.endsWith("/api/models/meta-llama/Llama-3.1-8B")) return new Response(JSON.stringify({ sha: "d".repeat(40), gated: "manual" }));
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const w = await baseWeights("Qwen/Qwen2.5-7B-Instruct", http);
    expect(w.files.map((f) => f.path)).toEqual(["model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors", "config.json"]);
    expect(w.revision).toBe("d".repeat(40));
    // Layer streaming: a 7B model trains on any card from 4 GB, a 70B one on a 16 GB card.
    expect(gpuFor(w.bytes)).toMatchObject({ gpu: "consumer", stream: true });
    expect(gpuFor(1e9)).toMatchObject({ gpu: "consumer", stream: false });
    expect(gpuFor(140e9).gpu).toBe("high");
    expect(gpuFor(300e9).gpu).toBe("power");
    // Without streaming the whole base must fit on the card.
    expect(gpuFor(w.bytes, false).gpu).toBe("high");
    expect(gpuFor(140e9, false).gpu).toBe("a100");
    // A model behind an approval on Hugging Face needs the person's own token (kept on their computer).
    await expect(baseWeights("meta-llama/Llama-3.1-8B", http)).rejects.toThrow("lab_needs_hf_token");
  });
});
