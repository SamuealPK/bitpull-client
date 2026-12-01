import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bitpullHome } from "../src/config.js";
import { setHostingClient, siteRollback, siteVersions, startPublish, timing, waitJob } from "../src/deploy.js";

timing.pollMs = 10;

/** Fake providers: answers by method and host+path, remembers every call. Never the real APIs. */
function fakeFetch(routes: Record<string, (body: any, url: URL) => unknown>) {
  const calls: { method: string; url: string; body: any }[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, url: url.href, body });
    for (const [key, fn] of Object.entries(routes)) {
      const [m, re] = key.split(" ");
      if (m === method && new RegExp(`^${re}$`).test(url.host + url.pathname)) {
        const out = fn(body, url);
        if (out instanceof Response) return out;
        return new Response(typeof out === "string" ? out : JSON.stringify(out ?? {}), { status: 200 });
      }
    }
    return new Response(JSON.stringify({ errors: [{ message: "not found" }] }), { status: 404 });
  });
  return calls;
}
const refuse = (status: number, message: string) => () => new Response(JSON.stringify({ success: false, errors: [{ message }], error: { message } }), { status });

function setup(sites: Record<string, unknown>, accounts: Record<string, unknown> = {}) {
  mkdirSync(bitpullHome(), { recursive: true });
  writeFileSync(join(bitpullHome(), "sites.json"), JSON.stringify({ sites }));
  writeFileSync(join(bitpullHome(), "accounts.json"), JSON.stringify(accounts));
}
const at = "2026-11-30T10:00:00.000Z";
const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const V3 = "33333333-3333-4333-8333-333333333333";

beforeEach(() => setHostingClient(() => null));
afterEach(() => vi.unstubAllGlobals());

describe("versions of a site on the person's own Cloudflare", () => {
  const folder = "/tmp/forno-cf-versions";
  const CF = "api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/forno";
  beforeEach(() => setup({ [folder]: { services: [], hosting: { provider: "cloudflare", name: "forno", url: "https://forno.me.workers.dev", at } } }, { cloudflare: { token: "cf-fake-key", label: "Me", accountId: "acc1", connectedAt: at } }));
  const history = (live: string) => ({
    [`GET ${CF}/versions`]: (_b: unknown, url: URL) => {
      expect(url.searchParams.get("deployable")).toBe("true");
      return {
        success: true,
        result: {
          items: [
            { id: V1, number: 1, metadata: { created_on: "2026-11-01T09:00:00Z", author_email: "me@example.com", source: "dash" } },
            { id: V3, number: 3, metadata: { created_on: "2026-11-20T09:00:00Z", author_email: "me@example.com", source: "api" } },
            { id: V2, number: 2, metadata: { created_on: "2026-11-10T09:00:00Z", author_email: "me@example.com", source: "wrangler" }, annotations: { "workers/message": "fix header" } },
          ],
        },
      };
    },
    [`GET ${CF}/versions/${V3}`]: () => ({ success: true, result: { id: V3, annotations: { "workers/message": "Published with BitPull on 2026-11-20T09:00:00.000Z", "workers/tag": "bitpull:4:52000" } } }),
    [`GET ${CF}/versions/${V1}`]: () => ({ success: true, result: { id: V1 } }),
    [`GET ${CF}/deployments`]: () => ({ success: true, result: { deployments: [{ id: "d2", versions: [{ version_id: live, percentage: 100 }] }, { id: "d1", versions: [{ version_id: V1, percentage: 100 }] }] } }),
  });

  it("lists Cloudflare's versions newest first, with who published them, BitPull's size and the live one", async () => {
    fakeFetch(history(V3));
    const r = await siteVersions({ folder });
    expect(r).toEqual({
      provider: "cloudflare",
      versions: [
        { id: V3, number: 3, at: "2026-11-20T09:00:00Z", via: "bitpull", by: "me@example.com", files: 4, bytes: 52000, live: true },
        { id: V2, number: 2, at: "2026-11-10T09:00:00Z", via: "other", by: "me@example.com", message: "fix header", live: false },
        { id: V1, number: 1, at: "2026-11-01T09:00:00Z", via: "other", by: "me@example.com", live: false },
      ],
    });
    expect(JSON.stringify(r)).not.toContain("cf-fake-key");
  });

  it("puts an earlier version back online with a deployment at 100%, and says plainly when it cannot", async () => {
    const calls = fakeFetch({ ...history(V3), [`POST ${CF}/deployments`]: () => ({ success: true, result: { id: "d3" } }) });
    expect(await siteRollback({ folder }, V2)).toEqual({ provider: "cloudflare", version: V2 });
    const dep = calls.find((c) => c.method === "POST")!;
    expect(dep.body).toEqual({ strategy: "percentage", versions: [{ version_id: V2, percentage: 100 }], annotations: { "workers/message": "Put back online with BitPull: version 2" } });
    // Already live: nothing is sent.
    expect(await siteRollback({ folder }, V3)).toMatchObject({ already: true });
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    // Deleted by Cloudflare (too old), or never this site's.
    await expect(siteRollback({ folder }, "44444444-4444-4444-8444-444444444444")).rejects.toThrow("version_not_found");
    await expect(siteRollback({ folder }, "../settings")).rejects.toThrow("version_not_found");
    fakeFetch({ ...history(V3), [`POST ${CF}/deployments`]: refuse(400, "binding changed since this version") });
    await expect(siteRollback({ folder }, V2)).rejects.toThrow(/^rollback_refused: .*binding changed/);
    fakeFetch({ ...history(V3), [`POST ${CF}/deployments`]: refuse(403, "Authentication error") });
    await expect(siteRollback({ folder }, V2)).rejects.toThrow("rollback_key_refused_cloudflare");
  });
});

describe("versions of a site on the person's own Vercel", () => {
  const folder = "/tmp/forno-vercel-versions";
  const deployments = [
    { uid: "dpl_old", created: Date.parse("2026-11-01T09:00:00Z"), creator: { username: "mario" }, meta: { githubCommitMessage: "first" }, isRollbackCandidate: true },
    { uid: "dpl_new", created: Date.parse("2026-11-20T09:00:00Z"), creator: { username: "mario" }, meta: { bitpull: "1", bitpullFiles: "3", bitpullBytes: "4096" }, isRollbackCandidate: true },
    { uid: "dpl_mid", created: Date.parse("2026-11-10T09:00:00Z"), creator: { username: "mario" }, meta: { bitpull: "1", bitpullFiles: "2", bitpullBytes: "2048" }, isRollbackCandidate: true },
  ];
  beforeEach(() => setup({ [folder]: { services: [], hosting: { provider: "vercel", name: "forno", projectId: "prj_1", url: "https://forno.vercel.app", at } } }, { vercel: { token: "vc-fake-key", label: "mario", connectedAt: at } }));
  const project = (extra: Record<string, unknown> = {}) => ({
    "GET api.vercel.com/v9/projects/prj_1": (_b: unknown, url: URL) => {
      expect(url.searchParams.get("rollbackInfo")).toBe("true");
      return { id: "prj_1", targets: { production: { id: "dpl_new" } }, lastAliasRequest: null, ...extra };
    },
    "GET api.vercel.com/v7/deployments": (_b: unknown, url: URL) => {
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ projectId: "prj_1", target: "production", state: "READY" });
      return { deployments };
    },
  });

  it("lists the production deployments with BitPull's size, the author and the live one", async () => {
    fakeFetch(project());
    expect(await siteVersions({ folder })).toEqual({
      provider: "vercel",
      versions: [
        { id: "dpl_new", at: "2026-11-20T09:00:00.000Z", via: "bitpull", by: "mario", files: 3, bytes: 4096, live: true },
        { id: "dpl_mid", at: "2026-11-10T09:00:00.000Z", via: "bitpull", by: "mario", files: 2, bytes: 2048, live: false },
        { id: "dpl_old", at: "2026-11-01T09:00:00.000Z", via: "other", by: "mario", message: "first", live: false },
      ],
    });
    // After a rollback, the list says so (the next publish puts the new files online).
    fakeFetch(project({ targets: { production: { id: "dpl_mid" } }, lastAliasRequest: { type: "rollback", jobStatus: "succeeded", toDeploymentId: "dpl_mid", fromDeploymentId: "dpl_new", requestedAt: 1 } }));
    const back = await siteVersions({ folder });
    expect(back.rolledBack).toBe(true);
    expect(back.versions.find((v) => v.live)!.id).toBe("dpl_mid");
  });

  it("rolls back with Vercel's rollback endpoint, and explains the free plan, a busy project and a deleted deployment", async () => {
    const calls = fakeFetch({ ...project(), "POST api.vercel.com/v1/projects/prj_1/rollback/dpl_mid": () => new Response("{}", { status: 201 }) });
    expect(await siteRollback({ folder }, "dpl_mid")).toEqual({ provider: "vercel", version: "dpl_mid" });
    expect(calls.find((c) => c.method === "POST")!.url).toContain("/v1/projects/prj_1/rollback/dpl_mid?description=");
    expect(await siteRollback({ folder }, "dpl_new")).toMatchObject({ already: true });
    await expect(siteRollback({ folder }, "dpl_x/../../v2/user")).rejects.toThrow("version_not_found");
    fakeFetch({ ...project(), "POST api.vercel.com/v1/projects/prj_1/rollback/dpl_old": refuse(402, "Upgrade to Pro to roll back to this deployment") });
    await expect(siteRollback({ folder }, "dpl_old")).rejects.toThrow("vercel_rollback_plan");
    fakeFetch({ ...project(), "POST api.vercel.com/v1/projects/prj_1/rollback/dpl_old": refuse(403, "Hobby teams can only roll back to the previous production deployment") });
    await expect(siteRollback({ folder }, "dpl_old")).rejects.toThrow("vercel_rollback_plan");
    fakeFetch({ ...project(), "POST api.vercel.com/v1/projects/prj_1/rollback/dpl_old": refuse(409, "A rollback is already in progress") });
    await expect(siteRollback({ folder }, "dpl_old")).rejects.toThrow("rollback_busy");
    fakeFetch({ ...project(), "POST api.vercel.com/v1/projects/prj_1/rollback/dpl_old": refuse(410, "deployment deleted") });
    await expect(siteRollback({ folder }, "dpl_old")).rejects.toThrow("version_not_found");
  });

  it("a publish after a rollback puts the new deployment online (promote), at the same address", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bitpull-ver-"));
    writeFileSync(join(dir, "index.html"), "<h1>new</h1>");
    setup({ [dir]: { services: [], hosting: { provider: "vercel", name: "forno", projectId: "prj_1", url: "https://forno.vercel.app", at } } }, { vercel: { token: "vc-fake-key", label: "mario", connectedAt: at } });
    const calls = fakeFetch({
      "GET api.vercel.com/v9/projects/(forno|prj_1)": () => ({ id: "prj_1", name: "forno", lastAliasRequest: { type: "rollback", jobStatus: "succeeded", toDeploymentId: "dpl_mid", fromDeploymentId: "dpl_new", requestedAt: 1 } }),
      "POST api.vercel.com/v2/files": () => "",
      "POST api.vercel.com/v13/deployments": () => ({ id: "dpl_newer", readyState: "QUEUED" }),
      "GET api.vercel.com/v13/deployments/dpl_newer": () => ({ id: "dpl_newer", readyState: "READY", url: "forno-abc.vercel.app", alias: [] }),
      "POST api.vercel.com/v10/projects/prj_1/promote/dpl_newer": () => new Response("{}", { status: 201 }),
    });
    const job = await waitJob(startPublish(dir, "vercel"), 20_000);
    expect(job.error).toBeUndefined();
    expect(job.result!.url).toBe("https://forno.vercel.app");
    expect(calls.some((c) => c.method === "POST" && c.url.includes("/v10/projects/prj_1/promote/dpl_newer"))).toBe(true);
    const deploy = calls.find((c) => c.method === "POST" && c.url.includes("/v13/deployments"))!.body;
    expect(deploy.meta).toMatchObject({ bitpull: "1", bitpullFiles: "1", bitpullBytes: "12" });
  }, 30_000);

  it("a normal publish does not promote anything", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bitpull-ver-"));
    writeFileSync(join(dir, "index.html"), "<h1>new</h1>");
    setup({ [dir]: { services: [], hosting: { provider: "vercel", name: "forno", projectId: "prj_1", url: "https://forno.vercel.app", at } } }, { vercel: { token: "vc-fake-key", label: "mario", connectedAt: at } });
    const calls = fakeFetch({
      "GET api.vercel.com/v9/projects/(forno|prj_1)": () => ({ id: "prj_1", name: "forno", lastAliasRequest: { type: "promote", jobStatus: "succeeded", toDeploymentId: "dpl_x", fromDeploymentId: "dpl_y", requestedAt: 1 } }),
      "POST api.vercel.com/v2/files": () => "",
      "POST api.vercel.com/v13/deployments": () => ({ id: "dpl_newer", readyState: "READY", url: "forno-abc.vercel.app", alias: ["forno.vercel.app"] }),
    });
    const job = await waitJob(startPublish(dir, "vercel"), 20_000);
    expect(job.result!.url).toBe("https://forno.vercel.app");
    expect(calls.some((c) => c.url.includes("/promote/"))).toBe(false);
  }, 30_000);
});

describe("versions of a site hosted by BitPull", () => {
  it("asks BitPull's server, for a folder's site or one published elsewhere", async () => {
    const seen: string[] = [];
    setHostingClient(() => ({
      hostingStart: async () => ({ site: "", jwt: "", buckets: [], uploadUrl: "" }),
      hostingFinish: async () => ({ site: "", url: "" }),
      hostingVersions: async (site) => (seen.push(`list ${site}`), { versions: [{ id: V2, number: 2, at, via: "bitpull" as const, files: 1, bytes: 10, live: true }] }),
      hostingRollback: async (site, version) => (seen.push(`back ${site} ${version}`), {}),
    }));
    setup({ "/tmp/forno-bp": { services: [], hosting: { provider: "bitpull", name: "forno-ab12", url: "https://forno-ab12.x.workers.dev", at } } });
    expect((await siteVersions({ folder: "/tmp/forno-bp" })).versions).toHaveLength(1);
    expect(await siteRollback({ site: "forno-ab12" }, V1)).toEqual({ provider: "bitpull", version: V1 });
    await expect(siteRollback({ site: "forno-ab12" }, "not-a-version")).rejects.toThrow("version_not_found");
    expect(seen).toEqual(["list forno-ab12", `back forno-ab12 ${V1}`]);
  });
  it("needs the person logged in", async () => {
    setup({});
    await expect(siteVersions({ site: "forno-ab12" })).rejects.toThrow("not_logged_in");
  });
});
