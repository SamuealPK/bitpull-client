import { describe, expect, it } from "vitest";
import { runEditor, sshConnections } from "../src/cloudeditor.js";

describe("the machine for VS Code or Cursor", () => {
  it("counts only open connections to its own SSH", () => {
    const line = (local: string, state: string) => `   0: 0100007F:${local} 0100007F:C350 ${state} 00000000:00000000`;
    expect(sshConnections(["  sl  local_address rem_address   st", line("0016", "01"), line("0016", "0A"), line("1F90", "01"), line("0016", "06"), ""].join("\n"))).toBe(1);
    expect(sshConnections("")).toBe(0);
  });

  it("says when nobody is connected, tells a failed save once, and saves before it stops", async () => {
    const beats: any[] = [];
    let syncs = 0;
    const people = [1, 1, 0, 0];
    await runEditor({
      cloud: async (_m, _p, b) => { beats.push(b); return { stop: beats.length === 4 }; },
      sync: async () => (++syncs < 3 ? { state: "error", error: "offline" } : { state: "same" }),
      connected: async () => people[beats.length]!,
      beatMs: 1,
    });
    expect(beats.map((b) => b.status)).toEqual(["running", "running", "waiting", "waiting"]);
    expect(beats.filter((b) => b.events)).toHaveLength(1);
    expect(syncs).toBe(5);
  });
});
