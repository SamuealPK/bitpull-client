import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { officeNow, officeRules, officeShare } from "../src/office.js";
import type { Sandbox } from "../src/sandbox.js";

/** The office's power (2026-12-17), on the computer that helps. */
describe("the office's power on a colleague's computer", () => {
  const cfg = (over: object = {}) => ({ ...defaultConfig(), office: { name: "Acme", when: "idle" as const, share: 50, ...over } });
  const safe = async () => ({ runtime: "runsc", cli: "docker", isolation: "container" }) as unknown as Sandbox;

  it("gives the share the IT people chose, never all of it", () => {
    expect(officeShare({ share: 25 }, { cpus: 8, memoryMb: 16_000 })).toEqual({ cpus: 2, memoryMb: 4000 });
    expect(officeShare({ share: 25 }, { cpus: 2, memoryMb: 8000 }).cpus).toBe(1);
  });

  it("follows the IT people's hours, also with lending to others off; pause and battery always count", () => {
    const own = { ...cfg().lending, enabled: false, containers: false, paused: true };
    expect(officeRules(own, cfg().office)).toMatchObject({ enabled: true, containers: true, paused: true, onlyOnAc: true, idleMinutes: 5, hours: null });
    expect(officeRules(own, cfg({ when: "night" }).office)).toMatchObject({ idleMinutes: 0, hours: [20, 7] });
    expect(officeRules(own, cfg({ when: "always" }).office)).toMatchObject({ idleMinutes: 0, hours: null });
  });

  it("says why it cannot help: in use, or no sandbox for other people's work", async () => {
    const yes = async () => ({ ok: true, own: true });
    expect(await officeNow({ ...cfg(), office: null })).toEqual({ ok: false, why: "off" });
    expect(await officeNow(cfg(), { allowed: async () => ({ ok: false, reason: "computer_in_use", own: true }), sandbox: safe })).toEqual({ ok: false, why: "computer_in_use" });
    expect(await officeNow(cfg(), { allowed: yes, sandbox: async () => null })).toEqual({ ok: false, why: "sandbox" });
    expect(await officeNow(cfg(), { allowed: yes, sandbox: async () => ({ ...(await safe()), sharedKernel: true }) as Sandbox })).toEqual({ ok: false, why: "sandbox" });
    expect(await officeNow(cfg(), { allowed: yes, sandbox: safe })).toEqual({ ok: true });
  });
});
