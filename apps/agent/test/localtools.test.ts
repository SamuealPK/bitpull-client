import { describe, expect, it } from "vitest";
import { claudeEvents, claudeMessages } from "../src/localapi.js";

// Tool calls on the local Claude/OpenAI-compatible endpoints (gap analysis, 2026-12-11).
describe("local API tools", () => {
  it("writes tool calls and results as text for the model", () => {
    const m = claudeMessages({
      model: "auto",
      messages: [
        { role: "user", content: "List files" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "ls", input: { dir: "." } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt b.txt" }] },
      ],
    } as never);
    expect(m[1]!.content).toBe('Called tool ls (t1) with {"dir":"."}');
    expect(m[2]!.content).toBe("Result of tool call t1:\na.txt b.txt");
  });
  it("streams a tool_use block and stops with tool_use", () => {
    const s = claudeEvents({ id: "m", model: "x", text: "", input: 1, output: 2, uses: [{ id: "toolu_1", name: "ls", input: { dir: "." } }] });
    expect(s).toContain('"type":"tool_use"');
    expect(s).toContain('"partial_json":"{\\"dir\\":\\".\\"}"');
    expect(s).toContain('"stop_reason":"tool_use"');
    expect(s).not.toContain("text_delta");
  });
});
