// Calls to the app's own server (server/index.js), with the sign-in cookie.
export async function api(path, options = {}) {
  const res = await fetch(path, { credentials: "same-origin", ...options, headers: { ...(options.body && !(options.body instanceof FormData) ? { "content-type": "application/json" } : {}), ...(options.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}
export const post = (path, body) => api(path, { method: "POST", body: body instanceof FormData ? body : JSON.stringify(body) });
