import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Cluster, MODEL, until, type App } from "./kit/cluster.js";

// A loaded computer (the whole suite running, other work) is slow, not broken: unless FAULT_TIME_FACTOR is given,
// every wait here and in the kit's until() grows with the load at the start (1 when idle, at most 3). The waits are
// on states, so a quick computer is not slowed down; only a real failure takes longer to report.
if (!process.env.FAULT_TIME_FACTOR) {
  const load = (loadavg()[0] ?? 0) / Math.max(1, cpus().length);
  process.env.FAULT_TIME_FACTOR = Math.min(3, Math.max(1, 0.5 + load * 2)).toFixed(1);
}

/** Vitest limits follow FAULT_TIME_FACTOR too, so a busy machine can be told from a real block. */
const slow = (ms: number) => ms * Number(process.env.FAULT_TIME_FACTOR ?? 1);

/**
 * Two computers of one person, with everything real but the engine, and things going wrong.
 * Each scenario here is something that really happened, or would on a person's home network.
 */
describe.each([
  ["open", "direct"],
  ["blocked", "server"],
] as const)("a group where the direct way is %s", (network, expected) => {
  const cluster = new Cluster(network);
  let host: App, worker: App;

  beforeAll(async () => {
    await cluster.start();
    host = await cluster.app();
    worker = await cluster.app();
    await until("both computers in the network", async () => (await host.api("/api/network")).body.computers.filter((c: any) => c.online && c.inNetwork).length === 2).catch(async (err) => {
      const seen = await host.api("/api/network").catch((e) => ({ body: String(e) }));
      const st = await host.api("/api/status").catch((e) => ({ body: String(e) }));
      throw new Error(`${err.message}: ${JSON.stringify(seen).slice(0, 700)} STATUS ${JSON.stringify((st as any).body?.node ?? st).slice(0, 300)} ${JSON.stringify((st as any).body?.me?.nodes?.length)}`);
    });
    expect((await host.api("/api/groups", { model: MODEL })).status).toBe(200);
  }, slow(60_000));
  afterAll(() => cluster.stop(), slow(60_000));

  it(`answers, going through: ${expected}`, async () => {
    let group: any;
    await until(
      "the group to be ready",
      async () => {
        group = (await host.api("/api/groups")).body.groups[0];
        return group.states[group.hostNodeId]?.state === "ready" && group.states[group.workers[0]]?.state === "ready";
      },
      90_000,
    ).catch((err) => {
      throw new Error(`${err.message}: ${JSON.stringify(group?.states)}`);
    });
    expect(group.states[group.workers[0]].link).toBe(expected);
    let r = { status: 0, body: null as any };
    await until("an answer", async () => (r = await host.ask("hello")).status === 200, 75_000);
    // The chat page, through the real route: a mistake here once refused every message.
    let chat = { status: 0, body: null as any };
    const message = { model: MODEL, paid: false, task: "chat", messages: [{ role: "user", content: "hello" }], placement: "mine", temperature: 0.7 };
    await until("a chat answer", async () => (chat = await host.api("/api/chat", message)).status === 200, 75_000);
    expect(chat.body.content).toBeTruthy();
    await until("empty values accepted", async () => (await host.api("/api/chat", { ...message, files: null, system: null })).status === 200, 75_000);
    // A project through the real path: page route, encrypted job, group, engine. The engine stand-in repeats
    // the last message, so a request written as an action comes back as the model's reply.
    const folder = join(host.home, "project");
    mkdirSync(folder);
    writeFileSync(join(folder, "a.txt"), "hello from the project");
    await host.api("/api/folders", { path: folder });
    const project = (await host.api("/api/projects/open", { folder, model: MODEL, placement: "mine" })).body;
    expect(project.leaves).toBe(false);
    let state: any;
    // On a busy machine the group may be reconnecting: the person would simply send the request again.
    await until("the project to read a file", async () => {
      await host.api("/api/projects/send", { id: project.id, text: '{"action":"read_file","path":"a.txt"}' });
      // A reply that is no action is asked again (format_retry) before the project gives up: that takes a few turns.
      for (let i = 0; i < 300; i++) {
        state = (await host.api("/api/projects/state", { id: project.id })).body;
        if (["error", "done", "limit"].includes(state.status)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      return state.events.some((e: any) => e.action === "read_file");
    }, 40_000);
    expect(state.events.some((e: any) => e.action === "read_file" && e.path === "a.txt")).toBe(true);
    // The stand-in then repeats the last message, which is no action; asked again with the format, it echoes an
    // example action, so it may also go on until the step limit. On a busy machine the group may be reconnecting.
    const end = state.events.filter((e: any) => e.kind === "error" || e.code === "limit_steps").at(-1);
    // Words are the agent's answer now (as Cursor's agents): the echo ends the request as done, or as before.
    expect(state.status === "done" || ["bad_reply", "model_failed", "limit_steps"].includes(end?.code)).toBe(true);
    // Empty values are accepted. The group may still be reconnecting after the project's last reply, as a
    // person would see, so the same request is sent again until it answers; what it said is kept for the report.
    let last: any = null;
    await until("the chat to accept empty values", async () => {
      last = await host.api("/api/chat", { model: MODEL, task: "chat", messages: [{ role: "user", content: "hello" }], placement: "mine", files: null, system: null });
      return last.status === 200;
    }, 60_000).catch((err) => {
      throw new Error(`${err.message}: ${JSON.stringify(last?.body).slice(0, 300)}`);
    });
    expect(last.status).toBe(200);
    expect(r.body.content).toBe("Echo from 2 computers: hello");
    expect(host.alive() && worker.alive()).toBe(true);
  }, slow(240_000));
});

describe.skipIf(!!process.env.BITPULL_SKIP_FAULTS)("a group when things go wrong", () => {
  const cluster = new Cluster();
  let host: App, worker: App;

  const states = async () => {
    const g = (await host.api("/api/groups")).body.groups[0];
    return { host: g.states[g.hostNodeId]?.state, worker: g.states[g.workers[0]]?.state };
  };
  const ready = async () => {
    const s = await states();
    return s.host === "ready" && s.worker === "ready";
  };
  /** Ready, and known to be by the server: a question goes through. */
  const answers = async (text = "hello") => {
    await until("the group to be ready", ready, 45_000);
    let last: { status: number; body: any } = { status: 0, body: null };
    await until(
      "an answer",
      async () => {
        last = await host.ask(text);
        return last.status === 200;
      },
      45_000,
    ).catch(() => {
      throw new Error(`no answer: ${JSON.stringify(last)}\n${host.log}`);
    });
    expect(last.body.content).toBe(`Echo from 2 computers: ${text}`);
  };

  beforeAll(async () => {
    await cluster.start();
    host = await cluster.app();
    worker = await cluster.app();
    await until("both computers in the network", async () => (await host.api("/api/network")).body.computers.filter((c: any) => c.online && c.inNetwork).length === 2);
    expect((await host.api("/api/groups", { model: MODEL })).status).toBe(200);
  }, slow(60_000));

  afterAll(() => cluster.stop(), slow(60_000));

  // A test breaks the group on purpose; the next one starts only once the group is settled again: ready,
  // still ready a moment later, with one engine. Each test still checks its own recovery in full.
  beforeEach(async () => {
    if (!host || !worker || !host.alive() || !worker.alive()) return;
    await until("the group to settle", async () => {
      if (!(await ready())) return false;
      await new Promise((r) => setTimeout(r, 1500));
      return (await ready()) && cluster.engines("llama-server").length === 1;
    }, slow(60_000));
  }, slow(70_000));

  it("answers through the app as it is built, with frames far larger than the one that crashed 0.1.18", async () => {
    await answers();
    expect(host.alive() && worker.alive()).toBe(true);
    expect(host.log + worker.log).not.toMatch(/TypeError/);
  }, slow(120_000));

  it("shows how the model will be divided, and tells the engine exactly that", async () => {
    await answers();
    const preview = (await host.api("/api/groups/preview", { model: MODEL })).body;
    expect(preview.shares.map((s: any) => s.fits)).toEqual([true, true]);
    expect(preview.shares.at(-1).host).toBe(true);
    expect(cluster.engineCommand("llama-server")).toContain(`--tensor-split ${preview.shares.map((s: any) => s.percent).join(",")}`);
  }, slow(120_000));

  it("answers word by word on the computer that runs the engine, and only there", async () => {
    await answers();
    const { status, lines } = await host.stream("hello");
    expect(status).toBe(200);
    expect(lines.filter((l) => l.text).map((l) => l.text).join("")).toBe("Echo word by word");
    expect(lines.at(-1)).toMatchObject({ done: true, tokensPerSecond: 12.3 });
    expect((await host.api("/api/groups")).body.speed).toBe(12.3);
    expect((await worker.stream("hello")).status).toBe(409);
  }, slow(120_000));

  it("stopping an answer really stops the engine, which goes on working", async () => {
    await answers();
    const { lines } = await host.stream("slow", 3);
    expect(lines.length).toBeLessThan(50);
    await until("the engine to stop answering", () => existsSync(`${cluster.pidFile}.stopped`));
    await answers("still here");
  }, slow(120_000));

  it("other tools reach the group through the APIs they already speak", async () => {
    await answers();
    const user = [{ role: "user", content: "hi" }];
    // On a loaded computer the group may reconnect between two calls (its own tests cover that): each call is
    // sent again until it answers, as a tool would, and then its answer is checked in full.
    const call = async (path: string, body?: unknown, headers?: Record<string, string>) => {
      let r: Awaited<ReturnType<App["tool"]>> | undefined;
      await until(`an answer from ${path}`, async () => {
        r = await host.tool(path, body, headers);
        return r.status === 200 && (!(body as any)?.stream || String(r.text).includes("message_stop"));
      }, 45_000).catch((err) => {
        throw new Error(`${err.message}: ${r?.status} ${String(r?.text ?? "").slice(0, 300)}`);
      });
      return r!;
    };
    const claude = await call("/v1/messages", { model: MODEL, max_tokens: 50, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], system: "be brief" }, { "x-api-key": host.token });
    expect(claude.json).toMatchObject({ type: "message", role: "assistant", content: [{ type: "text", text: "Echo from 2 computers: hi" }], stop_reason: "end_turn" });
    const stream = await call("/v1/messages", { model: MODEL, stream: true, messages: user }, { "x-api-key": host.token });
    expect(stream.text).toContain("event: message_stop");
    expect(stream.text).toContain("Echo from 2 computers: hi");
    expect((await call("/v1/responses", { model: MODEL, input: "hi" })).json).toMatchObject({ object: "response", status: "completed", output_text: "Echo from 2 computers: hi" });
    expect((await call("/ollama/api/chat", { model: MODEL, messages: user })).json).toMatchObject({ done: true, message: { role: "assistant", content: "Echo from 2 computers: hi" } });
    expect((await call("/ollama/api/tags")).json.models.map((m: any) => m.name)).toContain(MODEL);
    for (const [path, body] of [["/v1/messages", { model: MODEL, messages: user }], ["/v1/responses", { model: MODEL, input: "hi" }], ["/ollama/api/chat", { model: MODEL, messages: user }]] as const) {
      expect((await host.tool(path, body, { authorization: "Bearer wrong" })).status).toBe(401);
    }
  }, slow(240_000));

  it("the owner's questions are not stopped by the limits of lending", async () => {
    const lim = { requests: 1, tokens: null };
    await host.api("/api/settings", { lending: { aiLimits: { day: lim, week: lim, month: lim } } });
    await answers("one");
    await answers("two");
  }, slow(120_000));

  it("refuses at once a question too long for the model, and keeps working", async () => {
    const started = Date.now();
    const r = await host.ask("x".repeat(40_000));
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/context_too_long/);
    expect(Date.now() - started).toBeLessThan(slow(5000));
    await answers();
  }, slow(120_000));

  it("recovers by itself when a router silently forgets the worker's tunnel", async () => {
    const before = cluster.engines("llama-server");
    expect(worker.proxy.freezeTunnels()).toBeGreaterThan(0);
    await until("a new engine", () => cluster.engines("llama-server").some((p) => !before.includes(p)));
    await answers();
  }, slow(120_000));

  it("recovers by itself when a router silently forgets the host's tunnel", async () => {
    const before = cluster.engines("llama-server");
    expect(host.proxy.freezeTunnels()).toBeGreaterThan(0);
    await until("a new engine", () => cluster.engines("llama-server").some((p) => !before.includes(p)));
    await answers();
  }, slow(120_000));

  it("recovers when the engine of either computer dies", async () => {
    for (const name of ["ggml-rpc-server", "llama-server"] as const) {
      for (const pid of cluster.engines(name)) process.kill(pid, "SIGKILL");
      await answers(name);
    }
    expect(host.alive() && worker.alive()).toBe(true);
  }, slow(240_000));

  it("recovers when the server restarts", async () => {
    await answers();
    await cluster.restartServer();
    await answers("after the restart");
  }, slow(120_000));

  it("says what the group is doing while a computer is away, and recovers when it is back", async () => {
    await answers();
    worker.kill();
    await until("the host to notice", async () => (await states()).host !== "ready");
    const started = Date.now();
    const r = await host.ask("anyone there?");
    expect(r.status).not.toBe(200);
    expect(JSON.stringify(r.body)).toMatch(/group_not_ready: (waiting|loading)/);
    expect(Date.now() - started).toBeLessThan(slow(10_000));
    await worker.start();
    await answers("back");
  }, slow(240_000));

  it("an engine left by a killed app does not survive, and memory is never used twice", async () => {
    await answers();
    host.kill();
    await new Promise((r) => setTimeout(r, 500));
    // What survived the app: looked at after it died, because an engine can restart until then.
    const orphans = cluster.engines("llama-server");
    expect(orphans.length).toBeGreaterThan(0);
    await host.start();
    await answers("no leftovers");
    await until("only one engine", () => cluster.engines("llama-server").length === 1, 15_000);
    for (const orphan of orphans) expect(cluster.engines("llama-server")).not.toContain(orphan);
  }, slow(120_000));

  it("notices a relay connection that a router silently forgot", async () => {
    const before = worker.proxy.relaysOpened;
    expect(worker.proxy.freezeRelay()).toBeGreaterThan(0);
    await until("a new relay connection", () => worker.proxy.relaysOpened > before);
  }, slow(120_000));

  it("a question is never left waiting for a computer that went away", async () => {
    await answers();
    host.kill();
    // The server still believes the host is there, so it accepts the question.
    const asked = worker.ask("is the host there?");
    await new Promise((r) => setTimeout(r, slow(1500)));
    cluster.skewMs += 3 * 60_000;
    const started = Date.now();
    const r = await asked;
    expect(r.status).not.toBe(200);
    expect(JSON.stringify(r.body)).toMatch(/group_not_ready: offline/);
    expect(Date.now() - started).toBeLessThan(slow(15_000));
    await host.start();
    await answers("host back");
  }, slow(240_000));
});
