import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The owner's report (2026-12-24): widening the agent's column in Projects pushed its text out of the window. */
const src = readFileSync(new URL("../ui/ide.js", import.meta.url), "utf8");
const body = src.slice(src.indexOf("  function fitColumns("), src.indexOf("  /** With the preview open the middle"));
const fitColumns = new Function(`${body}; return fitColumns;`)() as (L: object, width: number, edit: number) => { side: number; agent: number; panelWide: number };
const L = { side: 260, agent: 380, panelWide: 420, sideOpen: true, agentOpen: true, panelOpen: true, panelPos: "bottom", panelMax: false };

describe("Projects: the columns", () => {
  it("never go past the window, whatever width was asked", () => {
    for (const width of [900, 1000, 1280, 1512, 2560])
      for (const agent of [180, 380, 900, 5000])
        for (const side of [170, 700])
          for (const panelPos of ["bottom", "left"]) {
            const w = fitColumns({ ...L, agent, side, panelPos }, width, 200);
            expect(w.side + w.agent + w.panelWide + 200 + 12).toBeLessThanOrEqual(width);
            expect(w.agent).toBeGreaterThanOrEqual(180);
          }
  });
  it("are as asked when there is room, also wider than the 900 pixels of before", () => {
    expect(fitColumns(L, 1512, 200)).toEqual({ side: 260, agent: 380, panelWide: 0 });
    expect(fitColumns({ ...L, agent: 1400 }, 2560, 200).agent).toBe(1400);
    expect(fitColumns({ ...L, agentOpen: false, sideOpen: false }, 1512, 200)).toEqual({ side: 0, agent: 0, panelWide: 0 });
  });
});

describe("no question on what the person already chose", () => {
  it("a new agent, its mode and Git with AI never ask whether the content may leave", () => {
    expect(src).not.toMatch(/remoteOk|pj\.auto\.confirm|ide\.remote\.title/);
    expect(readFileSync(new URL("../ui/vscode-bridge/extension.js", import.meta.url), "utf8")).not.toContain("vsx.remote");
    expect(readFileSync(new URL("../src/termcode.ts", import.meta.url), "utf8")).not.toContain("leave this computer");
  });
});

describe("each project keeps its own arrangement", () => {
  const code = src.slice(src.indexOf('  const OWN = ["side"'), src.indexOf("  const narrow = () =>"));
  /** The page around it, as small as it can be. */
  const page = (saved: Record<string, unknown> = {}) =>
    new Function("saved", `
      let folder = ""; const PHONE = false; const layoutState = { side: 260, agent: 380, panel: 240, panelWide: 420, sideOpen: true, agentOpen: true, panelOpen: false, panelMax: false, sideView: "files", panelPos: "bottom" };
      const store = { get: (k, d) => (k in saved ? structuredClone(saved[k]) : d), set: (k, v) => { saved[k] = structuredClone(v); } };
      const pv = { open: false }; const document = { querySelectorAll: () => [] };
      const previewShow = (on) => { pv.open = on; keepArrangement({ pv: on }); }, previewWidth = () => {}, showBottom = () => {}, renderActivity = () => {}, layout = () => keepArrangement();
      ${code}
      return { go: (f) => { folder = f; arrange(f); }, pv, L: layoutState, layout, previewShow, saved };`)(saved) as {
      go: (f: string) => void; pv: { open: boolean }; L: Record<string, unknown>; layout: () => void; previewShow: (on: boolean) => void; saved: Record<string, any>;
    };

  it("the preview and terminal opened in one are not open in another, and are back on return", () => {
    const p = page({ layouts: {} });
    p.go("/moto");
    p.previewShow(true);
    Object.assign(p.L, { panelOpen: true, agent: 700, panelPos: "right" });
    p.layout();
    p.go("/bitpull");
    expect([p.pv.open, p.L.panelOpen, p.L.agent, p.L.panelPos]).toEqual([false, false, 380, "right"]);
    p.L.agentOpen = false;
    p.layout();
    p.go("/moto");
    expect([p.pv.open, p.L.panelOpen, p.L.agent, p.L.agentOpen]).toEqual([true, true, 700, true]);
    p.go("/bitpull");
    expect([p.pv.open, p.L.agentOpen]).toEqual([false, false]);
  });
  it("the update leaves the project in use as it was, and at most 60 are kept", () => {
    const p = page({ pvOpen: true });
    p.L.agent = 500;
    p.go("/moto");
    expect([p.pv.open, p.L.agent]).toEqual([true, 500]);
    for (let i = 0; i < 80; i++) { p.go(`/p${i}`); p.layout(); }
    expect(Object.keys(p.saved.layouts)).toHaveLength(60);
  });
});

describe("the steps of an agent in words", () => {
  it("no step shows a key instead of its words", () => {
    const en = JSON.parse(readFileSync(new URL("../ui/i18n/en.json", import.meta.url), "utf8")) as Record<string, string>;
    const engine = readFileSync(new URL("../src/projects.ts", import.meta.url), "utf8");
    // Shown in their own way, never with pj.act: an app's tool, sub-agents, the end, memories, the list of steps.
    const own = new Set(["app", "delegate", "merge_agents", "done", "remember", "todo", "video_tool"]);
    const all = [...engine.matchAll(/action: z\.literal\("(\w+)"\)/g)].map((m) => m[1]!);
    expect(all.length).toBeGreaterThan(30);
    expect(all.filter((a) => !own.has(a) && !en[`pj.act.${a}`])).toEqual([]);
  });
});
