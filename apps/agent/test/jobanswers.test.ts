import { mkdtemp } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import type { JobView } from "../src/client.js";
import { explainJob, jobPathProblem, resultFolder, shortResult } from "../src/tools.js";

// 2026-12-08, the owner's first Blender video: what run_job and job_status say must be usable as it is.
describe("job answers in plain words", () => {
  const job = (result: unknown, status: JobView["status"] = "done"): JobView => ({ id: "j", keyRequests: [], kind: "container", status, cost: 0, error: null, result, createdAt: "", finishedAt: null });

  it("a job killed for memory is a failed job, with what to do", () => {
    const v = explainJob(job({ exitCode: 137, oomKilled: true, memoryLimitMb: 2048, stderr: "" }));
    expect(v.outcome).toBe("failed");
    expect(v.problem).toContain("2048 MB");
    expect(explainJob(job({ exitCode: 0 })).outcome).toBe("succeeded");
    expect(explainJob(job({ exitCode: 100, stderr: "s6-overlay-suexec: fatal: /run belongs to uid 0 instead of 65534" })).problem).toContain("entrypoint");
    expect(explainJob(job({ exitCode: 0, computerSleptSeconds: 480 })).problem).toContain("8 minutes");
  });

  it("explains a path that cannot be used", () => {
    expect(jobPathProblem("/work/in/pip_test.blend")).toContain('"in/scene.blend"');
  });

  it("never pastes a result file into the answer", () => {
    const big = Buffer.alloc(520_000, 1).toString("base64");
    const v = shortResult(job({ outputs: { "frame_0001.png": big, "note.txt": Buffer.from("ok").toString("base64") } }));
    const out = (v.result as { outputs: Record<string, string> }).outputs;
    expect(out["frame_0001.png"]).toMatch(/^520000 bytes/);
    expect(out["note.txt"]).toBe("ok");
  });

  it("makes a results folder inside an authorised one, and refuses one outside", async () => {
    const root = await mkdtemp(join(tmpdir(), "bp-res-"));
    const cfg = { ...defaultConfig(), folders: [root] };
    const made = await resultFolder(cfg, join(root, "output", "frames"));
    expect(made && existsSync(made)).toBe(true);
    expect(await resultFolder(cfg, join(tmpdir(), "elsewhere-bp", "x"))).toBeNull();
  });
});
