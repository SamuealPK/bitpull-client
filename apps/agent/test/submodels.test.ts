import { describe, expect, it } from "vitest";
import { allowedAlone, modelGb, pickSubModel, type SubModel } from "../src/submodels.js";

const m = (key: string, name: string, o: Partial<SubModel> = {}): SubModel => ({ key, model: key.replace(/^\w+:/, ""), name, paid: false, rented: false, placement: "auto", own: false, creditsPerMillion: 0, upTo: 0, ...o });
const paid = (key: string, name: string, creditsPerMillion: number, provider = "OpenRouter") => m(key, name, { paid: true, provider, creditsPerMillion });
const own = (model: string, name: string) => m(`own:${model}`, name, { own: true, placement: "mine" });
const main = paid("main", "Claude Opus", 100);

describe("the model of a sub-agent", () => {
  it("stays with the same provider and maker, and never costs more", () => {
    const dear = paid("paid:x", "Claude Mega", 200);
    // One provider can resell many makers: DeepSeek would be somebody new.
    const options = [main, dear, paid("paid:ds", "DeepSeek V4", 1), paid("paid:other", "Claude Haiku", 5, "Elsewhere")];
    expect(pickSubModel("light", options).key).toBe("main");
    expect(allowedAlone(dear, main, true)).toBe(false);
    expect(pickSubModel("normal", options, { models: { normal: "paid:x" } }).key).toBe("main");
  });
  it("takes the cheapest for easy parts and the best of the cheaper ones for normal parts", () => {
    const options = [main, paid("paid:h", "Claude Haiku", 10), paid("paid:s", "Claude Sonnet", 55), paid("paid:near", "Claude Near", 90)];
    expect(pickSubModel("light", options).key).toBe("paid:h");
    expect(pickSubModel("normal", options).key).toBe("paid:s");
    expect(pickSubModel("hard", options).key).toBe("main");
  });
  it("uses the person's computers only with a model big enough", () => {
    const options = [main, own("qwen3.5:4b", "Qwen 3.5 4B"), own("mystery", "Mystery"), own("qwen3.6:27b", "Qwen 3.6 27B")];
    expect(pickSubModel("normal", options).key).toBe("own:qwen3.6:27b");
    expect(pickSubModel("light", options.slice(0, 3)).key).toBe("main");
    expect(modelGb("mystery", "Mystery")).toBe(0);
    expect(modelGb("hf.co/x/Coder-30B-GGUF", "Coder 30B")).toBeCloseTo(19.5);
  });
  it("from a community model goes only to the person's computers", () => {
    const net = m("main", "Kimi");
    expect(pickSubModel("light", [net, paid("paid:h", "Kimi mini", 0.1)]).key).toBe("main");
    expect(pickSubModel("light", [net, own("gemma4:12b", "Gemma 4 12B")]).key).toBe("own:gemma4:12b");
  });
});
