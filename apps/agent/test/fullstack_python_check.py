"""Runs the Python template's server (server/app.py, server/bitpull.py) on CPython with a fake D1 (sqlite3)."""
import asyncio, base64, hashlib, hmac, json, os, sqlite3, sys, time

root = sys.argv[1]
sys.path.insert(0, os.path.join(root, "server"))
import app  # noqa: E402


class Stmt:
    def __init__(self, db, sql, args=()):
        self.db, self.sql, self.args = db, sql, args

    def bind(self, *args):
        return Stmt(self.db, self.sql, args)

    async def first(self):
        cur = self.db.execute(self.sql, self.args)
        row = cur.fetchone()
        self.db.commit()
        return dict(zip([c[0] for c in cur.description], row)) if row and cur.description else None

    async def all(self):
        cur = self.db.execute(self.sql, self.args)
        rows = cur.fetchall()
        return {"results": [dict(zip([c[0] for c in cur.description], r)) for r in rows]}

    async def run(self):
        self.db.execute(self.sql, self.args)
        self.db.commit()


class D1:
    def __init__(self):
        self.db = sqlite3.connect(":memory:")
        for f in sorted(os.listdir(os.path.join(root, "db", "migrations"))):
            self.db.executescript(open(os.path.join(root, "db", "migrations", f)).read())

    def prepare(self, sql):
        return Stmt(self.db, sql)


class Env:
    def __init__(self):
        self.DB = D1()
        self.AUTH_SECRET = "site-secret"
        self.SITE_ID = "shop-ab12"
        self.BITPULL_URL = "https://bitpull.test"


class Req:
    def __init__(self, path, method="GET", body=None, cookie=None, origin="https://shop.example"):
        self.url = "https://shop.example" + path
        self.method = method
        self._body = json.dumps(body) if body is not None else ""
        self.headers = {"cookie": cookie or ""}
        if method != "GET":
            self.headers["origin"] = origin

    async def text(self):
        return self._body


def cookie(r):
    return (r.headers.get("set-cookie") or "").split(";")[0]


async def main():
    env = Env()
    call = lambda *a, **k: app.handle(Req(*a, **k), env)  # noqa: E731
    assert (await call("/api/notes")).status == 401
    ann = await call("/auth/signup", "POST", {"email": "Ann@Example.com", "password": "a-good-password"})
    assert ann.status == 200, ann.body
    assert (await call("/auth/signin", "POST", {"email": "ann@example.com", "password": "nope-nope"})).status == 401
    a = cookie(ann)
    # Only this exact site can set its sign-in cookie; a plain "bp_session" planted by a neighbour is ignored.
    full = ann.headers["set-cookie"]
    assert a.startswith("__Host-bp_session=") and "Secure" in full and "Domain" not in full and "Path=/" in full, full
    planted = "bp_session=" + a.split("=", 1)[1]
    assert json.loads((await call("/auth/me", cookie=planted)).body)["user"] is None
    assert (await call("/api/notes", "POST", {"text": "buy flour"}, a)).status == 200
    assert (await call("/api/notes", "POST", {"text": "spam"}, a, "https://evil.example")).status == 403
    bob = cookie(await call("/auth/signup", "POST", {"email": "bob@example.com", "password": "bobs-password"}))
    assert json.loads((await call("/api/notes", cookie=bob)).body)["notes"] == []
    notes = json.loads((await call("/api/notes", cookie=a)).body)["notes"]
    assert [n["text"] for n in notes] == ["buy flour"]
    await call("/api/notes/" + notes[0]["id"], "DELETE", None, bob)
    assert len(json.loads((await call("/api/notes", cookie=a)).body)["notes"]) == 1
    assert (await call("/")) is None
    # BitPull's sign-in token: once, only this site.
    payload = base64.urlsafe_b64encode(json.dumps({"site": "shop-ab12", "sub": "github:42", "email": "v@example.com", "exp": int(time.time() * 1000) + 60000, "nonce": "n1"}).encode()).decode().rstrip("=")
    sig = base64.urlsafe_b64encode(hmac.new(b"site-secret", payload.encode(), hashlib.sha256).digest()).decode().rstrip("=")
    ok = await call("/auth/callback?token=" + payload + "." + sig)
    assert ok.headers["location"] == "https://shop.example/" and cookie(ok)
    again = await call("/auth/callback?token=" + payload + "." + sig)
    assert "signin=failed" in again.headers["location"]
    me = json.loads((await call("/auth/me", cookie=cookie(ok))).body)
    assert me["user"]["email"] == "v@example.com"
    print("python ok")


asyncio.run(main())
