import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startControlServer } from "../src/control.js";
import { connect, findConnector, setHostingClient, siteInfo, startPublish, timing, useConnector, waitJob, type HostingClient } from "../src/deploy.js";
import { connectorsForAi } from "../src/accountconnectors.js";
import type { ProjectOptions } from "../src/projects.js";

timing.pollMs = 10;
const SK = "sk_test_DESKTOP_SECRET_112233";
const PK = "pk_test_DESKTOP_public_445566";

const servers: Server[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const s of servers.splice(0)) s.close();
  setHostingClient(() => null);
});

/** The account as the server keeps it: Stripe connected, the rest not. Records what the computer asked. */
function fakeAccount() {
  const asked: { ids: string[]; ref: string }[] = [];
  const hosted: { site: string; ids: string[] }[] = [];
  const client: HostingClient & { loggedIn: boolean } = {
    loggedIn: true,
    hostingStart: async () => ({ site: "x", jwt: "j", buckets: [], uploadUrl: "https://api.cloudflare.com/client/v4/accounts/acc-bp/workers/assets/upload" }),
    hostingFinish: async (b) => ({ site: b.site, url: `https://${b.site}.bitpull.app` }),
    connectorsAccount: async () => ({ connectors: [{ id: "stripe", name: "Stripe", secrets: ["STRIPE_PUBLISHABLE_KEY", "STRIPE_SECRET_KEY"], public: ["STRIPE_PUBLISHABLE_KEY"] }] }),
    connectorDeviceSecrets: async (ids, ref) => {
      asked.push({ ids, ref });
      return {
        connectors: ids.includes("stripe") ? [{ id: "stripe", name: "Stripe", values: { STRIPE_SECRET_KEY: SK, STRIPE_PUBLISHABLE_KEY: PK }, public: ["STRIPE_PUBLISHABLE_KEY"] }] : [],
        missing: ids.filter((i) => i !== "stripe"),
      };
    },
    connectorsHosted: async (site, ids) => (hosted.push({ site, ids }), { connectors: ids.filter((i) => i === "stripe").map((id) => ({ id, secrets: ["STRIPE_PUBLISHABLE_KEY", "STRIPE_SECRET_KEY"] })), missing: [] }),
  };
  return { client, asked, hosted };
}

function folder(files: Record<string, string>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-conn-")));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

/** A fake provider (Cloudflare, Vercel): answers by method and path, and remembers every call. */
function fakeFetch(routes: Record<string, (body: any) => unknown>) {
  const calls: { method: string; url: string; body: any }[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    let body: any = init.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        /* text */
      }
    }
    calls.push({ method, url: url.href, body });
    for (const [key, fn] of Object.entries(routes)) {
      const [m, re] = key.split(" ");
      if (m === method && new RegExp(`^${re}$`).test(url.host + url.pathname)) {
        const out = fn(body);
        if (out instanceof Response) return out;
        return new Response(typeof out === "string" ? out : JSON.stringify(out ?? {}), { status: 200 });
      }
    }
    return new Response(JSON.stringify({ errors: [{ message: "not found" }] }), { status: 404 });
  });
  return calls;
}

describe("the account's connectors on this computer", () => {
  it("finds a service by id, name or MCP id", () => {
    expect(findConnector("Stripe")?.id).toBe("stripe");
    expect(findConnector("google maps")?.id).toBe("google-maps");
    expect(findConnector("atlassian")?.id).toBe("jira");
    expect(findConnector("figma")).toMatchObject({ keys: false, mcp: true });
    expect(findConnector("custom-my-api")).toMatchObject({ keys: true });
    expect(findConnector("no-such-service-xyz")).toBeNull();
  });

  it("writes the keys to .env.local (public ones also for the pages) and answers with names only", async () => {
    const a = fakeAccount();
    setHostingClient(() => a.client);
    const dir = folder({ "package.json": JSON.stringify({ devDependencies: { vite: "^7" } }), "index.html": "<h1>Shop</h1>" });
    const r = await useConnector(dir, "stripe");
    expect(r).toEqual({ status: "ready", service: "stripe", name: "Stripe", file: ".env.local", server: ["STRIPE_SECRET_KEY"], public: ["STRIPE_PUBLISHABLE_KEY"], browser: ["VITE_STRIPE_PUBLISHABLE_KEY"], devVars: false });
    expect(JSON.stringify(r)).not.toContain(SK);
    expect(JSON.stringify(r)).not.toContain(PK);
    const env = readFileSync(join(dir, ".env.local"), "utf8");
    expect(env).toContain(`STRIPE_SECRET_KEY=${SK}`);
    expect(env).toContain(`VITE_STRIPE_PUBLISHABLE_KEY=${PK}`);
    expect(env).not.toContain(`VITE_STRIPE_SECRET_KEY`);
    if (process.platform !== "win32") expect(statSync(join(dir, ".env.local")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toMatch(/^\.env\.\*$/m);
    // Only the folder's name goes to the server, for the audit (never its full path).
    expect(a.asked).toEqual([{ ids: ["stripe"], ref: basename(dir) }]);
    expect((await siteInfo(dir)).connectors).toEqual([expect.objectContaining({ id: "stripe", vars: ["STRIPE_PUBLISHABLE_KEY", "STRIPE_SECRET_KEY"], browser: ["VITE_STRIPE_PUBLISHABLE_KEY"] })]);
    // Not connected in the account, unknown, MCP only.
    expect(await useConnector(dir, "resend")).toEqual({ status: "not_connected", service: "resend", name: "Resend" });
    expect((await useConnector(dir, "zzz-nothing")).status).toBe("unknown");
    expect((await useConnector(dir, "figma")).status).toBe("no_keys");
    // An app with a server run by wrangler: .dev.vars gets the keys too, and stays out of Git.
    const app = folder({ "package.json": JSON.stringify({ devDependencies: { vite: "^7", wrangler: "^4" } }), ".dev.vars": "OTHER=1\n" });
    expect((await useConnector(app, "stripe")).status).toBe("ready");
    expect(readFileSync(join(app, ".dev.vars"), "utf8")).toContain(`STRIPE_SECRET_KEY=${SK}`);
    expect(readFileSync(join(app, ".gitignore"), "utf8")).toMatch(/^\.dev\.vars$/m);
    // Not logged in: said plainly.
    setHostingClient(() => null);
    await expect(useConnector(dir, "stripe")).rejects.toThrow("not_logged_in");
  });

  it("publishing sets the keys on the person's own Cloudflare (Worker secrets) and Vercel (variables), never in the job's lines", async () => {
    const a = fakeAccount();
    setHostingClient(() => a.client);
    fakeFetch({ "GET api.cloudflare.com/client/v4/accounts": () => ({ result: [{ id: "acc1", name: "Mario" }] }) });
    await connect("cloudflare", { token: "cf-token-1234567890" });
    const dir = folder({ "index.html": "<h1>Shop</h1>" });
    await useConnector(dir, "stripe");
    const calls = fakeFetch({
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/settings": () => new Response("{}", { status: 404 }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/assets-upload-session": () => ({ result: { jwt: "j", buckets: [] } }),
      "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/[a-z0-9-]+": () => ({ result: {} }),
      "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/[a-z0-9-]+/secrets": () => ({ result: {} }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/subdomain": () => ({ result: { subdomain: "mario" } }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/subdomain": () => ({ result: {} }),
    });
    const job = await waitJob(startPublish(dir, "cloudflare"), 10_000);
    expect(job.error).toBeUndefined();
    const put = calls.find((c) => c.method === "PUT" && !c.url.endsWith("/secrets"))!;
    expect(JSON.parse(await ((put.body as FormData).get("metadata") as Blob).text()).keep_bindings).toEqual(["secret_text"]);
    const secrets = calls.filter((c) => c.url.endsWith("/secrets"));
    expect(secrets.map((c) => c.body)).toEqual([
      { name: "STRIPE_PUBLISHABLE_KEY", text: PK, type: "secret_text" },
      { name: "STRIPE_SECRET_KEY", text: SK, type: "secret_text" },
    ]);
    // The newest values were asked again before publishing.
    expect(a.asked.length).toBe(2);
    expect(job.lines.join("\n")).toContain("STRIPE_SECRET_KEY");
    expect(job.lines.join("\n")).not.toContain(SK);

    fakeFetch({ "GET api.vercel.com/v2/user": () => ({ user: { username: "mario" } }) });
    await connect("vercel", { token: "vercel-token-123456" });
    const v = folder({ "package.json": JSON.stringify({ devDependencies: { vite: "^7" } }), "index.html": "<h1>x</h1>" });
    await useConnector(v, "stripe");
    const vcalls = fakeFetch({
      "GET api.vercel.com/v9/projects/.*": () => new Response("{}", { status: 404 }),
      "POST api.vercel.com/v11/projects": (b) => ({ id: "prj_1", name: b.name }),
      "PATCH api.vercel.com/v9/projects/prj_1": () => ({}),
      "POST api.vercel.com/v10/projects/prj_1/env": () => ({ created: [] }),
      "POST api.vercel.com/v2/files": () => "",
      "POST api.vercel.com/v13/deployments": () => ({ id: "dpl_1", readyState: "READY", url: "x.vercel.app", alias: [] }),
    });
    const vjob = await waitJob(startPublish(v, "vercel"), 20_000);
    expect(vjob.error).toBeUndefined();
    const env = vcalls.find((c) => c.url.includes("/env"))!.body as { key: string; value: string }[];
    expect(Object.fromEntries(env.map((e) => [e.key, e.value]))).toEqual({ STRIPE_SECRET_KEY: SK, STRIPE_PUBLISHABLE_KEY: PK, VITE_STRIPE_PUBLISHABLE_KEY: PK });
    expect(vjob.lines.join("\n")).not.toContain(SK);
  }, 40_000);

  it("BitPull's hosting: the server sets the keys on an app's Worker; this computer sends no value", async () => {
    const a = fakeAccount();
    setHostingClient(() => a.client);
    const dir = folder({ "index.html": "<h1>App</h1>", "bitpull.json": JSON.stringify({ backend: true, language: "python" }), "server/entry.py": "from workers import Response\n" });
    await useConnector(dir, "stripe");
    fakeFetch({ "POST api.cloudflare.com/client/v4/accounts/acc-bp/workers/assets/upload": () => ({ result: { jwt: "done" } }) });
    const job = await waitJob(startPublish(dir, "bitpull"), 10_000);
    expect(job.error).toBeUndefined();
    expect(a.hosted).toEqual([{ site: "x", ids: ["stripe"] }]);
    expect(job.lines.join("\n")).not.toContain(SK);
  });
});

describe("the agent of Projects and the app's routes", () => {
  async function start(replies: string[], client: object) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "bitpull-conn-project-")));
    writeFileSync(join(root, "package.json"), JSON.stringify({ devDependencies: { vite: "^7" } }));
    const seen: string[] = [];
    const script = [...replies];
    const model: ProjectOptions["model"] = async (r) => {
      seen.push(JSON.stringify(r.messages));
      return { content: script.shift() ?? '{"action":"done","message":"finished"}' };
    };
    const config = { folders: [root], controlToken: "secret-token", controlPort: 0, lending: { sandbox: "auto" } };
    const server = await startControlServer({ config, client } as never, {} as never, 0, { projects: { modelInfo: async () => ({ size: "small", creditsPerMillion: 2 }), model } });
    servers.push(server);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const api = async (path: string, body?: unknown) => {
      const res = await fetch(base + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": "secret-token" }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, text: await res.text() };
    };
    return { root, seen, api };
  }

  it("use_connector: the agent attaches by itself, gets names only, and the app shows Connect for a missing one", async () => {
    const a = fakeAccount();
    const p = await start([JSON.stringify({ action: "use_connector", service: "stripe" }), JSON.stringify({ action: "use_connector", service: "Resend" })], a.client);
    const id = JSON.parse((await p.api("/api/projects/open", { folder: p.root, model: "m", placement: "mine", mode: "ask" })).text).id;
    await p.api("/api/projects/send", { id, text: "add payments and emails" });
    let state: any;
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
      state = JSON.parse((await p.api("/api/projects/state", { id })).text);
      if (state.status === "done") break;
    }
    expect(state.status).toBe("done");
    expect(readFileSync(join(p.root, ".env.local"), "utf8")).toContain(`STRIPE_SECRET_KEY=${SK}`);
    const toModel = p.seen.join("\n");
    expect(toModel).toContain("STRIPE_SECRET_KEY");
    expect(toModel).toContain("VITE_STRIPE_PUBLISHABLE_KEY");
    expect(toModel).toContain("not_connected");
    expect(toModel).not.toContain(SK);
    expect(toModel).not.toContain(PK);
    expect(JSON.stringify(state.events)).not.toContain(SK);
    expect(state.events).toContainEqual(expect.objectContaining({ kind: "notice", code: "connector_needed", text: "Resend", action: "resend" }));

    // The routes: the cards (one per service, local MCP merged), and use for an authorised folder only.
    const cards = JSON.parse((await p.api("/api/connectors/account")).text);
    expect(cards.connectors.find((c: any) => c.id === "stripe")).toMatchObject({ connected: true, account: { secrets: ["STRIPE_PUBLISHABLE_KEY", "STRIPE_SECRET_KEY"] } });
    expect(cards.connectors.find((c: any) => c.id === "figma")).toMatchObject({ local: { id: "figma", added: false }, connected: false });
    expect(new Set(cards.connectors.map((c: any) => c.id)).size).toBe(cards.connectors.length);
    const forAi = JSON.stringify(connectorsForAi(cards));
    expect(forAi).not.toContain(SK);
    const used = await p.api("/api/connectors/use", { folder: p.root, service: "stripe" });
    expect(used.status).toBe(200);
    expect(used.text).not.toContain(SK);
    expect((await p.api("/api/connectors/use", { folder: tmpdir(), service: "stripe" })).text).toContain("folder_not_authorised");
  });
});
