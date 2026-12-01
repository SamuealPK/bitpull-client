import { describe, expect, it } from "vitest";
import { ApiError } from "../src/client.js";
import { waitForJob, type AgentContext } from "../src/tools.js";

const view = (status: string) => ({ id: "j1", keyRequests: [], kind: "inference", status, placement: "auto", cost: status === "done" ? 0.1 : null, error: null, result: null, createdAt: "", finishedAt: null });

/** A client whose answers follow a script: a view, or an error to throw. */
function ctxWith(script: (ReturnType<typeof view> | Error)[]): AgentContext {
  let i = 0;
  const client = {
    getJob: async () => {
      const step = script[Math.min(i++, script.length - 1)]!;
      if (step instanceof Error) throw step;
      return step;
    },
  };
  return { config: { boxKeys: { publicKey: "x", secretKey: "y" } }, client } as unknown as AgentContext;
}

describe("waiting for a job", () => {
  it("goes on after a slow or lost check: a rented GPU takes minutes to start", async () => {
    const ctx = ctxWith([view("queued"), new Error("The operation was aborted due to timeout"), new ApiError(502, "bad_gateway"), view("running"), view("done")]);
    const done = await waitForJob(ctx, "j1", 5_000, 1);
    expect(done.status).toBe("done");
  });

  it("stops when the server refuses", async () => {
    const ctx = ctxWith([view("queued"), new ApiError(404, "not_found")]);
    await expect(waitForJob(ctx, "j1", 5_000, 1)).rejects.toMatchObject({ code: "not_found" });
  });

  it("at the end of the wait, gives the last state it saw instead of a network error", async () => {
    const ctx = ctxWith([view("queued"), new Error("fetch failed")]);
    const last = await waitForJob(ctx, "j1", 30, 10);
    expect(last.status).toBe("queued");
  });
});
