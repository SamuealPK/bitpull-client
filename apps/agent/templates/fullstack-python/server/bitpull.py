"""BitPull backend library for this app (Python, on Cloudflare Python Workers, on BitPull's hosting).

What the app gets, with no account to create:
- env.DB: the app's own SQL database (Cloudflare D1, SQLite). Tables come from db/migrations/*.sql.
- env.FILES: the app's own file storage (Cloudflare R2).
- sign-in: email and password, or "Continue with Google / GitHub" through BitPull.

Keep this file as it is: BitPull may update it. Write the app's own routes in server/entry.py.
Only Python's standard library is available on the server (no pip packages).
"""
import base64
import hashlib
import hmac
import json as _json
import os
import re
import secrets
import time
from urllib.parse import parse_qs, quote, urlparse

SESSION_DAYS = 30
COOKIE = "bp_session"


def b64u(b):
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def from_b64u(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def now_ms():
    return int(time.time() * 1000)


def sha256(text):
    return b64u(hashlib.sha256(text.encode()).digest())


class Reply:
    """What a route answers; server/entry.py turns it into the runtime's Response."""

    def __init__(self, body="", status=200, headers=None):
        self.body = body
        self.status = status
        self.headers = headers or {}


def json(data, status=200, headers=None):
    h = {"content-type": "application/json; charset=utf-8"}
    h.update(headers or {})
    return Reply(_json.dumps(data), status, h)


def redirect(location, headers=None):
    h = {"location": location}
    h.update(headers or {})
    return Reply("", 302, h)


def cookie_of(request, name):
    m = re.search(r"(?:^|;\s*)" + name + r"=([^;]+)", request.headers.get("cookie") or "")
    return m.group(1) if m else None


def session_cookie(token, max_age):
    return f"{COOKIE}={token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={max_age}"


def same_origin(request):
    """Requests that change something must come from the app's own pages."""
    if request.method in ("GET", "HEAD"):
        return True
    origin = request.headers.get("origin")
    u = urlparse(request.url)
    return not origin or origin == f"{u.scheme}://{u.netloc}"


def password_hash(password, salt):
    return b64u(hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 100000))


async def first(env, sql, *args):
    row = await env.DB.prepare(sql).bind(*args).first()
    return row.to_py() if hasattr(row, "to_py") else row


async def run(env, sql, *args):
    await env.DB.prepare(sql).bind(*args).run()


async def all_rows(env, sql, *args):
    r = await env.DB.prepare(sql).bind(*args).all()
    r = r.to_py() if hasattr(r, "to_py") else r
    return r["results"]


async def start_session(env, user_id):
    token = b64u(secrets.token_bytes(32))
    await run(env, "INSERT INTO _bp_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", sha256(token), user_id, now_ms() + SESSION_DAYS * 86400000)
    return session_cookie(token, SESSION_DAYS * 86400)


async def current_user(request, env):
    """The signed-in person, or None: {"id", "email", "name"}."""
    token = cookie_of(request, COOKIE)
    if not token:
        return None
    row = await first(env, "SELECT u.id, u.email, u.name FROM _bp_sessions s JOIN _bp_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?", sha256(token), now_ms())
    return {"id": row["id"], "email": row["email"], "name": row["name"]} if row else None


async def too_many(env, key):
    t = now_ms()
    row = await first(env, "SELECT count, since FROM _bp_attempts WHERE key = ?", key)
    if not row or t - row["since"] > 900000:
        await run(env, "INSERT INTO _bp_attempts (key, count, since) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = 1, since = excluded.since", key, t)
        return False
    await run(env, "UPDATE _bp_attempts SET count = count + 1 WHERE key = ?", key)
    return row["count"] >= 10


async def read_token(env, token):
    """A sign-in token from BitPull: signed for this site, not expired, used once."""
    parts = str(token or "").split(".")
    if len(parts) != 2:
        return None
    want = hmac.new(str(env.AUTH_SECRET).encode(), parts[0].encode(), hashlib.sha256).digest()
    try:
        got = from_b64u(parts[1])
    except Exception:
        return None
    if not hmac.compare_digest(want, got):
        return None
    p = _json.loads(from_b64u(parts[0]))
    if p.get("site") != str(env.SITE_ID) or not p.get("exp", 0) > now_ms():
        return None
    fresh = await first(env, "INSERT INTO _bp_used_tokens (nonce, expires_at) VALUES (?, ?) ON CONFLICT (nonce) DO NOTHING RETURNING nonce", str(p.get("nonce")), p["exp"])
    return p if fresh else None


async def handle_auth(request, env):
    """Sign-in routes under /auth/ (the same as the JavaScript library). None for any other address."""
    u = urlparse(request.url)
    if not u.path.startswith("/auth/"):
        return None
    if not same_origin(request):
        return json({"error": "forbidden"}, 403)
    route = u.path[6:]
    origin = f"{u.scheme}://{u.netloc}"
    if route == "me":
        return json({"user": await current_user(request, env)})
    if route == "signout":
        token = cookie_of(request, COOKIE)
        if token:
            await run(env, "DELETE FROM _bp_sessions WHERE token_hash = ?", sha256(token))
        return json({"ok": True}, 200, {"set-cookie": session_cookie("", 0)})
    if route in ("signup", "signin") and request.method == "POST":
        try:
            body = _json.loads(await request.text() or "{}")
        except Exception:
            body = {}
        email = str(body.get("email") or "").strip().lower()
        password = str(body.get("password") or "")
        if not re.match(r"^[^\s@]{1,64}@[^\s@]{3,253}$", email):
            return json({"error": "Enter a valid email address."}, 400)
        if len(password) < 8 or len(password) > 200:
            return json({"error": "The password needs at least 8 characters."}, 400)
        if await too_many(env, "pw:" + email):
            return json({"error": "Too many attempts: try again in a few minutes."}, 429)
        found = await first(env, "SELECT id, password_hash, salt FROM _bp_users WHERE email = ?", email)
        if route == "signup":
            if found:
                return json({"error": "An account with this email already exists: sign in instead."}, 409)
            salt = secrets.token_bytes(16)
            uid = b64u(secrets.token_bytes(16))
            await run(env, "INSERT INTO _bp_users (id, email, name, password_hash, salt, provider, subject, created_at) VALUES (?, ?, ?, ?, ?, 'password', NULL, ?)", uid, email, (str(body.get("name") or "")[:100] or None), password_hash(password, salt), b64u(salt), now_ms())
            return json({"user": {"id": uid, "email": email}}, 200, {"set-cookie": await start_session(env, uid)})
        if not found or not found["password_hash"] or not hmac.compare_digest(password_hash(password, from_b64u(found["salt"])), found["password_hash"]):
            return json({"error": "Wrong email or password."}, 401)
        return json({"user": {"id": found["id"], "email": email}}, 200, {"set-cookie": await start_session(env, found["id"])})
    if route in ("google", "github"):
        if str(env.SITE_ID) == "local":
            return Reply("Google and GitHub sign-in work once the app is published with BitPull. Use email and password while you build it.", 400)
        back = quote(origin + "/auth/callback", safe="")
        return redirect(f"{env.BITPULL_URL}/site-auth/{env.SITE_ID}/{route}?return={back}")
    if route == "callback":
        p = await read_token(env, (parse_qs(u.query).get("token") or [""])[0])
        if not p:
            return redirect(origin + "/?signin=failed")
        provider, _, subject = str(p["sub"]).partition(":")
        user = await first(env, "SELECT id FROM _bp_users WHERE provider = ? AND subject = ?", provider, subject)
        if not user and p.get("email"):
            user = await first(env, "SELECT id FROM _bp_users WHERE email = ?", str(p["email"]).lower())
            if user:
                await run(env, "UPDATE _bp_users SET provider = ?, subject = ? WHERE id = ?", provider, subject, user["id"])
        if not user:
            uid = b64u(secrets.token_bytes(16))
            await run(env, "INSERT INTO _bp_users (id, email, name, password_hash, salt, provider, subject, created_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)", uid, (str(p["email"]).lower() if p.get("email") else None), p.get("name"), provider, subject, now_ms())
            user = {"id": uid}
        return redirect(origin + "/", {"set-cookie": await start_session(env, user["id"])})
    return json({"error": "not_found"}, 404)
