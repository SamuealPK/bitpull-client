"""The app's own routes (Python). Runs first for /api/* and /auth/*; every other address is the pages (dist/).
env.DB is the database, env.FILES the file storage. Add routes in api() below."""
import json as _json
import uuid
from urllib.parse import urlparse

from bitpull import all_rows, current_user, handle_auth, json, now_ms, run, same_origin


async def handle(request, env):
    """A Reply for /auth and /api, or None for the pages."""
    auth = await handle_auth(request, env)
    if auth:
        return auth
    path = urlparse(request.url).path
    if not path.startswith("/api/"):
        return None
    if not same_origin(request):
        return json({"error": "forbidden"}, 403)
    return await api(request, env, path)


async def api(request, env, path):
    user = await current_user(request, env)
    if not user:
        return json({"error": "Sign in first."}, 401)
    # Each person's own notes (table in db/migrations/0002_notes.sql).
    if path == "/api/notes" and request.method == "GET":
        return json({"notes": await all_rows(env, "SELECT id, text, created_at FROM notes WHERE user_id = ? ORDER BY created_at DESC", user["id"])})
    if path == "/api/notes" and request.method == "POST":
        body = _json.loads(await request.text() or "{}")
        text = str(body.get("text") or "").strip()[:2000]
        if not text:
            return json({"error": "Write something first."}, 400)
        nid = str(uuid.uuid4())
        await run(env, "INSERT INTO notes (id, user_id, text, created_at) VALUES (?, ?, ?, ?)", nid, user["id"], text, now_ms())
        return json({"id": nid})
    if path.startswith("/api/notes/") and request.method == "DELETE":
        await run(env, "DELETE FROM notes WHERE id = ? AND user_id = ?", path[len("/api/notes/"):], user["id"])
        return json({"ok": True})
    return json({"error": "not_found"}, 404)
