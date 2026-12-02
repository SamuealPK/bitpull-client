/**
 * BitPull backend library for this app (runs on Cloudflare Workers, on BitPull's hosting).
 *
 * What the app gets, with no account to create:
 * - env.DB: the app's own SQL database (Cloudflare D1, SQLite). Tables come from db/migrations/*.sql.
 * - env.FILES: the app's own file storage (Cloudflare R2).
 * - sign-in: email and password, or "Continue with Google / GitHub" through BitPull.
 *
 * Keep this file as it is: BitPull may update it. Write the app's own routes in server/index.js.
 */

const enc = new TextEncoder();
const SESSION_DAYS = 30;
const COOKIE = "bp_session";

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const randomId = (bytes = 16) => b64u(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async (text) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(text)));

/** A JSON answer. */
export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  return b64u(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256));
}
function sameText(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function cookieOf(request, name) {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(request.headers.get("cookie") || "");
  return m ? m[1] : null;
}
const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

/** Requests that change something must come from the app's own pages (no other site can make them). */
export function sameOrigin(request) {
  if (request.method === "GET" || request.method === "HEAD") return true;
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

async function startSession(env, userId) {
  const token = randomId(32);
  await env.DB.prepare("INSERT INTO _bp_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256(token), userId, Date.now() + SESSION_DAYS * 86400000).run();
  return sessionCookie(token, SESSION_DAYS * 86400);
}

/** The signed-in person, or null: { id, email, name }. */
export async function currentUser(request, env) {
  const token = cookieOf(request, COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare("SELECT u.id, u.email, u.name FROM _bp_sessions s JOIN _bp_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?").bind(await sha256(token), Date.now()).first();
  return row ? { id: row.id, email: row.email, name: row.name } : null;
}

/** Too many tries for one key (an email address): ten per quarter of an hour. */
async function tooMany(env, key) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT count, since FROM _bp_attempts WHERE key = ?").bind(key).first();
  if (!row || now - row.since > 900000) {
    await env.DB.prepare("INSERT INTO _bp_attempts (key, count, since) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = 1, since = excluded.since").bind(key, now).run();
    return false;
  }
  await env.DB.prepare("UPDATE _bp_attempts SET count = count + 1 WHERE key = ?").bind(key).run();
  return row.count >= 10;
}

/** Checks a sign-in token from BitPull: signed for this site, not expired, used once. */
async function readToken(env, token) {
  const [payload, sig] = String(token || "").split(".");
  if (!payload || !sig) return null;
  const key = await crypto.subtle.importKey("raw", enc.encode(env.AUTH_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("HMAC", key, fromB64u(sig), enc.encode(payload)))) return null;
  const p = JSON.parse(new TextDecoder().decode(fromB64u(payload)));
  if (p.site !== env.SITE_ID || !(p.exp > Date.now())) return null;
  const fresh = await env.DB.prepare("INSERT INTO _bp_used_tokens (nonce, expires_at) VALUES (?, ?) ON CONFLICT (nonce) DO NOTHING RETURNING nonce").bind(String(p.nonce), p.exp).first();
  return fresh ? p : null;
}

/**
 * Sign-in routes, under /auth/:
 *   POST /auth/signup  { email, password }     POST /auth/signin { email, password }
 *   POST /auth/signout                          GET  /auth/me
 *   GET  /auth/google, /auth/github  (then back to /auth/callback)
 * Returns null for any other address.
 */
export async function handleAuth(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/auth/")) return null;
  if (!sameOrigin(request)) return json({ error: "forbidden" }, 403);
  const route = url.pathname.slice(6);
  if (route === "me") return json({ user: await currentUser(request, env) });
  if (route === "signout") {
    const token = cookieOf(request, COOKIE);
    if (token) await env.DB.prepare("DELETE FROM _bp_sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }
  if ((route === "signup" || route === "signin") && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!/^[^\s@]{1,64}@[^\s@]{3,253}$/.test(email)) return json({ error: "Enter a valid email address." }, 400);
    if (password.length < 8 || password.length > 200) return json({ error: "The password needs at least 8 characters." }, 400);
    if (await tooMany(env, `pw:${email}`)) return json({ error: "Too many attempts: try again in a few minutes." }, 429);
    const found = await env.DB.prepare("SELECT id, password_hash, salt FROM _bp_users WHERE email = ?").bind(email).first();
    if (route === "signup") {
      if (found) return json({ error: "An account with this email already exists: sign in instead." }, 409);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const id = randomId();
      await env.DB.prepare("INSERT INTO _bp_users (id, email, name, password_hash, salt, provider, subject, created_at) VALUES (?, ?, ?, ?, ?, 'password', NULL, ?)").bind(id, email, String(body.name || "").slice(0, 100) || null, await passwordHash(password, salt), b64u(salt), Date.now()).run();
      return json({ user: { id, email } }, 200, { "set-cookie": await startSession(env, id) });
    }
    if (!found || !found.password_hash || !sameText(await passwordHash(password, fromB64u(found.salt)), found.password_hash)) return json({ error: "Wrong email or password." }, 401);
    return json({ user: { id: found.id, email } }, 200, { "set-cookie": await startSession(env, found.id) });
  }
  if (route === "google" || route === "github") {
    if (env.SITE_ID === "local") return new Response("Google and GitHub sign-in work once the app is published with BitPull. Use email and password while you build it.", { status: 400 });
    const back = `${url.origin}/auth/callback`;
    return Response.redirect(`${env.BITPULL_URL}/site-auth/${env.SITE_ID}/${route}?return=${encodeURIComponent(back)}`, 302);
  }
  if (route === "callback") {
    const p = await readToken(env, url.searchParams.get("token"));
    if (!p) return Response.redirect(`${url.origin}/?signin=failed`, 302);
    const [provider, subject] = String(p.sub).split(/:(.*)/s);
    let user = await env.DB.prepare("SELECT id FROM _bp_users WHERE provider = ? AND subject = ?").bind(provider, subject).first();
    if (!user && p.email) {
      // The provider checked this address: the same person as the account with this email.
      user = await env.DB.prepare("SELECT id FROM _bp_users WHERE email = ?").bind(String(p.email).toLowerCase()).first();
      if (user) await env.DB.prepare("UPDATE _bp_users SET provider = ?, subject = ? WHERE id = ?").bind(provider, subject, user.id).run();
    }
    if (!user) {
      const id = randomId();
      await env.DB.prepare("INSERT INTO _bp_users (id, email, name, password_hash, salt, provider, subject, created_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)").bind(id, p.email ? String(p.email).toLowerCase() : null, p.name || null, provider, subject, Date.now()).run();
      user = { id };
    }
    return new Response(null, { status: 302, headers: { location: `${url.origin}/`, "set-cookie": await startSession(env, user.id) } });
  }
  return json({ error: "not_found" }, 404);
}

/** Files of the signed-in person, kept under their own folder of the app's storage. */
export const files = {
  async put(env, user, name, body, type = "application/octet-stream") {
    const key = `${user.id}/${randomId(8)}-${String(name).replace(/[^\w.-]+/g, "_").slice(0, 100)}`;
    await env.FILES.put(key, body, { httpMetadata: { contentType: type } });
    return key;
  },
  async list(env, user) {
    const r = await env.FILES.list({ prefix: `${user.id}/` });
    return r.objects.map((o) => ({ key: o.key, size: o.size, uploaded: o.uploaded }));
  },
  /** A file of this person only: someone else's key gives nothing. */
  async get(env, user, key) {
    if (!String(key).startsWith(`${user.id}/`)) return null;
    return env.FILES.get(key);
  },
  async remove(env, user, key) {
    if (!String(key).startsWith(`${user.id}/`)) return false;
    await env.FILES.delete(key);
    return true;
  },
};
