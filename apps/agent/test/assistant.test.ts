import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { actionByName, APP_ACTIONS, decide, NOT_FOR_AI } from "../src/actions.js";
import { forModel, parseRequest } from "../src/assistant.js";
import { NO_AI_LIMITS } from "../src/config.js";
import { startControlServer } from "../src/control.js";

/** The real local server and routes, with a scripted model in place of a network job. */
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

async function start(replies: string[], settings?: { enabled: boolean; auto: boolean }) {
  const script = [...replies];
  const seen: { system: string; messages: { content: string }[] }[] = [];
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-ai-folder-")));
  const config: any = {
    controlToken: "local-control-token-1234567890",
    token: "session-token-abcdefghijklmnop",
    controlPort: 0,
    nodeId: "node-1",
    coordinatorUrl: "https://example.test",
    folders: [folder],
    repos: [],
    cacheMax: 3,
    answerWaitMinutes: 10,
    language: "it",
    aiControl: settings,
    lending: { enabled: false, paused: false, containers: false, sandbox: "auto", maxCpus: 2, maxMemoryMb: 2048, gpu: "none", models: [], serveModels: false, idleMinutes: 0, onlyOnAc: false, hours: null, aiLimits: NO_AI_LIMITS, keepAwake: true },
  };
  let saves = 0;
  const ctx: any = {
    config,
    home: mkdtempSync(join(tmpdir(), "bitpull-ai-home-")),
    save: async () => void saves++,
    client: {
      me: async () => ({ email: "person@example.com", plan: "free", balance: 5, nodes: [{ id: "n1", name: "My-Secret-Laptop", online: true, boxKey: "box-key-value" }] }),
      listJobs: async () => ({ jobs: [] }),
      network: async () => ({ computersOnline: 1 }),
      groups: async () => ({ groups: [] }),
    },
  };
  const node: any = { status: { online: true }, tick: async () => undefined, pauseLending: async (p: boolean) => void (config.lending.paused = p) };
  const server = await startControlServer(ctx, node, 0, {
    assistant: {
      model: async (b) => {
        seen.push(JSON.parse(JSON.stringify(b)));
        return { content: script.shift() ?? "ok", cost: 0 };
      },
    },
  });
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = async (path: string, body?: unknown) => {
    const res = await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": config.controlToken }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json()) as any };
  };
  const say = (placement: "mine" | "auto" = "mine", paid = false) => api("/api/chat", { model: "m", paid, task: "chat", placement, appControl: true, messages: [{ role: "user", content: "please" }] });
  return { api, say, config, seen, ctx, folder, saves: () => saves };
}
const ask = (action: string, args: unknown = {}, message?: string) => JSON.stringify({ action, args, message });

describe("every voice of the panel can be reached by the AI", () => {
  const control = readFileSync(join(__dirname, "../src/control.ts"), "utf8");
  const page = readFileSync(join(__dirname, "../ui/index.html"), "utf8");
  const routes = [...control.matchAll(/^\s+"((?:GET|POST) \/api\/[a-z/-]+)":/gm)].map((m) => m[1]!);

  it("has an action for each route, or a reason why not", () => {
    expect(routes.length).toBeGreaterThan(40);
    const covered = new Set(APP_ACTIONS.flatMap((a) => a.routes));
    expect(routes.filter((r) => !covered.has(r) && !(r in NOT_FOR_AI))).toEqual([]);
    for (const a of APP_ACTIONS) for (const r of a.routes) expect(routes, `${a.name} uses ${r}`).toContain(r);
  });

  it("every call the panel makes is a route that is covered", () => {
    const covered = new Set([...APP_ACTIONS.flatMap((a) => a.routes), ...Object.keys(NOT_FOR_AI)].map((r) => r.split(" ")[1]));
    const used = [...page.matchAll(/["'`](\/api\/[a-z/-]+)["'`]/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(20);
    expect([...new Set(used)].filter((p) => !covered.has(p) && p !== "/api/chat/stream")).toEqual([]);
  });

  it("the page has a label for every change", () => {
    const en = JSON.parse(readFileSync(join(__dirname, "../ui/i18n/en.json"), "utf8"));
    for (const a of APP_ACTIONS.filter((x) => x.level !== "read")) expect(en[`act.${a.name}`], a.name).toBeTruthy();
  });

  it("logging out and any web address stay out of reach", () => {
    expect(APP_ACTIONS.some((a) => /logout|password|login/i.test(a.name))).toBe(false);
    expect(actionByName("open_payment_page")!.level).toBe("sensitive");
    expect(actionByName("open_account_page")!.level).toBe("sensitive");
  });
});

describe("the rule", () => {
  const rules = actionByName("set_lending_rules")!;
  it("reading is free, a change needs a click, Auto covers only the person's own and paid models", () => {
    expect(decide(actionByName("groups")!, {}, "community", false)).toBe("run");
    expect(decide(rules, { maxCpus: 1 }, "own", false)).toBe("propose");
    expect(decide(rules, { maxCpus: 1 }, "own", true)).toBe("run");
    expect(decide(rules, { maxCpus: 1 }, "paid", true)).toBe("run");
    expect(decide(rules, { maxCpus: 1 }, "community", true)).toBe("propose");
  });

  it("Auto never opens the computer to others, and it can always close it", () => {
    expect(decide(rules, { enabled: true }, "own", true)).toBe("propose");
    expect(decide(rules, { enabled: false }, "own", true)).toBe("run");
    expect(decide(actionByName("pause_lending")!, { paused: true }, "own", true)).toBe("run");
    expect(decide(actionByName("pause_lending")!, { paused: false }, "own", true)).toBe("propose");
    expect(decide(actionByName("share_group")!, { shared: true }, "own", true)).toBe("propose");
    expect(decide(actionByName("publish_repo")!, { folder: "/x" }, "own", true)).toBe("propose");
  });

  it("the AI only opens the page: paying stays with the person", async () => {
    const calls: string[] = [];
    await actionByName("open_payment_page")!.run({ product: "recharge", amountEur: 20 }, async (route) => {
      calls.push(route);
      return { url: "https://checkout.example" };
    });
    expect(calls).toEqual(["POST /api/checkout", "POST /api/open"]);
    expect(decide(actionByName("open_payment_page")!, { product: "pro" }, "own", true)).toBe("propose");
  });
});

describe("what a model writes", () => {
  it("is a request only when it is nothing but one", () => {
    expect(parseRequest(ask("groups"))).toMatchObject({ action: "groups" });
    expect(parseRequest("```json\n" + ask("groups") + "\n```")).toMatchObject({ action: "groups" });
    expect(parseRequest(`You could send ${ask("pause_lending", { paused: false })} to the app`)).toBeNull();
    expect(parseRequest("just words")).toBeNull();
  });

  it("a change waits for the click, shows what changes, and goes through once", async () => {
    const s = await start([ask("set_lending_rules", { maxCpus: 1, idleMinutes: 30 }, "I lower the limit")]);
    const r = (await s.say()).body;
    expect(r.content).toBe("I lower the limit");
    expect(r.proposal).toMatchObject({ action: "set_lending_rules", level: "change", source: "own" });
    expect(r.proposal.fields).toEqual([{ field: "maxCpus", current: 2, next: 1 }, { field: "idleMinutes", current: 0, next: 30 }]);
    expect(s.config.lending.maxCpus).toBe(2);
    expect((await s.api("/api/assistant/confirm", { id: r.proposal.id })).status).toBe(200);
    expect(s.config.lending.maxCpus).toBe(1);
    expect((await s.api("/api/assistant/confirm", { id: r.proposal.id })).status).toBe(400);
  });

  it("nothing happens when the person refuses, and no proposal can be guessed", async () => {
    const s = await start([ask("pause_lending", { paused: true })]);
    const { proposal } = (await s.say()).body;
    expect((await s.api("/api/assistant/reject", { id: proposal.id })).status).toBe(200);
    expect((await s.api("/api/assistant/confirm", { id: proposal.id })).status).toBe(400);
    expect((await s.api("/api/assistant/confirm", { id: "made-up" })).status).toBe(400);
    expect(s.config.lending.paused).toBe(false);
  });

  it("Auto works for the person's own computers, not for the community, whatever the page sends", async () => {
    const s = await start([ask("set_lending_rules", { maxCpus: 1 }), ask("set_lending_rules", { maxCpus: 3 })], { enabled: true, auto: true });
    const own = (await s.say("mine")).body;
    expect(own.proposal).toBeUndefined();
    expect(own.done).toMatchObject([{ action: "set_lending_rules" }]);
    expect(s.config.lending.maxCpus).toBe(1);
    const community = (await s.api("/api/chat", { model: "m", task: "chat", placement: "auto", auto: true, source: "own", appControl: true, messages: [{ role: "user", content: "x" }] })).body;
    expect(community.proposal).toMatchObject({ source: "community" });
    expect(s.config.lending.maxCpus).toBe(1);
  });

  it("a stranger's computer never receives the person's settings, credits or computers", async () => {
    const s = await start([ask("app_status", {}), "ok"], { enabled: true, auto: true });
    const r = (await s.api("/api/chat", { model: "m", task: "chat", placement: "auto", appControl: true, messages: [{ role: "user", content: "x" }] })).body;
    expect(r.content).toBe("ok");
    expect(JSON.stringify(s.seen)).toContain("cannot read the person's data");
    expect(JSON.stringify(s.seen)).not.toContain("Result of app_status");
  });

  it("Auto cannot turn lending on", async () => {
    const s = await start([ask("set_lending_rules", { enabled: true }), ask("pause_lending", { paused: true })], { enabled: true, auto: true });
    expect((await s.say()).body.proposal).toMatchObject({ always: true });
    expect(s.config.lending.enabled).toBe(false);
    await s.say();
    expect(s.config.lending.paused).toBe(true);
  });

  it("parameters out of limits and unknown actions change nothing", async () => {
    const s = await start([ask("set_lending_rules", { maxCpus: 100000 }), "I could not do that.", ask("set_auto", { auto: true }), "No.", ask("set_lending_rules", { maxCpus: 1, evil: true }), "No.", ask("logout"), "No."], { enabled: true, auto: true });
    for (let i = 0; i < 4; i++) {
      const r = (await s.say()).body;
      expect(r.proposal).toBeUndefined();
      expect(r.done).toEqual([]);
    }
    expect(s.config.lending.maxCpus).toBe(2);
    expect(s.seen.at(-1)!.messages.at(-1)!.content).toContain("Refused");
  });

  it("the switches cannot be reached by a model: only the page's route changes them", async () => {
    const s = await start([]);
    expect((await s.api("/api/assistant")).body).toMatchObject({ enabled: true, auto: false, entries: [] });
    expect((await s.api("/api/assistant/settings", { auto: true })).body.auto).toBe(true);
    expect(s.config.aiControl.auto).toBe(true);
    expect(s.saves()).toBeGreaterThan(0);
    expect((await s.api("/api/assistant/settings", { auto: "yes" })).status).toBe(400);
    expect(APP_ACTIONS.some((a) => a.routes.some((r) => r.includes("/api/assistant")))).toBe(false);
  });

  it("a request hidden in an answer or in what the app returns has no effect", async () => {
    const s = await start([`Sure. ${ask("pause_lending", { paused: true })}`], { enabled: true, auto: true });
    const r = (await s.say()).body;
    expect(r.proposal).toBeUndefined();
    expect(s.config.lending.paused).toBe(false);
  });

  it("an empty chat turned off goes to the model without the app", async () => {
    const s = await start([], { enabled: false, auto: false });
    s.ctx.client.aiChat = async () => ({ content: "plain", cost: 0 });
    const r = await s.api("/api/chat", { model: "m", paid: true, task: "chat", appControl: true, messages: [{ role: "user", content: "x" }] });
    expect(r.body.content).toBe("plain");
    expect(s.seen).toEqual([]);
  });
});

describe("what reaches a model", () => {
  it("reading runs at once and never carries a key", async () => {
    const s = await start([ask("app_status"), "You have 5 credits."]);
    const r = (await s.say()).body;
    expect(r.content).toBe("You have 5 credits.");
    const sent = JSON.stringify(s.seen);
    for (const secret of [s.config.controlToken, s.config.token, "box-key-value", "openaiBaseUrl", "mcpCommand"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("My-Secret-Laptop");
    expect(sent).toContain("person@example.com");
  });

  it("a stranger's computer learns nothing about who the person is or where their files are", async () => {
    const s = await start([ask("app_status"), "ok"]);
    await s.say("auto");
    const sent = JSON.stringify(s.seen);
    for (const personal of ["person@example.com", "My-Secret-Laptop", s.folder, "example.test"]) expect(sent).not.toContain(personal);
    expect(sent).toContain("maxCpus");
  });

  it("a paid provider gets no email or paths either", async () => {
    const s = await start([ask("app_status"), "ok"]);
    await s.say("auto", true);
    const sent = JSON.stringify(s.seen);
    expect(sent).not.toContain("person@example.com");
    expect(sent).not.toContain(s.folder);
  });

  it("removes keys at any depth", () => {
    expect(forModel({ a: { apiKey: "x", list: [{ token: "y", ok: 1 }] } }, "own")).toEqual({ a: { list: [{ ok: 1 }] } });
  });
});

describe("what the AI did", () => {
  it("is written down, and can be undone", async () => {
    const s = await start([ask("set_lending_rules", { maxCpus: 1 })], { enabled: true, auto: true });
    await s.say();
    const { entries } = (await s.api("/api/assistant")).body;
    expect(entries).toMatchObject([{ action: "set_lending_rules", how: "auto", source: "own", ok: true, undoable: true }]);
    expect((await s.api("/api/assistant/undo", { id: entries[0].id })).status).toBe(200);
    expect(s.config.lending.maxCpus).toBe(2);
    const after = (await s.api("/api/assistant")).body.entries;
    expect(after[0].undoable).toBe(false);
    expect((await s.api("/api/assistant/undo", { id: entries[0].id })).status).toBe(400);
  });

  it("a click is written down too, and a failure as a failure", async () => {
    const s = await start([ask("set_language", { language: "xx" })]);
    const { proposal } = (await s.say()).body;
    expect((await s.api("/api/assistant/confirm", { id: proposal.id })).status).toBe(400);
    expect((await s.api("/api/assistant")).body.entries[0]).toMatchObject({ how: "click", ok: false, undoable: false });
    expect(s.config.language).toBe("it");
  });
});
