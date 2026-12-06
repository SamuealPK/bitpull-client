import { describe, expect, it } from "vitest";
import { inferenceSlots } from "../src/hardware.js";

describe("questions answered at once when lending (2026-12-06)", () => {
  it("follows the card's memory, or the shared memory on Apple silicon; one without a card", () => {
    expect(inferenceSlots({ gpus: [], memoryMb: 16_384 }, "linux", "x64")).toBe(1);
    expect(inferenceSlots({ gpus: [{ name: "RTX 3060", memoryMb: 12_288 }], memoryMb: 32_768 }, "win32", "x64")).toBe(2);
    expect(inferenceSlots({ gpus: [{ name: "RTX 4090", memoryMb: 24_576 }], memoryMb: 65_536 }, "linux", "x64")).toBe(4);
    expect(inferenceSlots({ gpus: [{ name: "GTX 1650", memoryMb: 4096 }], memoryMb: 8192 }, "win32", "x64")).toBe(1);
    expect(inferenceSlots({ gpus: [{ name: "Apple M2" }], memoryMb: 16_384 }, "darwin", "arm64")).toBe(1);
    expect(inferenceSlots({ gpus: [{ name: "Apple M3 Max" }], memoryMb: 65_536 }, "darwin", "arm64")).toBe(4);
  });
});
