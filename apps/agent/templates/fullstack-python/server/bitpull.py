"""BitPull backend library for this app (Python, on Cloudflare Python Workers, on BitPull's hosting).

What the app gets, with no account to create:
- env.DB: the app's own SQL database (Cloudflare D1, SQLite). Tables come from db/migrations/*.sql.
- env.FILES: the app's own file storage (Cloudflare R2).
- sign-in: email and password, or "Continue with Google / GitHub" through BitPull.
- emails, sent by BitPull (no key in the app): send_email(env, to, subject, html, text), and the built-in
  "confirm your email" and "forgot password" emails, switched on or off by the owner in BitPull. Each email
  costs the app's owner a small amount of credits; they work once the app is published with BitPull.
- AI answers (a chatbot, a summary...), asked by BitPull with no key in the app, from the app's server only:
      text = await ai_chat(env, [{"role": "user", "content": "Hi"}], request=request)
  Options: messages (role "user" or "assistant", at most 50, 32,000 characters in all), system (the app's
  instructions), model ("fast", the default, or "balanced"), max_tokens (answer length, up to 4096), request (the
  visitor's request: BitPull limits questions per visitor per day). Paid by the app's OWNER with credits they
  bought, within a monthly limit they set; off until the owner turns "AI in the app" on in BitPull. On a refusal
  it raises AiError with .code and .status: "site_ai_off", "site_ai_no_credits" (402), "site_ai_monthly_cap",
  "site_ai_daily_cap", "site_ai_visitor_limit", "site_ai_busy" (429), "site_ai_too_long", "ai_needs_publish"...
  and a short .message that can be shown to the visitor. Works once the app is published with BitPull.
  The law (EU AI Act, art. 50): a chatbot must tell visitors they are chatting with an AI: show a line such as
  "You are chatting with an AI assistant" next to it, before the first message, in the visitors' language.
  (ai.chat(env, ...) is the same function, for code written like the JavaScript library.)

- scheduled tasks: @cron.on("name") above an async function (env) registers a task; the owner chooses when it runs
  in BitPull (project ⋯ › Tools › Scheduled tasks: every 5+ minutes, hourly, daily or weekly, in a time zone), with
  "Run now". At most 10 tasks.
- error reports: errors of the app's routes show in BitPull's "Backend" page (message, route, status; never the
  request's body). In an except: await log_error(env, err, request). Works once published with BitPull.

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
# "__Host-": only this exact site can set it (sites hosted side by side cannot plant a sign-in for it).
COOKIE = "__Host-bp_session"
# While building, on http://localhost (no HTTPS), the plain name without Secure.
DEV_COOKIE = "bp_session"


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
    for part in (request.headers.get("cookie") or "").split(";"):
        key, sep, value = part.partition("=")
        if sep and key.strip() == name:
            return value.strip() or None
    return None


def local_http(request):
    """True only for local development over plain http (wrangler dev, the app's own preview)."""
    u = urlparse(request.url)
    return u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1", "::1")


def cookie_name(request):
    return DEV_COOKIE if local_http(request) else COOKIE


def session_cookie(request, token, max_age):
    if local_http(request):
        return f"{DEV_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}"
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


async def start_session(request, env, user_id):
    token = b64u(secrets.token_bytes(32))
    await run(env, "INSERT INTO _bp_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", sha256(token), user_id, now_ms() + SESSION_DAYS * 86400000)
    return session_cookie(request, token, SESSION_DAYS * 86400)


async def current_user(request, env):
    """The signed-in person, or None: {"id", "email", "name"}."""
    token = cookie_of(request, cookie_name(request))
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


# ---- emails (sent by BitPull) ---------------------------------------------------------------------------------
async def _call_email(env, payload):
    site = str(getattr(env, "SITE_ID", "") or "")
    base = str(getattr(env, "BITPULL_URL", "") or "")
    if not site or site == "local" or not base:
        return {"ok": False, "error": "email_needs_publish"}
    body = _json.dumps({"site": site, "ts": now_ms(), "nonce": b64u(secrets.token_bytes(12)), **payload})
    sig = b64u(hmac.new(str(env.AUTH_SECRET).encode(), body.encode(), hashlib.sha256).digest())
    try:
        from js import Object, fetch as js_fetch  # Cloudflare Python Workers
        from pyodide.ffi import to_js

        res = await js_fetch(base + "/public/site-email", to_js({"method": "POST", "headers": {"content-type": "application/json", "x-bitpull-signature": sig}, "body": body}, dict_converter=Object.fromEntries))
        text = await res.text()
        try:
            data = _json.loads(text or "{}")
        except Exception:
            data = {}
        return {"ok": True} if res.ok else {"ok": False, "error": data.get("error") or f"error_{res.status}"}
    except Exception:
        return {"ok": False, "error": "offline"}


async def send_email(env, to, subject, html=None, text=None):
    """Sends an email from the app ("<App name> <apps@mail.bitpull.cloud>", replies go to the app's owner).
    One address, a subject, html and/or text (no attachments). Returns {"ok": True} or {"ok": False, "error": ...}."""
    payload = {"kind": "custom", "to": str(to or "").strip(), "subject": str(subject or "").strip()}
    if html:
        payload["html"] = str(html)
    if text:
        payload["text"] = str(text)
    return await _call_email(env, payload)


# ---- AI (answered by BitPull, paid by the app's owner) --------------------------------------------------------
class AiError(Exception):
    """A refusal of the app's AI: .code (e.g. "site_ai_no_credits"), .status, and a .message to show the visitor."""

    def __init__(self, code, status=0, message=""):
        super().__init__(message or code)
        self.code = code
        self.status = status
        self.message = message or code


async def ai_chat(env, messages, system=None, model=None, max_tokens=None, request=None):
    """The answer's text. Raises AiError when BitPull refuses (see the top of this file)."""
    site = str(getattr(env, "SITE_ID", "") or "")
    base = str(getattr(env, "BITPULL_URL", "") or "")
    if not site or site == "local" or not base:
        raise AiError("ai_needs_publish", 0, "AI works once the app is published with BitPull.")
    if not messages:
        raise AiError("invalid_request", 400, 'ai_chat needs messages: [{"role": "user", "content": "..."}].')
    payload = {
        "site": site,
        "ts": now_ms(),
        "nonce": b64u(secrets.token_bytes(12)),
        "messages": [{"role": "assistant" if m.get("role") == "assistant" else "user", "content": str(m.get("content") or "")} for m in messages],
    }
    if system:
        payload["system"] = str(system)
    if model:
        payload["model"] = str(model)
    if max_tokens:
        payload["maxTokens"] = int(max_tokens)
    visitor = ""
    if request is not None:
        visitor = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for") or ""
    if visitor:
        payload["visitor"] = str(visitor).split(",")[0].strip()
    body = _json.dumps(payload)
    sig = b64u(hmac.new(str(env.AUTH_SECRET).encode(), body.encode(), hashlib.sha256).digest())
    try:
        from js import Object, fetch as js_fetch  # Cloudflare Python Workers
        from pyodide.ffi import to_js

        res = await js_fetch(base + "/public/site-ai", to_js({"method": "POST", "headers": {"content-type": "application/json", "x-bitpull-signature": sig}, "body": body}, dict_converter=Object.fromEntries))
        text = await res.text()
    except Exception:
        raise AiError("offline", 0, "The AI cannot be reached right now: try again in a moment.")
    try:
        data = _json.loads(text or "{}")
    except Exception:
        data = {}
    if not res.ok:
        raise AiError(data.get("error") or f"error_{res.status}", res.status, data.get("message") or "The AI cannot answer right now.")
    return str(data.get("text") or "")


class _Ai:
    async def chat(self, env, messages=None, **kw):
        if isinstance(messages, dict):  # ai.chat(env, {"messages": [...], ...}) as in JavaScript
            kw = {**{k: v for k, v in messages.items() if k != "messages"}, **kw}
            messages = messages.get("messages")
        if "maxTokens" in kw:
            kw["max_tokens"] = kw.pop("maxTokens")
        return await ai_chat(env, messages, **kw)


ai = _Ai()


_email_tables = False


async def _ensure_email_tables(env):
    global _email_tables
    if _email_tables:
        return
    await run(env, "CREATE TABLE IF NOT EXISTS _bp_email_tokens (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, expires_at BIGINT NOT NULL)")
    await run(env, "CREATE TABLE IF NOT EXISTS _bp_verified (user_id TEXT PRIMARY KEY, at BIGINT NOT NULL)")
    _email_tables = True


async def _email_link(request, env, user_id, email, kind):
    """A one-time link: "confirm" (a day) or "reset" (an hour), sent by BitPull in the visitor's language."""
    await _ensure_email_tables(env)
    token = b64u(secrets.token_bytes(32))
    ttl = 86400000 if kind == "confirm" else 3600000
    await run(env, "DELETE FROM _bp_email_tokens WHERE expires_at < ?", now_ms())
    await run(env, "INSERT INTO _bp_email_tokens (token_hash, user_id, kind, expires_at) VALUES (?, ?, ?, ?)", sha256(token), user_id, kind, now_ms() + ttl)
    u = urlparse(request.url)
    link = f"{u.scheme}://{u.netloc}/auth/{kind}?token={token}"
    r = await _call_email(env, {"kind": kind, "to": email, "link": link, "lang": request.headers.get("accept-language") or "en"})
    if not r.get("ok"):
        await run(env, "DELETE FROM _bp_email_tokens WHERE token_hash = ?", sha256(token))
    return r


async def _take_link(env, token, kind):
    await _ensure_email_tables(env)
    row = await first(env, "DELETE FROM _bp_email_tokens WHERE token_hash = ? AND kind = ? RETURNING user_id, expires_at", sha256(str(token or "")), kind)
    return row["user_id"] if row and row["expires_at"] > now_ms() else None


async def is_verified(env, user):
    """Whether the person confirmed their email (through the confirmation email or a password reset)."""
    if not user:
        return False
    await _ensure_email_tables(env)
    return bool(await first(env, "SELECT 1 AS ok FROM _bp_verified WHERE user_id = ?", user["id"]))


def _reset_page(token, error=""):
    t = re.sub(r"[^\w-]", "", str(token or ""))
    e = f'<p class="e">{error}</p>' if error else ""
    return ('<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>New password</title>'
            "<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f4f7fb;color:#0f172a}form{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;max-width:360px;width:90%}input,button{width:100%;box-sizing:border-box;font:inherit;padding:10px;margin-top:10px;border-radius:10px;border:1px solid #cbd5e1}button{background:#0891b2;color:#fff;border:0;font-weight:600}.e{color:#b91c1c}</style></head>"
            f'<body><form method="post" action="/auth/reset"><h1 style="font-size:20px;margin:0">Choose a new password</h1>{e}<input type="hidden" name="token" value="{t}"><input type="password" name="password" minlength="8" maxlength="200" required autocomplete="new-password" placeholder="New password (at least 8 characters)"><button type="submit">Save and sign in</button></form></body></html>')


def _html(text, status=200):
    return Reply(text, status, {"content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer"})


async def handle_auth(request, env):
    """Sign-in and email routes under /auth/ (the same as the JavaScript library). None for any other address."""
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
        token = cookie_of(request, cookie_name(request))
        if token:
            await run(env, "DELETE FROM _bp_sessions WHERE token_hash = ?", sha256(token))
        return json({"ok": True}, 200, {"set-cookie": session_cookie(request, "", 0)})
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
            # The confirmation email, when the owner turned it on in BitPull (the app works either way: see is_verified).
            try:
                confirm = await _email_link(request, env, uid, email, "confirm")
            except Exception:
                confirm = {"ok": False}
            return json({"user": {"id": uid, "email": email}, "confirmSent": bool(confirm.get("ok"))}, 200, {"set-cookie": await start_session(request, env, uid)})
        if not found or not found["password_hash"] or not hmac.compare_digest(password_hash(password, from_b64u(found["salt"])), found["password_hash"]):
            return json({"error": "Wrong email or password."}, 401)
        return json({"user": {"id": found["id"], "email": email}}, 200, {"set-cookie": await start_session(request, env, found["id"])})
    if route == "forgot" and request.method == "POST":
        try:
            body = _json.loads(await request.text() or "{}")
        except Exception:
            body = {}
        email = str(body.get("email") or "").strip().lower()
        if not re.match(r"^[^\s@]{1,64}@[^\s@]{3,253}$", email):
            return json({"error": "Enter a valid email address."}, 400)
        if await too_many(env, "forgot:" + email):
            return json({"error": "Too many attempts: try again in a few minutes."}, 429)
        found = await first(env, "SELECT id FROM _bp_users WHERE email = ?", email)
        if found:
            try:
                await _email_link(request, env, found["id"], email, "reset")
            except Exception:
                pass
        # The same answer whether or not the address has an account.
        return json({"ok": True})
    if route == "reset" and request.method == "GET":
        return _html(_reset_page((parse_qs(u.query).get("token") or [""])[0]))
    if route == "reset" and request.method == "POST":
        raw = await request.text() or ""
        if "application/json" in (request.headers.get("content-type") or ""):
            try:
                form = _json.loads(raw or "{}")
            except Exception:
                form = {}
        else:
            form = {k: v[0] for k, v in parse_qs(raw).items()}
        token = str(form.get("token") or "")
        password = str(form.get("password") or "")
        if len(password) < 8 or len(password) > 200:
            return _html(_reset_page(token, "The password needs at least 8 characters."), 400)
        user_id = await _take_link(env, token, "reset")
        if not user_id:
            return _html(_reset_page(token, "This link has expired or was already used: ask for a new one."), 400)
        salt = secrets.token_bytes(16)
        await run(env, "UPDATE _bp_users SET password_hash = ?, salt = ? WHERE id = ?", password_hash(password, salt), b64u(salt), user_id)
        # Every other sign-in of the person ends; the link proved the address.
        await run(env, "DELETE FROM _bp_sessions WHERE user_id = ?", user_id)
        await run(env, "INSERT INTO _bp_verified (user_id, at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING", user_id, now_ms())
        return redirect(origin + "/?reset=1", {"set-cookie": await start_session(request, env, user_id)})
    if route == "confirm" and request.method == "GET":
        user_id = await _take_link(env, (parse_qs(u.query).get("token") or [""])[0], "confirm")
        if user_id:
            await run(env, "INSERT INTO _bp_verified (user_id, at) VALUES (?, ?) ON CONFLICT (user_id) DO NOTHING", user_id, now_ms())
        return redirect(origin + "/?confirmed=" + ("1" if user_id else "0"))
    if route == "providers":
        if str(env.SITE_ID) == "local":
            return json({"providers": []})
        try:
            from js import fetch as js_fetch  # Cloudflare Python Workers

            r = await js_fetch(f"{env.BITPULL_URL}/public/auth/providers?site={quote(str(env.SITE_ID), safe='')}")
            data = _json.loads(await r.text()) if r.ok else {}
        except Exception:
            data = {}
        found = data.get("providers") if isinstance(data, dict) else None
        return json({"providers": found if isinstance(found, list) else []})
    if route in ("google", "github", "apple", "microsoft", "phone"):
        if str(env.SITE_ID) == "local":
            return Reply("Sign-in with Google, GitHub, Apple, Microsoft or a phone number works once the app is published with BitPull. Use email and password while you build it.", 400)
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
        return redirect(origin + "/", {"set-cookie": await start_session(request, env, user["id"])})
    return json({"error": "not_found"}, 404)


# ---- scheduled tasks and error reports -----------------------------------------------------------------------------
_CRONS = {}
_CRON_NAME = re.compile(r"^[A-Za-z0-9_.:-]{1,60}$")


class _Cron:
    def on(self, name):
        """@cron.on("daily-report") above an async function (env): a task BitPull runs on the schedule its owner chooses."""
        if not _CRON_NAME.match(str(name)):
            raise ValueError("cron.on: use a name of letters, digits, _ . : - (up to 60)")

        def register(fn):
            _CRONS[str(name)] = fn
            return fn

        return register

    def names(self):
        return sorted(_CRONS)


cron = _Cron()


def _ready(env):
    site = str(getattr(env, "SITE_ID", "") or "")
    return bool(site and site != "local" and getattr(env, "BITPULL_URL", None) and getattr(env, "AUTH_SECRET", None))


def _sign(env, body):
    return b64u(hmac.new(str(env.AUTH_SECRET).encode(), body.encode(), hashlib.sha256).digest())


async def _signed_post(env, path, payload):
    body = _json.dumps({"site": str(env.SITE_ID), "ts": now_ms(), "nonce": b64u(secrets.token_bytes(12)), **payload})
    try:
        from js import Object, fetch as js_fetch  # Cloudflare Python Workers
        from pyodide.ffi import to_js

        res = await js_fetch(str(env.BITPULL_URL) + path, to_js({"method": "POST", "headers": {"content-type": "application/json", "x-bitpull-signature": _sign(env, body)}, "body": body}, dict_converter=Object.fromEntries))
        text = await res.text()
        return _json.loads(text or "{}") if res.ok else {}
    except Exception:
        return {}


_reports = {"since": 0, "sent": 0, "dropped": 0}


async def log_error(env, err, request=None, status=500):
    """Reports a server error to the app's "Backend" page in BitPull (message, route, status; never the body)."""
    print("server error:", err)
    if not _ready(env):
        return
    now = now_ms()
    if now - _reports["since"] > 60000:
        _reports.update(since=now, sent=0)
    if _reports["sent"] >= 10:
        _reports["dropped"] += 1
        return
    _reports["sent"] += 1
    dropped, _reports["dropped"] = _reports["dropped"], 0
    event = {"kind": "error", "message": str(err)[:500] or "Error", "status": status}
    if request is not None:
        event.update(method=str(request.method), path=urlparse(str(request.url)).path)
    await _signed_post(env, "/public/site-log", {"events": [event], **({"dropped": dropped} if dropped else {})})


async def _run_one(name, env):
    fn = _CRONS.get(name)
    started = now_ms()
    if fn is None:
        return {"name": name, "ok": False, "ms": 0, "error": "This task is not in the app's code."}
    try:
        r = fn(env)
        if hasattr(r, "__await__"):
            await r
        return {"name": name, "ok": True, "ms": now_ms() - started}
    except Exception as err:  # noqa: BLE001
        return {"name": name, "ok": False, "ms": now_ms() - started, "error": str(err)[:500] or "Error"}


async def run_scheduled(env, scheduled_time=None):
    """A Cron Trigger fired: BitPull says which tasks are due now; they run and their results go back."""
    if not _ready(env):
        return
    names = cron.names()
    data = await _signed_post(env, "/public/site-cron", {"at": int(scheduled_time or now_ms()), "names": names})
    results = [await _run_one(n, env) for n in (data.get("run") or [])]
    if results:
        await _signed_post(env, "/public/site-cron", {"results": results, "names": names})


async def cron_run_now(request, env):
    """POST /api/__bitpull/cron, signed by BitPull: "Run now" of one task."""
    if not _ready(env):
        return json({"error": "not_ready"}, 404)
    body = await request.text()
    if not hmac.compare_digest(str(request.headers.get("x-bitpull-signature") or ""), _sign(env, body)):
        return json({"error": "forbidden"}, 403)
    try:
        m = _json.loads(body)
    except Exception:
        return json({"error": "bad_request"}, 400)
    if str(m.get("site")) != str(env.SITE_ID) or abs(now_ms() - int(m.get("ts") or 0)) > 300000:
        return json({"error": "forbidden"}, 403)
    if m.get("name") not in _CRONS:
        return json({"error": "cron_not_in_code"}, 404)
    return json(await _run_one(m.get("name"), env))
