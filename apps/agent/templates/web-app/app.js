// Calls to the app's own server (server/index.js); the sign-in is a cookie of this site.
async function api(path, options = {}) {
  const res = await fetch(path, { credentials: "same-origin", ...options, headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body || {}) });
const $ = (id) => document.getElementById(id);
let mode = "signin";

async function show() {
  const { user } = await api("/auth/me").catch(() => ({ user: null }));
  $("signin").hidden = !!user;
  $("notes").hidden = !user;
  $("signout").hidden = !user;
  $("who").textContent = user ? user.email || "" : "";
  if (user) await loadNotes();
}

async function loadNotes() {
  const { notes } = await api("/api/notes");
  $("list").replaceChildren(...notes.map((n) => {
    const li = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = n.text;
    const del = document.createElement("button");
    del.textContent = "Delete";
    del.onclick = async () => { await api(`/api/notes/${n.id}`, { method: "DELETE" }); loadNotes(); };
    li.append(text, del);
    return li;
  }));
}

for (const b of document.querySelectorAll("#form button")) b.onclick = () => { mode = b.dataset.mode; };
$("form").onsubmit = async (e) => {
  e.preventDefault();
  $("error").textContent = "";
  try {
    await post(`/auth/${mode}`, { email: $("email").value, password: $("password").value });
    show();
  } catch (err) {
    $("error").textContent = err.message;
  }
};
$("add").onsubmit = async (e) => {
  e.preventDefault();
  await post("/api/notes", { text: $("text").value });
  $("text").value = "";
  loadNotes();
};
$("signout").onclick = async () => { await post("/auth/signout"); show(); };
show();
