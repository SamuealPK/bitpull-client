import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { actionByName, NOT_FOR_AI } from "../src/actions.js";
import { bitpullHome } from "../src/config.js";
import { startControlServer } from "../src/control.js";
import { kaggleForAgents, kaggleState, useKaggle, askSetup, kaggleHelp, takeSetup, tokenOnComputer, connectKaggle, disconnectKaggle, followKaggle, forgetKaggle, kaggleForTests, kaggleRuns, kaggleStatus, logText, resumeKaggle, startKaggle, startReadyMade, stopKaggle, wrapper, ownLines, testKaggle, kaggleSummary } from "../src/kaggle.js";
import { kaggleRun } from "../src/kagglerun.js";
import { finishVersion, setLend } from "../src/modellab.js";

// The person's own Kaggle account (2026-12-15), against a Kaggle that answers like the real API (kagglesdk 0.1.28).
const TOKEN = "KGAT_0123456789abcdef0123456789abcdef";
const OTHER = "KGAT_fedcba9876543210fedcba9876543210";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

function fakeKaggle(o: { states?: string[]; files?: Record<string, Buffer>; log?: string; saveError?: string; owner?: string; other?: string; used?: string; busyOnce?: number } = {}) {
  let busy = o.busyOnce;
  const seen: { method: string; body: any; auth: string | null }[] = [];
  const kernels = new Set<string>();
  const datasets = new Set<string>();
  const blobs: Record<string, string> = {};
  const states = [...(o.states ?? ["QUEUED", "RUNNING", "COMPLETE"])];
  let down = 0;
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith("https://storage.test/up/")) {
      blobs[u.split("/").pop()!] = Buffer.from(await new Response(init!.body as BodyInit).arrayBuffer()).toString();
      return new Response("");
    }
    if (u.startsWith("https://storage.test/out/")) return new Response(new Uint8Array(o.files![decodeURIComponent(u.split("/out/")[1]!)]!));
    if (down > 0) {
      down--;
      throw new TypeError("fetch failed");
    }
    const method = u.split("/").pop()!;
    const body = JSON.parse(String(init!.body));
    seen.push({ method, body, auth: new Headers(init!.headers).get("authorization") });
    if (method === "IntrospectToken" && o.other && body.token === OTHER) return json({ active: true, username: o.other });
    if (method === "IntrospectToken") return json(body.token === TOKEN ? { active: true, username: o.owner ?? "ann" } : { error: { code: 404, message: "Not found", status: "NOT_FOUND" } }, body.token === TOKEN ? 200 : 404);
    if (seen.at(-1)!.auth !== `Bearer ${TOKEN}` && !(o.other && seen.at(-1)!.auth === `Bearer ${OTHER}`)) return json({ error: { code: 401, message: "Unauthenticated", status: "UNAUTHENTICATED" } }, 401);
    if (method === "GetAcceleratorQuotaStatistics") return json({ quotaRefreshTime: "2026-12-20T00:00:00Z", gpuQuota: { timeUsed: o.used ?? "9000s", totalTimeAllowed: "108000s" }, tpuQuota: { timeUsed: "0s", totalTimeAllowed: "72000s" } });
    if (method === "StartBlobUpload") return json({ token: `tok-${body.name}`, createUrl: `https://storage.test/up/${body.name}` });
    if (method === "CreateDataset") return datasets.add(body.slug), json({ status: "ok" });
    if (method === "GetDatasetStatus") return datasets.has(body.datasetSlug) ? json({ status: "READY" }) : json({ message: "no" }, 404);
    if (method === "SaveKernel" && busy) {
      const status = busy;
      busy = undefined;
      return json({}, status);
    }
    if (method === "SaveKernel") return o.saveError ? json({ error: o.saveError }) : (kernels.add(body.newTitle), json({ url: `https://www.kaggle.com/code/ann/${body.newTitle}`, versionNumber: 1 }));
    if (method === "GetKernelSessionStatus") return kernels.has(body.kernelSlug) ? json({ status: states.length > 1 ? states.shift() : states[0] }) : json({ message: "no" }, 404);
    if (method === "ListKernelSessionOutput") return json({ files: Object.keys(o.files ?? {}).map((fileName) => ({ fileName, url: `https://storage.test/out/${encodeURIComponent(fileName)}` })), log: o.log ?? "" });
    if (method === "DeleteKernel") return kernels.delete(body.kernelSlug), json({});
    if (method === "DeleteDataset") return datasets.delete(body.datasetSlug), json({});
    return json({ message: "?" }, 400);
  }) as typeof fetch;
  kaggleForTests(f);
  return { seen, kernels, datasets, blobs, of: (m: string) => seen.filter((x) => x.method === m).map((x) => x.body), drop: (n: number) => void (down = n) };
}

const last = async () => (await kaggleRuns()).at(-1)!;
let out = "";
beforeEach(async () => {
  out = realpathSync(mkdtempSync(join(tmpdir(), "bp-kaggle-")));
  process.env.BITPULL_KAGGLE_DIR = join(out, "results");
  await mkdir(bitpullHome(), { recursive: true });
});
afterEach(async () => {
  kaggleForTests(null);
  for (const f of ["kaggle.json", "kaggle-runs.json", "lab"]) await rm(join(bitpullHome(), f), { recursive: true, force: true });
  delete process.env.BITPULL_KAGGLE_DIR;
});

describe("the person's Kaggle account", () => {
  it("is connected only with their token and after they accept Kaggle's limits, and shows the hours left", async () => {
    fakeKaggle();
    expect(await kaggleStatus()).toMatchObject({ connected: false });
    await expect(connectKaggle(TOKEN, false)).rejects.toThrow("kaggle_accept_first");
    // Each mistake is told apart, and has its words in the app.
    const en = JSON.parse(readFileSync(join(__dirname, "../ui/i18n/en.json"), "utf8"));
    for (const [pasted, code] of [["", "kaggle_token_empty"], ['{"username":"ann","key":"0"}', "kaggle_token_json"], ["0123456789abcdef0123456789abcdef", "kaggle_token_legacy"], ["hello world", "kaggle_token_format"], ["KGAT_wrongwrongwrongwrongwrong", "kaggle_token_unknown"]] as const) {
      await expect(connectKaggle(pasted, true)).rejects.toThrow(code);
      expect(en[`lab.err.${code}`].length, code).toBeGreaterThan(60);
    }
    await expect(startKaggle({ kind: "script", title: "x", code: "print(1)" })).rejects.toThrow("kaggle_not_connected");
    expect(await connectKaggle(` ${TOKEN}\n`, true)).toEqual({ user: "ann" });
    expect(await kaggleStatus()).toMatchObject({ connected: true, user: "ann", quota: { gpu: { total: 30, left: 27.5 }, tpu: { total: 20, left: 20 } } });
    if (process.platform !== "win32") expect(statSync(join(bitpullHome(), "kaggle.json")).mode & 0o077).toBe(0);
    // The token never reaches whoever asks for the state.
    expect(JSON.stringify(await kaggleStatus())).not.toContain("KGAT");
    await disconnectKaggle();
    expect(await kaggleStatus()).toMatchObject({ connected: false });
  });

  it("runs a script privately, brings the results here and leaves nothing on Kaggle", async () => {
    const k = fakeKaggle({ files: { "answer.txt": Buffer.from("42"), "plots/a.png": PNG }, log: JSON.stringify([{ stream_name: "stdout", data: "hello\n" }]) });
    await connectKaggle(TOKEN, true);
    const run = await startKaggle({ kind: "script", title: "sum", code: "print(1)", inputs: [{ name: "../../x/data.csv", data: Buffer.from("a,b") }], packages: ["polars==1.0", "x[y]"], maxHours: 2 });
    const end = await followKaggle(run.id);
    expect(end).toMatchObject({ state: "done", error: null, files: ["answer.txt", "plots/a.png"] });
    expect(end.folder.startsWith(join(out, "results"))).toBe(true);
    expect(readFileSync(join(end.folder, "answer.txt"), "utf8")).toBe("42");
    expect(readFileSync(join(end.folder, "kaggle-log.txt"), "utf8")).toBe("hello\n");
    const saved = k.of("SaveKernel")[0];
    expect(saved).toMatchObject({ isPrivate: true, enableGpu: true, enableTpu: false, machineShape: "NvidiaTeslaT4", sessionTimeoutSeconds: 7200, datasetDataSources: [] });
    expect(saved.slug).toBe(`ann/${saved.newTitle}`);
    expect(saved.text).not.toContain("KGAT");
    for (let i = 0; i < 50 && k.kernels.size; i++) await new Promise((r) => setTimeout(r, 10));
    expect(k.kernels.size).toBe(0);
    await forgetKaggle(run.id);
    expect(await kaggleRuns()).toEqual([]);
  });

  it("sends larger files as a private dataset with neutral names, and removes it", async () => {
    const k = fakeKaggle();
    await connectKaggle(TOKEN, true);
    const file = join(out, "talk.mp3");
    writeFileSync(file, "z".repeat(500_000));
    const run = await startReadyMade({ kind: "transcribe", inputs: [{ name: "Il mio audio?.mp3", path: file }] });
    expect((await followKaggle(run.id)).state).toBe("done");
    expect(k.of("CreateDataset")[0]).toMatchObject({ isPrivate: true, ownerSlug: "ann", files: [{ token: "tok-bitpull-input.json" }, { token: "tok-f0.bin" }] });
    expect(JSON.parse(k.blobs["bitpull-input.json"]!)).toEqual({ "f0.bin": "Il mio audio_.mp3" });
    expect(k.blobs["f0.bin"]!.length).toBe(500_000);
    expect(k.of("SaveKernel")[0].datasetDataSources).toEqual([`ann/${k.of("CreateDataset")[0].slug}`]);
    for (let i = 0; i < 50 && k.datasets.size; i++) await new Promise((r) => setTimeout(r, 10));
    expect(k.datasets.size).toBe(0);
  });

  it("says why a run failed, survives a lost connection, and follows it again after a restart", async () => {
    let k = fakeKaggle({ states: ["RUNNING", "ERROR"], log: "Traceback\nValueError: bad data" });
    await connectKaggle(TOKEN, true);
    const run = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    expect(await followKaggle(run.id)).toMatchObject({ state: "failed", error: expect.stringContaining("ValueError: bad data") });

    k = fakeKaggle({ saveError: "Maximum batch GPU session count of 2 reached." });
    await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    for (let i = 0; i < 100 && (await last()).state !== "failed"; i++) await new Promise((r) => setTimeout(r, 10));
    expect((await last()).error).toContain("Maximum batch GPU session count");

    k = fakeKaggle({ states: ["RUNNING", "RUNNING", "RUNNING", "COMPLETE"], files: { "a.txt": Buffer.from("ok") } });
    const again = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    for (let i = 0; i < 100 && !k.kernels.size; i++) await new Promise((r) => setTimeout(r, 5));
    k.drop(3);
    await resumeKaggle();
    expect((await followKaggle(again.id)).files).toEqual(["a.txt"]);

    // Asked while one is being sent (the app just started): it is not taken for an interrupted one.
    k = fakeKaggle({ files: { "b.txt": Buffer.from("ok") } });
    const sending = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    await resumeKaggle();
    expect((await followKaggle(sending.id)).files).toEqual(["b.txt"]);

    // An account Kaggle finds too recent.
    fakeKaggle({ saveError: "Your account is too new to run notebooks. Please try again later." });
    const early = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    expect(await followKaggle(early.id)).toMatchObject({ state: "failed", error: expect.stringMatching(/^kaggle_account_new: Your account is too new/) });

    // Stopped while its files were going up: it cannot go on, and it is said.
    const list = await kaggleRuns();
    writeFileSync(join(bitpullHome(), "kaggle-runs.json"), JSON.stringify([...list, { ...again, id: "zz", state: "preparing" }]));
    await resumeKaggle();
    expect((await kaggleRuns()).find((x) => x.id === "zz")).toMatchObject({ state: "failed", error: "kaggle_interrupted" });
  });

  // The log of the owner's own tests (2026-12-16): the real error, then pages of Kaggle's own machinery.
  const NOISE = "/usr/local/lib/python3.13/dist-packages/mistune.py:435: SyntaxWarning: invalid escape sequence '\\|'\n  cells[i][c] = re.sub('|', '|', cell)\n[NbConvertApp] Converting notebook __script__.ipynb to html\n[NbConvertApp] Writing 281366 bytes to __results__.html";
  it("says the phone is not verified when there is no internet, without technical text", async () => {
    fakeKaggle({ states: ["ERROR"], log: `BITPULL running\nsocket.gaierror: [Errno -3] Temporary failure in name resolution\n${NOISE}` });
    await connectKaggle(TOKEN, true);
    expect(await followKaggle((await testKaggle()).id)).toMatchObject({ state: "failed", error: "kaggle_no_internet" });
    for (let i = 0; i < 100 && (await kaggleState(0)).state !== "blocked"; i++) await new Promise((r) => setTimeout(r, 10));
    expect(await kaggleForAgents()).toMatch(/verifies their phone on Kaggle/);
  });
  it("tells the setup list which accounts there are and what is missing, without asking Kaggle", async () => {
    expect(await kaggleSummary()).toEqual({ users: [], problem: null });
    const k = fakeKaggle({ states: ["ERROR"], log: "socket.gaierror: [Errno -3] Temporary failure in name resolution" });
    await connectKaggle(TOKEN, true);
    expect(await kaggleSummary()).toEqual({ users: ["ann"], problem: null });
    await followKaggle((await testKaggle()).id);
    const asked = k.seen.length;
    expect(await kaggleSummary()).toEqual({ users: ["ann"], problem: "kaggle_no_internet" });
    expect(k.seen.length).toBe(asked);
  });
  it("shows the work's own last lines, not what Kaggle writes after it", async () => {
    fakeKaggle({ states: ["ERROR"], log: `BITPULL running\nValueError: my mistake\n${NOISE}` });
    await connectKaggle(TOKEN, true);
    const run = await followKaggle((await startKaggle({ kind: "script", title: "x", code: "x" })).id);
    expect(run.error).toContain("ValueError: my mistake");
    expect(run.error).not.toMatch(/NbConvertApp|mistune/);
    // A package that does not exist is the person's own mistake, not a missing internet.
    expect(ownLines("ERROR: No matching distribution found for abcxyz")).toHaveLength(1);
  });
  it("keeps one test per account, also of those made before, and never two at once", async () => {
    fakeKaggle({ states: ["COMPLETE"] });
    await connectKaggle(TOKEN, true);
    for (let i = 0; i < 2; i++) await followKaggle((await startKaggle({ kind: "script", title: "BitPull test", code: "x" })).id);
    const mine = await followKaggle((await startKaggle({ kind: "script", title: "my work", code: "x" })).id);
    const [one, two] = [await testKaggle(), await testKaggle()];
    expect(two.id).toBe(one.id);
    await followKaggle(one.id);
    const last = await testKaggle();
    await followKaggle(last.id);
    expect((await kaggleRuns()).map((r) => r.id)).toEqual([mine.id, last.id]);
  });

  it("keeps several accounts, uses only the one the person picked, and follows each run with its own", async () => {
    const k = fakeKaggle({ states: ["RUNNING", "RUNNING", "COMPLETE"], owner: "ann", other: "bob" });
    await connectKaggle(TOKEN, true);
    const first = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    for (let i = 0; i < 100 && !k.kernels.size; i++) await new Promise((r) => setTimeout(r, 5));
    expect(await connectKaggle(OTHER, true)).toEqual({ user: "bob" });
    expect(await kaggleStatus()).toMatchObject({ user: "bob", users: ["ann", "bob"] });
    expect(await followKaggle(first.id)).toMatchObject({ user: "ann", state: "done" });
    expect(k.seen.filter((x) => x.method === "GetKernelSessionStatus").every((x) => x.auth === `Bearer ${TOKEN}`)).toBe(true);
    const second = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    expect(second.user).toBe("bob");
    await followKaggle(second.id);
    await useKaggle("ann");
    expect((await kaggleStatus()).user).toBe("ann");
    await expect(useKaggle("eve")).rejects.toThrow("kaggle_other_account");
    expect(NOT_FOR_AI["POST /api/kaggle/use"]).toBeTruthy();
    // Connected again, its token is renewed, not doubled; forgetting one leaves the other.
    await connectKaggle(TOKEN, true);
    expect((await kaggleStatus()).users).toEqual(["bob", "ann"]);
    await disconnectKaggle();
    expect(await kaggleStatus()).toMatchObject({ user: "bob", users: ["bob"] });
  });

  it("agents always know whether there is an account that works", async () => {
    expect((await kaggleState()).state).toBe("none");
    expect(await kaggleForAgents()).toContain("NO account connected");
    fakeKaggle({ files: { "a.txt": Buffer.from("x") } });
    await connectKaggle(TOKEN, true);
    // Connected is not yet working.
    expect(await kaggleState()).toMatchObject({ state: "untested", user: "ann", gpuLeft: 27.5, tpuLeft: 20 });
    expect(await kaggleForAgents()).toMatch(/NOT run any work yet.*graphics cards 27\.5, TPU 20/);
    const settled = async (state: string) => { for (let i = 0; i < 100 && (await kaggleState(0)).state !== state; i++) await new Promise((r) => setTimeout(r, 10)); return (await kaggleState(0)).state; };
    await followKaggle((await startKaggle({ kind: "script", title: "x", code: "print(1)" })).id);
    expect(await settled("works")).toBe("works");
    expect(await kaggleForAgents()).toContain("WORKS");
    // A script of its own that fails says nothing bad about the account.
    fakeKaggle({ states: ["ERROR"], log: "ValueError: x" });
    await followKaggle((await startKaggle({ kind: "script", title: "x", code: "x" })).id);
    expect(await settled("works")).toBe("works");
    // Kaggle refuses the account: told with the reason and what to do.
    fakeKaggle({ saveError: "Your account is too new to run notebooks. Please try again later." });
    await followKaggle((await startKaggle({ kind: "script", title: "x", code: "x" })).id);
    expect(await settled("blocked")).toBe("blocked");
    expect(await kaggleForAgents()).toMatch(/does NOT work.*too new/);
    // The token was deleted on Kaggle, then Kaggle does not answer.
    kaggleForTests((async () => json({ error: { code: 401, message: "Unauthenticated" } }, 401)) as never);
    expect((await kaggleState(0)).state).toBe("blocked");
    kaggleForTests((async () => { throw new TypeError("fetch failed"); }) as never);
    expect((await kaggleState(0)).state).toBe("unknown");
    await disconnectKaggle();
    expect((await kaggleState()).state).toBe("none");
    // No secret in what agents read.
    expect(await kaggleForAgents()).not.toContain("KGAT_0");
  });

  it("the agent of Projects is told at every step, sends a script after a yes, and gets the results in the project", async () => {
    const root = join(out, "app");
    await mkdir(root, { recursive: true });
    writeFileSync(join(root, "train.py"), "print('hi')");
    writeFileSync(join(root, "data.csv"), "a,b");
    writeFileSync(join(root, ".env"), "K=1");
    const told: string[] = [];
    const heard: string[] = [];
    let plan: object[] = [];
    const server = await startControlServer({ config: { folders: [root], controlToken: "t", controlPort: 0, lending: { sandbox: "auto" } }, client: {} } as never, {} as never, 0, {
      projects: { modelInfo: async () => ({ size: "small", creditsPerMillion: 1 }), model: async (r) => {
        // Told in the conversation, before the message going out, never in the system prompt: that one stays cached.
        expect(r.system).not.toContain("NO account connected");
        told.push([...r.messages].reverse().find((m) => m.content.startsWith("(BitPull, not the person) Kaggle"))?.content ?? "");
        heard.push(r.messages.at(-1)!.content);
        return { content: JSON.stringify(plan.shift() ?? { action: "done", message: "end" }) };
      } },
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const api = async (path: string, body?: unknown) => (await (await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": "t" }, body: body ? JSON.stringify(body) : undefined })).json()) as any;
    const until = async (id: string, want: string[]) => { for (let i = 0; i < 500; i++) { const st = await api("/api/projects/state", { id }); if (want.includes(st.status)) return st; await new Promise((r) => setTimeout(r, 15)); } throw new Error("stuck"); };
    try {
      const id = (await api("/api/projects/open", { folder: root, model: "m", placement: "mine", mode: "auto" })).id;
      // No account: it is told so, and nothing is asked to the person.
      plan = [{ action: "kaggle_run", title: "Train", script: "train.py" }];
      await api("/api/projects/send", { id, text: "train" });
      await until(id, ["done"]);
      expect(told[0]).toContain("NO account connected");
      expect(heard.at(-1)).toContain("NO account connected");

      const k = fakeKaggle({ files: { "model.txt": Buffer.from("m") }, log: "epoch 1" });
      await connectKaggle(TOKEN, true);
      plan = [{ action: "kaggle_run", title: "Leak", script: "train.py", files: [".env"] }, { action: "kaggle_run", title: "Train", script: "train.py", files: ["data.csv"] }];
      await api("/api/projects/send", { id, text: "train" });
      // Also in Auto mode: the files leave this computer.
      const st = await until(id, ["waiting"]);
      expect(heard.at(-1)).toContain("kaggle_secret_file");
      expect(told.at(-1)).toContain("NOT run any work yet");
      expect(st.pending).toMatchObject({ type: "tool", tool: "Kaggle" });
      expect(st.pending.args).toMatch(/Train · GPU · ann \(27\.5 h\)\ntrain\.py\ndata\.csv/);
      expect(k.of("SaveKernel")).toEqual([]);
      await api("/api/projects/approve", { id, action: st.pending.id, approved: true });
      await until(id, ["done"]);
      const run = (await kaggleRuns()).at(-1)!;
      plan = [{ action: "kaggle_wait", id: run.id }];
      await api("/api/projects/send", { id, text: "and?" });
      await until(id, ["done"]);
      expect(heard.at(-1)).toMatch(/Train: done[\s\S]*kaggle-results\/.*model\.txt[\s\S]*epoch 1/);
      expect(readFileSync(join(run.folder, "model.txt"), "utf8")).toBe("m");
      expect(run.folder.startsWith(join(root, "kaggle-results"))).toBe(true);
      for (let i = 0; i < 100 && (await kaggleState(0)).state !== "works"; i++) await new Promise((r) => setTimeout(r, 10));
      await api("/api/projects/send", { id, text: "ok" });
      await until(id, ["done"]);
      expect(told.at(-1)).toContain("WORKS");
    } finally {
      server.close();
    }
  });

  it("stops a run and removes it from Kaggle", async () => {
    const k = fakeKaggle({ states: ["RUNNING"] });
    await connectKaggle(TOKEN, true);
    const run = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    for (let i = 0; i < 100 && !k.kernels.size; i++) await new Promise((r) => setTimeout(r, 5));
    await expect(disconnectKaggle()).rejects.toThrow("kaggle_busy");
    expect((await stopKaggle(run.id)).state).toBe("stopped");
    expect((await followKaggle(run.id)).state).toBe("stopped");
    expect(k.kernels.size).toBe(0);
  });

  it("never writes outside the results' folder, and refuses what it must not send or make", async () => {
    fakeKaggle({ files: { "../../evil.txt": Buffer.from("x") } });
    await connectKaggle(TOKEN, true);
    const run = await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    expect(await followKaggle(run.id)).toMatchObject({ state: "failed", error: "kaggle_unsafe_file" });
    expect(existsSync(join(out, "evil.txt"))).toBe(false);
    await expect(startKaggle({ kind: "script", title: "x", code: "x", packages: ["--index-url=http://evil"] })).rejects.toThrow("kaggle_bad_package");
    await expect(startReadyMade({ kind: "images", text: "a cat\nnude child" })).rejects.toThrow("kaggle_image_refused");
    // Only files of authorised folders, never keys.
    const cfg = { folders: [out] } as never;
    writeFileSync(join(out, ".env"), "K=1");
    await expect(kaggleRun({ config: cfg, client: {} } as never, { kind: "script", code: "x", files: [join(out, ".env")] })).rejects.toThrow("kaggle_secret_file");
    await expect(kaggleRun({ config: { folders: [] } as never, client: {} } as never, { kind: "script", code: "x", files: [join(out, ".env")] })).rejects.toThrow("kaggle_folder");
  });

  it("an assistant needs the person's yes each time, and never connects the account", () => {
    expect(actionByName("kaggle_run")!.level).toBe("sensitive");
    expect(NOT_FOR_AI["POST /api/kaggle/connect"]).toBeTruthy();
  });

  it("a model trained there is never lent", async () => {
    const lab = join(bitpullHome(), "lab");
    await mkdir(lab, { recursive: true });
    const v = (n: number, place: string) => ({ n, kind: "train", at: "", ollama: null, status: "ready", finished: true, place });
    writeFileSync(join(lab, "models.json"), JSON.stringify([{ id: "m", name: "m", repo: "a/b", file: null, trainBase: "a/b", license: "mit", scope: "me", lend: true, current: 1, versions: [v(1, "mine"), v(2, "kaggle")], createdAt: "" }]));
    expect((await finishVersion({ ollamaUrl: "http://x.test", id: "m", n: 2 })).lend).toBe(false);
    await expect(setLend("m", true)).rejects.toThrow("lab_kaggle_no_lend");
  });

  it("every error it can give has words in the app, and assistants read them too", async () => {
    const en = JSON.parse(readFileSync(join(__dirname, "../ui/i18n/en.json"), "utf8"));
    const src = ["kaggle.ts", "kagglerun.ts"].map((f) => readFileSync(join(__dirname, "../src", f), "utf8")).join("");
    const codes = new Set([...src.matchAll(/["`](kaggle_[a-z_]+)[":`]/g)].map((m) => m[1]!));
    expect(codes.size).toBeGreaterThan(20);
    for (const c of codes) expect(en[`lab.err.${c}`], c).toBeTruthy();
    expect(await kaggleHelp("kaggle_phone: verify")).toContain("Phone verify");
    const failing = async () => { throw new Error("kaggle_not_connected"); };
    await expect(actionByName("kaggle_run")!.run({}, failing as never)).rejects.toThrow(/kaggle_not_connected — No Kaggle account is connected yet/);
  });

  it("an assistant can make the guided window appear once, and a token already here is used only when asked", async () => {
    fakeKaggle();
    expect(takeSetup()).toBe(false);
    askSetup();
    expect([takeSetup(), takeSetup()]).toEqual([true, false]);
    process.env.KAGGLE_CONFIG_DIR = out;
    expect(await tokenOnComputer()).toBeNull();
    writeFileSync(join(out, "access_token"), `${TOKEN}\n`);
    expect(await tokenOnComputer()).toBe(TOKEN);
    delete process.env.KAGGLE_CONFIG_DIR;
  });

  it("works from the terminal, and connects only after a yes", async () => {
    const { kaggleCommand } = await import("../src/kagglecli.js");
    const asked: [string, any][] = [];
    const said: string[] = [];
    const api = async (path: string, body?: unknown) => (asked.push([path, body]), { connected: true, user: "ann", id: "r1", folder: "/out", runs: [] });
    const go = (args: string[], answer = "no") => kaggleCommand(args, api, async () => answer, (s) => void said.push(s));
    await go(["connect"]);
    expect(asked).toEqual([]);
    await go(["run", "a.py", "b.csv", "--packages", "polars plotly", "--cpu", "--hours", "2"]);
    expect(asked[0]).toEqual(["/api/kaggle/run", { kind: "script", script: join(process.cwd(), "a.py"), files: [join(process.cwd(), "b.csv")], packages: ["polars", "plotly"], accelerator: "cpu", maxHours: 2 }]);
    await go(["transcribe", "x.mp3"]);
    expect(asked[1]![1]).toEqual({ kind: "transcribe", files: [join(process.cwd(), "x.mp3")] });
    await expect(go(["run"])).rejects.toThrow("Usage");
    expect(said.join("\n")).toContain("bitpull kaggle");
  });

  it("reads Kaggle's log in both its forms", () => {
    expect(logText(JSON.stringify([{ data: "a\n" }, { data: "b" }]))).toBe("a\nb");
    expect(logText("plain")).toBe("plain");
    expect(logText(undefined)).toBe("");
  });
});

// The script that runs on Kaggle, run here for real with its folders moved.
const python = process.platform === "win32" ? null : ["python3"].find((p) => spawnSync(p, ["--version"]).status === 0);
describe.skipIf(!python)("what runs on Kaggle", () => {
  it("puts the files back under their names, runs the code there, and fails when it fails", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "bp-kernel-")));
    const here = (s: string) => s.replace('"/tmp/bitpull", "/kaggle/working"', `"${dir}/work", "${dir}/out"`).replace("/kaggle/input/**", `${dir}/mounted/**`);
    execFileSync("mkdir", ["-p", join(dir, "mounted/datasets/ann/data")]);
    writeFileSync(join(dir, "mounted/datasets/ann/data/bitpull-input.json"), JSON.stringify({ "f0.bin": "voce è.mp3" }));
    writeFileSync(join(dir, "mounted/datasets/ann/data/f0.bin"), "sound");
    const code = 'import os\nd = os.environ["BITPULL_INPUT"]\nfor n in sorted(os.listdir(d)):\n    open("copy-" + n, "w").write(open(os.path.join(d, n)).read() + os.environ["EXTRA"])\n';
    writeFileSync(join(dir, "k.py"), here(wrapper({ code, packages: [], files: { "q.txt": Buffer.from("ciao").toString("base64") }, env: { EXTRA: "!" } })));
    execFileSync(python!, [join(dir, "k.py")]);
    expect(readdirSync(join(dir, "out")).sort()).toEqual(["copy-q.txt", "copy-voce è.mp3"]);
    expect(readFileSync(join(dir, "out", "copy-q.txt"), "utf8")).toBe("ciao!");
    expect(readFileSync(join(dir, "out", "copy-voce è.mp3"), "utf8")).toBe("sound!");
    writeFileSync(join(dir, "bad.py"), here(wrapper({ code: "raise SystemExit(3)", packages: [], files: {} })).replace("/work", "/work2").replace("/mounted/", "/none/"));
    expect(spawnSync(python!, [join(dir, "bad.py")]).status).toBe(3);
  });

  it("has ready-made scripts and a training that are valid Python", async () => {
    const src = readFileSync(join(__dirname, "../src/kaggle.ts"), "utf8") + readFileSync(join(__dirname, "../src/modellab.ts"), "utf8");
    const scripts = [...src.matchAll(/const (ASK|TRANSCRIBE|IMAGES|KAGGLE_TRAIN) = `([\s\S]*?)\n`;/g)];
    expect(scripts.map((m) => m[1])).toEqual(["ASK", "TRANSCRIBE", "IMAGES", "KAGGLE_TRAIN"]);
    for (const m of scripts) {
      const r = spawnSync(python!, ["-c", "import ast,sys; ast.parse(sys.stdin.read())"], { input: m[2]!.replaceAll("\\\\", "\\") });
      expect(r.stderr.toString(), m[1]).toBe("");
    }
  });

  it("says the hours are over before sending anything", async () => {
    const k = fakeKaggle({ used: "108000s" });
    await connectKaggle(TOKEN, true);
    await expect(startKaggle({ kind: "script", title: "x", code: "print(1)" })).rejects.toThrow("kaggle_quota");
    expect(k.of("SaveKernel")).toHaveLength(0);
    // The processor uses no hours.
    await expect(startKaggle({ kind: "script", title: "x", code: "print(1)", accelerator: "cpu" })).resolves.toBeTruthy();
  });

  it("internet only when the work needs it; nothing sent with no hours left or a group in privacy mode", async () => {
    const { kaggleAllowed, needsInternet } = await import("../src/kaggle.js");
    expect(needsInternet("import pandas as pd\nprint(pd.read_csv('x.csv').mean())")).toBe(false);
    expect(needsInternet("print(1)", ["polars"])).toBe(true);
    for (const code of ['AutoModel.from_pretrained("a/b")', "import requests", "torchvision.datasets.MNIST('.', download=True)", "subprocess.run(['wget','x'])"]) expect(needsInternet(code), code).toBe(true);
    const ctx = (privacy: boolean) => ({ config: { token: "t" }, client: { teams: async () => ({ teams: [{ name: "Lab", rules: { privacy } }] }) } }) as never;
    await expect(kaggleAllowed(ctx(true))).rejects.toThrow("kaggle_group_privacy: Lab");
    await expect(kaggleAllowed(ctx(false))).resolves.toBeUndefined();
  });

  it("sends the work once more when Kaggle gives up for a moment", async () => {
    const k = fakeKaggle({ busyOnce: 499 });
    await connectKaggle(TOKEN, true);
    await startKaggle({ kind: "script", title: "x", code: "print(1)" });
    for (let i = 0; i < 200 && (await last()).state !== "done"; i++) await new Promise((r) => setTimeout(r, 20));
    expect((await last()).state).toBe("done");
    expect(k.of("SaveKernel").filter((b) => b.newTitle === (k.of("SaveKernel").at(-1) as { newTitle: string }).newTitle)).toHaveLength(2);
  });

  it("never puts much in the script itself: Kaggle refuses large ones", async () => {
    const k = fakeKaggle();
    await connectKaggle(TOKEN, true);
    const run = await startKaggle({ kind: "script", title: "big", code: `print(1)\n#${"x".repeat(80_000)}`, inputs: [{ name: "a.txt", data: Buffer.alloc(50_000, "a") }] });
    for (let i = 0; i < 300 && !["done", "failed"].includes((await kaggleRuns()).find((x) => x.id === run.id)!.state); i++) await new Promise((r) => setTimeout(r, 20));
    const sent = k.of("SaveKernel").find((b) => b.newTitle.endsWith(run.id));
    expect(sent.text.length).toBeLessThan(20_000);
    expect(sent.datasetDataSources).toHaveLength(1);
    expect(k.of("StartBlobUpload").map((b) => b.contentLength)).toEqual(expect.arrayContaining([50_000, expect.any(Number)]));
    expect(k.of("StartBlobUpload")).toHaveLength(3);
  });
});
