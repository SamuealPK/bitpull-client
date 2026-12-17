import { mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bitpullHome } from "../src/config.js";
import { ProjectManager, type ProjectOptions } from "../src/projects.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const saved = () => readdirSync(join(bitpullHome(), "projects", "sessions"), { withFileTypes: false } as never).filter((f: string) => f.endsWith(".json")).sort();
/** Saving waits a moment after the last change: under load, a while longer. */
/** GitHub's runners are much slower than a laptop: the same waits, longer there. */
const factor = process.env.CI ? 4 : 1;
async function eventually(check: () => boolean, ms = 15_000 * factor) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
    try { if (check()) return; } catch { /* not there yet */ }
  }
  throw new Error("timed out");
}
async function until(pm: ProjectManager, id: string, statuses: string[]) {
  for (let i = 0; i < 1000 * factor; i++) {
    const v = (await pm.state({ id })) as { status: string };
    if (statuses.includes(v.status)) return v;
    await wait(15);
  }
  throw new Error("stuck");
}

describe("agents kept across restarts of the app", () => {
  it("come back with their history; a background agent that was working goes on by itself", { timeout: 60_000 * factor }, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-persist-")));
    const ctx = { config: { folders: [root], lending: { sandbox: "auto" } }, client: {} } as never;
    let slow: (() => void) | null = null;
    const replies: ProjectOptions["model"] = async (r) => {
      const last = r.messages.at(-1)!.content;
      if (last.includes("hang")) await new Promise<void>((ok) => (slow = ok));
      return { content: last.includes("restarted") ? '{"action":"done","message":"went on"}' : '{"action":"done","message":"first"}' };
    };
    const opts = { model: replies, modelInfo: async () => ({ size: "small" as const, creditsPerMillion: 1 }), persist: true, notify: () => {}, keepAwake: () => () => {} };
    const a = new ProjectManager(ctx, opts);
    const quiet = (await a.open({ folder: root, model: "m", placement: "mine", mode: "edits" })) as { id: string };
    await a.send({ id: quiet.id, text: "hello" });
    await until(a, quiet.id, ["done"]);
    const bg = (await a.open({ folder: root, model: "m", placement: "mine", mode: "edits", background: true })) as { id: string };
    await a.send({ id: bg.id, text: "hang here" });
    await eventually(() => saved().length === 2);
    expect(saved()).toEqual([`${bg.id}.json`, `${quiet.id}.json`].sort());

    // The app restarts: the old one is gone (it writes nothing more), a new manager reads them back.
    (a as unknown as { persist: boolean }).persist = false;
    const b = new ProjectManager(ctx, opts);
    expect(await b.restoreSaved()).toBe(2);
    const back = (await b.state({ id: quiet.id })) as { status: string; events: { kind: string; text?: string; code?: string }[] };
    expect(back.status).toBe("done");
    expect(back.events.some((e) => e.kind === "assistant" && e.text === "first")).toBe(true);
    expect(back.events.some((e) => e.code === "restarted")).toBe(true);
    const goes = (await until(b, bg.id, ["done"])) as unknown as { events: { kind: string; text?: string }[] };
    expect(goes.events.some((e) => e.kind === "assistant" && e.text === "went on")).toBe(true);
    // Closed: forgotten on disk too.
    await b.close({ id: quiet.id });
    await b.close({ id: bg.id });
    (slow as (() => void) | null)?.();
    await eventually(() => saved().length === 0);
  });

  it("the terminal puts conversations away and goes on with one later, apart from the app's", { timeout: 60_000 * factor }, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bp-resume-")));
    const other = realpathSync(mkdtempSync(join(tmpdir(), "bp-resume-")));
    const savedIn = join(mkdtempSync(join(tmpdir(), "bp-resume-")), "terminal-agents");
    const ctx = { config: { folders: [root, other], lending: { sandbox: "auto" } }, client: {} } as never;
    const seen: string[][] = [];
    const opts: ProjectOptions = { model: async (r) => (seen.push(r.messages.map((m) => m.content)), { content: '{"action":"done","message":"ok"}' }), modelInfo: async () => ({ size: "small" as const, creditsPerMillion: 1 }), persist: true, savedIn, notify: () => {}, keepAwake: () => () => {} };
    const a = new ProjectManager(ctx, opts);
    const open = async (folder: string, text?: string) => {
      const s = (await a.open({ folder, model: "m", placement: "mine", mode: "edits" })) as { id: string };
      if (text) { await a.send({ id: s.id, text }); await until(a, s.id, ["done"]); }
      await a.leave({ id: s.id });
      return s.id;
    };
    const first = await open(root, "remember the blue door");
    await open(other, "elsewhere");
    // Opened and left without a word: nothing to keep.
    await open(root);
    const b = new ProjectManager(ctx, opts);
    const list = await b.listSaved(root);
    expect(list.map((x) => x.id)).toEqual([first]);
    expect(list[0]).toMatchObject({ own: true, model: "m" });
    expect((await b.resumeSaved(first)).id).toBe(first);
    await b.send({ id: first, text: "which door?" });
    await until(b, first, ["done"]);
    expect(seen.at(-1)!.join("\n")).toContain("remember the blue door");
    await expect(b.resumeSaved("../../config")).rejects.toThrow("agent_not_found");
    // Only the latest stay.
    await b.leave({ id: first }, 1);
    expect(readdirSync(savedIn).filter((f) => f.endsWith(".json"))).toEqual([`${first}.json`]);
  });
});
