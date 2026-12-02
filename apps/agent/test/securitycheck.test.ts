import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scanEnv, scanMigrations, scanText, securityCheck } from "../src/securitycheck.js";

const jwt = (payload: object) => `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.c2lnbmF0dXJlLXNpZ25hdHVyZQ`;
// Built at run time so that no scanner flags this test file itself.
const stripe = ["sk", "live", "51HxYzAbCdEfGhIjKlMnOpQrSt"].join("_");

describe("security check before publishing", () => {
  it("finds secret keys in what visitors download, and never repeats the secret", () => {
    const f = scanText("assets/index.js", `const a="${stripe}";\nconst b="${jwt({ role: "service_role" })}";\nconst c="${jwt({ role: "anon" })}";`);
    expect(f.map((x) => x.code)).toEqual(["stripe_secret_key", "supabase_service_role_key"]);
    expect(f[0]).toMatchObject({ level: "block", file: "assets/index.js", line: 1 });
    for (const x of f) expect(x.detail!.length).toBeLessThan(10);
    expect(scanText("a.js", `fetch("postgres://user:hunter2pass@db.example.com:5432/app")`)[0]?.code).toBe("database_password");
    // The public keys a site is meant to carry are fine.
    expect(scanText("a.js", `const k="pk_live_51HxYzAbCdEfGhIjKlMnOp"; const anon="${jwt({ role: "anon" })}"`)).toEqual([]);
  });

  it("secret names in variables that go into the browser's code", () => {
    const f = scanEnv(".env.local", "VITE_SUPABASE_URL=x\nVITE_SUPABASE_SERVICE_ROLE_KEY=y\nNEXT_PUBLIC_STRIPE_SECRET=z\nSTRIPE_SECRET_KEY=ok-on-server\n");
    expect(f.map((x) => x.detail)).toEqual(["VITE_SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_STRIPE_SECRET"]);
  });

  it("Supabase tables without Row Level Security, and rules open to everyone", () => {
    const f = scanMigrations([
      { rel: "supabase/migrations/0001.sql", text: "create table public.notes (id uuid);\nalter table public.notes enable row level security;\ncreate table if not exists orders (id int);\ncreate table private.audit (id int);" },
      { rel: "supabase/migrations/0002.sql", text: `create policy "anyone" on public.notes for delete using (true);` },
    ]);
    expect(f).toEqual([
      { level: "block", code: "table_without_row_level_security", file: "supabase/migrations/0001.sql", detail: "orders" },
      { level: "warn", code: "policy_open_to_everyone", file: "supabase/migrations/0002.sql", detail: "notes delete" },
    ]);
  });

  it("a whole folder: built files, .env and migrations, blocking first", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bp-sec-"));
    await mkdir(join(dir, "dist", "assets"), { recursive: true });
    await mkdir(join(dir, "supabase", "migrations"), { recursive: true });
    await writeFile(join(dir, "dist", "index.html"), "<h1>hi</h1>");
    await writeFile(join(dir, "dist", "assets", "app.js.map"), "{}");
    await writeFile(join(dir, "dist", "assets", "app.js"), `x("${stripe}")`);
    await writeFile(join(dir, ".env.local"), "VITE_ADMIN_PASSWORD=1\n");
    await writeFile(join(dir, "supabase", "migrations", "0001.sql"), "create table todos (id int);");
    const published = [
      { rel: "index.html", abs: join(dir, "dist", "index.html"), size: 11 },
      { rel: "assets/app.js", abs: join(dir, "dist", "assets", "app.js"), size: 40 },
      { rel: "assets/app.js.map", abs: join(dir, "dist", "assets", "app.js.map"), size: 2 },
    ];
    const r = await securityCheck(dir, { published });
    expect(r.findings.map((f) => `${f.level}:${f.code}`)).toEqual(["block:stripe_secret_key", "block:secret_in_public_variable", "block:table_without_row_level_security", "warn:source_maps_published"]);
    expect(JSON.stringify(r)).not.toContain(stripe);

    const clean = await mkdtemp(join(tmpdir(), "bp-sec-"));
    await writeFile(join(clean, "index.html"), "<h1>ok</h1>");
    expect((await securityCheck(clean)).findings).toEqual([]);
  });
});
