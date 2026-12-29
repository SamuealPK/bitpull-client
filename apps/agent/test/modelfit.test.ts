import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discover, fitOf, pickFile, roomOf } from "../src/modelfit.js";

const mem = (gb: number, card = 0) => ({ memoryMb: gb * 1024, gpus: card ? [{ name: "NVIDIA GeForce RTX 4090", memoryMb: card * 1024 }] : [] });
const f = (quant: string | null, gb: number, file = `m-${quant}.gguf`) => ({ file, quant, bytes: gb * 1e9 });

describe("the Models tab picks for the person", () => {
  it("says whether a model runs well, slowly or not at all on this computer", () => {
    const mac8 = roomOf(mem(8), "darwin", "arm64");
    expect(fitOf(3.4e9, mac8)).toBe("good");
    expect(fitOf(6.6e9, mac8)).toBe("big");
    // A card holds it whole: good. Only with the computer's memory: slow.
    const pc = roomOf(mem(64, 24), "win32", "x64");
    expect(fitOf(18e9, pc)).toBe("good");
    expect(fitOf(30e9, pc)).toBe("slow");
    // No card: a lot of memory does not make a large model fast.
    const plain = roomOf(mem(64), "linux", "x64");
    expect(fitOf(3.4e9, plain)).toBe("good");
    expect(fitOf(18e9, plain)).toBe("slow");
    expect(fitOf(60e9, plain)).toBe("big");
  });

  it("chooses the 4-bit file, a smaller one when that does not fit, and none rather than one that will not start", () => {
    const room = roomOf(mem(16), "darwin", "arm64");
    expect(pickFile([f("Q2_K", 3), f("Q4_K_M", 5), f("Q8_0", 9), f("F16", 16)], room)).toMatchObject({ quant: "Q4_K_M", fit: "good" });
    expect(pickFile([f("Q2_K", 7), f("Q3_K_M", 8.5), f("Q4_K_M", 12)], room)?.quant).toBe("Q3_K_M");
    expect(pickFile([f("Q4_K_M", 40), f("Q2_K", 25)], room)).toBeNull();
    // A part of a split model is not a model; a file of unknown size is not chosen.
    expect(pickFile([f("Q4_K_M", 4, "x-Q4_K_M-00001-of-00003.gguf"), f("Q5_K_M", 0)], room)).toBeNull();
  });

  it("lists what suits this computer first, with Ollama off too", async () => {
    const off = (async () => { throw new Error("off"); }) as unknown as typeof fetch;
    const r = await discover("http://127.0.0.1:1", off);
    expect(r.ollama).toBe(false);
    expect(r.models.length).toBeGreaterThan(5);
    const order = ["good", "slow", "big"];
    const seen = r.models.map((m) => order.indexOf(m.fit));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(r.models.every((m) => m.chat || m.vision)).toBe(true);
  });

  it("has every text the page asks for, and never sends the person to a hidden button", () => {
    const page = readFileSync(join(__dirname, "../ui/modellab.js"), "utf8");
    const en = JSON.parse(readFileSync(join(__dirname, "../ui/i18n/en.json"), "utf8")) as Record<string, string>;
    const keys = [...page.matchAll(/\bt\("([a-z][\w.]+)"/g), ...page.matchAll(/data-tip="(tip\.[\w.]+)"/g)].map((m) => m[1]!);
    expect(keys.length).toBeGreaterThan(80);
    expect(keys.filter((k) => !en[k])).toEqual([]);
    for (const w of ["group", "base", "done"]) expect(en[`lm.why.${w}`]).toBeTruthy();
    for (const w of ["download", "train", "unfilter"]) expect(en[`lm.work.${w}`]).toBeTruthy();
  });
});
