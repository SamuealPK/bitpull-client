import { describe, expect, it } from "vitest";
import { answerFrom, candidates, project, stateText, toText } from "../src/clm.js";

// CLM's typed questions and head, as Contrastive-LM's schema.py and heads.py (2026-12-12).
describe("CLM", () => {
  it("writes states and options exactly as CLM was trained on", () => {
    expect(stateText("Customer: charged twice!", "Is this urgent?")).toBe("Customer: charged twice!\n\nIs this urgent?");
    expect(toText({ a: 1, b: { c: true } })).toBe("a: 1\n\nb:\n  c: true");
    expect(toText(["x", { y: 2 }])).toBe("- x\n-\n  y: 2");
    expect(candidates({ type: "noul", instructions: "Is this urgent?" }).texts).toEqual(["false: No. This is false: Is this urgent?", "true: Yes. This is true: Is this urgent?"]);
    expect(candidates({ type: "choice", criteria: { billing: "Charges, invoices", technical: "" } }).texts).toEqual(["Charges, invoices", "technical"]);
    expect(candidates({ type: "score", criteria: ["Calm", "Angry"] })).toEqual({ keys: ["0", "1"], texts: ["Calm", "Angry"] });
  });

  it("turns scaled cosines into answers", () => {
    const yes = answerFrom({ type: "noul", instructions: "q" }, ["false", "true"], [0, 2]);
    expect(yes.type === "noul" && yes.noul).toBeCloseTo(1 / (1 + Math.exp(-2)), 6);
    const ch = answerFrom({ type: "choice", criteria: { a: "", b: "" } }, ["a", "b"], [3, 1]);
    expect(ch).toMatchObject({ type: "choice", choice: "a" });
    const sc = answerFrom({ type: "score", criteria: ["low", "mid", "high"] }, ["0", "1", "2"], [0, 0, 0]);
    expect(sc.type === "score" && sc.score).toBeCloseTo(1, 6);
  });

  it("computes a head: linear, GELU, LayerNorm, linear, unit length", () => {
    const L = (out: number, inp: number, v: number) => ({ w: new Float32Array(out * inp).fill(v), b: new Float32Array(out), out, in: inp });
    const net = { inp: L(3, 4, 0.5), hidden: [L(3, 3, 1)], norms: [{ w: new Float32Array([1, 1, 1]), b: new Float32Array([0, 1, 0]) }], out: L(2, 3, 1), layernorm: true, residual: false };
    const z = project(net, new Float32Array([1, 2, 3, 4]));
    expect(Math.hypot(...z)).toBeCloseTo(1, 5);
    expect(z[0]).toBeCloseTo(z[1]!, 6);
  });
});
