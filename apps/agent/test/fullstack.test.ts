import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { FULLSTACK_FILES } from "../src/fullstackkit.js";

const dir = join(import.meta.dirname, "..", "templates", "fullstack");

/** Cloudflare D1's interface over an in-memory database, enough for the template's SQL. */
function fakeD1(pg: PGlite) {
  const norm = (row: Record<string, unknown> | undefined) => (row ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "bigint" ? Number(v) : v])) : null);
  return {
    prepare(sql: string) {
      let n = 0;
      const text = sql.replace(/\?/g, () => `$${++n}`);
      const stmt = (args: unknown[]) => ({
        async first() {
          return norm((await pg.query<Record<string, unknown>>(text, args)).rows[0]);
        },
        async all() {
          return { results: (await pg.query<Record<string, unknown>>(text, args)).rows.map((r) => norm(r)!) };
        },
        async run() {
          await pg.query(text, args);
          return { success: true };
        },
      });
      return { bind: (...args: unknown[]) => stmt(args), ...stmt([]) };
    },
  };
}

async function app() {
  const pg = new PGlite();
  for (const f of ["0001_bitpull_auth.sql", "0002_notes.sql"]) await pg.exec(await readFile(join(dir, "db", "migrations", f), "utf8"));
  const store = new Map<string, unknown>();
  const env = {
    DB: fakeD1(pg),
    FILES: { put: async (k: string, v: unknown) => void store.set(k, v), get: async (k: string) => (store.has(k) ? { body: store.get(k), httpMetadata: {} } : null), list: async ({ prefix }: { prefix: string }) => ({ objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, size: 1, uploaded: new Date() })) }), delete: async (k: string) => void store.delete(k) },
    ASSETS: { fetch: async () => new Response("<h1>page</h1>", { headers: { "content-type": "text/html" } }) },
    AUTH_SECRET: "site-secret",
    SITE_ID: "shop-ab12",
    BITPULL_URL: "https://bitpull.test",
  };
  const worker = (await import(join(dir, "server", "index.js"))).default as { fetch: (r: Request, e: typeof env) => Promise<Response> };
  const ORIGIN = "https://shop-ab12.bitpull-sites.workers.dev";
  const call = async (path: string, o: { method?: string; body?: unknown; cookie?: string; origin?: string; base?: string } = {}) => {
    const base = o.base ?? ORIGIN;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (o.cookie) headers.cookie = o.cookie;
    if (o.method && o.method !== "GET") headers.origin = o.origin ?? base;
    const res = await worker.fetch(new Request(`${base}${path}`, { method: o.method ?? "GET", headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) }), env);
    const setCookie = res.headers.get("set-cookie") ?? "";
    const cookie = setCookie.split(";")[0]!;
    return { status: res.status, body: (await res.clone().json().catch(() => null)) as any, cookie, setCookie, location: res.headers.get("location") };
  };
  const token = (payload: object) => {
    const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${p}.${createHmac("sha256", "site-secret").update(p).digest("base64url")}`;
  };
  return { call, token, env, pg };
}

describe("App with BitPull backend: the template's server", () => {
  it("the bundled template is the same as its files", async () => {
    const { generated, webGenerated, webKitPath } = await import("../scripts/gen-templates.mjs");
    expect(generated).toBe(await readFile(join(import.meta.dirname, "..", "src", "fullstackkit.ts"), "utf8"));
    expect(webGenerated).toBe(await readFile(webKitPath, "utf8"));
    expect(Object.keys(FULLSTACK_FILES)).toContain("server/bitpull.js");
  });

  it("sign up, sign in, each person sees only their own notes; other sites cannot act for them", async () => {
    const a = await app();
    expect((await a.call("/api/notes")).status).toBe(401);
    expect((await a.call("/auth/signup", { method: "POST", body: { email: "x", password: "12345678" } })).status).toBe(400);
    const ann = await a.call("/auth/signup", { method: "POST", body: { email: "Ann@Example.com", password: "a-good-password" } });
    expect(ann.status).toBe(200);
    // Only this exact site can set its sign-in cookie: sites hosted side by side cannot plant one for it.
    expect(ann.cookie).toMatch(/^__Host-bp_session=/);
    expect(ann.setCookie).toMatch(/; Path=\/;.*Secure/);
    expect(ann.setCookie).not.toMatch(/Domain/i);
    const planted = `bp_session=${ann.cookie.split("=")[1]}`;
    expect((await a.call("/auth/me", { cookie: planted })).body.user).toBeNull();
    expect((await a.call("/auth/me", { cookie: `x${ann.cookie}` })).body.user).toBeNull();
    expect((await a.call("/auth/signup", { method: "POST", body: { email: "ann@example.com", password: "another-one-1" } })).status).toBe(409);
    expect((await a.call("/auth/signin", { method: "POST", body: { email: "ann@example.com", password: "wrong-password" } })).status).toBe(401);
    const again = await a.call("/auth/signin", { method: "POST", body: { email: "ann@example.com", password: "a-good-password" } });
    expect(again.status).toBe(200);
    expect((await a.call("/auth/me", { cookie: again.cookie })).body.user.email).toBe("ann@example.com");
    expect((await a.call("/api/notes", { method: "POST", body: { text: "buy flour" }, cookie: ann.cookie })).status).toBe(200);
    // Another site cannot add notes in Ann's name, even with her cookie sent along.
    expect((await a.call("/api/notes", { method: "POST", body: { text: "spam" }, cookie: ann.cookie, origin: "https://evil.example" })).status).toBe(403);
    const bob = await a.call("/auth/signup", { method: "POST", body: { email: "bob@example.com", password: "bobs-password" } });
    expect((await a.call("/api/notes", { cookie: bob.cookie })).body.notes).toEqual([]);
    const mine = (await a.call("/api/notes", { cookie: ann.cookie })).body.notes;
    expect(mine.map((n: { text: string }) => n.text)).toEqual(["buy flour"]);
    // Bob cannot delete Ann's note.
    await a.call(`/api/notes/${mine[0].id}`, { method: "DELETE", cookie: bob.cookie });
    expect((await a.call("/api/notes", { cookie: ann.cookie })).body.notes).toHaveLength(1);
    // Signed out: the session no longer works.
    await a.call("/auth/signout", { method: "POST", cookie: ann.cookie });
    expect((await a.call("/auth/me", { cookie: ann.cookie })).body.user).toBeNull();
    // Too many wrong passwords: a pause.
    for (let i = 0; i < 10; i++) await a.call("/auth/signin", { method: "POST", body: { email: "bob@example.com", password: "nope-nope" } });
    expect((await a.call("/auth/signin", { method: "POST", body: { email: "bob@example.com", password: "bobs-password" } })).status).toBe(429);
    // While building on http://localhost (no HTTPS) the plain name works, without Secure.
    const dev = await a.call("/auth/signin", { method: "POST", body: { email: "ann@example.com", password: "a-good-password" }, base: "http://localhost:8787" });
    expect(dev.cookie).toMatch(/^bp_session=/);
    expect(dev.setCookie).not.toMatch(/Secure/);
    expect((await a.call("/auth/me", { cookie: dev.cookie, base: "http://127.0.0.1:8787" })).body.user.email).toBe("ann@example.com");
    // Pages are the site's own files.
    expect((await a.call("/")).status).toBe(200);
  });

  it("Continue with Google/GitHub: BitPull's token signs in once, only on this site, only before it expires", async () => {
    const a = await app();
    const go = await a.call("/auth/github");
    expect(go.location).toBe(`https://bitpull.test/site-auth/shop-ab12/github?return=${encodeURIComponent("https://shop-ab12.bitpull-sites.workers.dev/auth/callback")}`);
    const good = a.token({ site: "shop-ab12", sub: "github:42", email: "v@example.com", exp: Date.now() + 60_000, nonce: randomBytes(8).toString("hex") });
    const ok = await a.call(`/auth/callback?token=${good}`);
    expect(ok.location).toBe("https://shop-ab12.bitpull-sites.workers.dev/");
    expect((await a.call("/auth/me", { cookie: ok.cookie })).body.user.email).toBe("v@example.com");
    // The same token again, another site's, an expired one or a forged one: no session.
    for (const t of [good, a.token({ site: "other", sub: "github:42", exp: Date.now() + 60_000, nonce: "n2" }), a.token({ site: "shop-ab12", sub: "github:42", exp: Date.now() - 1, nonce: "n3" }), `${good.split(".")[0]}.AAAA`]) {
      const r = await a.call(`/auth/callback?token=${t}`);
      expect(r.location).toContain("signin=failed");
      expect(r.cookie).toBe("");
    }
  });
});

describe("App with BitPull backend in Python", () => {
  it("the same sign-in, notes and tokens, on the Python server", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdtemp, writeFile, mkdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { FULLSTACK_PY_FILES } = await import("../src/fullstackkit.js");
    const root = await mkdtemp(join(tmpdir(), "bp-py-"));
    for (const [rel, text] of Object.entries(FULLSTACK_PY_FILES)) {
      await mkdir(join(root, rel, ".."), { recursive: true });
      await writeFile(join(root, rel), text);
    }
    expect(Object.keys(FULLSTACK_PY_FILES)).not.toContain("server/index.js");
    const out = execFileSync("python3", ["-I", join(import.meta.dirname, "fullstack_python_check.py"), root], { encoding: "utf8" });
    expect(out).toContain("python ok");
  });
});
