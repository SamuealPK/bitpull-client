import { mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishVersion, labModels, labTasks, resumeLab, runLogged, stopLab, labRoot, saveModels, setLend, trainElsewhere, type LabModel } from "../src/modellab.js";
import { cardFor, installedWithWeights, KAGGLE_UNFILTER, measured, startUnfilter, UNFILTER_SCRIPT, unfilterPlaces, weightsOf } from "../src/unfilter.js";

const SIZES: Record<string, number> = { "Qwen/Qwen3.5-4B": 9_000_000_000, "big/model": 60_000_000_000 };
/** Hugging Face and Ollama. */
const http = (async (url: string | URL) => {
  const u = String(url);
  const repo = /api\/models\/([\w.-]+\/[\w.-]+)/.exec(u)?.[1];
  const json = (v: unknown) => new Response(JSON.stringify(v));
  if (u.endsWith("/api/tags")) return json({ models: [{ name: "qwen3.5:4b" }, { name: "mine:latest" }] });
  if (repo && u.includes("/tree/")) return json([{ type: "file", path: "model.safetensors", lfs: { oid: "a".repeat(64), size: SIZES[repo] } }]);
  if (repo) return json({ sha: "b".repeat(40), gated: false });
  return new Response("{}", { status: 200 });
}) as typeof fetch;
const ctx = (over: Record<string, unknown> = {}) => ({
  config: { ollamaUrl: "http://ollama.test", nodeId: "n1" } as Record<string, unknown>,
  save: async () => undefined,
  client: { me: async () => ({ nodes: [] }), rentedTrainQuote: async () => ({ available: true, creditsPerHour: 40 }), teams: async () => ({ teams: [] }), ...over },
}) as never as Parameters<typeof startUnfilter>[0];
const model = (over: Partial<LabModel> = {}): LabModel => ({ id: "m1", name: "big", repo: "big/model-GGUF", file: "x.gguf", trainBase: "big/model", license: "mit", scope: "me", lend: false, current: 1, createdAt: "", versions: [{ n: 1, kind: "download", at: "", ollama: "lab-big:v1", status: "ready", finished: true, place: "mine" }], ...over });

beforeEach(() => void vi.stubGlobal("fetch", http));
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(labRoot(), { recursive: true, force: true });
});

describe("models without refusals", () => {
  it("runs the same script as the training image, with no question left to the screen", () => {
    expect(UNFILTER_SCRIPT).toBe(readFileSync(join(__dirname, "../../../scripts/trainer/unfilter.py"), "utf8"));
    expect(KAGGLE_UNFILTER).toContain("heretic-llm==2.1.0");
    for (const set of ["trial_index", "model_action", "export_strategy", "checkpoint_action", "save_directory"]) expect(UNFILTER_SCRIPT).toContain(set);
    expect(measured('x\nBITPULL result {"refusals": "3/100", "refusalsBefore": "97/100", "change": 0.12, "tries": 100}')).toEqual({ refusals: "3/100", before: "97/100", change: 0.12 });
    expect(measured("nothing")).toEqual({});
    expect(cardFor(1e9).gpu).toBe("consumer");
    expect(cardFor(30e9).gpu).toBe("datacenter");
  });

  it("offers the button to what has open weights, the catalogue's models included", async () => {
    expect((await installedWithWeights("http://ollama.test")).map((m) => m.id)).toEqual(["qwen3.5:4b"]);
    expect(weightsOf({ file: "x.gguf", repo: "a/b-GGUF", trainBase: "a/b" })).toBe("a/b");
    expect(weightsOf({ file: "(safetensors for MLX)", repo: "a/b", trainBase: null })).toBe("a/b");
    expect(weightsOf({ file: "(safetensors for MLX)", repo: "mlx-community/b-4bit", trainBase: "a/b" })).toBe("a/b");
  });

  it("says where it can run and why not elsewhere; the first that can is proposed", async () => {
    const r = await unfilterPlaces(ctx(), "qwen3.5:4b", { hasNvidia: true, vramMb: 24_000, freeDiskBytes: 3e9 });
    const by = Object.fromEntries(r.places.map((p) => [p.place, p]));
    expect(by.mine!.ok).toBe(false);
    expect(["disk", "memory"]).toContain(by.mine!.why);
    expect(by.kaggle).toMatchObject({ ok: false, why: "connect" });
    expect(by.rented).toMatchObject({ ok: true, creditsPerHour: 40 });
    expect(by.network).toBeUndefined();
    expect(r.places[0]!.place).toBe("rented");
    expect(r.accepted).toBe(false);
    const net = await unfilterPlaces(ctx({ me: async () => ({ nodes: [{ id: "n2", inNetwork: true, online: true, capacity: { containerGpu: true, gpu: "power", memoryMb: 64_000, diskMb: 200_000 } }] }) }), "qwen3.5:4b", { hasNvidia: false, freeDiskBytes: 3e9 });
    expect(net.places[0]).toMatchObject({ place: "network", ok: true });
    // A card too small for the model: said now, not after hours of waiting.
    const small = await unfilterPlaces(ctx({ me: async () => ({ nodes: [{ id: "n2", inNetwork: true, online: true, capacity: { containerGpu: true, gpu: "consumer", memoryMb: 4000, diskMb: 200_000 } }] }) }), "qwen3.5:4b", { hasNvidia: false, freeDiskBytes: 3e9 });
    expect(small.places.find((p) => p.place === "network")).toMatchObject({ ok: false, why: "memory" });
  });

  it("starts only after the person's yes, and what comes out is never lent", async () => {
    await saveModels([model()]);
    await expect(startUnfilter(ctx(), { id: "m1", place: "rented" }, { hasNvidia: false })).rejects.toThrow("lab_unfilter_accept");
    expect((await labModels())[0]!.versions).toHaveLength(1);
    await saveModels([model({ current: 2, versions: [...model().versions, { n: 2, kind: "unfilter", at: "", ollama: "lab-big:v2", status: "ready", finished: true, place: "rented", unfiltered: { refusals: "2/100" } }] })]);
    await expect(setLend("m1", true, true)).rejects.toThrow("lab_unfilter_no_lend");
    // Lent before, then the version without refusals becomes the current one: no longer lent.
    await saveModels([{ ...(await labModels())[0]!, current: 1, lend: true }]);
    expect((await finishVersion({ ollamaUrl: "http://ollama.test", id: "m1", n: 2 }, http)).lend).toBe(false);
  });

  it("a trained model: only where what it learned is, or with the training itself; never on other people's computers", async () => {
    const trained = model({ current: 2, versions: [...model().versions, { n: 2, kind: "train", at: "", ollama: "lab-big:v2", status: "ready", finished: true, place: "community" }] });
    await saveModels([trained]);
    await expect(unfilterPlaces(ctx(), "m1", { hasNvidia: true })).rejects.toThrow("lab_unfilter_trained_elsewhere");
    await mkdir(join(labRoot(), "m1", "v2", "adapter"), { recursive: true });
    await writeFile(join(labRoot(), "m1", "v2", "adapter", "a"), "");
    expect((await unfilterPlaces(ctx(), "m1", { hasNvidia: true })).places.map((p) => p.place)).toEqual(["mine"]);
    const rows = Array.from({ length: 12 }, () => '{"text":"x"}').join("\n");
    await expect(trainElsewhere(ctx(), { id: "m1", dataText: rows, place: "community", unfilter: true })).rejects.toThrow("lab_unfilter_not_there");
  });

  it("after BitPull was closed: work on another computer is followed again, what ran here is said to be interrupted; Stop ends it anywhere", async () => {
    const v = (over: object) => ({ n: 2, kind: "unfilter" as const, at: "", ollama: null, status: "running" as const, finished: false, place: "mine" as const, unfiltered: {}, ...over });
    await saveModels([model({ id: "here", name: "here", versions: [...model().versions, v({})] }), model({ id: "far", name: "far", versions: [...model().versions, v({ place: "rented", log: ["job j9"] })] })]);
    const canceled: string[] = [];
    let status = "running";
    const c = ctx({ getJob: async (id: string) => ({ id, status }), cancelJob: async (id: string) => (canceled.push(id), (status = "canceled"), {}) });
    await resumeLab(c);
    const find = async (id: string) => (await labModels()).find((m) => m.id === id)!.versions[1]!;
    expect(await find("here")).toMatchObject({ status: "failed", error: "lab_interrupted" });
    expect((await find("far")).status).toBe("running");
    expect(labTasks().some((t) => t.model === "far" && t.state === "running")).toBe(true);
    expect(await stopLab(c, "far")).toEqual({ stopped: true });
    expect(canceled).toEqual(["j9"]);
  });

  it.skipIf(process.platform === "win32")("Stop ends the programs a step has started too", async () => {
    const t0 = Date.now();
    await expect(runLogged("sh", ["-c", "sleep 30 & wait"], process.cwd(), () => undefined, {}, () => Date.now() - t0 > 300)).rejects.toThrow("lab_stopped");
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});
