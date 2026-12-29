// The chat's connected apps (2026-12-29): what is connected, what it may do, and connecting another one in a click.
// Google's need the person's own access, made once on one page of Google's. window.BitPullChatApps.open({...}).
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const FIRST = ["gmail", "google-calendar", "google-drive", "notion", "canva", "dropbox", "airtable", "linear", "asana", "calendly"];

  function open({ api, t, explain, focus, on, setOn, changed }) {
    const d = document.createElement("div");
    d.className = "sk-ask";
    d.innerHTML = `<div class="sheet sk-detail lm-sheet" role="dialog" aria-modal="true" aria-label="${esc(t("ca.title"))}">
      <div class="sheet-head"><h3>${esc(t("ca.title"))}</h3><button type="button" class="secondary" data-no data-tip="tip.lm.close">${esc(t("lm.close"))}</button></div>
      <label class="check" data-tip="tip.ca.use"><input type="checkbox" data-on ${on ? "checked" : ""}> <span>${esc(t("ca.use"))}</span></label>
      <p class="hint">${esc(t("ca.private"))}</p>
      <div data-mine></div>
      <h4>${esc(t("ca.add"))}</h4>
      <input type="search" data-q maxlength="60" placeholder="${esc(t("ca.q"))}" aria-label="${esc(t("ca.q"))}" data-tip="tip.ca.q">
      <div data-list></div>
      <h4>${esc(t("ca.search.title"))}</h4>
      <div data-search></div>
      <div class="msg" data-msg role="status"></div></div>`;
    const $ = (s) => d.querySelector(s);
    let timer = null, all = [], mine = [], googleReady = false, form = null;
    const close = () => { clearInterval(timer); d.remove(); };
    const say = (text, bad) => { $("[data-msg]").className = bad ? "msg error" : "msg"; $("[data-msg]").textContent = text || ""; if (text) $("[data-msg]").scrollIntoView({ block: "nearest" }); };
    const run = async (b, f) => { if (b) b.disabled = true; say(""); try { await f(); } catch (err) { say(explain(err), true); } finally { if (b) b.disabled = false; } };
    d.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    d.addEventListener("mousedown", (e) => { if (e.target === d) close(); });
    $("[data-no]").onclick = close;
    $("[data-on]").onchange = (e) => setOn(e.target.checked);

    async function load() {
      const [c, m, s] = await Promise.all([api("/api/connectors"), api("/api/mcp"), api("/api/chat/tools")]);
      all = c.connectors; mine = m.integrations; googleReady = c.googleReady;
      paintMine(); paintList(); paintSearch(s.searchKey); changed();
    }
    const waiting = (i) => i.kind === "http" && !i.keys.length && !i.loggedIn && all.some((c) => c.id === i.connector && (c.auth === "oauth" || c.auth === "google"));
    function paintMine() {
      $("[data-mine]").innerHTML = mine.map((i) => `<div class="ca-row" data-name="${esc(i.name)}"><b>${esc(i.title)}</b>
        ${waiting(i) ? `<button type="button" data-login data-tip="tip.ca.login">${esc(t("ca.login"))}</button>` : `<select data-ask aria-label="${esc(t("ca.may"))}" data-tip="tip.ca.may"><option value="1">${esc(t("ca.ask"))}</option><option value="" ${i.ask ? "" : "selected"}>${esc(t("ca.auto"))}</option></select>
        <label class="check" data-tip="tip.ca.enabled"><input type="checkbox" data-enabled ${i.enabled ? "checked" : ""}> <span>${esc(t("ca.enabled"))}</span></label>`}
        <button type="button" class="secondary" data-remove data-tip="tip.ca.remove">${esc(t("ca.remove"))}</button></div>`).join("") || `<p class="hint">${esc(t("ca.none"))}</p>`;
      for (const row of d.querySelectorAll("[data-name]")) {
        const name = row.dataset.name;
        const upd = (b, x) => run(b, async () => { await api("/api/mcp/update", { name, ...x }); await load(); });
        row.querySelector("[data-ask]")?.addEventListener("change", (e) => upd(e.target, { ask: !!e.target.value }));
        row.querySelector("[data-enabled]")?.addEventListener("change", (e) => upd(e.target, { enabled: e.target.checked }));
        row.querySelector("[data-remove]").onclick = (e) => upd(e.target, { remove: true });
        const login = row.querySelector("[data-login]");
        if (login) login.onclick = () => run(login, async () => after(await api("/api/connectors/login", { name })));
      }
    }
    /** Connected at once, or once the person has finished the login in the browser. */
    function after(r) {
      form = null;
      if (!$("[data-on]").checked) { $("[data-on]").checked = true; setOn(true); }
      if (!r.loginUrl) { say(t("ca.done", { name: r.title })); return load(); }
      say(t("ca.waiting"));
      clearInterval(timer);
      const end = Date.now() + 15 * 60_000;
      timer = setInterval(async () => {
        if (!d.isConnected || Date.now() > end) return clearInterval(timer);
        const m = await api("/api/mcp").catch(() => null);
        if (!m?.integrations.find((i) => i.name === r.name)?.loggedIn) return;
        clearInterval(timer);
        await load();
        say(t("ca.done", { name: r.title }));
      }, 2000);
    }
    function paintList() {
      const q = $("[data-q]").value.trim().toLowerCase();
      const have = new Set(mine.map((i) => i.connector));
      const free = all.filter((c) => !have.has(c.id));
      const list = q ? free.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 30) : FIRST.map((id) => free.find((c) => c.id === id)).filter(Boolean);
      $("[data-list]").innerHTML = list.map((c) => `<div class="ca-row" data-id="${esc(c.id)}"><b>${esc(c.name)}</b><button type="button" data-connect data-tip="tip.ca.connect">${esc(t("ca.connect"))}</button>${form === c.id ? formHtml(c) : ""}</div>`).join("") || `<p class="hint">${esc(t("ca.nothing"))}</p>`;
      for (const row of d.querySelectorAll("[data-id]")) {
        const c = all.find((x) => x.id === row.dataset.id);
        const b = row.querySelector("[data-connect]");
        b.onclick = () => {
          if (c.auth === "key" || (c.auth === "google" && !googleReady)) { form = form === c.id ? null : c.id; paintList(); d.querySelector("[data-list] form button, [data-list] form input")?.focus(); return; }
          run(b, async () => after(await api("/api/connectors/add", { id: c.id })));
        };
        const f = row.querySelector("form");
        if (!f) continue;
        f.querySelector("[data-google]")?.addEventListener("click", (e) => run(e.target, () => api("/api/connectors/google-setup", {})));
        f.onsubmit = (e) => {
          e.preventDefault();
          run(f.querySelector("[type=submit]"), async () => {
            if (c.auth === "google") { await api("/api/connectors/google-client", { id: f.gid.value, secret: f.gsecret.value }); googleReady = true; }
            after(await api("/api/connectors/add", { id: c.id, ...(c.auth === "key" ? { key: f.key.value } : {}) }));
          });
        };
      }
    }
    const formHtml = (c) => c.auth === "google"
      ? `<form autocomplete="off"><p>${esc(t("ca.google.why"))}</p>
          <p>1. ${esc(t("ca.google.1"))}</p><div><button type="button" class="secondary" data-google data-tip="tip.ca.google.open">${esc(t("ca.google.open"))}</button></div>
          <p>2. ${esc(t("ca.google.2"))}</p><input name="gid" type="text" required maxlength="4000" placeholder="${esc(t("ca.google.id"))}" aria-label="${esc(t("ca.google.id"))}"><input name="gsecret" type="password" maxlength="300" placeholder="${esc(t("ca.google.secret"))}" aria-label="${esc(t("ca.google.secret"))}">
          <div><button type="submit" data-tip="tip.ca.google.go">${esc(t("ca.google.go"))}</button></div></form>`
      : `<form autocomplete="off"><p class="hint">${esc(t("ca.key.text"))}${c.keyUrl ? ` <a href="${esc(c.keyUrl)}" target="_blank" rel="noopener noreferrer">${esc(t("ca.key.get"))}</a>` : ""}</p><input name="key" type="password" required maxlength="4000" placeholder="${esc(t("ca.key"))}" aria-label="${esc(t("ca.key"))}"><div><button type="submit" data-tip="tip.ca.connect">${esc(t("ca.connect"))}</button></div></form>`;
    function paintSearch(has) {
      const box = $("[data-search]");
      if (has) { box.innerHTML = `<p class="hint">${esc(t("ca.search.on"))}</p>`; return; }
      box.innerHTML = `<p class="hint">${esc(t("ca.search.text"))} <a href="https://dashboard.exa.ai/mcp-key" target="_blank" rel="noopener noreferrer">${esc(t("ca.key.get"))}</a></p><form class="row" autocomplete="off"><input name="key" type="password" required maxlength="200" placeholder="${esc(t("ca.key"))}" aria-label="${esc(t("ca.key"))}"><button type="submit" data-tip="tip.ca.search.save">${esc(t("ca.search.save"))}</button></form>`;
      const f = box.querySelector("form");
      f.onsubmit = (e) => { e.preventDefault(); run(f.querySelector("button"), async () => { await api("/api/chat/search-key", { key: f.key.value }); await load(); }); };
    }
    $("[data-q]").oninput = () => { form = null; paintList(); };
    document.body.append(d);
    $("[data-no]").focus();
    void load().then(() => { if (focus === "search") $("[data-search]").scrollIntoView(); }, (err) => say(explain(err), true));
  }
  window.BitPullChatApps = { open };
})();
