import { describe, expect, it } from "vitest";
import { longerContexts } from "../src/group.js";

// Longer group contexts where memory allows (gap analysis, 2026-12-11).
describe("longer group contexts", () => {
  it("tries 64k and 32k only when the extra memory fits beyond this computer's part", () => {
    // A 40 GB model all on this computer: 64k needs ~20 GB more, 32k ~10 GB.
    expect(longerContexts(40, 40, 70)).toEqual([65_536, 32_768]);
    expect(longerContexts(40, 40, 55)).toEqual([32_768]);
    expect(longerContexts(40, 40, 45)).toEqual([]);
    // Half the model here: half the extra memory.
    expect(longerContexts(40, 20, 28)).toEqual([32_768]);
    expect(longerContexts(0, 0, 100)).toEqual([]);
  });
});
