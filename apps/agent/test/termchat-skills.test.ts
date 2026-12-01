import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The terminal chat without the app: the person's skills are offered, use_skill is read here, then the answer.
const calls: { system?: string; messages: { role: string; content: string }[] }[] = [];
let replies: string[] = [];
vi.mock("../src/chats.js", () => ({
  chatTurn: vi.fn(async (_ctx: unknown, b: { system?: string; messages: { role: string; content: string }[] }) => {
    calls.push({ system: b.system, messages: b.messages });
    return { content: replies.shift() ?? "", cost: 0 };
  }),
  saveChat: vi.fn(async () => {}),
}));
vi.mock("../src/tools.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  chatModels: vi.fn(async () => ({
    own: [{ model: "mine-1", name: "Mine", available: true }],
    network: [{ model: "net-1", name: "Stranger", available: true }],
    paid: [],
    rented: [],
  })),
}));
const useSkill = vi.fn(async (_ctx: unknown, b: { name: string }) => ({ prompt: `STEPS OF ${b.name}` }));
vi.mock("../src/skillstore.js", () => ({
  skillsForModel: vi.fn(async () => "Skills (instructions for kinds of work; load one with use_skill when it fits, then follow it):\n- pdf: makes PDFs"),
  useSkill: (ctx: unknown, b: { name: string }) => useSkill(ctx, b),
}));

const { runChat } = await import("../src/termchat.js");
const ctx = { client: { me: async () => null }, config: {} } as never;

describe("terminal chat skills without the app", () => {
  const tty = process.stdin.isTTY;
  let out = "";
  beforeEach(() => {
    calls.length = 0;
    useSkill.mockClear();
    out = "";
    (process.stdin as { isTTY?: boolean }).isTTY = true;
    vi.spyOn(console, "log").mockImplementation((s: unknown) => void (out += String(s)));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
  });
  afterEach(() => {
    (process.stdin as { isTTY?: boolean }).isTTY = tty;
    vi.restoreAllMocks();
  });

  it("offers the skills to the person's own model, loads the one asked for and answers with it", async () => {
    replies = ['{"action":"use_skill","args":{"name":"pdf"}}', "Here is the PDF plan."];
    await runChat(ctx, { model: "mine-1", prompt: "make me a pdf" });
    expect(calls[0]!.system).toContain("- pdf: makes PDFs");
    expect(useSkill).toHaveBeenCalledWith(ctx, { name: "pdf" });
    expect(calls[1]!.messages.at(-1)!.content).toContain("STEPS OF pdf");
    expect(out).toContain("Here is the PDF plan.");
  });

  it("never sends the skills to a stranger's computer", async () => {
    replies = ['{"action":"use_skill","args":{"name":"pdf"}}'];
    await runChat(ctx, { model: "net-1", prompt: "make me a pdf" });
    expect(calls[0]!.system ?? "").not.toContain("pdf");
    expect(useSkill).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });
});
