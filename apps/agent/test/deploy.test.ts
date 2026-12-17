import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { accounts, startSupabaseMigrate, cloudflareHash, setHostingClient, unpublishBitpull, workersSubdomainNames, timing, collectFiles, connect, disconnect, parseEnv, parseUpstash, projectName, siteInfo, startPublish, startService, waitJob, writeEnv } from "../src/deploy.js";
import { bitpullHome } from "../src/config.js";
import { createSite, siteSlug } from "../src/sitekit.js";

timing.pollMs = 10;
afterEach(() => {
  vi.unstubAllGlobals();
});

/** A fake provider: answers by method and path, and remembers every call. */
function fakeFetch(routes: Record<string, (body: any, url: URL, init: RequestInit) => unknown>) {
  const calls: { method: string; url: string; body: any; headers: Record<string, string> }[] = [];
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
    calls.push({ method, url: url.href, body, headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)) });
    for (const [key, fn] of Object.entries(routes)) {
      const [m, re] = key.split(" ");
      if (m === method && new RegExp(`^${re}$`).test(url.host + url.pathname)) {
        const out = fn(body, url, init);
        if (out instanceof Response) return out;
        return new Response(typeof out === "string" ? out : JSON.stringify(out ?? {}), { status: 200 });
      }
    }
    return new Response(JSON.stringify({ errors: [{ message: "not found" }] }), { status: 404 });
  });
  return calls;
}

function site(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "bitpull-site-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

describe("site files", () => {
  it("never uploads keys, .env files, hidden files or installed packages", async () => {
    const dir = site({ "index.html": "<h1>x</h1>", "a/b.css": "b{}", ".env": "K=1", ".env.local": "K=2", "node_modules/x/i.js": "", ".git/HEAD": "", "id_rsa": "k", ".well-known/security.txt": "s", "dist/index.html": "d" });
    expect((await collectFiles(dir)).map((f) => f.rel).sort()).toEqual([".well-known/security.txt", "a/b.css", "dist/index.html", "index.html"]);
    expect((await collectFiles(dir, new Set(["dist"]))).map((f) => f.rel)).not.toContain("dist/index.html");
  });

  it("hashes assets as Cloudflare does", () => {
    const bytes = Buffer.from("<h1>hi</h1>");
    expect(cloudflareHash(bytes, "index.html")).toBe(createHash("sha256").update(`${bytes.toString("base64")}html`).digest("hex").slice(0, 32));
  });

  it("names projects in the providers' alphabet", () => {
    expect(projectName("/x/Panificio Mario è bello!")).toBe("panificio-mario-e-bello");
    expect(projectName("/x/ab")).toMatch(/^site-ab$/);
    expect(siteSlug("  ")).toBe("my-site");
  });

  it("writes keys to .env.local and keeps it out of Git", async () => {
    const dir = site({ ".env.local": "OLD=1\nKEEP=yes\n", ".gitignore": "node_modules\n" });
    await writeEnv(dir, { OLD: "2", NEW: "a b#c" });
    const env = parseEnv(readFileSync(join(dir, ".env.local"), "utf8"));
    expect(env).toEqual({ OLD: "2", KEEP: "yes", NEW: "a b#c" });
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".env.*");
    if (process.platform !== "win32") expect(statSync(join(dir, ".env.local")).mode & 0o077).toBe(0);
  });

  it("reads Upstash's Markdown answer", () => {
    const md = "# Your Redis\n\n- REST URL: https://brave-cat-1234.upstash.io\n- REST Token: `AYW1ASQgZmFrZXRva2VuZm9ydGVzdGluZ29ubHkxMjM0NTY3ODk`\n\nClaim it: https://console.upstash.com/claim?id=abc\n";
    expect(parseUpstash(md)).toEqual({ url: "https://brave-cat-1234.upstash.io", token: "AYW1ASQgZmFrZXRva2VuZm9ydGVzdGluZ29ubHkxMjM0NTY3ODk", claimUrl: "https://console.upstash.com/claim?id=abc" });
    expect(parseUpstash("nothing here")).toBeNull();
  });

  it("makes a new site that never overwrites a folder", async () => {
    const parent = mkdtempSync(join(tmpdir(), "bitpull-sites-"));
    const a = await createSite({ name: "Panificio Mario", description: "menu e orari", template: "react", parent });
    expect(a.folder).toBe(join(parent, "panificio-mario"));
    expect(JSON.parse(readFileSync(join(a.folder, "package.json"), "utf8")).scripts.build).toBe("vite build");
    expect(readFileSync(join(a.folder, "BITPULL.md"), "utf8")).toContain("menu e orari");
    expect(a.prompt).toContain("menu e orari");
    const b = await createSite({ name: "Panificio Mario", parent });
    expect(b.folder).toBe(join(parent, "panificio-mario-2"));
    await expect(createSite({ name: " ", parent })).rejects.toThrow("site_name_missing");
  });
});

describe("accounts", () => {
  it("checks a key, keeps it only on this computer and never shows it", async () => {
    fakeFetch({ "GET api.cloudflare.com/client/v4/accounts": () => ({ result: [{ id: "acc1", name: "Mario's account" }] }) });
    await expect(connect("cloudflare", { token: "short" })).rejects.toThrow("account_bad_key");
    expect(await connect("cloudflare", { token: "cf-token-1234567890" })).toEqual({ provider: "cloudflare", label: "Mario's account" });
    const list = await accounts();
    expect(list.find((a) => a.provider === "cloudflare")).toMatchObject({ connected: true, label: "Mario's account" });
    expect(JSON.stringify(list)).not.toContain("cf-token-1234567890");
    const file = join(bitpullHome(), "accounts.json");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
    await disconnect("cloudflare");
    expect((await accounts()).find((a) => a.provider === "cloudflare")!.connected).toBe(false);
  });

  it("says plainly when the provider refuses the key", async () => {
    fakeFetch({ "GET api.vercel.com/v2/user": () => new Response(JSON.stringify({ error: { message: "invalid token" } }), { status: 403 }) });
    await expect(connect("vercel", { token: "vercel-bad-token-123" })).rejects.toThrow(/^key_refused/);
  });

  it("Upstash needs the email too", async () => {
    await expect(connect("upstash", { token: "upstash-key-123456" })).rejects.toThrow("account_email_needed");
  });
});

describe("publishing", () => {
  it("Cloudflare: uploads the assets, the Worker that serves them, and turns its address on, without replacing a Worker of the same name", async () => {
    fakeFetch({ "GET api.cloudflare.com/client/v4/accounts": () => ({ result: [{ id: "acc1", name: "Mario" }] }) });
    await connect("cloudflare", { token: "cf-token-1234567890" });
    const dir = site({ "index.html": "<h1>Shop</h1>", "app.js": "x()" });
    const name = projectName(dir);
    const calls = fakeFetch({
      [`GET api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/${name}/settings`]: () => ({ result: {} }), // taken
      [`POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/${name}-[0-9a-f]{4}/assets-upload-session`]: (body) => ({ result: { jwt: "upload-jwt", buckets: [Object.values(body.manifest).map((m: any) => m.hash)] } }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/assets/upload": () => new Response(JSON.stringify({ result: { jwt: "done-jwt" } }), { status: 201 }),
      [`PUT api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/${name}-[0-9a-f]{4}`]: () => ({ result: {} }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/subdomain": () => ({ result: { subdomain: "mario" } }),
      [`POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/${name}-[0-9a-f]{4}/subdomain`]: () => ({ result: { enabled: true } }),
    });
    const job = await waitJob(startPublish(dir, "cloudflare"), 10_000);
    expect(job.error).toBeUndefined();
    expect(job.status).toBe("done");
    expect(job.result!.url).toMatch(new RegExp(`^https://${name}-[0-9a-f]{4}\\.mario\\.workers\\.dev$`));
    const session = calls.find((c) => c.url.endsWith("/assets-upload-session"))!;
    expect(Object.keys(session.body.manifest).sort()).toEqual(["/app.js", "/index.html"]);
    const upload = calls.find((c) => c.url.includes("/assets/upload"))!;
    expect(upload.url).toContain("base64=true");
    expect(upload.headers.authorization).toBe("Bearer upload-jwt");
    const put = calls.find((c) => c.method === "PUT")!;
    const meta = JSON.parse(await ((put.body as FormData).get("metadata") as Blob).text());
    expect(meta.assets).toEqual({ jwt: "done-jwt", config: { not_found_handling: "single-page-application", html_handling: "auto-trailing-slash" } });
    // Marked as BitPull's in Cloudflare's version history, with its size.
    expect(meta.annotations["workers/tag"]).toBe("bitpull:2:16");
    expect(meta.annotations["workers/message"]).toMatch(/^Published with BitPull on \d{4}-/);
    expect((await siteInfo(dir)).hosting).toMatchObject({ provider: "cloudflare", url: job.result!.url });
    // Publishing again goes to the same Worker.
    const again = fakeFetch({
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/assets-upload-session": () => ({ result: { jwt: "j", buckets: [] } }),
      "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*": () => ({ result: {} }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/subdomain": () => ({ result: { subdomain: "mario" } }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/subdomain": () => ({ result: {} }),
    });
    const job2 = await waitJob(startPublish(dir, "cloudflare"), 10_000);
    expect(job2.result!.url).toBe(job.result!.url);
    expect(again.some((c) => c.url.endsWith("/settings"))).toBe(false);
  });

  it("Cloudflare: an app with a Python backend gets its database, file storage and server on the person's own account", async () => {
    fakeFetch({ "GET api.cloudflare.com/client/v4/accounts": () => ({ result: [{ id: "acc1", name: "Mario" }] }) });
    await connect("cloudflare", { token: "cf-token-1234567890" });
    const dir = site({ "index.html": "<h1>App</h1>", "bitpull.json": JSON.stringify({ backend: true, language: "python" }), "server/entry.py": "from app import *\n", "server/app.py": "x = 1\n", "db/migrations/0001_init.sql": "CREATE TABLE notes (id INTEGER)" });
    const queries: string[] = [];
    const calls = fakeFetch({
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/settings": () => new Response("{}", { status: 404 }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/assets-upload-session": () => ({ result: { jwt: "j", buckets: [] } }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/d1/database": () => ({ result: [] }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/d1/database": () => ({ result: { uuid: "d1-uuid" } }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/r2/buckets/.*": () => new Response("{}", { status: 404 }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/r2/buckets": () => ({ result: {} }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/d1/database/d1-uuid/query": (b) => (queries.push(b.sql), { result: [{ results: [] }] }),
      "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*": () => ({ result: {} }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/subdomain": () => ({ result: { subdomain: "mario" } }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/subdomain": () => ({ result: {} }),
    });
    const job = await waitJob(startPublish(dir, "cloudflare"), 10_000);
    expect(job.error).toBeUndefined();
    expect(queries).toContain("CREATE TABLE notes (id INTEGER)");
    const put = calls.find((c) => c.method === "PUT" && c.url.includes("/workers/scripts/"))!;
    const form = put.body as FormData;
    const meta = JSON.parse(await (form.get("metadata") as Blob).text());
    expect(meta.main_module).toBe("entry.py");
    expect(meta.compatibility_flags).toEqual(["python_workers"]);
    expect(meta.bindings.map((b: any) => b.name)).toEqual(["ASSETS", "DB", "FILES", "AUTH_SECRET", "SITE_ID"]);
    expect(form.get("app.py")).toBeTruthy();
  });

  it("Cloudflare: a new account without a workers.dev address gets one, named after the account", async () => {
    fakeFetch({ "GET api.cloudflare.com/client/v4/accounts": () => ({ result: [{ id: "acc1", name: "Mario Rossi's Account" }] }) });
    await connect("cloudflare", { token: "cf-token-1234567890" });
    const dir = site({ "index.html": "<h1>Shop</h1>" });
    const calls = fakeFetch({
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/settings": () => new Response("{}", { status: 404 }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/assets-upload-session": () => ({ result: { jwt: "j", buckets: [] } }),
      "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*": () => ({ result: {} }),
      "GET api.cloudflare.com/client/v4/accounts/acc1/workers/subdomain": () => new Response(JSON.stringify({ success: false, errors: [{ code: 10007, message: "no subdomain" }] }), { status: 404 }),
      "PUT api.cloudflare.com/client/v4/accounts/acc1/workers/subdomain": (b) => ({ result: { subdomain: b.subdomain } }),
      "POST api.cloudflare.com/client/v4/accounts/acc1/workers/scripts/.*/subdomain": () => ({ result: {} }),
    });
    const job = await waitJob(startPublish(dir, "cloudflare"), 10_000);
    expect(job.error).toBeUndefined();
    expect(job.result!.url).toMatch(/\.mario-rossi-s-account\.workers\.dev$/);
    expect(calls.filter((c) => c.method === "PUT" && c.url.endsWith("/workers/subdomain"))).toHaveLength(1);
    expect(workersSubdomainNames("Été & Co.", () => 0.5)).toEqual(["ete-co", "ete-co-5500", "ete-co-5500", "ete-co-5500"]);
    expect(workersSubdomainNames("!!!")[0]).toBe("my-sites");
  });

  it("BitPull: publishes with no account of the person's own, uploading only to Cloudflare with the upload token", async () => {
    const dir = site({ "index.html": "<h1>Bakery</h1>", "menu.html": "<p>bread</p>" });
    const asked: unknown[] = [];
    setHostingClient(() => null);
    expect((await accounts()).find((a) => a.provider === "bitpull")!.connected).toBe(false);
    const failed = await waitJob(startPublish(dir, "bitpull"), 10_000);
    expect(failed.error).toBe("not_logged_in");
    setHostingClient(() => ({
      hostingStart: async (b) => (asked.push(b), { site: "bakery-ab12", jwt: "upload-jwt", buckets: [Object.values(b.manifest).map((m) => m.hash)], uploadUrl: "https://api.cloudflare.com/client/v4/accounts/acc-bp/workers/assets/upload?base64=true" }),
      hostingFinish: async (b) => (asked.push(b), { site: b.site, url: "https://bakery-ab12.bitpull-sites.workers.dev" }),
    }));
    expect((await accounts()).find((a) => a.provider === "bitpull")!.connected).toBe(true);
    const calls = fakeFetch({ "POST api.cloudflare.com/client/v4/accounts/acc-bp/workers/assets/upload": () => ({ result: { jwt: "done-jwt" } }) });
    const job = await waitJob(startPublish(dir, "bitpull"), 10_000);
    expect(job.error).toBeUndefined();
    expect(job.result!.url).toBe("https://bakery-ab12.bitpull-sites.workers.dev");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.authorization).toBe("Bearer upload-jwt");
    expect(Object.keys((asked[0] as any).manifest).sort()).toEqual(["/index.html", "/menu.html"]);
    expect(asked[1]).toMatchObject({ site: "bakery-ab12", completion: "done-jwt", files: 2 });
    expect((await siteInfo(dir)).hosting).toMatchObject({ provider: "bitpull", name: "bakery-ab12" });
    // An upload address that is not Cloudflare's is refused.
    setHostingClient(() => ({ hostingStart: async () => ({ site: "x", jwt: "j", buckets: [], uploadUrl: "https://evil.example/upload" }), hostingFinish: async () => ({ site: "x", url: "" }) }));
    expect((await waitJob(startPublish(dir, "bitpull"), 10_000)).error).toBe("hosting_provider_error");
    const removed: string[] = [];
    await unpublishBitpull(dir, async (s) => removed.push(s));
    expect(removed).toEqual(["bakery-ab12"]);
    expect((await siteInfo(dir)).hosting).toBeUndefined();
    setHostingClient(() => null);
  });

  it("BitPull: a project brought from the browser updates the site it already has, never a second one", async () => {
    const asked: any[] = [];
    setHostingClient(() => ({
      hostingStart: async (b) => (asked.push(b), { site: b.site ?? "new-site", jwt: "upload-jwt", buckets: [], uploadUrl: "https://api.cloudflare.com/client/v4/accounts/acc-bp/workers/assets/upload" }),
      hostingFinish: async (b) => ({ site: b.site, url: `https://${b.site}.bitpull-sites.workers.dev` }),
    }));
    fakeFetch({});
    const link = (o: object) => JSON.stringify({ id: "00000000-0000-4000-8000-000000000001", name: "Pizzeria", kind: "site", site: "pizzeria-1a2b", siteUrl: "https://pizzeria-1a2b.bitpull-sites.workers.dev", workspace: null, rev: 1, files: {}, sync: true, syncedAt: "2026-12-16T00:00:00Z", conflict: null, ...o });
    const mine = site({ "index.html": "<h1>x</h1>", ".bitpull/web-project.json": link({}) });
    expect((await waitJob(startPublish(mine, "bitpull"), 10_000)).result!.url).toContain("pizzeria-1a2b");
    expect(asked[0].site).toBe("pizzeria-1a2b");
    // A shared workspace's site is its owner's: from here it would be refused, so a site of one's own is made.
    const shared = site({ "index.html": "<h1>x</h1>", ".bitpull/web-project.json": link({ workspace: "w1" }) });
    await waitJob(startPublish(shared, "bitpull"), 10_000);
    expect(asked[1].site).toBeUndefined();
    setHostingClient(() => null);
  });

  it("Vercel: creates the project, sends the variables and the sources, and waits for the build", async () => {
    fakeFetch({ "GET api.vercel.com/v2/user": () => ({ user: { username: "mario" } }) });
    await connect("vercel", { token: "vercel-token-123456" });
    const dir = site({ "package.json": JSON.stringify({ scripts: { build: "vite build" }, devDependencies: { vite: "^7" } }), "index.html": "<h1>x</h1>", "src/main.js": "", ".env.local": "VITE_SUPABASE_URL=https://x.supabase.co\n", "dist/index.html": "old build" });
    const name = projectName(dir);
    let polls = 0;
    const calls = fakeFetch({
      "POST api.vercel.com/v11/projects": (b) => ({ id: "prj_1", name: b.name }),
      "PATCH api.vercel.com/v9/projects/prj_1": () => ({}),
      "POST api.vercel.com/v10/projects/prj_1/env": () => ({ created: [] }),
      "POST api.vercel.com/v2/files": () => "",
      "POST api.vercel.com/v13/deployments": () => ({ id: "dpl_1", readyState: "QUEUED" }),
      "GET api.vercel.com/v13/deployments/dpl_1": () => (++polls < 2 ? { id: "dpl_1", readyState: "BUILDING" } : { id: "dpl_1", readyState: "READY", url: "x-abc.vercel.app", alias: [`${name}.vercel.app`, `${name}-mario.vercel.app`] }),
    });
    const job = await waitJob(startPublish(dir, "vercel"), 30_000);
    expect(job.error).toBeUndefined();
    expect(job.result!.url).toBe(`https://${name}.vercel.app`);
    expect(calls.find((c) => c.url.includes("/v11/projects"))!.body).toEqual({ name, framework: "vite" });
    expect(calls.find((c) => c.url.includes("/env"))!.body).toEqual([{ key: "VITE_SUPABASE_URL", value: "https://x.supabase.co", type: "encrypted", target: ["production", "preview", "development"] }]);
    const deploy = calls.find((c) => c.url.includes("/v13/deployments") && c.method === "POST")!.body;
    expect(deploy.files.map((f: any) => f.file).sort()).toEqual(["index.html", "package.json", "src/main.js"]);
    expect(deploy.target).toBe("production");
  }, 40_000);
});

describe("services", () => {
  it("Neon without an account: a temporary database, its address in .env.local and a claim link", async () => {
    const dir = site({ "index.html": "" });
    fakeFetch({
      "POST claimable.neon.tech/v1/agent/identity": (b) => {
        expect(b).toMatchObject({ type: "anonymous", capabilities: ["postgres"], source: "bitpull" });
        return { identity_assertion: "secret-assertion", project: { id: "p1", expires_at: "2026-11-14T00:00:00Z" } };
      },
      "POST claimable.neon.tech/v1/oauth2/token": () => ({ access_token: "tok" }),
      "GET claimable.neon.tech/v1/projects/p1/credentials": () => ({ database_url: "postgresql://u:pw@ep-x.neon.tech/db" }),
      "POST claimable.neon.tech/v1/projects/p1/claim": () => ({ verification_uri_complete: "https://console.neon.tech/claim?code=ABC" }),
    });
    const job = await waitJob(startService(dir, "neon", true), 10_000);
    expect(job.error).toBeUndefined();
    expect(job.result).toMatchObject({ vars: ["DATABASE_URL"], claimUrl: "https://console.neon.tech/claim?code=ABC", expiresAt: "2026-11-14T00:00:00Z" });
    expect(parseEnv(readFileSync(join(dir, ".env.local"), "utf8")).DATABASE_URL).toBe("postgresql://u:pw@ep-x.neon.tech/db");
    // The job's lines (shown to people and models) never carry the address with its password.
    expect(job.lines.join("\n")).not.toContain("pw@");
  });

  it("Supabase: creates the project, waits until it is ready and writes its keys", async () => {
    fakeFetch({ "GET api.supabase.com/v1/organizations": () => [{ slug: "org-1", name: "Mario" }] });
    await connect("supabase", { token: "sbp_1234567890abcdef" });
    const dir = site({ "index.html": "" });
    let polls = 0;
    const calls = fakeFetch({
      "POST api.supabase.com/v1/projects": () => ({ ref: "abcdefghijklmnopqrst", status: "COMING_UP" }),
      "GET api.supabase.com/v1/projects/abcdefghijklmnopqrst": () => ({ status: ++polls < 2 ? "COMING_UP" : "ACTIVE_HEALTHY" }),
      "GET api.supabase.com/v1/projects/abcdefghijklmnopqrst/api-keys": () => [{ name: "anon", api_key: "anon-key", type: "legacy" }, { name: "service_role", api_key: "service-key", type: "legacy" }],
    });
    const job = await waitJob(startService(dir, "supabase", false), 30_000);
    expect(job.error).toBeUndefined();
    expect(calls[0]!.body).toMatchObject({ organization_slug: "org-1", region_selection: { type: "smartGroup" } });
    const env = parseEnv(readFileSync(join(dir, ".env.local"), "utf8"));
    expect(env).toMatchObject({ VITE_SUPABASE_URL: "https://abcdefghijklmnopqrst.supabase.co", VITE_SUPABASE_ANON_KEY: "anon-key", SUPABASE_SERVICE_ROLE_KEY: "service-key" });
    expect(job.lines.join("\n")).not.toContain("service-key");
  }, 40_000);

  it("New app: the Supabase project gets the app's tables (supabase/migrations, in order), and later only the new ones", async () => {
    fakeFetch({ "GET api.supabase.com/v1/organizations": () => [{ slug: "org-1", name: "Mario" }] });
    await connect("supabase", { token: "sbp_1234567890abcdef" });
    const parent = mkdtempSync(join(tmpdir(), "bp-newapp-"));
    const { folder, prompt } = await createSite({ name: "My {Notes}", description: "a diary", template: "app", parent });
    expect(prompt).toContain('create_service "supabase"');
    expect(readFileSync(join(folder, "src", "App.jsx"), "utf8")).toContain("<h1>My Notes</h1>");
    expect(readFileSync(join(folder, "supabase", "migrations", "0001_notes.sql"), "utf8")).toContain("enable row level security");
    writeFileSync(join(folder, "supabase", "migrations", "0000_first.sql"), "select 1;");
    const queries: string[] = [];
    const ref = "abcdefghijklmnopqrst";
    fakeFetch({
      "POST api.supabase.com/v1/projects": () => ({ ref, status: "ACTIVE_HEALTHY" }),
      "GET api.supabase.com/v1/projects/abcdefghijklmnopqrst/api-keys": () => [{ name: "anon", api_key: "anon-key", type: "legacy" }],
      "POST api.supabase.com/v1/projects/abcdefghijklmnopqrst/database/query": (b) => (queries.push(b.query), []),
    });
    const job = await waitJob(startService(folder, "supabase", false), 30_000);
    expect(job.error).toBeUndefined();
    expect(queries.length).toBe(2);
    expect(queries[0]).toBe("select 1;");
    expect(queries[1]).toContain("create table if not exists public.notes");
    expect(job.lines.join("\n")).toContain("applied 0000_first.sql, 0001_notes.sql");
    // A new migration later: only that one.
    writeFileSync(join(folder, "supabase", "migrations", "0002_tags.sql"), "create table tags (id int);");
    const again = await waitJob(startSupabaseMigrate(folder), 30_000);
    expect(again.error).toBeUndefined();
    expect(queries.slice(2)).toEqual(["create table tags (id int);"]);
    // A failing file says which one.
    writeFileSync(join(folder, "supabase", "migrations", "0003_bad.sql"), "nonsense;");
    fakeFetch({ "POST api.supabase.com/v1/projects/abcdefghijklmnopqrst/database/query": () => new Response(JSON.stringify({ message: "syntax error" }), { status: 400 }) });
    const bad = await waitJob(startSupabaseMigrate(folder), 30_000);
    expect(bad.error).toContain("supabase_migration_failed: 0003_bad.sql");
  }, 40_000);
});

describe("a phone app (Expo)", () => {
  it("is made with Expo choosing its own versions, a guide for the agent and a first request", async () => {
    const { createSite } = await import("../src/sitekit.js");
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const parent = mkdtempSync(join(tmpdir(), "bitpull-mobile-"));
    const r = await createSite({ name: "Shop list", description: "a shopping list", template: "mobile", parent });
    const pkg = JSON.parse(readFileSync(join(r.folder, "package.json"), "utf8"));
    expect(pkg.dependencies).toEqual({ expo: "latest" });
    expect(pkg.main).toBe("index.js");
    expect(readFileSync(join(r.folder, "App.js"), "utf8")).toContain("Shop list");
    expect(readFileSync(join(r.folder, "BITPULL.md"), "utf8")).toContain("npx expo install");
    expect(r.prompt).toContain("npx expo start --web --port 8081");
  });
});

describe("new site: gallery, screenshot and Figma", () => {
  it("a starter sets the template and the brief; a picture or a Figma link changes the first request", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createSite, figmaUrl, STARTERS } = await import("../src/sitekit.js");
    const parent = await mkdtemp(join(tmpdir(), "bp-gal-"));
    const shop = await createSite({ name: "Bottega", description: "ceramiche fatte a mano", starter: "shop", parent });
    expect(shop.prompt).toContain("Stripe Payment Links");
    expect(shop.prompt).toContain("ceramiche fatte a mano");
    await expect(createSite({ name: "x", starter: "nope", parent })).rejects.toThrow(/starter_not_found/);
    expect(new Set(STARTERS.map((s) => s.id)).size).toBe(STARTERS.length);
    const pic = await createSite({ name: "Copia", from: { kind: "screenshot" }, parent });
    expect(pic.prompt).toMatch(/attached picture/);
    expect(figmaUrl("https://www.figma.com/design/AbC123/My-file?node-id=1-2")).toContain("figma.com/design/AbC123");
    expect(figmaUrl("https://evil.example.com/design/AbC123")).toBeNull();
    expect(figmaUrl("http://www.figma.com/design/AbC123")).toBeNull();
    const fig = await createSite({ name: "Da Figma", from: { kind: "figma", url: "https://www.figma.com/design/AbC123/x" }, parent });
    expect(fig.prompt).toContain("Figma connector");
  });
});

describe("visit statistics in published pages", () => {
  it("the counter goes into a copy of the pages, never into the person's files", async () => {
    const { mkdtemp, writeFile, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { injectStats, statsTag } = await import("../src/deploy.js");
    const dir = await mkdtemp(join(tmpdir(), "bp-stats-"));
    await writeFile(join(dir, "index.html"), "<html><head><title>x</title></head><body>hi</body></html>");
    await writeFile(join(dir, "app.js"), "console.log(1)");
    const files = [{ rel: "index.html", abs: join(dir, "index.html"), size: 56 }, { rel: "app.js", abs: join(dir, "app.js"), size: 14 }];
    const tag = statsTag("https://bitpull.cloud", "abcdef0123456789");
    const out = await injectStats(files, tag);
    expect(out[1]).toEqual(files[1]);
    expect(out[0]!.abs).not.toBe(files[0]!.abs);
    expect(await readFile(out[0]!.abs, "utf8")).toContain(`${tag}</head>`);
    expect(await readFile(files[0]!.abs, "utf8")).not.toContain("s.js");
    // Already there: not twice.
    expect((await injectStats(out, tag))[0]!.abs).toBe(out[0]!.abs);
  });
});

describe("PHP site", () => {
  it("is a PHP app with SQLite in the data folder, published on a machine", async () => {
    const { mkdtemp, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createSite } = await import("../src/sitekit.js");
    const { backendLanguage } = await import("../src/deploy.js");
    const parent = await mkdtemp(join(tmpdir(), "bp-php-"));
    const s = await createSite({ name: "Guestbook", template: "php", parent });
    const php = await readFile(join(s.folder, "index.php"), "utf8");
    expect(php).toContain('getenv("BITPULL_DATA")');
    expect(php).toContain("<title>Guestbook</title>");
    expect(php).toContain("prepare(");
    expect(await backendLanguage(s.folder)).toBe("php");
    expect(s.prompt).toMatch(/serve/);
  });
});

describe("an app with its own server", () => {
  it("is recognised from its files, and the choice is kept in bitpull.json beside what was there", async () => {
    const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { chooseMachine, detectMachine, machineKind } = await import("../src/deploy.js");
    const folder = async (files: Record<string, string>) => {
      const dir = await mkdtemp(join(tmpdir(), "bp-srv-"));
      for (const [n, t] of Object.entries(files)) await writeFile(join(dir, n), t);
      return dir;
    };
    expect(await detectMachine(await folder({ "package.json": '{"scripts":{"start":"node server.js"}}' }))).toBe("node");
    expect(await detectMachine(await folder({ "package.json": '{"scripts":{"dev":"vite"}}' }))).toBeNull();
    expect(await detectMachine(await folder({ "requirements.txt": "flask", "app.py": "" }))).toBe("python");
    expect(await detectMachine(await folder({ "requirements.txt": "flask" }))).toBeNull();
    expect(await detectMachine(await folder({ "config.ru": "" }))).toBe("ruby");
    expect(await detectMachine(await folder({ "go.mod": "module x" }))).toBe("go");
    const dir = await folder({ "go.mod": "module x", "bitpull.json": '{"stats":{"on":true}}' });
    expect(await machineKind(dir)).toBeNull();
    expect(await chooseMachine(dir)).toBe("go");
    expect(JSON.parse(await readFile(join(dir, "bitpull.json"), "utf8"))).toEqual({ stats: { on: true }, machine: "go" });
    expect(await machineKind(dir)).toBe("go");
    await expect(chooseMachine(await folder({ "readme.md": "" }))).rejects.toThrow("machine_not_recognised");
  });
});
