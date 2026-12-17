// Dropping things on the app's window. The desktop app tells the agent what was dropped (real paths,
// which a page can never see) and calls window.bitpullDropped with an id and what it is. A folder
// opens a window asking to authorise it and open it in Projects; files go to the chat.
(() => {
  const BP = window.__BITPULL__ || {};
  const token = BP.token || "";
  const lang = BP.lang || document.documentElement.lang || "en";
  let dict = {};
  let fallback = {};
  const ready = Promise.all([
    fetch("/i18n/en.json").then((r) => r.json()).then((d) => (fallback = d), () => {}),
    lang === "en" ? null : fetch(`/i18n/${lang}.json`).then((r) => (r.ok ? r.json() : {})).then((d) => (dict = d), () => {}),
  ]);
  const t = (k, vars = {}) => String(dict[k] ?? fallback[k] ?? k).replace(/\{(\w+)\}/g, (m, v) => (v in vars ? vars[v] : m));
  const api = (path, body) =>
    fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-bitpull-token": token }, body: JSON.stringify(body) }).then(async (r) => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((data.error && (data.error.message || data.error)) || String(r.status));
      return data;
    });

  const css = document.createElement("style");
  css.textContent = `
  .bp-drop-veil { position:fixed; inset:0; z-index:9998; display:none; align-items:center; justify-content:center; padding:24px;
    background:rgba(20,22,28,.55); backdrop-filter:blur(2px); pointer-events:none; }
  .bp-drop-veil.on { display:flex; }
  .bp-drop-veil div { border:2px dashed #8ea2ff; border-radius:18px; padding:28px 32px; max-width:520px; text-align:center;
    color:#fff; font:600 17px/1.45 system-ui, sans-serif; background:rgba(30,33,44,.85); }
  .bp-drop-dialog { position:fixed; inset:0; z-index:9999; display:flex; align-items:center; justify-content:center; padding:16px; background:rgba(0,0,0,.45); }
  .bp-drop-card { width:min(480px,100%); border-radius:16px; padding:22px; background:var(--surface,#1f2128); color:var(--text,#ececec);
    border:1px solid var(--line,#33363f); box-shadow:0 18px 50px rgba(0,0,0,.4); font:15px/1.5 system-ui, sans-serif; }
  .bp-drop-card h2 { margin:0 0 6px; font-size:19px; }
  .bp-drop-card .bp-drop-path { margin:10px 0 12px; padding:10px 12px; border-radius:10px; background:var(--bg,#16181d); font:13px/1.4 ui-monospace, Menlo, Consolas, monospace; overflow-wrap:anywhere; }
  .bp-drop-card p { margin:0 0 10px; color:var(--muted,#a2a19b); font-size:14px; }
  .bp-drop-card .bp-drop-row { display:flex; gap:10px; justify-content:flex-end; flex-wrap:wrap; margin-top:16px; }
  .bp-drop-card button { min-height:40px; padding:8px 16px; border-radius:10px; border:1px solid var(--line,#33363f); font:600 14px system-ui, sans-serif; cursor:pointer;
    background:transparent; color:var(--text,#ececec); }
  .bp-drop-card button.bp-yes { background:var(--accent,#7f95ff); border-color:var(--accent,#7f95ff); color:#0d0f14; }
  .bp-drop-card.bp-kaggle { width:min(600px,100%); max-height:calc(100vh - 32px); overflow:auto; }
  .bp-kaggle-steps { margin:12px 0; padding-inline-start:22px; display:flex; flex-direction:column; gap:14px; font-size:14px; }
  .bp-kaggle-steps button { margin-top:8px; }
  .bp-kaggle-line { display:flex; gap:8px; align-items:center; }
  .bp-kaggle-line input { flex:1; min-width:0; min-height:40px; margin-top:8px; padding:8px 12px; border-radius:10px; border:1px solid var(--line,#33363f); background:var(--bg,#16181d); color:var(--text,#ececec); font:14px ui-monospace, Menlo, Consolas, monospace; }
  .bp-kaggle-ok { display:flex; gap:8px; align-items:flex-start; margin-top:8px; cursor:pointer; }
  .bp-drop-card .bp-kaggle-msg { white-space:pre-wrap; overflow-wrap:anywhere; font-size:14px; }
  .bp-drop-card .bp-kaggle-msg.bp-good { color:var(--muted,#a2a19b); }
  .bp-drop-card .bp-kaggle-fix:empty { display:none; }
  .bp-drop-card .bp-drop-msg { color:#ff8a8a; font-size:13px; min-height:1em; }`;
  document.head.appendChild(css);

  const veil = document.createElement("div");
  veil.className = "bp-drop-veil";
  veil.setAttribute("aria-hidden", "true");
  veil.appendChild(document.createElement("div"));
  document.addEventListener("DOMContentLoaded", () => document.body.appendChild(veil));
  if (document.body) document.body.appendChild(veil);

  window.bitpullDragging = async (on) => {
    await ready;
    veil.firstChild.textContent = t("drop.here");
    veil.classList.toggle("on", !!on);
  };

  /** A small window of its own, so it looks the same on every page. */
  function dialog({ title, path, text, yes, onYes }) {
    const wrap = document.createElement("div");
    wrap.className = "bp-drop-dialog";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    const card = document.createElement("div");
    card.className = "bp-drop-card";
    const h = document.createElement("h2");
    h.textContent = title;
    card.append(h);
    if (path) {
      const p = document.createElement("div");
      p.className = "bp-drop-path";
      p.textContent = path;
      card.append(p);
    }
    for (const line of [].concat(text || [])) {
      const p = document.createElement("p");
      p.textContent = line;
      card.append(p);
    }
    const msg = document.createElement("div");
    msg.className = "bp-drop-msg";
    const row = document.createElement("div");
    row.className = "bp-drop-row";
    const close = () => wrap.remove();
    const no = document.createElement("button");
    no.textContent = onYes ? t("drop.no") : t("drop.ok");
    no.dataset.tip = "tip.drop.no";
    no.title = t("tip.drop.no");
    no.addEventListener("click", close);
    row.append(no);
    if (onYes) {
      const ok = document.createElement("button");
      ok.className = "bp-yes";
      ok.textContent = yes;
      ok.dataset.tip = "tip.drop.yes";
      ok.title = t("tip.drop.yes");
      ok.addEventListener("click", async () => {
        ok.disabled = no.disabled = true;
        try {
          await onYes();
          close();
        } catch (err) {
          msg.textContent = err.message === "not a folder" ? t("drop.failed") : `${t("drop.failed")} (${err.message})`;
          ok.disabled = no.disabled = false;
        }
      });
      row.append(ok);
      setTimeout(() => ok.focus(), 0);
    }
    card.append(msg, row);
    wrap.append(card);
    wrap.addEventListener("click", (e) => e.target === wrap && close());
    wrap.addEventListener("keydown", (e) => e.key === "Escape" && close());
    document.body.appendChild(wrap);
  }

  const openProjects = (folder) => {
    const q = new URLSearchParams({ token, lang, folder });
    if (location.pathname === "/ide") {
      location.hash = q.toString();
      location.reload();
    } else location.href = `/ide#${q}`;
  };

  window.bitpullDropped = async (drop, x, y) => {
    await ready;
    if (!drop || !Array.isArray(drop.items) || !drop.items.length) {
      return dialog({ title: t("drop.failed.title"), text: t("drop.failed") });
    }
    // On a terminal: the paths are typed into it, for the program running there. Nothing to authorise.
    for (const at of window.__bpTerminalDrops || []) if (at(x, y, drop.items.map((i) => i.path))) return;
    const folders = drop.items.filter((i) => i.kind === "folder");
    const files = drop.items.filter((i) => i.kind === "file");
    if (folders.length) {
      const f = folders[0];
      return dialog({
        title: t("drop.title"),
        path: f.path,
        text: [t("drop.text"), folders.length > 1 ? t("drop.more", { n: folders.length - 1 }) : ""].filter(Boolean),
        yes: t("drop.yes"),
        onYes: async () => {
          const r = await api("/api/drop/folder", { id: drop.id, i: f.i });
          openProjects(r.folder);
        },
      });
    }
    // Files: into the chat, where a page knows how to attach them.
    if (files.length && typeof window.bitpullAttach === "function") {
      const list = [];
      for (const f of files) {
        const r = await fetch(`/api/drop/file?id=${encodeURIComponent(drop.id)}&i=${f.i}`, { headers: { "x-bitpull-token": token } });
        if (r.status === 413) return dialog({ title: t("drop.failed.title"), text: t("drop.big", { name: f.name }) });
        if (!r.ok) continue;
        list.push(new File([await r.blob()], f.name));
      }
      if (list.length) return window.bitpullAttach(list, x, y);
    }
    return dialog({ title: t("drop.files.title"), text: t("drop.files") });
  };

  // ---- the person's Kaggle account (2026-12-15): three guided steps, the same window everywhere; an assistant can
  // make it appear, never fill it. Every error says what happened and what to do.
  const get = (path) => fetch(path, { headers: { "x-bitpull-token": token } }).then((r) => r.json());
  const kaggleSay = (err) => {
    const m = String((err && err.message) || err || "");
    const code = /^((?:lab_)?kaggle_[a-z_]+)/.exec(m)?.[1];
    const words = code ? t(`lab.err.${code}`) : "";
    if (!code || words === `lab.err.${code}`) return /Failed to fetch|Load failed|NetworkError/.test(m) ? t("err.agent_down") : t("kg.unknown");
    // Where our words say it all, Kaggle's own (in English, often technical) would only confuse (owner's request, 2026-12-16).
    if (/^kaggle_(account_new|phone|no_internet|sessions|quota|offline|unreachable|token_[a-z]+)$/.test(code)) return words;
    // Kaggle's own words, or the last lines of the work, after ours.
    const why = m.slice(code.length).replace(/^[:\s]+/, "").slice(0, 500);
    return why && !/^\d+$/.test(why) ? `${words}\n${t("kg.original")} ${why}` : words;
  };
  const openPage = (url) => api("/api/open", { url }).catch(() => window.open(url, "_blank", "noopener"));
  const KAGGLE_PAGE = { kaggle_account_new: "settings", kaggle_phone: "settings", kaggle_no_internet: "settings", kaggle_sessions: "code" };

  async function kaggleWindow(onDone, another) {
    await ready;
    if (document.getElementById("bp-kaggle")) return;
    const state = await get("/api/kaggle").catch(() => ({}));
    const wrap = document.createElement("div");
    wrap.className = "bp-drop-dialog";
    wrap.id = "bp-kaggle";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    const card = document.createElement("div");
    card.className = "bp-drop-card bp-kaggle";
    const el = (tag, text, cls) => { const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; };
    const close = () => { wrap.remove(); if (onDone) onDone(); };
    const msg = el("div", "", "bp-drop-msg bp-kaggle-msg");
    msg.setAttribute("role", "status");
    const fix = el("div", "", "bp-drop-row bp-kaggle-fix");
    const tell = (text, good) => { msg.textContent = text; msg.classList.toggle("bp-good", !!good); fix.textContent = ""; };
    const fail = (err) => {
      // What happened, in bold; under it, what to do.
      const [what, ...rest] = kaggleSay(err).split("\n");
      tell("");
      msg.append(el("strong", what), ...(rest.length ? [el("span", `\n${rest.join("\n")}`)] : []));
      const page = KAGGLE_PAGE[/^(kaggle_[a-z_]+)/.exec(String(err.message || err))?.[1]];
      const verify = /^kaggle_(phone|no_internet)/.test(String(err.message || err));
      if (page) fix.append(button(verify ? "kg.verify" : "kg.open", verify ? "tip.kg.verify" : "tip.kg.open", "", () => openPage(`https://www.kaggle.com/${page}`)));
    };

    async function finished(user) {
      card.textContent = "";
      const k = await get("/api/kaggle").catch(() => ({}));
      card.append(el("h2", t("lab.kaggle.as", { user })));
      if (k.quota && k.quota.gpu) card.append(el("p", t("lab.kaggle.left", { gpu: k.quota.gpu.left, gputotal: k.quota.gpu.total, tpu: k.quota.tpu ? k.quota.tpu.left : 0, tputotal: k.quota.tpu ? k.quota.tpu.total : 0 })));
      card.append(el("p", t("kg.test.why")));
      const row = el("div", "", "bp-drop-row");
      const go = button("kg.test", "tip.kg.test", "bp-yes", async () => {
        go.disabled = true;
        tell(t("kg.testing"), true);
        try {
          const run = await api("/api/kaggle/test", {});
          for (;;) {
            await new Promise((r) => setTimeout(r, 3000));
            if (!wrap.isConnected) return;
            const now = ((await get("/api/kaggle").catch(() => ({}))).runs || []).find((r) => r.id === run.id);
            if (!now) continue;
            if (now.state === "done") { tell(t("kg.test.ok"), true); break; }
            if (now.state === "failed" || now.state === "stopped") { fail(now.error || "kaggle_stopped"); break; }
            tell(`${t("kg.testing")} (${t(`lab.kaggle.st.${now.state}`)})`, true);
          }
        } catch (err) { fail(err); }
        go.disabled = false;
      });
      row.append(button("kg.close", "tip.kg.close", "", close), go);
      card.append(msg, fix, row);
      tell("", true);
    }

    card.append(el("h2", t("kg.title")), el("p", t(another ? "kg.one" : "lab.kaggle.hint")));
    const steps = el("ol", "", "bp-kaggle-steps");
    const one = el("li", t("kg.step1"));
    one.append(el("br"), button("kg.open", "tip.kg.open", "", () => openPage("https://www.kaggle.com/settings")));
    const two = el("li", t("kg.step2"));
    two.append(el("br"), button("kg.token", "tip.kg.token", "", () => openPage("https://www.kaggle.com/settings/api")));
    const field = document.createElement("input");
    Object.assign(field, { type: "password", autocomplete: "off", maxLength: 1000, placeholder: "KGAT_…" });
    field.setAttribute("aria-label", t("tip.lab.kaggle.token"));
    field.title = t("tip.lab.kaggle.token");
    const line = el("div", "", "bp-kaggle-line");
    line.append(field);
    if (navigator.clipboard && navigator.clipboard.readText) line.append(button("kg.paste", "tip.kg.paste", "", async () => {
      try { field.value = (await navigator.clipboard.readText()).trim(); tell("", true); } catch { tell(t("kg.paste.fail")); }
      field.focus();
    }));
    two.append(line);
    const three = el("li", t("lab.kaggle.limits") + " ");
    const label = el("label", "", "bp-kaggle-ok");
    const ok = document.createElement("input");
    ok.type = "checkbox";
    label.append(ok, el("span", t("lab.kaggle.accept")));
    three.append(label);
    steps.append(one, two, three);
    const join = async (b, body) => {
      b.disabled = true;
      tell(t("kg.checking"), true);
      try { await finished((await api("/api/kaggle/connect", { ...body, accept: ok.checked })).user); } catch (err) { fail(err); b.disabled = false; }
    };
    const row = el("div", "", "bp-drop-row");
    row.append(button("kg.close", "tip.kg.close", "", close));
    if (state.found) { const f = button("kg.found", "tip.kg.found", "", () => join(f, { found: true })); row.append(f); }
    const yes = button("lab.kaggle.connect", "tip.lab.kaggle.connect", "bp-yes", () => join(yes, { token: field.value }));
    row.append(yes);
    card.append(steps, msg, fix, row);
    field.addEventListener("keydown", (e) => e.key === "Enter" && yes.click());
    wrap.append(card);
    wrap.addEventListener("keydown", (e) => e.key === "Escape" && close());
    document.body.appendChild(wrap);
    if (state.connected && !another) return finished(state.user);
    setTimeout(() => field.focus(), 0);
  }
  window.BitPullKaggle = { open: kaggleWindow, say: async (err) => { await ready; return kaggleSay(err); } };

  // ---- approvals: a step an AI app asked for through MCP, or the first start of a stranger's code -------
  // The AI waits; only the person's click here lets it go on. Shown on the dashboard and in Projects alike.
  const aCss = document.createElement("style");
  aCss.textContent = `
  .bp-approvals { position:fixed; right:16px; bottom:16px; z-index:9997; display:flex; flex-direction:column; gap:10px; width:min(440px,calc(100vw - 32px)); }
  .bp-approvals .bp-drop-card { padding:16px 18px; }
  .bp-approvals h2 { font-size:16px; }
  .bp-approvals .bp-drop-path { max-height:140px; overflow:auto; white-space:pre-wrap; }`;
  document.head.appendChild(aCss);
  const tray = document.createElement("div");
  tray.className = "bp-approvals";
  tray.setAttribute("role", "region");
  tray.setAttribute("aria-live", "assertive");
  const shown = new Map();
  const button = (label, tip, cls, onClick) => {
    const b = document.createElement("button");
    if (cls) b.className = cls;
    b.textContent = t(label);
    b.dataset.tip = tip;
    b.title = t(tip);
    b.addEventListener("click", onClick);
    return b;
  };
  function approvalCard(a) {
    const card = document.createElement("div");
    card.className = "bp-drop-card";
    card.setAttribute("role", "alertdialog");
    const h = document.createElement("h2");
    const box = document.createElement("div");
    box.className = "bp-drop-path";
    const lines = [];
    if (a.kind === "template") {
      h.textContent = t("approve.template.title", { author: a.author || t("approve.template.someone") });
      box.textContent = a.folder || "";
      lines.push(t("approve.template.text", { title: a.title || "?" }), t("approve.template.hint"));
    } else {
      h.textContent = t("approve.mcp.title", { client: a.client || t("approve.mcp.someone") });
      const label = t(`act.${a.action}`);
      box.textContent = `${label === `act.${a.action}` ? a.action : label}\n${a.args || ""}`;
      lines.push(t("approve.mcp.hint"));
    }
    card.append(h, box);
    for (const line of lines) {
      const p = document.createElement("p");
      p.textContent = line;
      card.append(p);
    }
    const msg = document.createElement("div");
    msg.className = "bp-drop-msg";
    const row = document.createElement("div");
    row.className = "bp-drop-row";
    const answer = (value) => async () => {
      for (const b of row.querySelectorAll("button")) b.disabled = true;
      try {
        await api("/api/approvals/answer", { id: a.id, answer: value });
        card.remove();
        shown.delete(a.id);
      } catch (err) {
        msg.textContent = err.message === "approval_not_found" ? t("approve.gone") : err.message;
        setTimeout(() => { card.remove(); shown.delete(a.id); }, 4000);
      }
    };
    if (a.kind === "template") {
      row.append(
        button("approve.template.no", "tip.approve.template.no", "", answer("deny")),
        button("approve.template.scripts", "tip.approve.template.scripts", "", answer("scripts")),
        button("approve.template.safe", "tip.approve.template.safe", "bp-yes", answer("approve")),
      );
    } else {
      row.append(button("approve.deny", "tip.approve.deny", "", answer("deny")), button("approve.yes", "tip.approve.yes", "bp-yes", answer("approve")));
    }
    card.append(msg, row);
    return card;
  }
  async function pollApprovals() {
    if (document.hidden) return;
    let list = [];
    try {
      const r = await fetch("/api/approvals", { headers: { "x-bitpull-token": token } });
      if (!r.ok) return;
      const got = await r.json();
      list = got.approvals || [];
      if (got.kaggleSetup) void kaggleWindow();
    } catch {
      return;
    }
    await ready;
    const ids = new Set(list.map((a) => a.id));
    for (const [id, card] of shown) if (!ids.has(id) && !card.querySelector("button:disabled")) { card.remove(); shown.delete(id); }
    for (const a of list) {
      if (shown.has(a.id)) continue;
      const card = approvalCard(a);
      shown.set(a.id, card);
      tray.append(card);
    }
    if (!tray.isConnected && document.body) document.body.appendChild(tray);
  }
  // ---- a browser logged in with the person's account asks to use this computer (app.bitpull.cloud/computers) ----
  // Nothing is added until the person clicks Allow here; both sides show the same code, made from the browser's key.
  const asked = new Map();
  function requestCard(r, enabled) {
    const card = document.createElement("div");
    card.className = "bp-drop-card";
    card.setAttribute("role", "alertdialog");
    const h = document.createElement("h2");
    h.textContent = t("remote.ask.title");
    const box = document.createElement("div");
    box.className = "bp-drop-path";
    const when = new Date(r.at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit" });
    box.textContent = `${r.device || t("remote.ask.browser")}\n${t("remote.ask.code", { code: r.code })}`;
    card.append(h, box);
    for (const line of [t("remote.ask.text", { time: when }), enabled ? "" : t("remote.ask.off")].filter(Boolean)) {
      const p = document.createElement("p");
      p.textContent = line;
      card.append(p);
    }
    const msg = document.createElement("div");
    msg.className = "bp-drop-msg";
    const row = document.createElement("div");
    row.className = "bp-drop-row";
    const answer = (allow) => async () => {
      for (const b of row.querySelectorAll("button")) b.disabled = true;
      const gone = () => setTimeout(() => { card.remove(); asked.delete(r.id); }, 4000);
      try {
        const res = await api("/api/remote/requests/answer", { id: r.id, allow });
        if (allow && !res.delivered) { msg.textContent = t("remote.ask.late"); return gone(); }
        card.remove();
        asked.delete(r.id);
      } catch (err) {
        msg.textContent = err.message === "request_not_found" ? t("remote.ask.late") : err.message;
        gone();
      }
    };
    row.append(
      button("remote.ask.deny", "tip.remote.ask.deny", "", answer(false)),
      enabled ? button("remote.ask.allow", "tip.remote.ask.allow", "bp-yes", answer(true)) : button("remote.ask.allow.on", "tip.remote.ask.allow.on", "bp-yes", answer(true)),
    );
    card.append(msg, row);
    return card;
  }
  async function pollRequests() {
    if (document.hidden) return;
    let data;
    try {
      const r = await fetch("/api/remote/requests", { headers: { "x-bitpull-token": token } });
      if (!r.ok) return;
      data = await r.json();
    } catch {
      return;
    }
    await ready;
    const list = data.requests || [];
    const ids = new Set(list.map((x) => x.id));
    for (const [id, card] of asked) if (!ids.has(id) && !card.querySelector("button:disabled")) { card.remove(); asked.delete(id); }
    for (const x of list) {
      if (asked.has(x.id)) continue;
      const card = requestCard(x, !!data.enabled);
      asked.set(x.id, card);
      tray.append(card);
    }
    if (!tray.isConnected && document.body) document.body.appendChild(tray);
  }

  if (token) {
    pollApprovals();
    setInterval(pollApprovals, 2000);
    document.addEventListener("visibilitychange", pollApprovals);
    pollRequests();
    setInterval(pollRequests, 2000);
    document.addEventListener("visibilitychange", pollRequests);
  }
})();
