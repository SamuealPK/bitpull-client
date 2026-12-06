import { cron, currentUser, files, handleAuth, json, logError, sameOrigin } from "./bitpull.js";

/**
 * The app's server: runs first for /api/* and /auth/*; every other address is the site's pages (dist/).
 * env.DB is the database, env.FILES the file storage. Add routes below.
 */
// Scheduled tasks: register them here, choose when they run in BitPull (project ⋯ › Tools › Scheduled tasks).
// Example: cron.on("cleanup", async (env) => { await env.DB.prepare("DELETE FROM notes WHERE created_at < ?").bind(Date.now() - 365 * 86400000).run(); });
void cron;

export default {
  async fetch(request, env) {
    const auth = await handleAuth(request, env);
    if (auth) return auth;
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (!sameOrigin(request)) return json({ error: "forbidden" }, 403);
      try {
        return await api(request, env, url);
      } catch (err) {
        // Shown in BitPull: project ⋯ › Tools › Backend.
        await logError(env, err, request);
        return json({ error: "Something went wrong on the server." }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};

async function api(request, env, url) {
  const user = await currentUser(request, env);
  if (!user) return json({ error: "Sign in first." }, 401);

  // Each person's own notes (table in db/migrations/0002_notes.sql).
  if (url.pathname === "/api/notes" && request.method === "GET") {
    const { results } = await env.DB.prepare("SELECT id, text, created_at FROM notes WHERE user_id = ? ORDER BY created_at DESC").bind(user.id).all();
    return json({ notes: results });
  }
  if (url.pathname === "/api/notes" && request.method === "POST") {
    const { text } = await request.json();
    const clean = String(text || "").trim().slice(0, 2000);
    if (!clean) return json({ error: "Write something first." }, 400);
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO notes (id, user_id, text, created_at) VALUES (?, ?, ?, ?)").bind(id, user.id, clean, Date.now()).run();
    return json({ id });
  }
  const note = /^\/api\/notes\/([\w-]+)$/.exec(url.pathname);
  if (note && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM notes WHERE id = ? AND user_id = ?").bind(note[1], user.id).run();
    return json({ ok: true });
  }

  // Each person's own files.
  if (url.pathname === "/api/files" && request.method === "GET") return json({ files: await files.list(env, user) });
  if (url.pathname === "/api/files" && request.method === "POST") {
    const form = await request.formData();
    const f = form.get("file");
    if (!f || typeof f === "string") return json({ error: "Choose a file." }, 400);
    if (f.size > 20 * 1024 * 1024) return json({ error: "Files up to 20 MB." }, 400);
    return json({ key: await files.put(env, user, f.name, f.stream(), f.type || undefined) });
  }
  if (url.pathname === "/api/file" && request.method === "GET") {
    const obj = await files.get(env, user, url.searchParams.get("key"));
    if (!obj) return json({ error: "Not found." }, 404);
    return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType || "application/octet-stream" } });
  }
  return json({ error: "not_found" }, 404);
}
