import { describe, expect, it, vi } from "vitest";
import { READY_FOR_MS, RentedStarts } from "../src/rentedstart.js";
import type { AgentContext } from "../src/tools.js";

// No real coordinator, no RunPod: the question is a mock, and so is the job's cancellation.
function setup() {
  const cancelJob = vi.fn(async () => ({ ok: true as const }));
  const ctx = { client: { cancelJob } } as unknown as AgentContext;
  let finish!: (v: unknown) => void;
  let fail!: (e: Error) => void;
  let input: any;
  const ask = vi.fn((_ctx: AgentContext, i: any) => {
    input = i;
    return new Promise((res, rej) => {
      finish = res;
      fail = rej;
    });
  });
  let now = 1_000_000;
  const starts = new RentedStarts(ctx, ask as any, () => now);
  return { starts, ask, cancelJob, input: () => input, finish: (v?: unknown) => finish(v), fail: (e: Error) => fail(e), tick: (ms: number) => (now += ms) };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("rented GPUs started from the picker", () => {
  it("asks a one-token question on a rented GPU, follows its start and is ready when it answers", async () => {
    const s = setup();
    expect(s.starts.start("qwen3:32b").state).toBe("starting");
    expect(s.input()).toMatchObject({ model: "qwen3:32b", rented: true, maxTokens: 1 });
    s.input().onStartup({ machine: "starting", phases: [{ phase: "model", state: "active", percent: 40, estimated: false, secondsLeft: 90 }], percent: 55, secondsLeft: 120, withVolume: false });
    expect(s.starts.status().models[0]!.startup!.percent).toBe(55);
    // Asked again while starting: nothing new is paid.
    s.starts.start("qwen3:32b");
    expect(s.ask).toHaveBeenCalledTimes(1);
    s.finish({ content: "OK" });
    await flush();
    const m = s.starts.status().models[0]!;
    expect(m.state).toBe("ready");
    expect(m.startup).toBeUndefined();
    s.starts.start("qwen3:32b");
    expect(s.ask).toHaveBeenCalledTimes(1);
    // After a while the server's list says whether the machine is still on.
    s.tick(READY_FOR_MS + 1);
    expect(s.starts.status().models).toEqual([]);
  });

  it("stop cancels the start's job, even one still being sent, and a late answer does not undo it", async () => {
    const s = setup();
    s.starts.start("llama3.3:70b");
    expect((await s.starts.stop("llama3.3:70b")).state).toBe("stopped");
    expect(s.cancelJob).not.toHaveBeenCalled();
    s.input().onJob("job-1");
    expect(s.cancelJob).toHaveBeenCalledWith("job-1");
    s.fail(new Error("Model job canceled"));
    await flush();
    expect(s.starts.status().models[0]!.state).toBe("stopped");

    const t = setup();
    t.starts.start("gemma3:27b");
    t.input().onJob("job-2");
    await t.starts.stop("gemma3:27b");
    expect(t.cancelJob).toHaveBeenCalledWith("job-2");
  });

  it("says why a start failed, and a new pick tries again", async () => {
    const s = setup();
    s.starts.start("phi4:14b");
    s.fail(new Error("Rented GPUs cost BitPull real money, so they take bought credits only"));
    await flush();
    expect(s.starts.status().models[0]).toMatchObject({ state: "failed", error: expect.stringContaining("bought credits") });
    expect(s.starts.start("phi4:14b").state).toBe("starting");
    expect(s.ask).toHaveBeenCalledTimes(2);
  });

  it("refuses an empty model name", () => {
    expect(() => setup().starts.start("  ")).toThrow();
  });
});
