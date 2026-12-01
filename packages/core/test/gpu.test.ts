import { describe, expect, it } from "vitest";
import { GPU_CLASSES, gpuClassOf, gpuCovers, LEGACY_GPU_CLASSES } from "../src/gpu.js";

describe("GPU classes", () => {
  it("name each kind of card, as GPU clouds price them", () => {
    const of = (name: string, memoryMb?: number) => gpuClassOf([{ name, ...(memoryMb ? { memoryMb } : {}) }]);
    expect(of("NVIDIA GeForce RTX 3060", 12288)).toBe("consumer");
    expect(of("NVIDIA RTX A5000", 24564)).toBe("high");
    expect(of("NVIDIA GeForce RTX 3090", 24576)).toBe("power");
    expect(of("NVIDIA GeForce RTX 3090 Ti", 24576)).toBe("power");
    expect(of("NVIDIA GeForce RTX 4080", 16376)).toBe("high");
    expect(of("NVIDIA GeForce RTX 4090", 24564)).toBe("ultra");
    expect(of("NVIDIA GeForce RTX 5090", 32607)).toBe("ultra");
    expect(of("NVIDIA A40", 46068)).toBe("datacenter");
    expect(of("NVIDIA L40S", 46068)).toBe("datacenter");
    expect(of("NVIDIA RTX 6000 Ada Generation", 49140)).toBe("datacenter");
    expect(of("NVIDIA A100 80GB PCIe", 81920)).toBe("a100");
    expect(of("NVIDIA RTX PRO 6000 Blackwell")).toBe("a100");
    expect(of("NVIDIA H100 PCIe", 81559)).toBe("h100");
    expect(of("NVIDIA H200", 143771)).toBe("h200");
    expect(of("AMD Instinct MI300X")).toBe("h200");
    expect(of("NVIDIA B200")).toBe("b200");
    expect(gpuClassOf([])).toBe("none");
  });

  it("never take Apple's shared memory for a data-centre card", () => {
    expect(gpuClassOf([{ name: "Apple M2 Ultra", memoryMb: 196_608, cores: 76 }])).toBe("high");
    expect(gpuClassOf([{ name: "Apple M3", cores: 10 }])).toBe("consumer");
  });

  it("run a job on its class or a better one, and keep the classes older apps know", () => {
    expect(gpuCovers("h100", "ultra")).toBe(true);
    expect(gpuCovers("ultra", "a100")).toBe(false);
    expect(gpuCovers("datacenter", "bogus")).toBe(false);
    expect(LEGACY_GPU_CLASSES.every((c) => GPU_CLASSES.includes(c))).toBe(true);
    expect(GPU_CLASSES.slice(0, 3)).toEqual(["none", "consumer", "high"]);
  });
});
