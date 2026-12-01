import { describe, expect, it } from "vitest";
import { startDocker } from "../src/setup.js";

/** A fake `docker version`: answers once `up()` says the engine runs. */
const fake = (up: () => boolean) =>
  (async () => (up() ? { stdout: "28.1.1\n", stderr: "" } : Promise.reject(new Error("Cannot connect to the Docker daemon")))) as never;

describe("starting Docker says whether its engine really runs", () => {
  it("already running: nothing to do", async () => {
    let launched = 0;
    const r = await startDocker({ run: fake(() => true), launch: () => void launched++, firstWait: 10, restartWait: 10 });
    expect(r).toMatchObject({ running: true, restarted: false });
    expect(launched).toBe(0);
  });

  it("stuck with its window open (owner's Mac, 2026-11-28): restarted, then running", async () => {
    let restarted = false;
    const r = await startDocker({ run: fake(() => restarted), launch: () => undefined, restart: async () => void (restarted = true), firstWait: 10, restartWait: 50 });
    expect(r).toMatchObject({ running: true, restarted: true });
  });

  it("never answers: says so, never 'started'", async () => {
    const r = await startDocker({ run: fake(() => false), launch: () => undefined, restart: async () => undefined, firstWait: 10, restartWait: 10 });
    expect(r.running).toBe(false);
    expect(r.detail).toContain("did not start");
  });
});
