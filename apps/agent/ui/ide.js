// BitPull projects: an editor and an AI agent on a folder of this computer, laid out like a modern code editor.
// Rule of this file: nothing from a file, a model or the network is ever turned into HTML. Text goes in
// with textContent or into the editor's models; icons are built element by element (a test checks it).
"use strict";
(function () {
  const BP = window.__BITPULL__ || {};
  const token = BP.token || "";
  // Opened from the person's phone (bitpull.cloud/app): one screen at a time, sized for fingers.
  // The computer's own window keeps the editor layout untouched.
  const PHONE = token === "phone";
  const $ = (id) => document.getElementById(id);
  // Where the page's files are: /ui/~<build>/, which the webview keeps without asking again.
  const BASE = ((document.currentScript && document.currentScript.src) || "/ui/ide.js").replace(/ide\.js(\?.*)?$/, "");
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const MOD = isMac ? "⌘" : "Ctrl+";
  const store = {
    get(k, d) { try { const v = localStorage.getItem(`bitpull.ide.${k}`); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(`bitpull.ide.${k}`, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  /** Builds an element: attributes, then children (strings become text). */
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(typeof k === "string" || typeof k === "number" ? String(k) : k);
    return n;
  }
  const clear = (n) => { while (n.firstChild) n.removeChild(n.firstChild); return n; };

  // ---- icons: BitPull's own, drawn as lines ------------------------------------------------------------
  const NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    back: ["M10 4 6 8l4 4"], folder: ["M2 4.5h4.5l1.5 1.5h6v7H2z"], "chevron-down": ["M4 6l4 4 4-4"], "chevron-right": ["M6 4l4 4-4 4"],
    search: ["M7 3a4 4 0 1 1 0 8a4 4 0 1 1 0-8z", "M10 10l3.5 3.5"], "layout-left": ["M2 3h12v10H2z", "M6 3v10", "M2.5 3.5h3v9h-3z"],
    "layout-bottom": ["M2 3h12v10H2z", "M2 9.5h12", "M2.5 10h11v2.5h-11z"], "layout-right": ["M2 3h12v10H2z", "M10 3v10", "M10.5 3.5h3v9h-3z"],
    gear: ["M8 5.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 1 1 0-5z", "M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"],
    files: ["M4 2h5l3 3v9H4z", "M9 2v3h3", "M2 4v11h8"], git: ["M5 3a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z", "M5 10a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z", "M11 5a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z", "M5 6v4M11 8c0 2-6 1-6 2"],
    "new-file": ["M4 2h5l3 3v9H4z", "M9 2v3h3", "M8 8v4M6 10h4"], "new-folder": ["M2 4.5h4.5l1.5 1.5h6v7H2z", "M8 8v3.5M6.25 9.75h3.5"],
    refresh: ["M13 8a5 5 0 1 1-1.5-3.5", "M13 3v2.5h-2.5"], collapse: ["M3 3h10v10H3z", "M5.5 8h5"], split: ["M2 3h12v10H2z", "M8 3v10"],
    more: ["M3.5 8h.01M8 8h.01M12.5 8h.01"], problems: ["M8 2a6 6 0 1 1 0 12a6 6 0 1 1 0-12z", "M8 5v3.5M8 11h.01"], output: ["M3 4h10M3 7h10M3 10h7M3 13h5"],
    terminal: ["M2 3h12v10H2z", "M4.5 6.5 6.5 8l-2 1.5M8 10h3"], ports: ["M8 2a6 6 0 1 1 0 12a6 6 0 1 1 0-12z", "M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"],
    play: ["M5 3.5v9l7-4.5z"], maximize: ["M3 10l5-5 5 5"], restore: ["M3 6l5 5 5-5"], close: ["M4 4l8 8M12 4l-8 8"], plus: ["M8 3v10M3 8h10"],
    undo: ["M5 4 2.5 6.5 5 9", "M3 6.5h6.5a3.5 3.5 0 0 1 0 7H6"], stop: ["M4 4h8v8H4z"], send: ["M8 13V3M4 7l4-4 4 4"],
    error: ["M8 2a6 6 0 1 1 0 12a6 6 0 1 1 0-12z", "M6 6l4 4M10 6l-4 4"], warning: ["M8 2.5 14 13H2z", "M8 6.5v3M8 11.3h.01"],
    rename: ["M3 13l1-3 7-7 2 2-7 7z"], trash: ["M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.7 9h5.6l.7-9"], check: ["M3.5 8.5l3 3 6-7"],
    logo: ["M8 1.5 14 5v6l-6 3.5L2 11V5z", "M8 8v6.5M8 8l6-3M8 8 2 5"],
    browser: ["M2 3h12v10H2z", "M2 6h12", "M4 4.5h.01M5.5 4.5h.01"], desktop: ["M2 3h12v8H2z", "M6 14h4M8 11v3"],
    tablet: ["M3.5 2h9v12h-9z", "M7.5 12h1"], phone: ["M5 2h6v12H5z", "M7.5 12h1"], external: ["M9 3h4v4", "M13 3 7.5 8.5", "M11 9.5V13H3V5h3.5"],
    rocket: ["M9.5 2.5c2.5 0 4 1.5 4 4L9 11 5 7z", "M5 7 2.5 7.5 4 5.5h3M9 11l-.5 2.5 2-1.5V9", "M4.5 11.5 2.5 13.5"],
    eye: ["M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z", "M8 6a2 2 0 1 1 0 4a2 2 0 1 1 0-4z"], pointer: ["M4 2.5v10l2.8-2.6 1.8 4 1.6-.7-1.8-4H12z"],
  };
  function icon(name) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "i");
    svg.setAttribute("aria-hidden", "true");
    for (const d of ICONS[name] || []) { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); svg.appendChild(p); }
    return svg;
  }
  const drawIcons = (root) => { for (const n of root.querySelectorAll("[data-icon]")) if (!n.querySelector("svg")) n.prepend(icon(n.dataset.icon)); };

  /** File icons: a coloured mark per kind of file, BitPull's own. */
  const FILE_KINDS = [
    [/\.(ts|tsx|mts|cts)$/i, "#3178c6", "TS"], [/\.(js|mjs|cjs|jsx)$/i, "#d8bc2c", "JS"], [/\.json$/i, "#cbcb41", "{}"], [/\.(md|markdown)$/i, "#519aba", "M"],
    [/\.(html?|vue|svelte)$/i, "#e44d26", "<>"], [/\.(css|scss|sass|less)$/i, "#42a5f5", "#"], [/\.py$/i, "#3572a5", "Py"], [/\.go$/i, "#00add8", "Go"],
    [/\.rs$/i, "#dea584", "Rs"], [/\.(java|kt|kts)$/i, "#b07219", "J"], [/\.(rb)$/i, "#cc342d", "Rb"], [/\.(php)$/i, "#777bb4", "P"], [/\.(c|h|cpp|hpp|cc)$/i, "#659ad2", "C"],
    [/\.(cs)$/i, "#68217a", "C#"], [/\.(sh|bash|zsh|ps1|bat|cmd)$/i, "#89e051", "$"], [/\.(ya?ml|toml|ini|conf|cfg)$/i, "#cb171e", "≡"], [/\.(sql|db|sqlite)$/i, "#e38c00", "Db"],
    [/\.(png|jpe?g|gif|webp|svg|ico|bmp)$/i, "#a074c4", "▣"], [/\.(lock)$/i, "#8c8c8c", "🔒"], [/\.(txt|log)$/i, "#8c8c8c", "≡"], [/\.(xml|plist)$/i, "#e37933", "<>"],
  ];
  const SPECIAL = { dockerfile: ["#2496ed", "D"], "docker-compose.yml": ["#2496ed", "D"], "compose.yaml": ["#2496ed", "D"], ".gitignore": ["#f14e32", "G"], ".gitattributes": ["#f14e32", "G"], ".env": ["#e5c07b", "$"], ".env.example": ["#e5c07b", "$"], license: ["#d0bf41", "©"], makefile: ["#6d8086", "M"], "package.json": ["#cb3837", "N"], "package-lock.json": ["#cb3837", "N"] };
  function fileIcon(name, dir, open) {
    // Folders have no icon, only the arrow (as in Cursor); files take the file icon theme's (Seti by default).
    if (window.BitPullIcons && window.BitPullIcons.current) return dir ? null : window.BitPullIcons.element(name, !dark());
    return legacyIcon(name, dir, open);
  }
  /** BitPull's own marks, used only when no icon theme could be loaded. */
  function legacyIcon(name, dir, open) {
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "f");
    svg.setAttribute("aria-hidden", "true");
    const add = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.appendChild(n); return n; };
    if (dir) {
      const muted = /^(node_modules|\.git|dist|build|\.next|\.cache|coverage|target|out)$/.test(name);
      const color = muted ? "#7a7a7a" : name === "src" ? "#42a5f5" : /^(test|tests|__tests__|spec)$/.test(name) ? "#4caf50" : /^\./.test(name) ? "#8a8a8a" : "#dcb67a";
      add("path", { d: open ? "M1.5 4h4l1.3 1.3H14v1.2H4.2L2.5 12.5h-1z M4.2 6.5H15l-2 6H2.5z" : "M1.5 3.5h4.3l1.4 1.4h7.3v8.6h-13z", fill: color });
      return svg;
    }
    const low = name.toLowerCase();
    const k = SPECIAL[low] || (low.startsWith(".env") ? SPECIAL[".env"] : null) || (FILE_KINDS.find(([re]) => re.test(name)) || []).slice(1);
    const [color, mark] = k && k.length ? k : ["#8c8c8c", "≡"];
    if (mark.length <= 2 && /[A-Za-z#${<©▣≡]/.test(mark)) {
      add("rect", { x: "1.5", y: "2.5", width: "13", height: "11", rx: "2", fill: color, opacity: ".18" });
      const tx = add("text", { x: "8", y: "11.2", "text-anchor": "middle", "font-size": mark.length > 1 ? "6.6" : "8.5", "font-weight": "700", "font-family": "system-ui, sans-serif", fill: color });
      tx.textContent = mark;
    } else add("path", { d: "M4 1.5h5l3 3v10H4z", fill: color, opacity: ".7" });
    return svg;
  }

  // ---- words ------------------------------------------------------------------------------------
  let dict = {}, fallback = {};
  const t = (key, vars) => String(dict[key] ?? fallback[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : `{${k}}`));
  const LANGS = ["en", "zh", "hi", "es", "ar", "fr", "bn", "pt", "ru", "id", "de", "it"];
  let lang = LANGS.includes(BP.lang) ? BP.lang : "en";
  async function loadWords() {
    const get = (l) => fetch(`/i18n/${l}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    [dict, fallback] = await Promise.all([get(lang), lang === "en" ? Promise.resolve({}) : get("en")]);
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.title = `${t("ide.title")} · BitPull`;
    for (const n of document.querySelectorAll("[data-i18n]")) n.textContent = t(n.dataset.i18n);
    for (const n of document.querySelectorAll("[data-i18n-placeholder]")) n.placeholder = t(n.dataset.i18nPlaceholder);
    // The empty box says how to find the commands and the shortcuts.
    $("prompt").placeholder = `${t("ide.prompt.placeholder")}\n${t("qc.hint")}`;
    for (const n of document.querySelectorAll("[data-tip]")) n.setAttribute("aria-label", t(n.dataset.tip));
  }
  /** A known error's words, or the error as it came. */
  function explain(err) {
    const m = String((err && err.message) || err).replace(/^Error:\s*/, "");
    for (const p of ["ide.err.", "pj.err."]) if (dict[p + m] !== undefined || fallback[p + m] !== undefined) return t(p + m);
    // "code: details": the code in words, then the details as they came.
    const code = m.split(":")[0];
    if (code !== m && (dict[`ide.err.${code}`] !== undefined || fallback[`ide.err.${code}`] !== undefined)) return `${t(`ide.err.${code}`)}\n${m.slice(code.length + 1).trim()}`;
    if (/Failed to fetch|NetworkError|Load failed/.test(m)) return t("ide.err.app_down");
    return m;
  }

  // ---- the app's local API ------------------------------------------------------------------------
  async function api(path, body) {
    const res = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": token }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.status);
    return data;
  }

  // ---- tooltips: after a short pause over anything with data-tip ------------------------------------
  let tipTimer = null;
  document.addEventListener("mouseover", (e) => {
    const n = e.target.closest && e.target.closest("[data-tip]");
    clearTimeout(tipTimer);
    if (!n) return;
    tipTimer = setTimeout(() => {
      const box = $("tip");
      box.textContent = t(n.dataset.tip);
      box.hidden = false;
      const r = n.getBoundingClientRect();
      box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - box.offsetWidth - 8))}px`;
      box.style.top = `${r.bottom + 6 + box.offsetHeight > innerHeight ? r.top - box.offsetHeight - 6 : r.bottom + 6}px`;
    }, 700);
  });
  document.addEventListener("mouseout", () => { clearTimeout(tipTimer); $("tip").hidden = true; });
  document.addEventListener("mousedown", () => { clearTimeout(tipTimer); $("tip").hidden = true; });

  // ---- menus -----------------------------------------------------------------------------------------
  /** items: { label, keys, check, run, sep, head, sub } */
  function menu(anchor, items, at) {
    const box = clear($("menu"));
    const ul = el("ul");
    for (const it of items) {
      if (it.sep) { ul.append(el("li", { class: "sep" })); continue; }
      if (it.head) { ul.append(el("li", { class: "head", text: it.head })); continue; }
      ul.append(el("li", { role: "menuitem", onclick: (e) => { e.stopPropagation(); if (it.sub) return menu(e.currentTarget, it.sub, "side"); closeMenu(); it.run && it.run(); } },
        el("span", { class: "check" }, it.check ? icon("check") : null), el("span", { text: it.label }), it.keys ? el("span", { class: "keys", text: it.keys }) : it.sub ? el("span", { class: "keys" }, icon("chevron-right")) : null));
    }
    box.append(ul);
    box.hidden = false;
    const r = anchor.getBoundingClientRect();
    const w = box.offsetWidth, h = box.offsetHeight;
    let x = at === "side" ? r.right + 2 : r.left, y = at === "side" ? r.top : r.bottom + 2;
    if (document.documentElement.dir === "rtl" && at !== "side") x = r.right - w;
    box.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
    box.style.top = `${Math.max(4, y + h > innerHeight ? r.top - h - 2 : y)}px`;
  }
  const closeMenu = () => { $("menu").hidden = true; };
  document.addEventListener("click", (e) => { if (!e.target.closest || !e.target.closest("#menu")) closeMenu(); }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

  // ---- a modal of our own (the app's window has no native dialogs everywhere) -------------------------
  function modal(title, body, buttons) {
    return new Promise((resolve) => {
      $("modal-title").textContent = title;
      clear($("modal-body")).append(...[].concat(body || []));
      const bar = clear($("modal-buttons"));
      const close = (v) => { $("modal").hidden = true; document.removeEventListener("keydown", onKey, true); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); close(null); } };
      document.addEventListener("keydown", onKey, true);
      for (const b of buttons) bar.append(el("button", { class: b.ghost ? "ghost" : b.danger ? "danger" : "primary", text: b.label, onclick: () => close(b.value === undefined ? true : typeof b.value === "function" ? b.value() : b.value) }));
      $("modal").hidden = false;
      const first = $("modal-body").querySelector("input,textarea");
      (first || bar.lastChild).focus();
    });
  }
  const askText = async (title, label, value) => {
    const input = el("input", { type: "text", value: value || "" });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") $("modal-buttons").lastChild.click(); });
    return modal(title, [el("p", { class: "muted small", text: label }), input], [{ label: t("pj.no"), ghost: true, value: null }, { label: t("ide.ok"), value: () => input.value.trim() || null }]);
  };
  const confirmBox = (title, text, yes, danger) => modal(title, el("p", { text }), [{ label: t("pj.no"), ghost: true, value: false }, { label: yes, danger, value: true }]);

  // ---- state ------------------------------------------------------------------------------------
  let editorLoaded = () => {};
  const editorReady = new Promise((r) => { editorLoaded = r; });
  let monaco = null, editor = null, editor2 = null, diffEditor = null, focused = null;
  let folder = "";
  const tabs = []; // { path, model, mtime, saved, view, secret }
  let active = null;
  let models = [];
  let session = null; // the agent shown on the right
  let cursor = 0;
  let review = null;
  let terminal = null;
  let gitInfo = { branch: "", status: new Map(), ignored: [] };
  let problemCounts = { errors: 0, warnings: 0 };

  // ---- the terminal is another part of the app, which plugs in here -----------------------------
  /**
   * Terminal hook. The terminal registers itself with BitPullIDE.terminal.register(impl), where impl has:
   *   mount(container, { token, folder, lang, t })  draws itself into the panel, once;
   *   open()  shows it and focuses it;  close()  hides it;  newTab()  opens another shell in the folder;
   *   runVisible(command)  shows a command the agent runs, read-only (it runs only on this computer, through
   *   the Projects path with its approvals; models never reach it);  folderChanged(folder)  optional.
   */
  window.BitPullIDE = {
    terminal: {
      register(impl) {
        terminal = impl;
        clear($("terminal-host"));
        impl.mount($("terminal-host"), { token, folder, lang, t, phone: PHONE, onPhone: (n) => renderPhone(n) });
        // Its buttons become icons, like the rest of the panel; the words stay as their name.
        const TERM_ICONS = { "term.new": "plus", "term.split": "split", "term.close": "trash" };
        const iconize = () => {
          for (const b of $("terminal-host").querySelectorAll(".bp-term-bar button[data-action]")) {
            const name = TERM_ICONS[b.dataset.action];
            if (!name || b.classList.contains("ib")) continue;
            b.setAttribute("aria-label", b.textContent);
            b.textContent = "";
            b.classList.add("ib");
            b.append(icon(name));
          }
        };
        new MutationObserver(iconize).observe($("terminal-host"), { childList: true, subtree: true });
        if (layoutState.panelOpen && document.querySelector('[data-bottom="terminal"]').classList.contains("on")) impl.open();
      },
    },
    get folder() { return folder; },
  };
  function showTerminal() {
    if (PHONE) phoneTab = "terminal";
    showBottom("terminal");
    if (terminal) terminal.open();
    else clear($("terminal-host")).append(el("p", { class: "muted pad", text: t("ide.terminal.missing") }));
  }

  // ---- what a phone does on this computer, shown here too ----------------------------------------------
  function renderPhone(n) {
    $("sb-phone").hidden = PHONE || !n;
    $("sb-phone-text").textContent = t("ide.phone.status", { n });
  }
  async function pollPhone() {
    if (PHONE || document.hidden) return;
    try { const r = await api("/api/remote"); renderPhone((r.shells || []).length); } catch { /* the panel says why */ }
  }
  /** The terminal, on the copy of what the phone runs. */
  function watchPhone() {
    showTerminal();
    if (terminal && terminal.showPhone) terminal.showPhone();
  }
  $("sb-phone").addEventListener("click", watchPhone);

  // ---- what was open comes back: going to the chats or the panel loses nothing --------------------------
  const DRAFTS_MAX = 2 * 1024 * 1024;
  const workKey = (f) => `bitpull.ide.work:${f}`;
  /** Keeps the open files, unsaved changes, the agent and the terminal of this folder. False: some changes did not fit. */
  let restoring = false;
  let preferAgent = null;
  const savedWork = (f) => { try { return JSON.parse(localStorage.getItem(workKey(f)) || "null"); } catch { return null; } };
  function saveWork() {
    // While a folder's work comes back, what is open is not yet all of it.
    if (!folder || restoring) return !tabs.some(isDirty);
    const drafts = {};
    let size = 0;
    let all = true;
    for (const tab of tabs) {
      if (!isDirty(tab)) continue;
      const text = tab.model.getValue();
      if (size + text.length > DRAFTS_MAX) { all = false; continue; }
      size += text.length;
      drafts[tab.path] = { text, mtime: tab.mtime };
    }
    const w = { files: tabs.map((x) => x.path), active: active ? active.path : null, agent: session ? session.id : null, terminal: !!(layoutState.panelOpen && currentBottom() === "terminal"), drafts };
    try { localStorage.setItem(workKey(folder), JSON.stringify(w)); } catch { return false; }
    return all;
  }
  async function restoreWork(f) {
    try { await restoreFiles(f); } finally { if (f === folder) restoring = false; }
  }
  async function restoreFiles(f) {
    const w = savedWork(f);
    if (!w || f !== folder) return;
    if (w.terminal) showTerminal();
    await editorReady;
    if (!monaco || f !== folder) return;
    let kept = 0;
    for (const path of (w.files || []).slice(0, 40)) {
      await openFile(path, 0, true);
      const tab = tabs.find((x) => x.path === path);
      const d = w.drafts && w.drafts[path];
      if (!tab || !d || typeof d.text !== "string" || d.text === tab.model.getValue()) continue;
      tab.model.setValue(d.text);
      // Saving asks first if the file changed on disk since these changes were made.
      tab.mtime = d.mtime;
      kept++;
    }
    const last = tabs.find((x) => x.path === w.active);
    if (last) activate(last);
    renderTabs();
    if (kept) output(t("ide.drafts.restored", { n: kept }));
  }
  setInterval(() => { if (folder) saveWork(); }, 10000);
  addEventListener("pagehide", () => saveWork());

  // ---- layout: a grid whose parts can be shown, hidden, moved and resized, and are remembered --------------
  const layoutState = Object.assign(
    { side: 260, agent: 380, panel: 240, panelWide: 420, sideOpen: true, agentOpen: true, panelOpen: true, panelPos: "bottom", panelAlign: "center", panelMax: false, icons: false, sideView: "files", panes: { tree: true, outline: false, history: false } },
    store.get("layout", {}),
  );
  const narrow = () => innerWidth < 900;
  function layout() {
    if (PHONE) return phoneLayout();
    const L = layoutState;
    const ws = $("workbench");
    $("ide").classList.toggle("narrow", narrow());
    $("side").hidden = !L.sideOpen;
    $("agent").hidden = !L.agentOpen;
    $("panel").hidden = !L.panelOpen;
    for (const [id, on] of [["toggle-side", L.sideOpen], ["toggle-panel", L.panelOpen], ["toggle-agent", L.agentOpen]]) $(id).classList.toggle("on", on);
    if (L.agentOpen) $("toggle-agent").classList.remove("news");
    $("panel").className = `at-${L.panelPos}${L.icons ? " icons" : ""}`;
    const sashes = { side: ws.querySelector('[data-split="side"]'), panel: ws.querySelector('[data-split="panel"]'), agent: ws.querySelector('[data-split="agent"]') };
    sashes.side.hidden = !L.sideOpen;
    sashes.agent.hidden = !L.agentOpen;
    sashes.panel.hidden = !L.panelOpen || L.panelMax;
    sashes.side.className = "sash v";
    sashes.agent.className = "sash v";
    sashes.panel.className = `sash ${L.panelPos === "left" || L.panelPos === "right" ? "v" : "h"}`;
    $("editor-area").hidden = L.panelOpen && L.panelMax;
    $("panel-max").replaceChildren(icon(L.panelMax ? "restore" : "maximize"));
    if (narrow()) {
      ws.style.gridTemplateColumns = "minmax(0, 1fr)";
      const rows = ["act"];
      const heights = ["auto"];
      if (L.sideOpen) { rows.push("side"); heights.push("34vh"); }
      if (!(L.panelOpen && L.panelMax)) { rows.push("edit"); heights.push("62vh"); }
      if (L.panelOpen) { rows.push("panel"); heights.push(L.panelMax ? "70vh" : "34vh"); }
      if (L.agentOpen) { rows.push("agent"); heights.push("80vh"); }
      ws.style.gridTemplateAreas = rows.map((r) => `"${r}"`).join(" ");
      ws.style.gridTemplateRows = heights.join(" ");
    } else {
      const side = L.sideOpen ? `${L.side}px` : "0px";
      const agent = L.agentOpen ? `${L.agent}px` : "0px";
      const s1 = L.sideOpen ? "4px" : "0px", s3 = L.agentOpen ? "4px" : "0px";
      const panelOn = L.panelOpen;
      const max = panelOn && L.panelMax;
      if (!panelOn || L.panelPos === "bottom" || L.panelPos === "top") {
        const ph = !panelOn ? "0px" : max ? "minmax(0, 1fr)" : `${L.panel}px`;
        const eh = max ? "0px" : "minmax(0, 1fr)";
        const s2 = panelOn && !max ? "4px" : "0px";
        const justify = L.panelAlign === "justify";
        const top = L.panelPos === "top";
        const editRow = `act side s1 edit s3 agent`;
        const panelRow = justify ? `act panel panel panel panel panel` : `act side s1 panel s3 agent`;
        const sashRow = justify ? `act s2 s2 s2 s2 s2` : `act side s1 s2 s3 agent`;
        const areas = top ? [panelRow, sashRow, editRow] : [editRow, sashRow, panelRow];
        ws.style.gridTemplateAreas = areas.map((r) => `"${r}"`).join(" ");
        ws.style.gridTemplateColumns = `0px ${side} ${s1} minmax(0, 1fr) ${s3} ${agent}`;
        ws.style.gridTemplateRows = top ? `${ph} ${s2} ${eh}` : `${eh} ${s2} ${ph}`;
      } else {
        const pw = max ? "minmax(0, 1fr)" : `${L.panelWide}px`;
        const ew = max ? "0px" : "minmax(0, 1fr)";
        const s2 = max ? "0px" : "4px";
        const left = L.panelPos === "left";
        ws.style.gridTemplateAreas = left ? `"act side s1 panel s2 edit s3 agent"` : `"act side s1 edit s2 panel s3 agent"`;
        ws.style.gridTemplateColumns = left ? `0px ${side} ${s1} ${pw} ${s2} ${ew} ${s3} ${agent}` : `0px ${side} ${s1} ${ew} ${s2} ${pw} ${s3} ${agent}`;
        ws.style.gridTemplateRows = "minmax(0, 1fr)";
      }
    }
    // The debugger's panes start open, as in VS Code; the others as the person left them.
    for (const p of document.querySelectorAll(".pane")) p.classList.toggle("open", !!(L.panes[p.dataset.pane] ?? p.dataset.pane.startsWith("dbg-")));
    store.set("layout", L);
    relayout();
  }
  // ---- on a phone: one part at a time, chosen with the bar at the bottom ---------------------------------
  let phoneTab = "files";
  let phoneMore = "git";
  const PHONE_PARTS = { files: "side", more: "side", editor: "editor-area", terminal: "panel", agent: "agent" };
  function phoneLayout() {
    const ws = $("workbench");
    $("ide").classList.add("phone");
    const more = phoneTab === "more";
    ws.style.gridTemplateColumns = "minmax(0, 1fr)";
    ws.style.gridTemplateAreas = more ? '"act" "main"' : '"main"';
    ws.style.gridTemplateRows = more ? "auto minmax(0, 1fr)" : "minmax(0, 1fr)";
    $("activity").hidden = !more;
    for (const id of ["side", "editor-area", "panel", "agent"]) {
      $(id).style.gridArea = "main";
      $(id).hidden = PHONE_PARTS[phoneTab] !== id;
    }
    for (const sash of ws.querySelectorAll(".sash")) sash.hidden = true;
    if ($("phone-keys")) $("phone-keys").hidden = !(phoneTab === "terminal" && currentBottom() === "terminal");
    for (const b of document.querySelectorAll("#phone-nav button")) b.classList.toggle("on", b.dataset.tab === phoneTab);
    for (const p of document.querySelectorAll(".pane")) p.classList.toggle("open", !!layoutState.panes[p.dataset.pane]);
    relayout();
  }
  function phoneShow(tab) {
    phoneTab = tab;
    if (tab === "files") showSide("files");
    else if (tab === "more") showSide(phoneMore);
    else if (tab === "terminal") showTerminal();
    else phoneLayout();
  }
  function phoneSetup() {
    const nav = el("nav", { id: "phone-nav" });
    for (const [tab, ic, label] of [["files", "files", "phone.files"], ["editor", "output", "phone.editor"], ["terminal", "terminal", "pj.tab.terminal"], ["agent", "logo", "phone.agent"], ["more", "more", "phone.more"]]) {
      nav.append(el("button", { type: "button", "data-tab": tab, "data-tip": `tip.phone.${tab}`, "aria-label": t(label), onclick: () => phoneShow(tab) }, icon(ic), el("span", { text: t(label) })));
    }
    $("ide").append(nav);
    // Keys a phone's keyboard lacks, for the terminal. Pressing them keeps the keyboard open.
    const keys = el("div", { id: "phone-keys", hidden: true });
    const KEYS = [["Esc", "\x1b"], ["Tab", "\t"], ["Ctrl", null], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["←", "\x1b[D"], ["→", "\x1b[C"], ["Ctrl+C", "\x03"], ["|", "|"], ["/", "/"], ["~", "~"], ["-", "-"]];
    for (const [label, seq] of KEYS) {
      const b = el("button", { type: "button", text: label, "data-tip": seq === null ? "tip.phone.ctrl" : "tip.phone.key", onpointerdown: (e) => e.preventDefault() });
      b.addEventListener("click", () => {
        if (!terminal) return;
        if (seq === null) {
          const on = !b.classList.contains("on");
          b.classList.toggle("on", on);
          if (terminal.ctrl) terminal.ctrl(on, () => b.classList.remove("on"));
        } else if (terminal.input) terminal.input(seq);
      });
      keys.append(b);
    }
    $("panel").append(keys);
    // With the keyboard open the page gets much shorter (the phone page fits it to what stays visible):
    // then the bar steps aside to leave room, and the terminal's keys stay.
    let tallest = innerHeight;
    const keyboard = () => {
      tallest = Math.max(tallest, innerHeight);
      $("ide").classList.toggle("typing", innerHeight < tallest * 0.75);
    };
    addEventListener("resize", keyboard);
    addEventListener("orientationchange", () => { tallest = 0; setTimeout(keyboard, 300); });
  }
  /** Monaco and the terminal measure themselves after the grid has settled. */
  function relayout() {
    requestAnimationFrame(() => {
      for (const ed of [editor, editor2, diffEditor]) if (ed) ed.layout();
      if (terminal && terminal.fit) terminal.fit();
    });
  }
  addEventListener("resize", () => layout());
  // The preview's own divider is handled with the preview (it sizes the preview, not the columns).
  for (const s of document.querySelectorAll(".sash[data-split]")) {
    s.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const which = s.dataset.split;
      const L = layoutState;
      const rtl = document.documentElement.dir === "rtl";
      const vertical = s.classList.contains("v");
      const start = { x: e.clientX, y: e.clientY, side: L.side, agent: L.agent, panel: L.panel, panelWide: L.panelWide };
      s.classList.add("drag");
      const move = (m) => {
        const dx = (m.clientX - start.x) * (rtl ? -1 : 1), dy = m.clientY - start.y;
        if (which === "side") L.side = Math.min(700, Math.max(170, start.side + dx));
        // As narrow as Cursor lets it be: many keep the agent's column small.
        if (which === "agent") L.agent = Math.min(900, Math.max(180, start.agent - dx));
        if (which === "panel" && !vertical) L.panel = Math.min(innerHeight - 140, Math.max(90, start.panel + (L.panelPos === "top" ? dy : -dy)));
        if (which === "panel" && vertical) L.panelWide = Math.min(innerWidth - 400, Math.max(220, start.panelWide + (L.panelPos === "left" ? dx : -dx)));
        layout();
      };
      const up = () => { s.classList.remove("drag"); removeEventListener("mousemove", move); removeEventListener("mouseup", up); };
      addEventListener("mousemove", move);
      addEventListener("mouseup", up);
    });
    s.addEventListener("dblclick", () => {
      const which = s.dataset.split;
      Object.assign(layoutState, which === "side" ? { side: 260 } : which === "agent" ? { agent: 380 } : { panel: 240, panelWide: 420 });
      layout();
    });
  }
  const toggle = (k) => { layoutState[k] = !layoutState[k]; if (k === "panelOpen" && !layoutState.panelOpen) layoutState.panelMax = false; layout(); };
  $("toggle-side").addEventListener("click", () => toggle("sideOpen"));
  $("toggle-panel").addEventListener("click", () => { if (!layoutState.panelOpen) showBottom(currentBottom()); else toggle("panelOpen"); });
  // Hiding the agent only hides its column: the conversation, its history and the work going on stay,
  // and come back as they were. Something new meanwhile puts a dot on the button.
  $("toggle-agent").addEventListener("click", () => toggle("agentOpen"));
  $("agent-hide").addEventListener("click", () => { layoutState.agentOpen = false; layout(); });
  $("panel-max").addEventListener("click", () => toggle("panelMax"));

  // ---- the views: their icons on top of the side bar, the ones pinned there, and the menu of all ---------
  /** VS Code's codicons, as Cursor draws its views and its debugger. */
  const CODI = { files: "eaf0", search: "ea6d", "source-control": "ea68", extensions: "eae6", "debug-alt": "eb91", pinned: "eba0", pin: "eb2b", "debug-continue": "eacf", "debug-step-over": "ead6", "debug-step-into": "ead4", "debug-step-out": "ead5", "debug-restart": "ead2", "debug-stop": "ead7", "debug-pause": "ead1", "debug-start": "ead3", "circle-filled": "ea71", play: "eb2c", gear: "eaf8", add: "ea60", trash: "ea81", "cloud-download": "eac2", plug: "eb2d", close: "ea76", check: "eab2", "verified-filled": "ebe9", refresh: "eb37", "link-external": "eb14", "debug-stackframe": "eb8b", "chevron-down": "eab4", "chevron-right": "eab6", loading: "eb19", "debug-console": "eb9b", eye: "ea70", "star-full": "eb59" };
  const codicon = (name, cls = "") => el("span", { class: `codicon ${cls}`.trim(), "aria-hidden": "true", text: String.fromCodePoint(parseInt(CODI[name] || "ea76", 16)) });
  const VIEWS = [
    { id: "files", label: "ide.explorer", icon: "files", keys: `${MOD}⇧E` },
    { id: "search", label: "ide.search", icon: "search", keys: `${MOD}⇧F` },
    { id: "git", label: "ide.git", icon: "source-control", keys: isMac ? "⌃⇧G" : "Ctrl+Shift+G" },
    { id: "extensions", label: "ide.extensions", icon: "extensions", keys: `${MOD}⇧X` },
    { id: "debug", label: "ide.debug", icon: "debug-alt", keys: `${MOD}⇧D` },
  ];
  const pinnedViews = () => store.get("pinnedViews", ["files", "search", "git"]).filter((id) => VIEWS.some((v) => v.id === id));
  /** The row on top: the pinned views, the open one if it is not pinned, then the menu of all. */
  function renderActivity() {
    const bar = $("activity");
    const more = $("views-more");
    for (const b of [...bar.querySelectorAll("button[data-side]")]) b.remove();
    const shown = pinnedViews();
    const open = layoutState.sideView;
    if (VIEWS.some((v) => v.id === open) && !shown.includes(open)) shown.push(open);
    for (const id of shown) {
      const v = VIEWS.find((x) => x.id === id);
      const b = el("button", { "data-side": v.id, class: v.id === open && layoutState.sideOpen ? "on" : "", "data-tip": `tip.ide.view.${v.id}`, "aria-label": t(v.label) }, codicon(v.icon));
      b.addEventListener("click", () => { if (b.classList.contains("on") && layoutState.sideOpen) { layoutState.sideOpen = false; layout(); renderActivity(); } else showSide(v.id); });
      bar.insertBefore(b, more);
    }
    more.replaceChildren(codicon("chevron-down"));
  }
  /** The menu of every view, as Cursor's: icon, name, keys, and a pin to keep it in the row. */
  function viewsMenu(anchor) {
    const box = clear($("menu"));
    const ul = el("ul", { class: "views-menu" });
    for (const v of VIEWS) {
      const pinned = pinnedViews().includes(v.id);
      const pin = el("button", { class: `pin${pinned ? " on" : ""}`, "data-tip": pinned ? "tip.ide.view.unpin" : "tip.ide.view.pin", "aria-label": t(pinned ? "tip.ide.view.unpin" : "tip.ide.view.pin") }, codicon(pinned ? "pinned" : "pin"));
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        const list = pinnedViews();
        store.set("pinnedViews", pinned ? list.filter((x) => x !== v.id) : [...list, v.id]);
        renderActivity();
        viewsMenu(anchor);
      });
      const li = el("li", { role: "menuitem", class: layoutState.sideView === v.id ? "current" : "", onclick: (e) => { e.stopPropagation(); closeMenu(); showSide(v.id); } }, codicon(v.icon), el("span", { class: "grow", text: t(v.label) }), el("span", { class: "keys", text: v.keys }), pin);
      ul.append(li);
    }
    box.append(ul);
    box.hidden = false;
    const r = anchor.getBoundingClientRect();
    box.style.left = `${Math.max(4, Math.min(r.left - 8, innerWidth - box.offsetWidth - 4))}px`;
    box.style.top = `${r.bottom + 4}px`;
  }

  function showSide(name) {
    if (PHONE) { if (name !== "files") phoneMore = name; phoneTab = name === "files" ? "files" : "more"; }
    layoutState.sideOpen = true;
    layoutState.sideView = name;
    for (const p of document.querySelectorAll("#side > section")) p.hidden = p.dataset.panel !== name;
    layout();
    renderActivity();
    if (name === "extensions" && typeof extensionsOpened === "function") extensionsOpened();
    if (name === "debug" && typeof debugOpened === "function") debugOpened();
    if (name === "git") gitRefresh();
    if (name === "outline" || name === "files") renderOutline();
    if (name === "history" || name === "files") renderHistory();
    if (name === "search") $("search-q").focus();
  }
  // The row's buttons are drawn by renderActivity().
  $("views-more").addEventListener("click", (e) => viewsMenu(e.currentTarget));
  for (const p of document.querySelectorAll(".pane")) p.querySelector(".pane-head").addEventListener("click", (e) => {
    if (e.target.closest(".pane-acts")) return;
    layoutState.panes[p.dataset.pane] = !(layoutState.panes[p.dataset.pane] ?? p.dataset.pane.startsWith("dbg-"));
    layout();
    if (p.dataset.pane === "outline") renderOutline();
    if (p.dataset.pane === "history") renderHistory();
  });

  const currentBottom = () => (document.querySelector("[data-bottom].on") || {}).dataset?.bottom || "problems";
  function showBottom(name) {
    layoutState.panelOpen = true;
    for (const b of document.querySelectorAll("[data-bottom]")) b.classList.toggle("on", b.dataset.bottom === name);
    for (const p of document.querySelectorAll("[data-bpanel]")) p.hidden = p.dataset.bpanel !== name;
    if (name === "ports") { document.querySelector('[data-bottom="ports"]').hidden = false; refreshPorts(); }
    $("problems-run").hidden = name !== "problems";
    layout();
  }
  for (const b of document.querySelectorAll("[data-bottom]")) b.addEventListener("click", () => (b.dataset.bottom === "terminal" ? showTerminal() : showBottom(b.dataset.bottom)));
  $("bottom-close").addEventListener("click", () => { layoutState.panelOpen = false; layoutState.panelMax = false; layout(); if (terminal) terminal.close(); });
  $("panel-more").addEventListener("click", (e) => {
    const L = layoutState;
    const pos = (p) => ({ label: t(`ide.panel.pos.${p}`), check: L.panelPos === p, run: () => { L.panelPos = p; layout(); } });
    menu(e.currentTarget, [
      { label: t("ide.ports"), run: () => showBottom("ports") },
      { sep: true },
      { label: t("ide.panel.position"), sub: ["bottom", "top", "left", "right"].map(pos) },
      { label: t("ide.panel.align"), sub: ["center", "justify"].map((a) => ({ label: t(`ide.panel.align.${a}`), check: L.panelAlign === a, run: () => { L.panelAlign = a; layout(); } })) },
      { label: t("ide.panel.icons"), check: L.icons, run: () => { L.icons = !L.icons; layout(); } },
      { label: t("ide.panel.hide"), keys: `${MOD}J`, run: () => $("bottom-close").click() },
    ]);
  });
  const output = (line) => { const o = $("output"); o.textContent += `${line}\n`; if (o.textContent.length > 400_000) o.textContent = o.textContent.slice(-300_000); o.scrollTop = o.scrollHeight; };

  // ---- ports: servers started from the app --------------------------------------------------------
  async function refreshPorts() {
    const body = $("ports").tBodies[0];
    try {
      const r = await api("/api/ws/ports");
      clear(body);
      for (const p of r.ports) body.append(el("tr", {}, el("td", { text: String(p.port) }), el("td", { text: p.address }), el("td", { text: `${p.command} (${p.pid})` }),
        el("td", {}, el("button", { class: "ghost", text: t("ide.ports.open"), "data-tip": "tip.ide.ports.open", onclick: () => api("/api/ws/preview", { url: p.url }).catch((err) => output(explain(err))) }))));
      $("ports-empty").hidden = r.ports.length > 0;
      $("ports-count").hidden = !r.ports.length;
      $("ports-count").textContent = String(r.ports.length);
      if (r.ports.length) document.querySelector('[data-bottom="ports"]').hidden = false;
    } catch (err) { $("ports-empty").hidden = false; $("ports-empty").textContent = explain(err); }
  }

  // ---- Monaco, served by the app itself -------------------------------------------------------------
  const MONACO_LANG = { de: "de", es: "es", fr: "fr", it: "it", ru: "ru", zh: "zh-cn", pt: "pt-br" };
  function loadMonaco() {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = `${BASE}monaco/vs/loader.js`;
      s.onerror = () => reject(new Error("editor_missing"));
      s.onload = () => {
        window.require.config({ paths: { vs: `${BASE}monaco/vs` }, "vs/nls": { availableLanguages: { "*": MONACO_LANG[lang] || "en" } } });
        // This version of the loader does not always call back. The global appears early, as soon as the
        // core is loaded; the editor is complete (stylesheet, languages, all its services) only when the
        // main module has run, which registers the JSON language: creating an editor before fails.
        window.require(["vs/editor/editor.main"], () => {}, reject);
        // With the editor translated (Italian, German…) the JSON language never shows up as a global: there the
        // sign is that the languages are registered and have stayed so for a moment.
        const started = Date.now();
        let langsSince = 0;
        const wait = setInterval(() => {
          const m = window.monaco;
          const langs = m && m.editor && m.languages && m.languages.getLanguages ? m.languages.getLanguages().length : 0;
          if (langs > 50 && !langsSince) langsSince = Date.now();
          if (m && m.editor && m.languages && (m.languages.json || (langsSince && Date.now() - langsSince > 400))) { clearInterval(wait); resolve(m); }
          else if (Date.now() - started > 30000) { clearInterval(wait); reject(new Error("editor_missing")); }
        }, 25);
      };
      document.body.appendChild(s);
    });
  }
  /** Dark (Cursor's colours, the default), light, or as the system: chosen in Settings, shared with the panel. */
  const themeChoice = () => { try { return localStorage.getItem("bitpull.theme") || "dark"; } catch { return "dark"; } };
  const dark = () => (themeChoice() === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : themeChoice() !== "light");
  const paintTheme = () => { document.documentElement.dataset.theme = dark() ? "dark" : "light"; };
  paintTheme();
  function setThemeChoice(choice) {
    try { localStorage.setItem("bitpull.theme", choice); } catch { /* private mode */ }
    paintTheme();
    if (monaco) monaco.editor.setTheme(theme());
    refreshTree();
  }
  function defineThemes() {
    // Cursor's dark: vivid tokens on a near-black ground.
    const cursorRules = [
      { token: "comment", foreground: "6d6d6d", fontStyle: "italic" }, { token: "keyword", foreground: "83d6c5" }, { token: "keyword.control", foreground: "83d6c5" }, { token: "storage", foreground: "83d6c5" },
      { token: "string", foreground: "e394dc" }, { token: "string.escape", foreground: "d6d6dd" }, { token: "regexp", foreground: "e394dc" }, { token: "number", foreground: "ebc88d" }, { token: "constant", foreground: "82d2ce" },
      { token: "type", foreground: "87c3ff" }, { token: "type.identifier", foreground: "87c3ff" }, { token: "entity.name.function", foreground: "efb080" }, { token: "support.function", foreground: "efb080" },
      { token: "identifier", foreground: "d6d6dd" }, { token: "variable", foreground: "d6d6dd" }, { token: "tag", foreground: "87c3ff" }, { token: "attribute.name", foreground: "aaa0fa" }, { token: "attribute.value", foreground: "e394dc" },
      { token: "delimiter", foreground: "d6d6dd" }, { token: "operator", foreground: "d6d6dd" }, { token: "key", foreground: "87c3ff" }, { token: "string.key.json", foreground: "87c3ff" }, { token: "string.value.json", foreground: "e394dc" },
    ];
    monaco.editor.defineTheme("bitpull-dark", { base: "vs-dark", inherit: true, rules: cursorRules, colors: { "editor.background": "#181818", "editor.foreground": "#d6d6dd", "editorGutter.background": "#181818", "minimap.background": "#181818", "editorLineNumber.foreground": "#5a5a5f", "editorLineNumber.activeForeground": "#d6d6dd", "editor.lineHighlightBackground": "#202020", "editor.lineHighlightBorder": "#202020", "editor.selectionBackground": "#2e4a6b", "editorCursor.foreground": "#ffffff", "editorIndentGuide.background1": "#2c2c2c", "editorIndentGuide.activeBackground1": "#4a4a4a", "editorWidget.background": "#1c1c1c", "editorSuggestWidget.background": "#1c1c1c", "editorHoverWidget.background": "#1c1c1c", "scrollbarSlider.background": "#ffffff1a" } });
    monaco.editor.defineTheme("bitpull-light", { base: "vs", inherit: true, rules: [], colors: { "editor.background": "#ffffff", "editorLineNumber.foreground": "#6e7681" } });
  }
  let customTheme = null; // a colour theme of an extension, once loaded
  const theme = () => customTheme || (dark() ? "bitpull-dark" : "bitpull-light");
  const EDITOR_OPTS = () => ({ glyphMargin: true, automaticLayout: false, theme: theme(), minimap: { enabled: true, renderCharacters: false, scale: 1 }, fontSize: 13, lineHeight: 20, fontFamily: 'Menlo, Monaco, "Cascadia Code", Consolas, "Courier New", monospace', tabSize: 2, renderWhitespace: "selection", smoothScrolling: true, scrollBeyondLastLine: false, fixedOverflowWidgets: true, padding: { top: 4 }, stickyScroll: { enabled: true }, bracketPairColorization: { enabled: true }, guides: { bracketPairs: "active", indentation: true },
    // A phone's screen: no minimap, long lines wrap, a size readable without zooming.
    ...(PHONE ? { minimap: { enabled: false }, wordWrap: "on", fontSize: 14, lineHeight: 21, stickyScroll: { enabled: false }, folding: false, glyphMargin: false, lineNumbersMinChars: 3, lineDecorationsWidth: 6, scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 } } : {}) });
  function wireEditor(ed) {
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveActive());
    ed.addAction({ id: "bitpull.inline", label: t("ide.inline"), keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK], contextMenuGroupId: "1_modification", run: () => inlineEdit() });
    ed.onDidFocusEditorText(() => { focused = ed; const m = ed.getModel(); const tab = m && tabs.find((x) => x.model === m); if (tab && tab !== active) { active = tab; renderTabs(); renderCrumbs(); } });
    ed.onDidChangeModelContent(() => { renderTabs(); clearTimeout(outlineTimer); outlineTimer = setTimeout(renderOutline, 600); });
    ed.onDidChangeCursorPosition(() => { markOutline(); renderPos(); });
    ed.onMouseDown((e) => {
      const T = monaco.editor.MouseTargetType;
      if (e.target && (e.target.type === T.GUTTER_GLYPH_MARGIN || (e.target.type === T.GUTTER_LINE_DECORATIONS && e.event.leftButton))) {
        const tab = tabs.find((x) => x.model === ed.getModel());
        if (tab && e.target.position) toggleBreakpoint(tab.path, e.target.position.lineNumber);
      }
    });
  }
  function setupEditor() {
    defineThemes();
    editor = monaco.editor.create($("editor"), { ...EDITOR_OPTS(), model: null });
    diffEditor = monaco.editor.createDiffEditor($("diff"), { ...EDITOR_OPTS(), renderSideBySide: true, originalEditable: false });
    focused = editor;
    wireEditor(editor);
    // The system's change counts only when "as the system" is chosen (handled with the icons, below).
    // The editors follow their boxes: one observer, not a timer per editor.
    new ResizeObserver(() => relayout()).observe($("editor-wrap"));
  }
  let outlineTimer = null;

  // ---- files --------------------------------------------------------------------------------------
  const opened = new Set(["."]);
  const treeCache = new Map(); // path → entries, so that reopening a folder draws at once
  const gitLetter = (path) => gitInfo.status.get(path) || null;
  const isIgnored = (path, dir) => gitInfo.ignored.some((p) => (p.endsWith("/") ? `${path}/`.startsWith(p) || path === p.slice(0, -1) : path === p));
  const dirChanged = (path) => { for (const [p, l] of gitInfo.status) if (p.startsWith(`${path}/`) && l !== "D") return l === "U" || l === "A" ? "U" : "M"; return null; };
  async function loadTree(path, into, depth) {
    let entries = treeCache.get(path);
    const fresh = api("/api/ws/tree", { folder, path }).then((r) => { treeCache.set(path, r.entries); return r.entries; });
    if (!entries) entries = await fresh; else fresh.then((e) => { if (JSON.stringify(e) !== JSON.stringify(entries)) drawTree(path, into, depth, e); }).catch(() => {});
    drawTree(path, into, depth, entries);
  }
  /** VS Code's chevron (codicons): right when closed, down when open. */
  const chevron = (open) => el("span", { class: "codicon", "aria-hidden": "true", text: open ? "\ueab4" : "\ueab6" });
  function drawTree(path, into, depth, entries) {
    clear(into);
    for (const e of entries) {
      const li = el("li", { role: "treeitem" });
      const open = e.dir && opened.has(e.path);
      const letter = e.dir ? dirChanged(e.path) : gitLetter(e.path);
      const cls = ["item", open ? "open" : "", e.name.startsWith(".") ? "dot" : "", isIgnored(e.path, e.dir) ? "ignored" : "", letter ? `git-${letter}` : "", active && active.path === e.path ? "on" : ""].filter(Boolean).join(" ");
      const item = el("div", { class: cls, title: e.path, tabindex: "-1", style: `padding-inline-start:${8 + depth * 8}px` },
        el("span", { class: "twist" }, e.dir ? chevron(open) : null),
        e.secret ? icon("warning") : fileIcon(e.name, e.dir, open),
        el("span", { class: "name", text: e.name }),
        letter && !e.dir ? el("span", { class: "git", text: letter }) : letter ? el("span", { class: "git", text: "•" }) : null,
        el("span", { class: "acts" },
          el("button", { class: "ib", "data-tip": "tip.ide.rename", onclick: (ev) => { ev.stopPropagation(); renamePath(e.path); } }, icon("rename")),
          el("button", { class: "ib", "data-tip": "tip.ide.delete", onclick: (ev) => { ev.stopPropagation(); deletePath(e.path, e.dir); } }, icon("trash"))));
      for (let d = 0; d < depth; d++) item.append(el("span", { class: "guide", style: `inset-inline-start:${16 + d * 8}px` }));
      li.append(item);
      if (e.dir) {
        const sub = el("ul", { role: "group" });
        li.append(sub);
        if (open) loadTree(e.path, sub, depth + 1).catch(() => {});
        item.addEventListener("click", () => {
          const twist = item.querySelector(".twist");
          if (opened.has(e.path)) { opened.delete(e.path); clear(sub); item.classList.remove("open"); twist.replaceChildren(chevron(false)); }
          else { opened.add(e.path); item.classList.add("open"); twist.replaceChildren(chevron(true)); loadTree(e.path, sub, depth + 1).catch((err) => output(explain(err))); }
        });
      } else item.addEventListener("click", () => openFile(e.path));
      into.append(li);
    }
  }
  const refreshTree = () => { if (!folder) return; treeCache.clear(); loadTree(".", $("tree"), 0).catch((err) => output(explain(err))); };
  async function newPath(dir) {
    const name = await askText(t(dir ? "ide.new_dir" : "ide.new_file"), t("ide.new.hint"), active && !dir ? active.path.replace(/[^/]*$/, "") : "");
    if (!name) return;
    try { await api("/api/ws/create", { folder, path: name, dir }); refreshTree(); if (!dir) openFile(name); } catch (err) { output(explain(err)); }
  }
  async function renamePath(path) {
    const to = await askText(t("ide.rename"), path, path);
    if (!to || to === path) return;
    try {
      await api("/api/ws/rename", { folder, from: path, to });
      const tab = tabs.find((x) => x.path === path);
      if (tab) closeTab(tab, true);
      refreshTree();
    } catch (err) { output(explain(err)); }
  }
  async function deletePath(path, dir) {
    if (!(await confirmBox(t("ide.delete"), t(dir ? "ide.delete.dir" : "ide.delete.file", { path }), t("ide.delete"), true))) return;
    try { await api("/api/ws/delete", { folder, path }); const tab = tabs.find((x) => x.path === path); if (tab) closeTab(tab, true); refreshTree(); } catch (err) { output(explain(err)); }
  }
  $("new-file").addEventListener("click", () => newPath(false));
  $("new-dir").addEventListener("click", () => newPath(true));
  $("refresh").addEventListener("click", () => { refreshTree(); refreshGit(); });
  $("collapse-all").addEventListener("click", () => { opened.clear(); opened.add("."); refreshTree(); });

  // ---- tabs, breadcrumbs, the editor ------------------------------------------------------------------
  const isDirty = (tab) => tab.model && tab.model.getAlternativeVersionId() !== tab.saved;
  function renderTabs() {
    const bar = clear($("tabs"));
    for (const tab of tabs) {
      const name = tab.path.split("/").pop();
      bar.append(el("div", { class: `tab${tab === active ? " on" : ""}${isDirty(tab) ? " dirty" : ""}`, role: "tab", title: tab.path, onclick: () => activate(tab), onauxclick: (e) => { if (e.button === 1) closeTab(tab); } },
        fileIcon(name, false), el("span", { text: name }),
        el("button", { class: "x", "data-tip": "tip.ide.close", onclick: (e) => { e.stopPropagation(); closeTab(tab); } }, icon("close"))));
    }
    const on = bar.querySelector(".tab.on");
    if (on) on.scrollIntoView({ block: "nearest", inline: "nearest" });
    $("welcome").hidden = !!active || !!review;
    $("editor").hidden = !active || !!review;
    $("editor2").hidden = !splitOn || !active || !!review;
    $("crumbs").hidden = !active || !!review;
  }
  function renderCrumbs() {
    const c = clear($("crumbs"));
    if (!active) return;
    const parts = active.path.split("/");
    parts.forEach((p, i) => {
      if (i) c.append(el("span", { class: "sep" }, icon("chevron-right")));
      c.append(el("span", { class: "c" }, i === parts.length - 1 ? fileIcon(p, false) : null, el("span", { text: p })));
    });
    renderPos();
  }
  function renderPos() {
    const ed = focused || editor;
    const pos = ed && ed.getPosition();
    $("sb-pos").hidden = !active || !pos;
    if (pos) $("sb-pos").textContent = t("ide.status.pos", { line: pos.lineNumber, col: pos.column });
    const m = active && active.model;
    $("sb-lang").hidden = !m;
    $("sb-enc").hidden = !m;
    if (m) { const id = m.getLanguageId(); const l = monaco.languages.getLanguages().find((x) => x.id === id); $("sb-lang").textContent = (l && l.aliases && l.aliases[0]) || id; }
  }
  async function openFile(path, line, quiet) {
    let tab = tabs.find((x) => x.path === path);
    let r;
    if (!tab) {
      // The file is read while the editor may still be loading: a click right after opening the page counts.
      try { [r] = await Promise.all([api("/api/ws/read", { folder, path }), editorReady]); } catch (err) { if (!quiet) output(explain(err)); return; }
      if (!monaco) return;
      tab = tabs.find((x) => x.path === path);
    }
    if (!tab) {
      if (r.binary) { if (!quiet) output(t("ide.binary", { path })); return; }
      const uri = monaco.Uri.from({ scheme: "file", path: `/${path}` });
      const model = monaco.editor.getModel(uri) || monaco.editor.createModel(r.text, undefined, uri);
      tab = { path, model, mtime: r.mtime, saved: model.getAlternativeVersionId(), secret: r.secret };
      tabs.push(tab);
      if (r.secret) output(t("ide.secret_open", { path }));
    }
    activate(tab);
    // On a phone a file chosen in the list, a search result or a problem opens on the editor's screen.
    if (PHONE && phoneTab !== "editor" && phoneTab !== "agent") { phoneTab = "editor"; phoneLayout(); }
    const ed = focused || editor;
    if (line) { ed.revealLineInCenter(line); ed.setPosition({ lineNumber: line, column: 1 }); ed.focus(); }
  }
  function activate(tab) {
    if (typeof paintDebug === "function") paintDebug(tab);
    const ed = focused || editor;
    if (active && active.model && ed.getModel() === active.model) active.view = ed.saveViewState();
    active = tab;
    if (review) closeReview();
    if (ed.getModel() !== tab.model) ed.setModel(tab.model);
    if (tab.view) ed.restoreViewState(tab.view);
    renderTabs();
    renderCrumbs();
    relayout();
    clearTimeout(outlineTimer);
    outlineTimer = setTimeout(() => { renderOutline(); if (layoutState.panes.history || layoutState.sideView === "history") renderHistory(); }, 120);
    for (const n of document.querySelectorAll("#tree .item")) n.classList.toggle("on", n.title === tab.path);
    ed.focus();
  }
  async function closeTab(tab, force) {
    if (!force && isDirty(tab) && !(await confirmBox(t("ide.unsaved"), t("ide.unsaved.text", { path: tab.path }), t("ide.discard"), true))) return;
    tabs.splice(tabs.indexOf(tab), 1);
    for (const ed of [editor, editor2]) if (ed && ed.getModel() === tab.model) ed.setModel(null);
    if (active === tab) { active = null; if (tabs.length) activate(tabs[tabs.length - 1]); }
    tab.model.dispose();
    renderTabs();
    renderCrumbs();
  }
  async function saveActive(force) {
    const tab = active;
    if (!tab) return;
    try {
      const r = await api("/api/ws/write", { folder, path: tab.path, content: tab.model.getValue(), mtime: tab.mtime, force: !!force });
      tab.mtime = r.mtime;
      tab.saved = tab.model.getAlternativeVersionId();
      renderTabs();
      refreshGit();
    } catch (err) {
      if (String(err.message) !== "file_changed_on_disk") return output(explain(err));
      const choice = await modal(t("ide.conflict"), el("p", { text: t("ide.conflict.text", { path: tab.path }) }), [{ label: t("pj.no"), ghost: true, value: null }, { label: t("ide.conflict.reload"), ghost: true, value: "reload" }, { label: t("ide.conflict.overwrite"), danger: true, value: "overwrite" }]);
      if (choice === "overwrite") return saveActive(true);
      if (choice === "reload") reloadTab(tab);
    }
  }
  async function reloadTab(tab) {
    const r = await api("/api/ws/read", { folder, path: tab.path });
    if (r.binary) return;
    tab.model.setValue(r.text);
    tab.mtime = r.mtime;
    tab.saved = tab.model.getAlternativeVersionId();
    renderTabs();
  }
  // Split editor: a second editor beside the first, on the same file; each keeps its own position.
  let splitOn = false;
  function toggleSplit() {
    splitOn = !splitOn;
    if (splitOn && !editor2) { editor2 = monaco.editor.create($("editor2"), { ...EDITOR_OPTS(), model: null }); wireEditor(editor2); }
    if (editor2) editor2.setModel(splitOn && active ? active.model : null);
    if (!splitOn) focused = editor;
    renderTabs();
    relayout();
  }
  $("split-editor").addEventListener("click", () => { if (active) toggleSplit(); });
  $("editor-more").addEventListener("click", (e) => menu(e.currentTarget, [
    { label: t("ide.save"), keys: `${MOD}S`, run: () => saveActive() },
    { label: t("ide.split"), check: splitOn, run: () => { if (active) toggleSplit(); } },
    { label: t("ide.close.all"), run: async () => { for (const tab of [...tabs]) await closeTab(tab); } },
  ]));

  // ---- reviewing a change in the editor, piece by piece ---------------------------------------------
  function closeReview() {
    // The diff editor lets go of its models first, then they can go.
    if (diffEditor) diffEditor.setModel(null);
    if (review) { review.original.dispose(); review.modified.dispose(); }
    review = null;
    $("review").hidden = true;
    $("diff").hidden = true;
    renderTabs();
  }
  /**
   * Shows `before` against `after` side by side. With pieces = true each changed piece can be put back
   * one by one (it is changed in the right-hand side, which the person then keeps or saves).
   */
  function showReview({ title, before, after, path, pieces, accept, reject, acceptLabel, rejectLabel }) {
    const langUri = monaco.Uri.from({ scheme: "file", path: `/${path || "x.txt"}` });
    const original = monaco.editor.createModel(before ?? "", undefined, monaco.Uri.from({ scheme: "bp-before", path: `/${Date.now()}/${path || "x"}` }));
    const modified = monaco.editor.createModel(after ?? "", undefined, monaco.Uri.from({ scheme: "bp-after", path: `/${Date.now()}/${path || "x"}` }));
    const language = monaco.editor.getModel(langUri) ? monaco.editor.getModel(langUri).getLanguageId() : null;
    if (language) { monaco.editor.setModelLanguage(original, language); monaco.editor.setModelLanguage(modified, language); }
    if (review) { diffEditor.setModel(null); review.original.dispose(); review.modified.dispose(); }
    diffEditor.setModel({ original, modified });
    review = { path, original, modified };
    $("review").hidden = false;
    $("diff").hidden = false;
    $("editor").hidden = true;
    $("editor2").hidden = true;
    $("welcome").hidden = true;
    $("crumbs").hidden = true;
    $("review-title").textContent = title;
    $("review-accept").textContent = acceptLabel || t("ide.review.keep");
    $("review-reject").textContent = rejectLabel || t("ide.review.revert_all");
    $("review-accept").onclick = async () => { const keep = modified.getValue(); closeReview(); if (accept) await accept(keep); };
    $("review-reject").onclick = async () => { closeReview(); if (reject) await reject(); };
    const hunks = clear($("review-hunks"));
    if (pieces) {
      const draw = () => {
        clear(hunks);
        const changes = diffEditor.getLineChanges() || [];
        changes.forEach((c, i) => hunks.append(el("button", { class: "ghost", "data-tip": "tip.ide.review.piece", text: t("ide.review.piece", { n: i + 1 }), onclick: () => revertPiece(c, original, modified) })));
      };
      diffEditor.onDidUpdateDiff(draw);
    }
    relayout();
  }
  /** Puts one changed piece back as it was. */
  function revertPiece(c, original, modified) {
    const origLines = c.originalEndLineNumber === 0 ? [] : original.getValue().split("\n").slice(c.originalStartLineNumber - 1, c.originalEndLineNumber);
    let range;
    if (c.modifiedEndLineNumber === 0) range = new monaco.Range(c.modifiedStartLineNumber + 1, 1, c.modifiedStartLineNumber + 1, 1);
    else range = new monaco.Range(c.modifiedStartLineNumber, 1, c.modifiedEndLineNumber, modified.getLineMaxColumn(c.modifiedEndLineNumber));
    let text = origLines.join("\n");
    if (c.modifiedEndLineNumber === 0) text += "\n";
    else if (!origLines.length) {
      // The piece only added lines: remove them, with their line ending.
      const end = c.modifiedEndLineNumber < modified.getLineCount() ? new monaco.Range(c.modifiedStartLineNumber, 1, c.modifiedEndLineNumber + 1, 1) : new monaco.Range(Math.max(1, c.modifiedStartLineNumber - 1), modified.getLineMaxColumn(Math.max(1, c.modifiedStartLineNumber - 1)), c.modifiedEndLineNumber, modified.getLineMaxColumn(c.modifiedEndLineNumber));
      modified.pushEditOperations([], [{ range: end, text: "" }], () => null);
      return;
    }
    modified.pushEditOperations([], [{ range, text }], () => null);
  }
  $("review-close").addEventListener("click", closeReview);

  /** The agent's change to a file: compared with the file as it was before the agent started. */
  async function reviewAgentChange(path) {
    if (!session) return;
    try {
      const r = await api("/api/projects/original", { id: session.id, path });
      showReview({
        title: t("ide.review.agent", { path }), before: r.before ?? "", after: r.now ?? "", path, pieces: true,
        acceptLabel: t("ide.review.keep"), rejectLabel: t("ide.review.revert_all"),
        accept: async (text) => { if (text !== r.now) await writeFrom(path, text); },
        reject: async () => { await writeFrom(path, r.before ?? ""); },
      });
    } catch (err) { output(explain(err)); }
  }
  async function writeFrom(path, text) {
    try {
      await api("/api/ws/write", { folder, path, content: text, force: true });
      const tab = tabs.find((x) => x.path === path);
      if (tab) await reloadTab(tab);
    } catch (err) { output(explain(err)); }
  }

  // ---- quick open, the command palette, search -------------------------------------------------------
  function picker(title, placeholder, source, onPick) {
    const input = el("input", { type: "text", placeholder });
    const list = el("ul", { class: "list" });
    let results = [], sel = 0;
    const draw = () => { clear(list); results.forEach((r, i) => list.append(el("li", { class: i === sel ? "on" : "", onclick: () => pick(r) }, r.icon || null, el("span", { class: "name", text: r.label }), r.keys ? el("span", { class: "keys", text: r.keys }) : null))); const on = list.querySelector("li.on"); if (on) on.scrollIntoView({ block: "nearest" }); };
    const pick = (r) => { $("modal").hidden = true; onPick(r); };
    let timer = null;
    const update = () => { clearTimeout(timer); timer = setTimeout(async () => { try { results = await source(input.value.trim()); sel = 0; draw(); } catch { results = []; draw(); } }, 80); };
    input.addEventListener("input", update);
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { sel = Math.min(results.length - 1, sel + 1); draw(); e.preventDefault(); }
      if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
      if (e.key === "Enter" && results[sel]) pick(results[sel]);
    });
    update();
    modal(title, [input, list], [{ label: t("ide.close"), ghost: true, value: null }]);
  }
  function quickOpen() {
    if (!folder) return;
    picker(t("ide.quick"), t("ide.quick.placeholder"), async (q) => {
      if (!q) return tabs.map((x) => ({ label: x.path, path: x.path, icon: fileIcon(x.path.split("/").pop(), false) }));
      return (await api("/api/ws/search", { folder, query: q, names: true })).results.slice(0, 60).map((r) => ({ label: r.path, path: r.path, icon: fileIcon(r.path.split("/").pop(), false) }));
    }, (r) => openFile(r.path));
  }
  const COMMANDS = () => [
    { label: t("ide.quick"), keys: `${MOD}P`, run: quickOpen },
    { label: t("ide.save"), keys: `${MOD}S`, run: () => saveActive() },
    { label: t("ide.agent.new"), keys: `${MOD}L`, run: () => newAgent() },
    { label: t("ide.inline"), keys: `${MOD}K`, run: () => inlineEdit() },
    { label: t("ide.cmd.mode"), keys: "⇧Tab", run: () => cycleMode() },
    { label: t("ide.cmd.toggle.side"), keys: `${MOD}B`, run: () => toggle("sideOpen") },
    { label: t("ide.cmd.toggle.panel"), keys: `${MOD}J`, run: () => $("toggle-panel").click() },
    { label: t("ide.cmd.toggle.agent"), keys: `${MOD}⌥B`, run: () => toggle("agentOpen") },
    { label: t("ide.cmd.terminal"), keys: isMac ? "⌃`" : "Ctrl+`", run: showTerminal },
    { label: t("ide.explorer"), keys: `${MOD}⇧E`, run: () => showSide("files") },
    { label: t("ide.search"), keys: `${MOD}⇧F`, run: () => showSide("search") },
    { label: t("ide.git"), run: () => showSide("git") },
    { label: t("ide.problems.run"), run: () => $("problems-run").click() },
    { label: t("ide.ports"), run: () => showBottom("ports") },
    { label: t("ide.split"), run: () => { if (active) toggleSplit(); } },
    { label: t("ide.preview"), run: () => openPreview() },
    { label: t("pj.limits"), run: () => editLimits() },
    { label: t("pj.folder.add"), run: () => addFolder() },
    ...["bottom", "top", "left", "right"].map((p) => ({ label: `${t("ide.panel.position")}: ${t(`ide.panel.pos.${p}`)}`, run: () => { layoutState.panelPos = p; layout(); } })),
  ];
  function palette() {
    picker(t("ide.palette"), t("ide.palette.placeholder"), async (q) => COMMANDS().filter((c) => !q || c.label.toLowerCase().includes(q.toLowerCase())), (c) => c.run());
  }
  $("palette-btn").addEventListener("click", palette);
  let searchTimer = null;
  async function runSearch() {
    const q = $("search-q").value.trim();
    const out = clear($("search-results"));
    $("search-info").textContent = "";
    if (!q || !folder) return;
    try {
      const r = await api("/api/ws/search", { folder, query: q, caseSensitive: $("search-case").checked, regex: $("search-regex").checked });
      $("search-info").textContent = t(r.truncated ? "ide.search.many" : "ide.search.count", { n: r.results.length });
      for (const hit of r.results) out.append(el("li", { title: `${hit.path}:${hit.line}`, onclick: () => openFile(hit.path, hit.line) }, fileIcon(hit.path.split("/").pop(), false), el("span", { class: "name", text: hit.text.trim() }), el("span", { class: "muted small", text: `${hit.path.split("/").pop()}:${hit.line}` })));
    } catch (err) { $("search-info").textContent = explain(err); }
  }
  for (const id of ["search-q", "search-case", "search-regex"]) $(id).addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 250); });

  // ---- git: the person's own actions -------------------------------------------------------------------
  /** Branch and colours in the tree, quietly: a folder without git simply shows none. */
  async function refreshGit() {
    if (!folder) return;
    try {
      const r = await api("/api/ws/git/status", { folder });
      const status = new Map();
      for (const f of r.files) status.set(f.path.replace(/\/$/, ""), f.unstaged === "?" ? "U" : f.staged === "A" ? "A" : f.unstaged === "D" || f.staged === "D" ? "D" : "M");
      gitInfo = { branch: (r.branch || "").split("...")[0], status, ignored: r.ignored || [] };
    } catch { gitInfo = { branch: "", status: new Map(), ignored: [] }; }
    $("sb-branch").hidden = !gitInfo.branch;
    $("sb-branch").lastChild.textContent = gitInfo.branch;
    if (treeCache.size) loadTree(".", $("tree"), 0).catch(() => {});
  }
  async function gitRefresh() {
    if (!folder) return;
    const staged = clear($("git-staged")), changes = clear($("git-changes"));
    $("git-msg").textContent = "";
    try {
      const r = await api("/api/ws/git/status", { folder });
      $("git-branch").textContent = r.branch ? t("ide.git.branch", { branch: r.branch }) : "";
      for (const f of r.files) {
        const row = (letter, stage) => el("li", { title: f.path, onclick: () => gitDiff(f.path, stage === false) },
          fileIcon(f.path.split("/").pop(), false), el("span", { class: "name", text: f.path.split("/").pop() }), el("span", { class: "muted small name", text: f.path.includes("/") ? f.path.replace(/\/[^/]*$/, "") : "" }), el("span", { class: "grow" }),
          el("button", { class: "ib", "data-tip": stage ? "tip.ide.git.stage" : "tip.ide.git.unstage", onclick: async (e) => { e.stopPropagation(); try { await api(stage ? "/api/ws/git/stage" : "/api/ws/git/unstage", { folder, paths: [f.path] }); gitRefresh(); } catch (err) { $("git-msg").textContent = explain(err); } } }, icon(stage ? "plus" : "undo")),
          el("span", { class: `badge ${letter === "U" || letter === "A" ? "good" : letter === "D" ? "bad" : "warn"}`, text: letter }));
        if (f.staged) staged.append(row(f.staged, false));
        if (f.unstaged) changes.append(row(f.unstaged === "?" ? "U" : f.unstaged, true));
      }
      if (!r.files.length) $("git-msg").textContent = t("ide.git.clean");
    } catch (err) { $("git-branch").textContent = ""; $("git-msg").textContent = explain(err); }
    refreshGit();
  }
  async function gitDiff(path, staged) {
    try {
      const [d, now] = await Promise.all([api("/api/ws/git/diff", { folder, path, staged }), api("/api/ws/read", { folder, path }).catch(() => ({ text: "" }))]);
      showReview({ title: t("ide.git.diff", { path }), before: d.base, after: now.text || "", path, pieces: false, acceptLabel: t("ide.close"), rejectLabel: t("ide.git.discard"),
        reject: async () => { if (await confirmBox(t("ide.git.discard"), t("ide.git.discard.text", { path }), t("ide.git.discard"), true)) await writeFrom(path, d.base); gitRefresh(); } });
    } catch (err) { $("git-msg").textContent = explain(err); }
  }
  $("git-refresh").addEventListener("click", gitRefresh);
  $("sb-branch").addEventListener("click", () => showSide("git"));
  $("git-commit").addEventListener("click", async () => {
    try { const r = await api("/api/ws/git/commit", { folder, message: $("git-message").value }); $("git-message").value = ""; output(r.output); gitRefresh(); } catch (err) { $("git-msg").textContent = explain(err); }
  });
  $("git-push").addEventListener("click", async () => {
    if (!(await confirmBox(t("ide.git.push"), t("ide.git.push.confirm"), t("ide.git.push")))) return;
    try { const r = await api("/api/ws/git/push", { folder, confirmed: true }); output(r.output || t("ide.git.pushed")); } catch (err) { $("git-msg").textContent = explain(err); }
  });

  // ---- problems, outline, history, preview --------------------------------------------------------------
  function renderProblemCounts() {
    $("sb-errors").textContent = String(problemCounts.errors);
    $("sb-warnings").textContent = String(problemCounts.warnings);
    const n = problemCounts.errors + problemCounts.warnings;
    $("problems-count").hidden = !n;
    $("problems-count").textContent = String(n);
  }
  $("sb-problems").addEventListener("click", () => showBottom("problems"));
  $("problems-run").addEventListener("click", async () => {
    if (!folder) return;
    const list = clear($("problems"));
    showBottom("problems");
    list.append(el("li", { class: "muted", text: t("ide.problems.running") }));
    try {
      const r = await api("/api/ws/problems", { folder });
      clear(list);
      if (!r.ran.length) list.append(el("li", { class: "muted", text: t("ide.problems.none_setup") }));
      else if (!r.problems.length) list.append(el("li", { class: "muted", text: t("ide.problems.clean", { tools: r.ran.join(", ") }) }));
      const byFile = {};
      problemCounts = { errors: 0, warnings: 0 };
      for (const p of r.problems) {
        (byFile[p.file] = byFile[p.file] || []).push(p);
        problemCounts[p.severity === "error" ? "errors" : "warnings"]++;
        list.append(el("li", { title: p.message, onclick: () => openFile(p.file, p.line) }, icon(p.severity === "error" ? "error" : "warning"), el("span", { class: "name", text: p.message }), el("span", { class: "muted small", text: `${p.file}:${p.line} · ${p.source}` })));
      }
      renderProblemCounts();
      for (const m of monaco.editor.getModels()) {
        if (m.uri.scheme !== "file") continue;
        const ps = byFile[m.uri.path.slice(1)] || [];
        monaco.editor.setModelMarkers(m, "bitpull", ps.map((p) => ({ startLineNumber: p.line, startColumn: p.column, endLineNumber: p.line, endColumn: p.column + 1, message: `${p.source}: ${p.message}`, severity: p.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning })));
      }
    } catch (err) { clear(list).append(el("li", { class: "muted", text: explain(err) })); }
  });

  /** A simple outline from the text: classes, functions and headings, for every language. */
  const OUTLINE = [
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    /^\s*(?:async\s+)?def\s+(\w+)|^\s*class\s+(\w+)/,
    /^\s*func\s+(?:\([^)]*\)\s*)?(\w+)|^\s*(?:pub\s+)?(?:fn|struct|enum|trait|impl)\s+(\w+)/,
    /^\s*(?:public|private|protected|static|\s)+[\w<>[\],\s]+\s+(\w+)\s*\([^;]*$/,
    /^(#{1,6})\s+(.+)$/,
  ];
  const outlineLists = () => [$("outline"), $("outline-view")];
  function renderOutline() {
    const want = layoutState.panes.outline || layoutState.sideView === "outline";
    for (const list of outlineLists()) clear(list);
    if (!want || !active || !active.model) return;
    const lines = active.model.getValue().split("\n");
    if (lines.length > 20000) return;
    const items = [];
    lines.forEach((text, i) => {
      for (const re of OUTLINE) {
        const m = re.exec(text);
        if (!m) continue;
        const name = re === OUTLINE[5] ? `${"  ".repeat(m[1].length - 1)}${m[2]}` : m.slice(1).find(Boolean);
        if (name) items.push([i + 1, name]);
        break;
      }
    });
    for (const list of outlineLists()) for (const [line, name] of items) list.append(el("li", { "data-line": line, onclick: () => openFile(active.path, line) }, el("span", { class: "name", text: name }), el("span", { class: "muted small", text: String(line) })));
    markOutline();
  }
  function markOutline() {
    const ed = focused || editor;
    if (!ed || !ed.getPosition()) return;
    const line = ed.getPosition().lineNumber;
    for (const list of outlineLists()) {
      let best = null;
      for (const li of list.children) if (Number(li.dataset.line) <= line) best = li;
      for (const li of list.children) li.classList.toggle("on", li === best);
    }
  }
  async function renderHistory() {
    const lists = [$("history"), $("history-view")];
    for (const l of lists) clear(l);
    if (!(layoutState.panes.history || layoutState.sideView === "history")) return;
    if (!active) { for (const l of lists) l.append(el("li", { class: "muted", text: t("ide.history.none") })); return; }
    try {
      const r = await api("/api/ws/history", { folder, path: active.path });
      for (const l of lists) {
        if (!r.versions.length) l.append(el("li", { class: "muted", text: t("ide.history.none") }));
        for (const v of r.versions) l.append(el("li", { onclick: () => showVersion(active.path, v.id) }, el("span", { class: "badge", text: t(`ide.history.${v.why}`) }), el("span", { class: "name", text: new Date(v.at).toLocaleString(lang) })));
      }
    } catch (err) { for (const l of lists) l.append(el("li", { class: "muted", text: explain(err) })); }
  }
  async function showVersion(path, id) {
    try {
      const v = await api("/api/ws/version", { folder, path, id });
      const tab = tabs.find((x) => x.path === path);
      const now = tab ? tab.model.getValue() : (await api("/api/ws/read", { folder, path })).text;
      showReview({ title: t("ide.history.compare", { path }), before: v.text, after: now, path, pieces: false, acceptLabel: t("ide.close"), rejectLabel: t("ide.history.restore"),
        reject: async () => { if (tab) { tab.model.setValue(v.text); activate(tab); } else await writeFrom(path, v.text); } });
    } catch (err) { output(explain(err)); }
  }
  async function openPreview() {
    const url = await askText(t("ide.preview"), t("ide.preview.hint"), store.get("preview", "http://localhost:3000"));
    if (!url) return;
    store.set("preview", url);
    // A site on this computer opens in the preview beside the editor; anything else in the system browser.
    if (/^(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(url)) return previewOpen(url);
    try { await api("/api/ws/preview", { url }); } catch (err) { output(explain(err)); }
  }

  // ---- the preview: the site being built, beside the editor; the AI looks, clicks and types in it ----------
  const pv = { open: false, url: "", target: "", src: "", opened: null, device: store.get("pvDevice", "desktop"), timer: null, lastLog: 0 };
  function previewShow(on) {
    pv.open = on;
    $("preview-pane").hidden = !on;
    $("preview-sash").hidden = !on;
    $("ide").classList.toggle("with-preview", on);
    $("toggle-preview").classList.toggle("on", on);
    $("ide").style.setProperty("--preview-w", `${store.get("pvWidth", 46)}%`);
    if (on) requestAnimationFrame(() => previewWidth(Number(store.get("pvWidth", 46))));
    clearTimeout(pv.timer);
    previewPoll();
    relayout();
  }
  /** `url`: the proxy's address shown in the frame; `target`: the site's own address, shown to the person. */
  function previewLoad(url, target) {
    pv.url = url;
    if (target) pv.target = target;
    $("pv-url").value = pv.target || url;
    $("pv-empty").hidden = true;
    $("pv-frame").hidden = false;
    if (pv.src !== url) { pv.src = url; $("pv-frame").src = url; }
  }
  async function previewOpen(url) {
    try {
      const r = await api("/api/preview/open", { url });
      previewShow(true);
      previewLoad(r.url, r.target);
    } catch (err) { previewShow(true); $("pv-msg").textContent = explain(err); }
  }
  function previewDevice(d) {
    pv.device = d;
    store.set("pvDevice", d);
    $("pv-frame").className = d === "desktop" ? "" : d;
    for (const b of document.querySelectorAll(".pv-devices button")) b.classList.toggle("on", b.dataset.device === d);
  }
  async function previewPoll() {
    clearTimeout(pv.timer);
    try {
      const st = await api("/api/preview/state");
      // Someone else opened a preview (the agent, an AI through MCP): it shows here.
      if (pv.opened !== null && st.opened > pv.opened && st.current) { if (!pv.open) previewShow(true); previewLoad(st.current.url, st.current.target); }
      pv.opened = st.opened;
      if (pv.open) {
        if (st.page && document.activeElement !== $("pv-url") && (pv.target || pv.url)) $("pv-url").value = new URL(st.page.url, pv.target || pv.url).href;
        const box = clear($("pv-servers"));
        for (const s of st.servers) box.append(el("div", { class: "srv" }, el("span", { class: `dot${s.running ? "" : " off"}` }), el("code", { text: s.command, title: s.cwd }), el("span", { class: "grow" }),
          s.url ? el("a", { href: "#", text: s.url, onclick: (e) => { e.preventDefault(); previewOpen(s.url); } }) : el("span", { class: "muted", text: t("ide.pv.starting") }),
          el("button", { class: "ib", "data-tip": "tip.ide.pv.stop", onclick: () => api("/api/preview/stop", { id: s.id }).then(previewPoll).catch((err) => output(explain(err))) }, icon("stop"))));
        box.hidden = !st.servers.length;
        const fresh = st.logs.filter((l) => l.n > pv.lastLog && l.level !== "log" && l.level !== "info" && l.level !== "page");
        if (st.logs.length) pv.lastLog = Math.max(pv.lastLog, st.logs[st.logs.length - 1].n);
        const con = $("pv-console");
        for (const l of fresh) con.append(el("div", { class: l.level, text: `${l.level}: ${l.text}` }));
        while (con.childElementCount > 100) con.firstElementChild.remove();
        con.hidden = !con.childElementCount;
        con.scrollTop = con.scrollHeight;
      }
    } catch { /* the app is restarting */ }
    pv.timer = setTimeout(previewPoll, pv.open ? 1500 : 4000);
  }
  async function previewStart() {
    const command = $("pv-command").value.trim();
    if (!command || !folder) return;
    $("pv-msg").textContent = t("ide.pv.starting");
    $("pv-start").disabled = true;
    try {
      const r = await api("/api/preview/serve", { folder, command });
      if (r.preview) previewLoad(r.preview.url, r.preview.target);
      else $("pv-msg").textContent = r.running ? t("ide.pv.no_address") : `${r.notFound ? `${t("ide.pv.not_found")}\n\n` : ""}${t("ide.pv.stopped")}\n${r.output.slice(-600)}`;
      previewPoll();
    } catch (err) { $("pv-msg").textContent = explain(err); }
    $("pv-start").disabled = false;
  }
  $("toggle-preview").addEventListener("click", () => previewShow(!pv.open));
  $("pv-close").addEventListener("click", () => previewShow(false));
  $("pv-start").addEventListener("click", previewStart);
  $("pv-command").addEventListener("keydown", (e) => { if (e.key === "Enter") previewStart(); });
  $("pv-url").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.value.trim()) previewOpen(e.target.value.trim()); });
  $("pv-reload").addEventListener("click", () => api("/api/preview/command", { cmd: "reload" }).catch(() => { const f = $("pv-frame"); if (pv.src) { f.src = "about:blank"; setTimeout(() => (f.src = pv.src), 30); } }));
  $("pv-back").addEventListener("click", () => api("/api/preview/command", { cmd: "back" }).catch((err) => output(explain(err))));
  $("pv-external").addEventListener("click", () => { if (pv.url) api("/api/ws/preview", { url: pv.url }).catch((err) => output(explain(err))); });
  for (const b of document.querySelectorAll(".pv-devices button")) b.addEventListener("click", () => previewDevice(b.dataset.device));
  previewDevice(pv.device);
  /**
   * The preview's width, apart from the editor's: dragged on its divider (mouse, trackpad, touch), with the
   * arrow keys when the divider has focus, back to the start with a double click. The editor keeps at
   * least 200 pixels, the preview 240; the width is remembered.
   */
  const PV_DEFAULT = 46;
  function previewWidth(pct) {
    const wrap = $("editor-wrap").getBoundingClientRect();
    const minPct = wrap.width ? (240 / wrap.width) * 100 : 20;
    const maxPct = wrap.width ? Math.max(minPct, ((wrap.width - 205) / wrap.width) * 100) : 85;
    const v = Math.min(maxPct, Math.max(minPct, pct));
    $("ide").style.setProperty("--preview-w", `${v}%`);
    store.set("pvWidth", Math.round(v * 10) / 10);
    return v;
  }
  const sashEl = $("preview-sash");
  sashEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const wrap = $("editor-wrap").getBoundingClientRect();
    const frame = $("pv-frame");
    // The page in the frame would take the pointer away while dragging over it.
    frame.style.pointerEvents = "none";
    sashEl.classList.add("drag");
    $("ide").classList.add("pv-dragging");
    try { sashEl.setPointerCapture(e.pointerId); } catch { /* an old WebView: the window events below still work */ }
    const rtl = document.documentElement.dir === "rtl";
    const move = (ev) => previewWidth(((rtl ? ev.clientX - wrap.left : wrap.right - ev.clientX) / wrap.width) * 100);
    const up = () => {
      frame.style.pointerEvents = "";
      sashEl.classList.remove("drag");
      $("ide").classList.remove("pv-dragging");
      sashEl.removeEventListener("pointermove", move);
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      relayout();
    };
    sashEl.addEventListener("pointermove", move);
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  });
  sashEl.addEventListener("dblclick", () => { previewWidth(PV_DEFAULT); relayout(); });
  sashEl.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const rtl = document.documentElement.dir === "rtl";
    const wider = (e.key === "ArrowLeft") !== rtl;
    previewWidth(Number(store.get("pvWidth", PV_DEFAULT)) + (wider ? 1 : -1) * (e.shiftKey ? 10 : 2));
    relayout();
  });
  // A smaller window: the preview keeps its share, within the limits.
  addEventListener("resize", () => { if (pv.open) previewWidth(Number(store.get("pvWidth", PV_DEFAULT))); });
  previewPoll();

  // ---- settings, folder ---------------------------------------------------------------------------------
  $("settings-btn").addEventListener("click", (e) => menu(e.currentTarget, [
    { label: t("ide.palette"), keys: `${MOD}⇧P`, run: palette },
    { label: t("pj.limits"), run: () => editLimits() },
    { label: t("ide.preview"), run: openPreview },
    { label: t("ide.terminal.settings"), run: terminalSettings },
    { label: t("ide.appearance"), sub: ["dark", "light", "system"].map((c) => ({ label: t(`ide.appearance.${c}`), check: themeChoice() === c, run: () => setThemeChoice(c) })) },
    { label: t("ide.color.theme"), sub: [{ label: t("ide.color.default"), check: !store.get("colorTheme", null), run: () => useColorTheme(null) }, ...extThemes.map((th) => ({ label: th.label, check: store.get("colorTheme", null) === th.id, run: () => useColorTheme(th.id) }))] },
    { label: t("ide.icons.theme"), sub: iconThemes.map((th) => ({ label: th.label, check: th.id === store.get("iconTheme", "seti"), run: () => useIconTheme(th.id) })) },
    { label: t("ide.credits"), run: showCredits },
    { sep: true },
    { label: t("ide.panel.position"), sub: ["bottom", "top", "left", "right"].map((p) => ({ label: t(`ide.panel.pos.${p}`), check: layoutState.panelPos === p, run: () => { layoutState.panelPos = p; layout(); } })) },
    { label: t("ide.layout.reset"), run: () => { Object.assign(layoutState, { side: 260, agent: 380, panel: 240, panelWide: 420, sideOpen: true, agentOpen: true, panelOpen: true, panelPos: "bottom", panelAlign: "center", panelMax: false }); layout(); } },
  ]));
  async function terminalSettings() {
    const box = el("div");
    try { const mod = await import(`${BASE}terminal.js`); mod.mountTerminalSetting(box, { token, t }); } catch { box.append(el("p", { class: "muted", text: t("ide.terminal.missing") })); }
    await modal(t("ide.terminal.settings"), box, [{ label: t("ide.ok"), value: null }]);
  }
  const folderLabel = (f) => f.split(/[\\/]/).filter(Boolean).pop() || f;
  $("folder-btn").addEventListener("click", (e) => {
    const sel = $("folder");
    menu(e.currentTarget, [
      ...[...sel.options].filter((o) => o.value).map((o) => ({ label: folderLabel(o.value), keys: o.value.length > 40 ? `…${o.value.slice(-38)}` : o.value, check: o.value === folder, run: () => { sel.value = o.value; setFolder(o.value); } })),
      { sep: true },
      // A new website, ready for the agent: made in ~/BitPull Sites and authorised.
      { label: t("ide.site.new"), run: newSite },
      // A new project: a folder authorised now, then opened.
      { label: t("ide.project.new"), run: addFolder },
      // Taking the authorisation away: the folder stays on the computer, BitPull no longer works in it.
      { label: t("ide.project.forget"), sub: [...sel.options].filter((o) => o.value).map((o) => ({ label: folderLabel(o.value), keys: o.value.length > 40 ? `…${o.value.slice(-38)}` : o.value, run: () => forgetFolder(o.value) })) },
    ]);
  });
  async function forgetFolder(path) {
    if (!(await confirmBox(t("ide.project.forget.title", { name: folderLabel(path) }), t("ide.project.forget.text"), t("ide.project.forget.yes"), true))) return;
    try {
      await api("/api/folders/remove", { path });
      await loadFolders();
      if (path === folder) { const next = [...$("folder").options].map((o) => o.value).find(Boolean) || ""; $("folder").value = next; setFolder(next); }
      output(t("ide.project.forgotten", { name: folderLabel(path) }));
    } catch (err) { output(explain(err)); }
  }
  async function addFolder() {
    const path = await askText(t("pj.folder.add"), t("pj.folder.confirm"), "");
    if (!path) return;
    try { await api("/api/folders", { path }); await loadFolders(); const last = (await api("/api/projects")).folders.slice(-1)[0]; $("folder").value = last; setFolder(last); } catch (err) { output(explain(err)); }
  }

  // ---- a new site: a small Vite project the agent builds, shown in the preview -----------------------
  async function newSite() {
    const name = el("input", { type: "text", placeholder: t("ide.site.name.ph") });
    const desc = el("textarea", { rows: 4, placeholder: t("ide.site.desc.ph") });
    const tpl = el("select", {}, el("option", { value: "static", text: t("ide.site.tpl.static") }), el("option", { value: "react", text: t("ide.site.tpl.react") }));
    const ok = await modal(t("ide.site.new"), [el("p", { class: "muted small", text: t("ide.site.intro") }), el("label", { class: "blk", text: t("ide.site.name") }), name, el("label", { class: "blk", text: t("ide.site.desc") }), desc, el("label", { class: "blk", text: t("ide.site.tpl") }), tpl],
      [{ label: t("pj.no"), ghost: true, value: false }, { label: t("ide.site.create"), value: () => !!name.value.trim() }]);
    if (!ok) return;
    try {
      const r = await api("/api/sites/new", { name: name.value.trim(), description: desc.value.trim(), template: tpl.value });
      await loadFolders();
      $("folder").value = r.folder;
      await setFolder(r.folder);
      // The first request is written for the person, who sends it (or changes it) with the model they chose.
      $("prompt").value = r.prompt;
      $("prompt").focus();
      if (!layoutState.agentOpen) toggle("agentOpen");
      previewShow(true);
      output(t("ide.site.created", { folder: r.folder }));
    } catch (err) { output(explain(err)); }
  }

  // ---- publishing: on the person's own accounts; their keys stay on this computer ----------------------
  const PUB = { hosting: ["cloudflare", "vercel"], database: ["supabase", "neon"], redis: ["upstash"] };
  async function connectAccount(a) {
    const key = el("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: t("ide.acc.key.ph") });
    const email = el("input", { type: "text", placeholder: "email@example.com" });
    const msg = el("p", { class: "small" });
    const steps = el("ol", { class: "pub-steps" },
      el("li", {}, el("span", { text: `${t(`ide.acc.step1.${a.provider}`)} ` }), el("button", { class: "ghost", text: t("ide.acc.open", { name: a.name }), "data-tip": "tip.ide.acc.open", onclick: () => api("/api/accounts/page", { provider: a.provider }).catch((err) => (msg.textContent = explain(err))) })),
      el("li", { text: t(`ide.acc.step2.${a.provider}`) }),
      el("li", { text: t("ide.acc.step3") }));
    const body = [el("p", { class: "muted small", text: t("ide.acc.intro", { name: a.name }) }), steps];
    if (a.needsEmail) body.push(el("label", { class: "blk", text: t("ide.acc.email") }), email);
    body.push(el("label", { class: "blk", text: t("ide.acc.key") }), key, el("p", { class: "pub-note", text: t("ide.acc.private") }), msg);
    for (;;) {
      const go = await modal(t("ide.acc.title", { name: a.name }), body, [{ label: t("pj.no"), ghost: true, value: false }, { label: t("ide.acc.connect"), value: true }]);
      if (!go) return false;
      msg.textContent = t("ide.acc.checking");
      try {
        const r = await api("/api/accounts/connect", { provider: a.provider, token: key.value.trim(), email: email.value.trim() });
        output(t("ide.acc.connected", { name: a.name, who: r.label }));
        return true;
      } catch (err) { msg.textContent = explain(err); msg.className = "small warn"; }
    }
  }
  async function followJob(job, log) {
    for (;;) {
      log.textContent = job.lines.join("\n");
      log.scrollTop = log.scrollHeight;
      if (job.status !== "running") return job;
      await new Promise((r) => setTimeout(r, 800));
      job = await api("/api/sites/job", { id: job.id });
    }
  }
  async function openPublish() {
    if (!folder) return output(t("ide.err.folder_not_authorised"));
    let info;
    try { info = await api("/api/sites/info", { folder }); } catch (err) { return output(explain(err)); }
    const acc = Object.fromEntries(info.accounts.map((a) => [a.provider, a]));
    const site = info.site;
    let chosen = (site.hosting && site.hosting.provider) || (acc.cloudflare.connected ? "cloudflare" : acc.vercel.connected ? "vercel" : "cloudflare");
    const body = el("div");
    const log = el("div", { class: "pub-log", hidden: true });
    // Another window (connecting an account) first closes this one for real, then this one opens again.
    let after = null;
    const closeThen = (fn) => { after = fn; $("modal-buttons").firstChild.click(); };
    const reopen = () => closeThen(async () => {});
    if (site.hosting) body.append(el("div", { class: "pub-live" }, icon("browser"), el("span", { text: t("ide.pub.live") }), el("a", { href: "#", text: site.hosting.url, onclick: (e) => { e.preventDefault(); api("/api/open", { url: site.hosting.url }).catch(() => {}); } }),
      el("span", { class: "muted small", text: `${acc[site.hosting.provider].name} · ${new Date(site.hosting.at).toLocaleString()}` })));
    body.append(el("div", { class: "pub-sec", text: t("ide.pub.where") }));
    const cards = el("div", { class: "pub-cards" });
    const drawCards = () => {
      clear(cards);
      for (const p of PUB.hosting) {
        const a = acc[p];
        cards.append(el("div", { class: `pub-card${chosen === p ? " on" : ""}`, onclick: () => { chosen = p; drawCards(); } },
          el("div", { class: "name" }, el("span", { text: a.name }), el("input", { type: "radio", name: "pub-host", checked: chosen === p, "aria-label": a.name })),
          el("div", { class: "muted small", text: t(`ide.pub.about.${p}`) }),
          a.connected ? el("div", { class: "who", text: t("ide.acc.as", { who: a.label }) }) : el("div", { class: "row" }, el("button", { class: "ghost", text: t("ide.acc.connect"), "data-tip": "tip.ide.acc.connect", onclick: (e) => { e.stopPropagation(); closeThen(() => connectAccount(a)); } }))));
      }
    };
    drawCards();
    body.append(cards);
    body.append(el("div", { class: "pub-sec", text: t("ide.pub.services") }), el("p", { class: "pub-note", text: t("ide.pub.services.note") }));
    const svc = el("div", { class: "pub-cards" });
    for (const p of [...PUB.database, ...PUB.redis]) {
      const a = acc[p];
      const have = site.services.find((x) => x.service === p);
      const run = async (instant) => {
        log.hidden = false;
        try {
          const job = await followJob(await api("/api/sites/service", { folder, provider: p, instant }), log);
          if (job.status === "done") { output(job.lines[job.lines.length - 1]); reopen(); }
        } catch (err) { log.hidden = false; log.textContent += `\n${explain(err)}`; }
      };
      const card = el("div", { class: "pub-card" }, el("div", { class: "name" }, el("span", { text: a.name }), el("span", { class: "muted small", text: t(`ide.pub.kind.${a.kind}`) })), el("div", { class: "muted small", text: t(`ide.pub.about.${p}`) }));
      if (have) {
        card.append(el("div", { class: "who", text: t("ide.pub.has", { vars: have.vars.join(", ") }) }));
        if (have.mode === "instant") card.append(el("div", { class: "small warn", text: t("ide.pub.temporary", { date: have.expiresAt ? new Date(have.expiresAt).toLocaleString() : "72h" }) }),
          el("div", { class: "row" }, el("button", { class: "primary", text: t("ide.pub.claim"), "data-tip": "tip.ide.pub.claim", onclick: () => (p === "neon" ? api("/api/sites/claim", { folder }) : have.claimUrl ? api("/api/open", { url: have.claimUrl }) : Promise.resolve()).catch((err) => output(explain(err))) })));
      } else {
        const row = el("div", { class: "row" });
        if (a.connected) row.append(el("button", { class: "ghost", text: t("ide.pub.create"), "data-tip": "tip.ide.pub.create", onclick: () => run(false) }));
        else row.append(el("button", { class: "ghost", text: t("ide.acc.connect"), "data-tip": "tip.ide.acc.connect", onclick: () => closeThen(() => connectAccount(a)) }));
        if (a.instant) row.append(el("button", { class: "ghost", text: t("ide.pub.instant"), "data-tip": "tip.ide.pub.instant", onclick: () => run(true) }));
        card.append(a.connected ? el("div", { class: "who", text: t("ide.acc.as", { who: a.label }) }) : el("span"), row);
      }
      svc.append(card);
    }
    body.append(svc, log, el("p", { class: "pub-note", text: t("ide.pub.privacy") }));
    const go = await modal(t("ide.pub.title"), body, [{ label: t("ide.close"), ghost: true, value: false }, { label: site.hosting ? t("ide.pub.update") : t("ide.pub.go"), value: () => chosen }]);
    if (after) { await after(); return openPublish(); }
    if (!go) return;
    if (!acc[go].connected) { if (!(await connectAccount(acc[go]))) return; }
    const plog = el("div", { class: "pub-log" });
    const result = el("div");
    const done = modal(t("ide.pub.title"), [el("p", { class: "muted small", text: t("ide.pub.working", { name: acc[go].name }) }), plog, result], [{ label: t("ide.close"), value: null }]);
    try {
      const job = await followJob(await api("/api/sites/publish", { folder, provider: go }), plog);
      if (job.status === "done" && job.result && job.result.url) {
        const url = job.result.url;
        result.append(el("div", { class: "pub-live" }, el("span", { text: t("ide.pub.done") }), el("a", { href: "#", text: url, onclick: (e) => { e.preventDefault(); api("/api/open", { url }).catch(() => {}); } }),
          el("button", { class: "ghost", text: t("ide.pub.copy"), "data-tip": "tip.ide.pub.copy", onclick: () => navigator.clipboard && navigator.clipboard.writeText(url) })));
        output(`${t("ide.pub.done")} ${url}`);
      } else result.append(el("p", { class: "small warn", text: explain(job.error || "") }));
    } catch (err) { result.append(el("p", { class: "small warn", text: explain(err) })); }
    await done;
  }
  $("publish-btn").addEventListener("click", openPublish);

  // ---- models, folder, mode, limits ---------------------------------------------------------------------
  async function loadModels() {
    const r = await api("/api/chat/models");
    models = [
      ...r.own.map((m) => ({ ...m, key: `own:${m.model}`, label: m.name, own: true, paid: false })),
      ...r.network.map((m) => ({ ...m, key: `net:${m.model}`, label: m.name, own: false, paid: false })),
      ...r.paid.map((m) => ({ ...m, model: m.id, key: `paid:${m.id}`, label: m.name, own: false, paid: true })),
    ].filter((m) => (m.tasks || ["chat"]).includes("chat") || m.paid);
    const sel = clear($("model"));
    const groups = [["chat.group.own", models.filter((m) => m.own)], ["chat.group.network", models.filter((m) => !m.own && !m.paid)], ["chat.group.paid", models.filter((m) => m.paid)]];
    for (const [label, list] of groups) {
      if (!list.length) continue;
      const g = el("optgroup", { label: t(label) });
      for (const m of list) g.append(el("option", { value: m.key, disabled: m.available === false, text: m.available === false ? `${m.label} · ${t("ide.model.unavailable")}` : m.label }));
      sel.append(g);
    }
    if (!models.length) sel.append(el("option", { value: "", text: t("ide.model.none") }));
    const keep = store.get("model", "");
    const first = models.find((m) => m.available !== false && m.key === keep) || models.find((m) => m.available !== false && m.own) || models.find((m) => m.available !== false);
    if (first) sel.value = first.key;
    renderStatusModel();
  }
  const chosenModel = () => models.find((m) => m.key === $("model").value && m.available !== false) || null;
  function renderStatusModel() { const m = chosenModel(); $("sb-model").textContent = m ? m.label : t("ide.model.none"); }
  $("model").addEventListener("change", () => { store.set("model", $("model").value); renderStatusModel(); });
  $("sb-model").addEventListener("click", () => { layoutState.agentOpen = true; layout(); $("model").focus(); });
  async function loadFolders() {
    const r = await api("/api/projects");
    const sel = clear($("folder"));
    for (const f of r.folders) sel.append(el("option", { value: f, text: f }));
    if (!r.folders.length) sel.append(el("option", { value: "", text: t("ide.folder.none") }));
    // No folder at all: say so in the middle of the page too, not only in the list at the top.
    $("welcome-nofolder").hidden = r.folders.length > 0 && !!sel.value;
    $("welcome-folder").hidden = !$("welcome-nofolder").hidden;
    const want = BP.folder || store.get("folder", "");
    sel.value = r.folders.includes(want) ? want : r.folders[0] || "";
    return r;
  }
  async function setFolder(f) {
    // Unsaved changes are kept with the folder's work, and come back with it; only those too large are asked about.
    if (!saveWork() && tabs.some(isDirty) && !(await confirmBox(t("ide.unsaved"), t("ide.unsaved.all"), t("ide.discard"), true))) { $("folder").value = folder; return; }
    restoring = true;
    preferAgent = (savedWork(f) || {}).agent || null;
    for (const tab of [...tabs]) closeTab(tab, true);
    folder = f;
    store.set("folder", f);
    $("folder-name").textContent = f ? folderLabel(f) : t("ide.folder.none");
    // No folder yet: the page says plainly to choose the one to work on, and how.
    $("welcome-nofolder").hidden = !!f;
    $("welcome-folder").hidden = !f;
    $("tree-title").textContent = f ? folderLabel(f) : "";
    $("palette-label").textContent = f ? `${folderLabel(f)} — ${t("ide.palette.hint", { keys: `${MOD}⇧P` })}` : t("ide.palette");
    session = null;
    cursor = 0; renderAgent.live = false;
    clear($("agent-log"));
    opened.clear();
    opened.add(".");
    treeCache.clear();
    await refreshGit();
    refreshTree();
    if (terminal && terminal.folderChanged) terminal.folderChanged(f);
    if (quick) quick.refreshSkills();
    try { await refreshAgents(); } finally { restoreWork(f).catch(() => {}); }
  }
  $("folder").addEventListener("change", () => setFolder($("folder").value));
  const MODES = ["ask", "edits", "auto"];
  function renderModeHint() {
    const mode = $("mode").value;
    $("mode-hint").textContent = mode === "auto" ? t("ide.mode.auto.on", { keys: "⇧Tab" }) : t(`pj.mode.${mode}.hint`);
    $("mode-hint").classList.toggle("auto", mode === "auto");
    $("sb-mode").textContent = t(`pj.mode.${mode}`);
    $("sb-mode").classList.toggle("auto", mode === "auto");
  }
  async function setMode(mode) {
    const prev = $("mode").value;
    $("mode").value = mode;
    renderModeHint();
    if (!session) return;
    try { await api("/api/projects/mode", { id: session.id, mode, remoteConfirmed: mode === "auto" && session.leaves ? await remoteOk(true) : undefined }); }
    catch (err) { $("mode").value = prev; renderModeHint(); output(explain(err)); }
  }
  const cycleMode = () => setMode(MODES[(MODES.indexOf($("mode").value) + 1) % MODES.length]);
  $("mode").addEventListener("change", () => setMode($("mode").value));
  $("sb-mode").addEventListener("click", cycleMode);
  /** Content that leaves this computer: the person says yes once, knowing it. */
  async function remoteOk(auto) {
    return !!(await confirmBox(t("ide.remote.title"), t(auto ? "pj.auto.confirm" : "pj.remote"), t("pj.yes")));
  }
  const limitsExplained = () => el("dl", {}, el("dt", { text: t("ide.limits.why.title") }), el("dd", { text: t("ide.limits.why") }), el("dt", { text: t("ide.limits.not.title") }), el("dd", { text: t("ide.limits.not") }), el("dt", { text: t("ide.limits.auto.title") }), el("dd", { text: t("ide.limits.auto") }));
  async function editLimits() {
    // Before an agent exists there is nothing to change yet, but the explanation is useful already.
    if (!session) {
      await modal(t("pj.limits"), [el("p", { text: t("ide.limits.intro") }), ...["steps", "minutes", "credits"].map((k) => el("p", { class: "muted small", text: t(`ide.limits.${k}.what`) })), limitsExplained(), el("p", { class: "muted small", text: t("ide.agent.none") })], [{ label: t("ide.ok"), value: null }]);
      return;
    }
    const field = (k) => {
      const input = el("input", { type: "number", min: k === "credits" ? 0 : 1, step: "1", value: session.limits[k] });
      return { k, input, block: el("div", {}, el("label", { class: "row" }, el("strong", { text: t(`pj.limit.${k}`) }), input, el("span", { class: "muted small", text: t("ide.limits.auto_value", { n: session.autoLimits[k] }) })), el("p", { class: "muted small", text: t(`ide.limits.${k}.what`) })) };
    };
    const fields = ["steps", "minutes", "credits"].map(field);
    const body = [el("p", { text: t("ide.limits.intro") }), ...fields.map((f) => f.block), limitsExplained()];
    const choice = await modal(t("pj.limits"), body, [{ label: t("pj.no"), ghost: true, value: null }, { label: t("ide.limits.reset"), ghost: true, value: "auto" }, { label: t("pj.limits.save"), value: "save" }]);
    try {
      if (choice === "auto") session = await api("/api/projects/limits", { id: session.id, auto: true });
      if (choice === "save") session = await api("/api/projects/limits", { id: session.id, limits: Object.fromEntries(fields.map((f) => [f.k, Number(f.input.value)])) });
      renderAgent(session);
    } catch (err) { output(explain(err)); }
  }
  $("limit-edit").addEventListener("click", editLimits);

  // ---- agents ---------------------------------------------------------------------------------------
  let agentList = [];
  async function refreshAgents() {
    const r = await api("/api/projects");
    agentList = (r.sessions || []).filter((s) => s.folder === folder).sort((x, y) => y.updated - x.updated);
    drawAgents();
    if (!session && agentList.length) {
      const want = preferAgent && agentList.some((a) => a.id === preferAgent) ? preferAgent : agentList[0].id;
      preferAgent = null;
      selectAgent(want);
    }
    $("agents-toggle").textContent = session ? session.title || t("ide.agent.untitled") : "";
  }
  function drawAgents() {
    const q = $("agents-q").value.trim().toLowerCase();
    const list = clear($("agents-list"));
    for (const a of agentList.filter((x) => !q || (x.title || "").toLowerCase().includes(q))) {
      list.append(el("li", { class: session && a.id === session.id ? "on" : "", title: a.title || "", onclick: () => selectAgent(a.id) },
        el("span", { class: "name grow", text: a.title || t("ide.agent.untitled") }), el("span", { class: "muted small", text: t(`pj.status.${a.status}`).replace(/[.…]$/, "") })));
    }
  }
  $("agents-q").addEventListener("input", drawAgents);
  async function selectAgent(id) {
    session = await api("/api/projects/state", { id, after: 0 });
    cursor = 0; renderAgent.live = false;
    clear($("agent-log"));
    $("mode").value = session.mode;
    renderModeHint();
    renderAgent(session);
    drawAgents();
  }
  async function newAgent() {
    const m = chosenModel();
    if (!folder) return output(t("pj.err.project_folder_not_authorised"));
    if (!m) return output(t("pj.err.project_needs_model"));
    const leaves = !m.own;
    let remoteConfirmed;
    if (leaves) { remoteConfirmed = await remoteOk($("mode").value === "auto"); if (!remoteConfirmed) return null; }
    try {
      session = await api("/api/projects/open", { folder, model: m.model, modelName: m.label, paid: m.paid, placement: m.own ? "mine" : "auto", mode: $("mode").value, remoteConfirmed });
      cursor = 0; renderAgent.live = false;
      clear($("agent-log"));
      renderAgent(session);
      await refreshAgents();
      layoutState.agentOpen = true;
      layout();
      $("prompt").focus();
      return session;
    } catch (err) { output(explain(err)); return null; }
  }
  $("agent-new").addEventListener("click", newAgent);

  const STATUS_BUSY = new Set(["running", "waiting", "paused", "limit"]);
  function renderAgent(v) {
    if (!v) return;
    session = { ...session, ...v };
    const log = $("agent-log");
    for (const e of v.events || []) {
      if (e.n < cursor) continue;
      cursor = e.n + 1;
      if (!layoutState.agentOpen && !PHONE) $("toggle-agent").classList.add("news");
      // Pieces of output of the same command go into one block: thousands of small blocks slow the page.
      const last = log.lastElementChild;
      if (e.kind === "output" && last && last.classList.contains("output") && last.textContent.length < 200000) last.textContent += e.text;
      else log.append(eventNode(e));
      if (e.kind === "output") { output(e.text); if (terminal && terminal.agentOutput) terminal.agentOutput(e.text); }
      if (e.kind === "action" && e.action === "run") { output(`$ ${e.text}`); if (terminal && terminal.runVisible) terminal.runVisible(e.text); setTimeout(refreshPorts, 2500); }
      if (e.kind === "notice" && (e.code === "command_ended" || e.code === "command_timeout") && terminal && terminal.agentDone) terminal.agentDone(e.text);
      if (e.kind === "preview" && e.url && renderAgent.live) { if (!pv.open) previewShow(true); previewLoad(e.url, e.text); }
    }
    // Events already there when the page opened are history: only new previews open the pane.
    renderAgent.live = true;
    log.scrollTop = log.scrollHeight;
    $("agent-status").textContent = `${t(`pj.status.${v.status}`)}  ·  ${t("pj.used", { steps: v.used.steps, minutes: v.used.minutes, credits: Math.round(v.used.credits * 100) / 100 })}  ·  ${t("ide.limits.short", { steps: v.limits.steps, minutes: v.limits.minutes, credits: v.limits.credits || "—" })}`;
    const nowBusy = STATUS_BUSY.has(v.status);
    if (quick && renderAgent.wasBusy && !nowBusy) setTimeout(() => quick.idle(), 0);
    renderAgent.wasBusy = nowBusy;
    $("agent-stop").hidden = !STATUS_BUSY.has(v.status);
    $("agent-send").hidden = STATUS_BUSY.has(v.status);
    $("agent-undo").hidden = !v.canUndo;
    $("agent-limit").hidden = v.status !== "limit";
    if (v.status === "limit") $("agent-limit-text").textContent = t("ide.limit.text", { steps: v.limits.steps, minutes: v.limits.minutes, credits: v.limits.credits || "—" });
    renderPending(v.pending);
    const ch = clear($("agent-changes"));
    if (v.changes && v.changes.length) {
      ch.append(el("div", { class: "sub-head", text: t("pj.tab.changes") }));
      for (const c of v.changes) ch.append(el("div", { class: "row" }, fileIcon(c.path.split("/").pop(), false), el("a", { href: "#", text: c.path, onclick: (e) => { e.preventDefault(); reviewAgentChange(c.path); } })));
    }
    $("agents-toggle").textContent = v.title || t("ide.agent.untitled");
    for (const tab of tabs) if (!isDirty(tab) && v.changes && v.changes.some((c) => c.path === tab.path)) reloadTab(tab).catch(() => {});
  }
  function eventNode(e) {
    if (e.kind === "user") return el("div", { class: "ev user", text: e.text });
    if (e.kind === "assistant") return el("div", { class: "ev", text: e.text });
    if (e.kind === "output") return el("div", { class: "ev output", text: e.text });
    if (e.kind === "action") return el("div", { class: "ev action" }, icon(e.action === "run" || e.action === "serve" ? "terminal" : e.action === "search" ? "search" : e.action === "look" || e.action === "screenshot" ? "eye" : e.action === "click" || e.action === "type" || e.action === "scroll" ? "pointer" : "files"), el("span", { text: `${t(`pj.act.${e.action}`)} ${e.path || e.text || ""}` }));
    if (e.kind === "preview") return el("div", { class: "ev action" }, icon("browser"), el("a", { href: "#", text: `${t("pj.act.preview")} ${e.text || e.url}`, onclick: (ev) => { ev.preventDefault(); previewShow(true); previewLoad(e.url, e.text); } }));
    if (e.kind === "image") return el("div", { class: "ev action shot" }, el("div", { class: "row" }, icon("eye"), el("span", { text: `${t("pj.act.screenshot")} ${e.text || ""}` })), e.image ? el("img", { src: e.image, alt: "", onclick: (ev) => ev.currentTarget.classList.toggle("big") }) : el("span"));
    if (e.kind === "error") return el("div", { class: "ev error", text: `${explain(e.code)}${e.text ? `\n${e.text}` : ""}` });
    const key = `pj.note.${e.code}`;
    return el("div", { class: "ev notice", text: t(key, { code: e.text }) });
  }
  let shownPending = null;
  function renderPending(p) {
    const box = $("agent-pending");
    if (!p) { box.hidden = true; shownPending = null; return; }
    if (shownPending === p.id) return;
    shownPending = p.id;
    clear(box);
    box.hidden = false;
    const answer = async (approved) => { try { renderAgent(await api("/api/projects/approve", { id: session.id, action: p.id, approved })); } catch (err) { output(explain(err)); } closeReview(); };
    if (p.type === "write") {
      box.append(el("strong", { text: t("pj.ask.write", { path: p.path }) }));
      box.append(el("div", { class: "row" }, el("button", { class: "ghost", "data-tip": "tip.ide.review.open", text: t("ide.review.open"), onclick: () => showReview({ title: t("pj.ask.write", { path: p.path }), before: p.before, after: p.after, path: p.path, pieces: false, acceptLabel: t("pj.approve"), rejectLabel: t("pj.refuse"), accept: () => answer(true), reject: () => answer(false) }) })));
      if (monaco && p.before !== undefined) showReview({ title: t("pj.ask.write", { path: p.path }), before: p.before, after: p.after, path: p.path, pieces: false, acceptLabel: t("pj.approve"), rejectLabel: t("pj.refuse"), accept: () => answer(true), reject: () => answer(false) });
    } else if (p.type === "tool") {
      // A tool of an integration: which one, and with what.
      box.append(el("strong", { text: t("pj.ask.tool", { tool: p.tool }) }), el("pre", { class: "qc-pre small", text: p.args || "{}" }));
    } else {
      box.append(el("strong", { text: t("pj.ask.command") }), el("code", { text: p.command }), el("p", { class: "muted small", text: `${t("pj.ask.cwd", { cwd: p.cwd })} · ${t("pj.where.computer")}` }));
      if (p.risk) box.append(el("p", { class: "small", text: t(`pj.risk.${p.risk}`) }));
    }
    box.append(el("div", { class: "row" }, el("button", { class: "primary", "data-tip": "tip.pj.approve", text: t("pj.approve"), onclick: () => answer(true) }), el("button", { class: "ghost", "data-tip": "tip.pj.refuse", text: t("pj.refuse"), onclick: () => answer(false) })));
  }

  /** @-mentions: typing @ suggests files of the folder. */
  let mentionTimer = null, mentionSel = 0, mentionItems = [];
  function mentionQuery() {
    const ta = $("prompt");
    const before = ta.value.slice(0, ta.selectionStart);
    const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
    return m ? m[1] : null;
  }
  function drawMentions() {
    const box = clear($("mention"));
    box.hidden = !mentionItems.length;
    mentionItems.forEach((p, i) => box.append(el("li", { class: i === mentionSel ? "on" : "", onmousedown: (e) => { e.preventDefault(); insertMention(p); } }, fileIcon(p.split("/").pop(), false), el("span", { class: "name", text: p }))));
  }
  function insertMention(path) {
    const ta = $("prompt");
    const before = ta.value.slice(0, ta.selectionStart).replace(/@([^\s@]*)$/, `@${path} `);
    ta.value = before + ta.value.slice(ta.selectionStart);
    ta.selectionStart = ta.selectionEnd = before.length;
    mentionItems = [];
    drawMentions();
    ta.focus();
  }
  $("prompt").addEventListener("input", () => {
    const q = mentionQuery();
    clearTimeout(mentionTimer);
    if (q === null || !folder) { mentionItems = []; drawMentions(); return; }
    mentionTimer = setTimeout(async () => {
      try { mentionItems = q ? (await api("/api/ws/search", { folder, query: q, names: true })).results.slice(0, 12).map((r) => r.path) : tabs.map((x) => x.path).slice(0, 12); } catch { mentionItems = []; }
      mentionSel = 0;
      drawMentions();
    }, 120);
  });
  $("prompt").addEventListener("keydown", (e) => {
    if (mentionItems.length) {
      if (e.key === "ArrowDown") { mentionSel = Math.min(mentionItems.length - 1, mentionSel + 1); drawMentions(); e.preventDefault(); return; }
      if (e.key === "ArrowUp") { mentionSel = Math.max(0, mentionSel - 1); drawMentions(); e.preventDefault(); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); insertMention(mentionItems[mentionSel]); return; }
      if (e.key === "Escape") { e.preventDefault(); mentionItems = []; drawMentions(); return; }
    }
    // Enter, Esc and the other keys of the box: the quick commands (quick.js). Without them, Enter sends.
    if (!quick && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  async function send() {
    if (quick) return quick.submit();
    const text = $("prompt").value.trim();
    if (!text) return;
    if (!session && !(await newAgent())) return;
    try {
      $("prompt").value = "";
      renderAgent(await api("/api/projects/send", { id: session.id, text }));
    } catch (err) { $("prompt").value = text; output(explain(err)); }
  }
  $("agent-send").addEventListener("click", send);
  $("agent-stop").addEventListener("click", async () => { try { renderAgent(await api("/api/projects/stop", { id: session.id })); } catch (err) { output(explain(err)); } });
  $("limit-stop").addEventListener("click", async () => { try { renderAgent(await api("/api/projects/stop", { id: session.id })); } catch (err) { output(explain(err)); } });
  $("limit-go").addEventListener("click", async () => { try { renderAgent(await api("/api/projects/continue", { id: session.id })); } catch (err) { output(explain(err)); } });
  $("agent-undo").addEventListener("click", async () => {
    if (!(await confirmBox(t("pj.undo"), t("ide.undo.confirm"), t("pj.undo"), true))) return;
    try { renderAgent(await api("/api/projects/undo", { id: session.id })); for (const tab of tabs) if (!isDirty(tab)) reloadTab(tab).catch(() => {}); refreshTree(); } catch (err) { output(explain(err)); }
  });

  // ---- Extensions (Open VSX, declarative parts only) and Integrations (MCP servers for the agent) ------------
  let extTab = "market";
  let extThemes = [];
  let extTimer = null;
  const fmtCount = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
  /** JSON with comments, as extensions write their files. */
  const jsonc = (text) => JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || "").replace(/,(\s*[}\]])/g, "$1"));
  function extensionsOpened() {
    for (const b of document.querySelectorAll("[data-ext-tab]")) b.classList.toggle("on", b.dataset.extTab === extTab);
    $("ext-q").placeholder = t(extTab === "mcp" ? "ide.ext.mcp.search" : "ide.ext.search");
    loadExtTab();
  }
  for (const b of document.querySelectorAll("[data-ext-tab]")) b.addEventListener("click", () => { extTab = b.dataset.extTab; extensionsOpened(); });
  $("ext-q").addEventListener("input", () => { clearTimeout(extTimer); extTimer = setTimeout(loadExtTab, 350); });
  const extInfo = (text) => { $("ext-info").textContent = text || ""; };
  async function loadExtTab() {
    const ul = clear($("ext-list"));
    const q = $("ext-q").value.trim();
    extInfo(t("ide.ext.loading"));
    try {
      if (extTab === "market") {
        const [r, inst] = await Promise.all([api("/api/extensions/search", { query: q }), api("/api/extensions/installed")]);
        const have = new Map(inst.extensions.map((e) => [e.id, e]));
        extInfo(r.results.length ? "" : t("ide.ext.none"));
        for (const e of r.results) ul.append(extRow(e, have.has(e.id)));
      } else if (extTab === "mcp") {
        const [r, inst] = await Promise.all([api("/api/mcp/search", { query: q }), api("/api/mcp")]);
        extInfo(r.servers.length ? t("ide.ext.mcp.hint") : t("ide.ext.none"));
        for (const sv of r.servers) ul.append(mcpRow(sv, inst.integrations.some((i) => sv.name.split("/").pop().toLowerCase().startsWith(i.name))));
      } else {
        const [inst, mcp] = await Promise.all([api("/api/extensions/installed"), api("/api/mcp")]);
        extInfo(inst.extensions.length || mcp.integrations.length ? "" : t("ide.ext.installed.none"));
        if (inst.extensions.length) ul.append(el("li", { class: "sub-head", text: t("ide.extensions") }));
        for (const e of inst.extensions) ul.append(extRow({ ...e, installedEntry: e }, true));
        if (mcp.integrations.length) ul.append(el("li", { class: "sub-head", text: t("ide.ext.mcp") }));
        for (const i of mcp.integrations) ul.append(integrationRow(i));
      }
    } catch (err) { extInfo(explain(err)); }
  }
  const kinds = (c) => [c.themes && c.themes.length ? t("ide.ext.k.theme") : "", c.iconThemes && c.iconThemes.length ? t("ide.ext.k.icons") : "", c.snippets && c.snippets.length ? t("ide.ext.k.snippets") : "", c.grammars && c.grammars.length ? t("ide.ext.k.grammar") : ""].filter(Boolean).join(" · ");
  function extRow(e, installed) {
    const icon = e.installedEntry ? (e.icon ? `${BASE}user-extensions/${encodeURIComponent(e.id)}/${e.icon}` : null) : e.icon ? `${BASE}ext-icon?u=${encodeURIComponent(e.icon)}` : null;
    const btn = el("button", { class: installed ? "ghost small" : "primary small", "data-tip": installed ? "tip.ide.ext.uninstall" : "tip.ide.ext.install", text: t(installed ? "ide.ext.uninstall" : "ide.ext.install") });
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      btn.disabled = true;
      btn.textContent = t(installed ? "ide.ext.removing" : "ide.ext.installing");
      try {
        let msg;
        if (installed) { await api("/api/extensions/uninstall", { id: e.id }); msg = t("ide.ext.removed", { name: e.displayName }); }
        else {
          const r = await api("/api/extensions/install", { id: e.id });
          msg = `${t("ide.ext.installed.ok", { name: r.displayName, what: kinds(r.contributes) || "—" })}${r.hasCode ? ` ${t("ide.ext.code.skipped")}` : ""}`;
        }
        await applyContributions();
        await loadExtTab();
        extInfo(msg);
      } catch (err) {
        const code = String(err.message).split(":")[0];
        extInfo(t(`ide.err.${code}`) !== `ide.err.${code}` ? t(`ide.err.${code}`) : explain(err));
        btn.disabled = false;
        btn.textContent = t(installed ? "ide.ext.uninstall" : "ide.ext.install");
      }
    });
    return el("li", { class: "ext-row", title: e.description || "" },
      icon ? el("img", { class: "ext-icon", src: icon, alt: "", loading: "lazy" }) : el("span", { class: "ext-icon blank" }, codicon("extensions")),
      el("div", { class: "ext-body" },
        el("div", { class: "ext-title" }, el("strong", { text: e.displayName }), e.version ? el("span", { class: "muted small", text: ` v${e.version}` }) : null),
        el("div", { class: "ext-desc", text: e.description || "" }),
        el("div", { class: "ext-meta" }, el("span", { class: "muted small", text: e.publisher || e.namespace || "" }), e.downloads ? el("span", { class: "muted small" }, codicon("cloud-download"), ` ${fmtCount(e.downloads)}`) : null, e.contributes ? el("span", { class: "muted small", text: kinds(e.contributes) }) : null, el("span", { class: "grow" }), btn)));
  }
  function mcpRow(sv, added) {
    const btn = el("button", { class: added ? "ghost small" : "primary small", "data-tip": "tip.ide.ext.mcp.add", text: t(added ? "ide.ext.mcp.added" : "ide.ext.mcp.add") });
    btn.addEventListener("click", (ev) => { ev.stopPropagation(); addIntegrationDialog(sv); });
    const how = [sv.packages.length ? sv.packages.map((p) => p.registryType).join("/") : "", sv.remotes.length ? t("ide.ext.mcp.remote") : ""].filter(Boolean).join(" · ");
    return el("li", { class: "ext-row" }, el("span", { class: "ext-icon blank" }, codicon("plug")),
      el("div", { class: "ext-body" }, el("div", { class: "ext-title" }, el("strong", { text: sv.title }), el("span", { class: "muted small", text: ` ${sv.name}` })), el("div", { class: "ext-desc", text: sv.description }),
        el("div", { class: "ext-meta" }, el("span", { class: "muted small", text: how }), el("span", { class: "grow" }), btn)));
  }
  /** Adding an integration: how to run it, and the keys it needs, typed by the person here. */
  async function addIntegrationDialog(sv) {
    const ways = [...sv.packages.map((p, i) => ({ value: `package:${i}`, label: `${p.registryType}: ${p.identifier}`, vars: p.env })), ...sv.remotes.map((r, i) => ({ value: `remote:${i}`, label: `${t("ide.ext.mcp.remote")}: ${r.url}`, vars: r.headers }))];
    const sel = el("select", {}, ...ways.map((w) => el("option", { value: w.value, text: w.label })));
    const fields = el("div", { class: "mcp-fields" });
    const inputs = new Map();
    const draw = () => {
      clear(fields); inputs.clear();
      const w = ways.find((x) => x.value === sel.value);
      for (const v of w.vars) {
        const input = el("input", { type: v.secret ? "password" : "text", autocomplete: "off", placeholder: v.required ? t("ide.ext.mcp.required") : t("ide.ext.mcp.optional") });
        inputs.set(v.name, input);
        fields.append(el("label", { class: "mcp-field" }, el("span", { text: v.name }), el("span", { class: "muted small", text: v.description }), input));
      }
      if (!w.vars.length) fields.append(el("p", { class: "muted small", text: t("ide.ext.mcp.nokeys") }));
    };
    sel.addEventListener("change", draw);
    draw();
    const ok = await modal(t("ide.ext.mcp.add.title", { name: sv.title }), [el("p", { class: "muted small", text: sv.description }), el("label", { class: "mcp-field" }, el("span", { text: t("ide.ext.mcp.how") }), sel), fields, el("p", { class: "muted small", text: t("ide.ext.mcp.privacy") })], [{ label: t("pj.no"), ghost: true, value: false }, { label: t("ide.ext.mcp.add"), value: true }]);
    if (!ok) return;
    try {
      const values = Object.fromEntries([...inputs].map(([k, i]) => [k, i.value]));
      const r = await api("/api/mcp/add", { server: sv, use: sel.value, values });
      extInfo(t("ide.ext.mcp.added.ok", { name: r.title }));
      loadExtTab();
    } catch (err) { extInfo(explain(err)); }
  }
  function integrationRow(i) {
    const on = el("input", { type: "checkbox", checked: i.enabled, "data-tip": "tip.ide.ext.mcp.enabled" });
    const ask = el("input", { type: "checkbox", checked: i.ask, "data-tip": "tip.ide.ext.mcp.ask" });
    const upd = async (b) => { try { await api("/api/mcp/update", { name: i.name, ...b }); } catch (err) { extInfo(explain(err)); } };
    on.addEventListener("change", () => upd({ enabled: on.checked }));
    ask.addEventListener("change", () => upd({ ask: ask.checked }));
    const test = el("button", { class: "ghost small", "data-tip": "tip.ide.ext.mcp.test", text: t("ide.ext.mcp.test") });
    test.addEventListener("click", async () => { test.disabled = true; extInfo(t("ide.ext.loading")); try { const r = await api("/api/mcp/test", { name: i.name }); extInfo(t("ide.ext.mcp.tools", { name: i.title, n: r.tools.length, list: r.tools.slice(0, 8).map((x) => x.name).join(", ") })); } catch (err) { extInfo(explain(err)); } test.disabled = false; });
    const del = el("button", { class: "ghost small", "data-tip": "tip.ide.ext.mcp.remove", text: t("ide.ext.uninstall") });
    del.addEventListener("click", async () => { if (await confirmBox(t("ide.ext.mcp.remove"), i.title, t("ide.ext.uninstall"), true)) { await upd({ remove: true }); loadExtTab(); } });
    return el("li", { class: "ext-row" }, el("span", { class: "ext-icon blank" }, codicon("plug")),
      el("div", { class: "ext-body" }, el("div", { class: "ext-title" }, el("strong", { text: i.title }), el("span", { class: "muted small", text: ` ${i.name}` })),
        el("div", { class: "ext-desc muted small", text: i.command || i.url || "" }),
        el("div", { class: "ext-meta" }, el("label", { class: "small" }, on, ` ${t("ide.ext.mcp.on")}`), el("label", { class: "small" }, ask, ` ${t("ide.ext.mcp.askeach")}`), el("span", { class: "grow" }), test, del)));
  }

  // ---- what the installed extensions declare, applied to the editor ---------------------------------------
  const appliedLangs = new Set();
  const snippetProviders = [];
  let textmate = null;
  /** A UMD script while Monaco's AMD loader is on the page: loaded as a plain global. */
  const plainScript = (src) => new Promise((resolve, reject) => {
    const define = window.define;
    window.define = undefined;
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => { window.define = define; resolve(); };
    s.onerror = () => { window.define = define; reject(new Error("script")); };
    document.head.appendChild(s);
  });
  async function textmateRegistry(grammars) {
    if (textmate) return textmate;
    await plainScript(`${BASE}vendor/vscode-oniguruma.js`);
    await plainScript(`${BASE}vendor/vscode-textmate.js`);
    await window.onig.loadWASM(await fetch(`${BASE}vendor/onig.wasm`, { credentials: "same-origin" }).then((r) => r.arrayBuffer()));
    const byScope = new Map(grammars.map((g) => [g.scopeName, g]));
    const vsctm = window.vscodetextmate;
    textmate = {
      vsctm,
      byScope,
      registry: new vsctm.Registry({
        onigLib: Promise.resolve({ createOnigScanner: (p) => new window.onig.OnigScanner(p), createOnigString: (str) => new window.onig.OnigString(str) }),
        loadGrammar: async (scope) => { const g = byScope.get(scope); if (!g) return null; const text = await fetch(g.url, { credentials: "same-origin" }).then((r) => r.text()); return vsctm.parseRawGrammar(text, g.url); },
      }),
    };
    return textmate;
  }
  class TmState { constructor(rule) { this.rule = rule; } clone() { return new TmState(this.rule); } equals(o) { return !!o && (o.rule === this.rule || (this.rule && this.rule.equals && this.rule.equals(o.rule))); } }
  async function applyContributions() {
    const c = await api("/api/extensions/contributions");
    const known = new Set(monaco.languages.getLanguages().map((l) => l.id));
    // New languages: their files, names and brackets; their colours from their grammar (VS Code's engine).
    for (const l of c.languages) {
      if (known.has(l.id) || appliedLangs.has(l.id)) continue;
      appliedLangs.add(l.id);
      monaco.languages.register({ id: l.id, extensions: (l.extensions || []), filenames: l.filenames || [], aliases: l.aliases || [] });
      if (l.configuration) fetch(l.configuration, { credentials: "same-origin" }).then((r) => r.text()).then((text) => {
        const conf = jsonc(text);
        const pairs = (list) => (list || []).map((p) => (Array.isArray(p) ? p : [p.open, p.close])).filter((p) => p[0] && p[1]);
        monaco.languages.setLanguageConfiguration(l.id, { comments: conf.comments, brackets: pairs(conf.brackets), autoClosingPairs: pairs(conf.autoClosingPairs).map(([open, close]) => ({ open, close })), surroundingPairs: pairs(conf.surroundingPairs).map(([open, close]) => ({ open, close })) });
      }).catch(() => {});
      const g = c.grammars.find((x) => x.language === l.id);
      if (g) monaco.languages.onLanguage(l.id, async () => {
        try {
          const tm = await textmateRegistry(c.grammars);
          const grammar = await tm.registry.loadGrammar(g.scopeName);
          if (!grammar) return;
          monaco.languages.setTokensProvider(l.id, {
            getInitialState: () => new TmState(tm.vsctm.INITIAL),
            tokenize: (line, state) => { const r = grammar.tokenizeLine(line, state.rule); return { endState: new TmState(r.ruleStack), tokens: r.tokens.map((x) => ({ startIndex: x.startIndex, scopes: x.scopes[x.scopes.length - 1] })) }; },
          });
        } catch (err) { output(`${t("ide.ext.apply.failed")} (${l.id}: ${err.message})`); }
      });
    }
    // Snippets, offered as you type, as in VS Code.
    for (const d of snippetProviders.splice(0)) d.dispose();
    const byLang = new Map();
    for (const sn of c.snippets) {
      try {
        const data = jsonc(await fetch(sn.url, { credentials: "same-origin" }).then((r) => r.text()));
        for (const lang of String(sn.language || "").split(",").map((x) => x.trim()).filter(Boolean)) {
          const list = byLang.get(lang) || [];
          for (const [name, v] of Object.entries(data)) for (const prefix of [].concat(v.prefix || [])) list.push({ name, prefix, body: [].concat(v.body || []).join("\n"), description: v.description || name });
          byLang.set(lang, list);
        }
      } catch { /* a broken snippets file: the others still work */ }
    }
    for (const [lang, list] of byLang) snippetProviders.push(monaco.languages.registerCompletionItemProvider(lang, {
      provideCompletionItems: (model, pos) => {
        const word = model.getWordUntilPosition(pos);
        const range = new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn);
        return { suggestions: list.map((x) => ({ label: x.prefix, kind: monaco.languages.CompletionItemKind.Snippet, detail: x.name, documentation: x.description, insertText: x.body, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, range })) };
      },
    }));
    extThemes = c.themes;
    const chosen = store.get("colorTheme", null);
    if (chosen && extThemes.some((x) => x.id === chosen)) await useColorTheme(chosen);
    for (const tab of tabs) if (tab.model) monaco.editor.setModelLanguage(tab.model, languageOf(tab.path, tab.model.getLanguageId()));
  }
  /** The language a file name gets among the registered ones (the extensions' included). */
  function languageOf(path, fallback) {
    const name = path.split("/").pop().toLowerCase();
    for (const l of monaco.languages.getLanguages()) {
      if ((l.filenames || []).some((f) => f.toLowerCase() === name)) return l.id;
      if ((l.extensions || []).some((e) => name.endsWith(e.toLowerCase()))) return appliedLangs.has(l.id) ? l.id : fallback;
    }
    return fallback;
  }
  /** VS Code's colours of an extension's theme, on the editor and on the editor's frame. */
  const UI_COLORS = { "--bg": ["editor.background"], "--tab-on": ["tab.activeBackground", "editor.background"], "--side": ["sideBar.background", "editor.background"], "--bar": ["titleBar.activeBackground", "sideBar.background"], "--tab": ["editorGroupHeader.tabsBackground", "tab.inactiveBackground"], "--text": ["sideBar.foreground", "foreground", "editor.foreground"], "--bright": ["editor.foreground", "foreground"], "--muted": ["descriptionForeground"], "--line": ["sideBar.border", "panel.border"], "--hover": ["list.hoverBackground"], "--sel": ["list.activeSelectionBackground", "list.inactiveSelectionBackground"], "--accent": ["button.background", "focusBorder"], "--focus": ["focusBorder"], "--input": ["input.background"], "--raised": ["editorWidget.background", "dropdown.background"] };
  async function useColorTheme(id) {
    store.set("colorTheme", id);
    const root = $("ide");
    for (const k of Object.keys(UI_COLORS)) root.style.removeProperty(k);
    if (!id) { customTheme = null; if (monaco) monaco.editor.setTheme(theme()); return; }
    const th = extThemes.find((x) => x.id === id);
    if (!th || !monaco) return;
    try {
      const d = await api("/api/extensions/theme", { extension: th.extension, path: th.path });
      const hex = (v) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : null);
      const colors = Object.fromEntries(Object.entries(d.colors).filter(([, v]) => hex(v)));
      const rules = [];
      for (const tc of d.tokenColors) {
        const st = tc && tc.settings;
        if (!st || (!st.foreground && !st.fontStyle)) continue;
        const scopes = tc.scope ? [].concat(tc.scope).flatMap((x) => String(x).split(",")).map((x) => x.trim()).filter(Boolean) : [""];
        for (const token of scopes) rules.push({ token, ...(hex(st.foreground) ? { foreground: st.foreground.slice(1) } : {}), ...(st.fontStyle ? { fontStyle: st.fontStyle } : {}) });
      }
      const base = /light/i.test(th.uiTheme) || d.type === "light" ? "vs" : /hc-black/i.test(th.uiTheme) ? "hc-black" : "vs-dark";
      monaco.editor.defineTheme("ext-theme", { base, inherit: true, rules, colors });
      customTheme = "ext-theme";
      monaco.editor.setTheme(customTheme);
      for (const [v, keys] of Object.entries(UI_COLORS)) { const c2 = keys.map((k) => colors[k]).find(Boolean); if (c2) root.style.setProperty(v, c2); }
    } catch (err) { output(`${t("ide.ext.apply.failed")} (${explain(err)})`); }
  }

  // ---- Run and Debug: configurations, breakpoints in the margin, the toolbar, variables, stack, console ---
  let dbg = null; // { id, cursor, frames, frame, status, config }
  let dbgConfigs = [];
  const bpKey = () => `bps:${folder}`;
  const allBps = () => store.get(bpKey(), {});
  const bpsOf = (path) => allBps()[path] || [];
  const dbgDecos = new Map(); // model → decoration ids
  /** Red dots in the margin, and the yellow line where the program stopped. */
  function paintDebug(tab) {
    if (!tab || !tab.model || !monaco) return;
    const lines = bpsOf(tab.path);
    const frame = dbg && dbg.frames && dbg.frames[dbg.frame || 0];
    const here = frame && frame.path && folder && frame.path === `${folder.replace(/[\\/]$/, "")}/${tab.path}` ? frame.line : null;
    const decos = lines.map((l) => ({ range: new monaco.Range(l, 1, l, 1), options: { glyphMarginClassName: "bp-glyph", glyphMarginHoverMessage: { value: t("ide.debug.bp") }, stickiness: 1 } }));
    if (here) decos.push({ range: new monaco.Range(here, 1, here, 1), options: { isWholeLine: true, className: "dbg-line", glyphMarginClassName: lines.includes(here) ? "bp-glyph dbg-here" : "dbg-here" } });
    dbgDecos.set(tab.model, tab.model.deltaDecorations(dbgDecos.get(tab.model) || [], decos));
  }
  const paintAll = () => { for (const tab of tabs) paintDebug(tab); renderBps(); };
  async function toggleBreakpoint(path, line) {
    const all = allBps();
    const list = new Set(all[path] || []);
    if (list.has(line)) list.delete(line); else list.add(line);
    all[path] = [...list].sort((a, b) => a - b);
    if (!all[path].length) delete all[path];
    store.set(bpKey(), all);
    paintAll();
    if (dbg && dbg.status !== "ended") { try { await api("/api/debug/breakpoints", { id: dbg.id, path, lines: all[path] || [] }); } catch (err) { output(explain(err)); } }
  }
  function renderBps() {
    const ul = clear($("dbg-bps"));
    for (const [path, lines] of Object.entries(allBps())) for (const l of lines) {
      ul.append(el("li", { class: "row", title: `${path}:${l}`, onclick: () => openFile(path, l) }, el("span", { class: "bp-dot" }), fileIcon(path.split("/").pop(), false), el("span", { class: "name grow", text: path.split("/").pop() }), el("span", { class: "muted small", text: String(l) }),
        el("button", { class: "ib", "data-tip": "tip.ide.debug.bp.remove", onclick: (e) => { e.stopPropagation(); toggleBreakpoint(path, l); } }, codicon("close"))));
    }
    if (!ul.children.length) ul.append(el("li", { class: "muted small pad", text: t("ide.debug.bp.none") }));
  }
  /** The configurations of launch.json, or those the project shows, in the list at the top. */
  async function debugOpened() {
    renderBps();
    if (!folder) { $("debug-msg").textContent = t("pj.err.project_folder_not_authorised"); return; }
    try {
      const r = await api("/api/debug/configs", { folder });
      dbgConfigs = r.configs;
      const sel = clear($("debug-config"));
      dbgConfigs.forEach((c, i) => sel.append(el("option", { value: String(i), text: `${c.name}${c.request === "run" ? ` (${t("ide.debug.runonly")})` : ""}` })));
      sel.value = String(Math.min(store.get(`debugConfig:${folder}`, 0), Math.max(0, dbgConfigs.length - 1)));
      $("debug-msg").textContent = dbgConfigs.length ? "" : t("ide.debug.none");
      $("debug-launch").dataset.template = r.template;
    } catch (err) { $("debug-msg").textContent = explain(err); }
  }
  $("debug-config").addEventListener("change", () => store.set(`debugConfig:${folder}`, Number($("debug-config").value)));
  $("debug-launch").addEventListener("click", async () => {
    // Opens launch.json, writing VS Code's kind of template when there is none yet.
    try { await api("/api/ws/read", { folder, path: ".vscode/launch.json" }); }
    catch { try { await api("/api/ws/write", { folder, path: ".vscode/launch.json", content: $("debug-launch").dataset.template || "" }); refreshTree(); } catch (err) { return output(explain(err)); } }
    openFile(".vscode/launch.json");
  });
  const dbgLog = (text, cls) => {
    const pre = $("dbg-console");
    pre.append(el("span", { class: cls || "", text }));
    if (pre.textContent.length > 400_000) pre.firstChild && pre.removeChild(pre.firstChild);
    pre.scrollTop = pre.scrollHeight;
  };
  async function runConfig(c) {
    // "Run" only: the command goes to the terminal, as a task would.
    showTerminal();
    if (terminal && terminal.runVisible) terminal.runVisible(c.command);
    else output(`$ ${c.command}`);
  }
  async function debugStart() {
    const c = dbgConfigs[Number($("debug-config").value)];
    if (!c) { showSide("debug"); return; }
    if (c.request === "run") return runConfig(c);
    if (dbg && dbg.status !== "ended") await debugAction("stop");
    clear($("dbg-console"));
    document.querySelector('[data-bottom="debug"]').hidden = false;
    showBottom("debug");
    dbgLog(`${t("ide.debug.starting", { name: c.name })}\n`, "muted");
    try {
      const v = await api("/api/debug/start", { folder, config: c, breakpoints: allBps() });
      dbg = { id: v.id, cursor: 0, frames: [], frame: 0, status: v.status, config: c };
      $("dbg-bar").hidden = false;
      document.body.classList.add("debugging");
      followDebug(v.id);
    } catch (err) {
      const code = String(err.message).split(":")[0];
      dbgLog(`${t(`ide.err.${code}`) !== `ide.err.${code}` ? t(`ide.err.${code}`) : explain(err)}\n`, "err");
    }
  }
  $("debug-start").addEventListener("click", debugStart);
  $("debug-run").addEventListener("click", () => { const c = dbgConfigs[Number($("debug-config").value)]; if (!c) return; if (c.request === "run") runConfig(c); else { const cmd = `${c.type === "python" ? "python3" : "node"} ${String(c.program || "").replace("${workspaceFolder}/", "")}`; runConfig({ command: cmd }); } });
  async function followDebug(id) {
    while (dbg && dbg.id === id) {
      let v;
      try { v = await api("/api/debug/state", { id, after: dbg.cursor, wait: 15000 }); } catch { break; }
      if (!dbg || dbg.id !== id) break;
      dbg.cursor = v.next;
      for (const e of v.events) {
        if (e.kind === "output") dbgLog(e.text, e.category === "stderr" ? "err" : "");
        if (e.kind === "paused") { dbg.status = "paused"; dbg.frames = e.frames; dbg.frame = 0; await showPaused(); }
        if (e.kind === "resumed") { dbg.status = "running"; dbg.frames = []; clearPaused(); }
        if (e.kind === "ended") { dbgLog(`${t("ide.debug.ended")}${e.text ? ` (${e.text})` : ""}\n`, "muted"); endDebug(); return; }
      }
      setBarState();
    }
  }
  function setBarState() {
    const paused = dbg && dbg.status === "paused";
    document.querySelector('#dbg-bar [data-dbg="continue"]').hidden = !paused;
    document.querySelector('#dbg-bar [data-dbg="pause"]').hidden = paused;
    for (const k of ["next", "stepIn", "stepOut"]) document.querySelector(`#dbg-bar [data-dbg="${k}"]`).disabled = !paused;
  }
  function endDebug() {
    dbg = null;
    $("dbg-bar").hidden = true;
    document.body.classList.remove("debugging");
    clearPaused();
  }
  function clearPaused() {
    clear($("dbg-vars")); clear($("dbg-stack"));
    paintAll();
    setBarState();
  }
  async function showPaused() {
    const ul = clear($("dbg-stack"));
    // Node.js's own frames (no file of the project's) are left out, as VS Code's skipFiles does.
    dbg.frames.forEach((f, i) => {
      if (i > 0 && (!f.path || /node_modules|^node:|internal[\\/]/.test(f.path))) return;
      const rel = f.path && folder && f.path.startsWith(folder) ? f.path.slice(folder.replace(/[\\/]$/, "").length + 1) : null;
      ul.append(el("li", { class: `row${i === dbg.frame ? " on" : ""}`, title: f.path || "", onclick: () => { dbg.frame = i; showPaused(); } },
        i === 0 ? codicon("debug-stackframe", "stack-here") : el("span", { class: "stack-pad" }), el("span", { class: "name grow", text: f.name }), el("span", { class: "muted small", text: `${(f.path || "").split(/[\\/]/).pop()}:${f.line}` })));
      if (i === dbg.frame && rel) openFile(rel, f.line);
    });
    if (!layoutState.sideOpen || layoutState.sideView !== "debug") showSide("debug");
    paintAll();
    await renderVars();
    await renderWatch();
  }
  /** A variable's row; objects open to their properties, loaded when opened. */
  function varRow(v, depth) {
    const li = el("li", {});
    const item = el("div", { class: "item", style: `padding-inline-start:${8 + depth * 12}px`, title: `${v.name}: ${v.value}` },
      el("span", { class: "twist" }, v.ref ? chevron(false) : null),
      el("span", { class: "var-name", text: v.name }), v.value ? el("span", { class: "var-sep", text: ": " }) : null, el("span", { class: `var-value t-${v.type || ""}`, text: v.value }));
    li.append(item);
    if (v.ref) {
      const sub = el("ul", { role: "group" });
      li.append(sub);
      let open = false;
      item.addEventListener("click", async () => {
        open = !open;
        item.querySelector(".twist").replaceChildren(chevron(open));
        if (!open) return clear(sub);
        try { const r = await api("/api/debug/variables", { id: dbg.id, ref: v.ref }); for (const c of r.variables) sub.append(varRow(c, depth + 1)); } catch (err) { sub.append(el("li", { class: "muted small", text: explain(err) })); }
      });
      if (depth === 0 && /^(Local|Locals)$/i.test(v.name)) setTimeout(() => item.click(), 0);
    }
    return li;
  }
  async function renderVars() {
    const ul = clear($("dbg-vars"));
    if (!dbg || dbg.status !== "paused") return;
    const frame = dbg.frames[dbg.frame];
    try { const r = await api("/api/debug/scopes", { id: dbg.id, frame: frame.id }); for (const s of r.variables) ul.append(varRow(s, 0)); } catch (err) { ul.append(el("li", { class: "muted small", text: explain(err) })); }
  }
  const watches = () => store.get("debugWatch", []);
  async function renderWatch() {
    const ul = clear($("dbg-watch"));
    for (const expr of watches()) {
      let v = { name: expr, value: "" };
      if (dbg && dbg.status === "paused") { try { v = await api("/api/debug/evaluate", { id: dbg.id, expression: expr, frame: dbg.frames[dbg.frame].id }); v.name = expr; } catch (err) { v.value = explain(err); } }
      const row = varRow(v, 0);
      row.firstChild.append(el("button", { class: "ib", "data-tip": "tip.ide.debug.watch.remove", onclick: (e) => { e.stopPropagation(); store.set("debugWatch", watches().filter((x) => x !== expr)); renderWatch(); } }, codicon("close")));
      ul.append(row);
    }
  }
  $("dbg-watch-add").addEventListener("click", async (e) => {
    e.stopPropagation();
    const expr = await askText(t("ide.debug.watch"), t("ide.debug.watch.hint"), "");
    if (!expr) return;
    store.set("debugWatch", [...watches().filter((x) => x !== expr), expr]);
    renderWatch();
  });
  async function debugAction(action) {
    if (!dbg) return;
    if (action === "restart") { const c = dbg.config; await debugAction("stop"); const i = dbgConfigs.indexOf(c); if (i >= 0) $("debug-config").value = String(i); return debugStart(); }
    try { await api("/api/debug/action", { id: dbg.id, action }); } catch (err) { dbgLog(`${explain(err)}\n`, "err"); }
    if (action === "stop") endDebug();
  }
  for (const b of document.querySelectorAll("#dbg-bar [data-dbg]")) b.addEventListener("click", () => debugAction(b.dataset.dbg));
  $("dbg-input").addEventListener("keydown", async (e) => {
    if (e.key !== "Enter") return;
    const expr = $("dbg-input").value.trim();
    if (!expr) return;
    $("dbg-input").value = "";
    dbgLog(`› ${expr}\n`, "muted");
    if (!dbg) return dbgLog(`${t("ide.debug.notrunning")}\n`, "err");
    try { const v = await api("/api/debug/evaluate", { id: dbg.id, expression: expr, frame: dbg.status === "paused" ? dbg.frames[dbg.frame].id : undefined }); dbgLog(`${v.value}\n`, v.type === "error" ? "err" : ""); } catch (err) { dbgLog(`${explain(err)}\n`, "err"); }
  });
  // The keys of VS Code's debugger.
  document.addEventListener("keydown", (e) => {
    if (e.key === "F5" && !e.shiftKey) { e.preventDefault(); if (dbg && dbg.status === "paused") debugAction("continue"); else if (!dbg) debugStart(); }
    else if (e.key === "F5" && e.shiftKey && (e.metaKey || e.ctrlKey)) { e.preventDefault(); debugAction("restart"); }
    else if (e.key === "F5" && e.shiftKey) { e.preventDefault(); debugAction("stop"); }
    else if (e.key === "F10") { e.preventDefault(); debugAction("next"); }
    else if (e.key === "F11" && e.shiftKey) { e.preventDefault(); debugAction("stepOut"); }
    else if (e.key === "F11") { e.preventDefault(); debugAction("stepIn"); }
    else if (e.key === "F9" && active && editor) { e.preventDefault(); toggleBreakpoint(active.path, (editor.getPosition() || { lineNumber: 1 }).lineNumber); }
  }, true);

  // ---- quick commands: "/", "!", ":", "?" and the keys of the composer (see quick.js) ---------------------
  const quickReady = new Promise((resolve) => {
    if (window.BitPullQuick) return resolve(window.BitPullQuick);
    const s = document.createElement("script");
    s.src = `${BASE}quick.js`;
    s.onload = () => resolve(window.BitPullQuick);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  let quick = null;
  const agentBusy = () => !!(session && STATUS_BUSY.has(session.status));
  const say = (text, kind) => { const line = $("qc-line"); line.textContent = text || ""; line.className = `small ${kind === "warn" ? "warn" : "muted"}`; };
  /** Where a command of the panel lives: the panel opens on that part. */
  const toPanel = (section) => { location.href = `${PHONE ? "/remote/" : "/"}#token=${encodeURIComponent(token)}&lang=${encodeURIComponent(lang)}&view=panel${section ? `&section=${encodeURIComponent(section)}` : ""}`; };
  const ensureAgent = async () => session || (await newAgent());
  /** A message to the agent, as if typed (used by /review, /init and the others that ask for work). */
  async function ask(text) {
    if (!(await ensureAgent())) return;
    try { renderAgent(await api("/api/projects/send", { id: session.id, text })); } catch (err) { output(explain(err)); say(explain(err), "warn"); }
  }
  const logText = () => [...$("agent-log").children].map((n) => (n.classList.contains("user") ? `> ${n.textContent}` : n.textContent)).join("\n\n");
  const answers = () => [...$("agent-log").querySelectorAll(".ev:not(.user):not(.action):not(.output):not(.notice):not(.error)")].map((n) => n.textContent);
  const copyOut = async (text) => { try { await navigator.clipboard.writeText(text); say(t("qc.copied"), "info"); } catch { await modal(t("qc.copy.title"), el("textarea", { rows: 12, readonly: true, text }), [{ label: t("ide.ok"), value: null }]); } };
  const showText = (title, text) => modal(title, el("pre", { class: "qc-pre", text }), [{ label: t("ide.ok"), value: null }]);
  const shellReply = () => store.get("qcShellReply", true) !== false;
  let loopTimer = null;

  const PROMPTS = {
    review: "Review the changes in this project that are not committed yet (git diff), or the files I name. List real problems first: bugs, security, missing error handling, then smaller things. Do not change files.",
    "security-review": "Do a security review of the changes not committed yet (git diff): injection, secrets in code, unsafe input handling, permissions, dependencies. Explain each problem and how to fix it. Do not change files.",
    simplify: "Look at the recently changed code for duplication, needless complexity and dead code, and simplify it without changing what it does. Then run the tests.",
    verify: "Check that the work done so far really works: build it, run the tests and, where possible, run the program. Report what passed and what failed.",
    debug: "Help me find the cause of a problem. Reproduce it first, read the relevant code and logs, form a hypothesis, check it, then fix it.",
    init: `Create (or improve, if it exists) an instruction file for this project named ${"BITPULL.md"} in the project's root: what the project is, how to install, build, test and run it, the layout of the folders, and the rules for the code style that you can see. Keep it short and exact.`,
    recap: "In a few lines: what have we done so far, and what is left to do?",
  };

  const H = {
    clear: async (name) => { if (await newAgent() && name) renderAgent(await api("/api/projects/rename", { id: session.id, title: name })); },
    compact: async (instructions) => {
      if (!session) return say(t("qc.noagent"), "warn");
      say(t("qc.compacting"), "info");
      try { renderAgent(await api("/api/projects/compact", { id: session.id, instructions })); say(t("qc.compacted"), "info"); } catch (err) { say(explain(err), "warn"); }
    },
    resume: async (name) => {
      await refreshAgents();
      const q = name.toLowerCase();
      const hit = q && agentList.find((a) => (a.title || "").toLowerCase().includes(q));
      if (hit) return selectAgent(hit.id);
      if (!agentList.length) return say(t("qc.noagents"), "warn");
      menu($("prompt"), agentList.slice(0, 30).map((a) => ({ label: a.title || t("ide.agent.untitled"), keys: t(`pj.status.${a.status}`).replace(/[.…]$/, ""), check: session && a.id === session.id, run: () => selectAgent(a.id) })));
    },
    rename: async (name) => {
      if (!session) return say(t("qc.noagent"), "warn");
      const title = name || (await askText(t("qc.rename.title"), t("qc.rename.text"), session.title || ""));
      if (title) { renderAgent(await api("/api/projects/rename", { id: session.id, title })); refreshAgents(); }
    },
    export: (file) => window.BitPullQuick.download(file || `${(session && session.title) || "bitpull-agent"}.txt`.replace(/[\\/:*?"<>|]/g, "_"), logText()),
    copy: (n) => { const list = answers(); const i = Math.max(1, Number(n) || 1); const text = list[list.length - i]; if (!text) return say(t("qc.copy.none"), "warn"); return copyOut(text); },
    recap: () => H.btw(PROMPTS.recap),
    btw: async (question) => {
      if (!question) return say(t("qc.btw.empty"), "warn");
      if (!session) return say(t("qc.noagent"), "warn");
      say(t("qc.thinking"), "info");
      try { const r = await api("/api/projects/aside", { id: session.id, question }); say("", "info"); await showText(t("qc.btw.title"), r.answer); } catch (err) { say(explain(err), "warn"); }
    },
    rewind: () => { if (!session || $("agent-undo").hidden) return say(t("qc.rewind.none"), "warn"); $("agent-undo").click(); },
    stop: () => { if (agentBusy()) $("agent-stop").click(); },
    exit: () => $("back").click(),
    "add-dir": async (path) => {
      if (!path) return addFolder();
      try { await api("/api/folders", { path }); await loadFolders(); say(t("qc.folder.added"), "info"); } catch (err) { say(explain(err), "warn"); }
    },
    cd: (path) => {
      const options = [...$("folder").options].map((o) => o.value).filter(Boolean);
      const q = path.toLowerCase();
      const hit = q && (options.find((f) => f.toLowerCase() === q) || options.find((f) => folderLabel(f).toLowerCase() === q) || options.find((f) => f.toLowerCase().includes(q)));
      if (hit) { $("folder").value = hit; return setFolder(hit); }
      $("folder-btn").click();
    },
    init: () => ask(PROMPTS.init),
    memory: async () => {
      if (!folder) return say(t("pj.err.project_folder_not_authorised"), "warn");
      const tree = await api("/api/ws/tree", { folder, path: "." }).catch(() => ({ entries: [] }));
      const names = new Set((tree.entries || tree.items || []).map((e) => e.name || e.path));
      const found = ["BITPULL.md", "AGENTS.md", "CLAUDE.md"].find((n) => names.has(n));
      if (found) return openFile(found);
      if (!(await confirmBox(t("qc.memory.title"), t("qc.memory.none"), t("qc.memory.create")))) return;
      try { await api("/api/ws/write", { folder, path: "BITPULL.md", content: "# Instructions for the agent\n\n- \n" }); refreshTree(); openFile("BITPULL.md"); } catch (err) { say(explain(err), "warn"); }
    },
    context: async () => {
      if (!session) return say(t("qc.noagent"), "warn");
      const c = await api("/api/projects/context", { id: session.id });
      const pct = (n) => `${Math.round((n / c.limit) * 100)}%`;
      await showText(t("qc.context.title"), [
        t("qc.context.used", { used: pct(c.used), chars: c.used.toLocaleString(), limit: c.limit.toLocaleString() }),
        "",
        `${t("qc.context.system")}: ${pct(c.parts.system)}`,
        `${t("qc.context.person")}: ${pct(c.parts.person)}`,
        `${t("qc.context.agent")}: ${pct(c.parts.agent)}`,
        `${t("qc.context.results")}: ${pct(c.parts.results)}`,
        "",
        t("qc.context.hint"),
      ].join("\n"));
    },
    model: (name) => {
      const sel = $("model");
      const q = name.toLowerCase();
      const opt = q && [...sel.options].find((o) => !o.disabled && o.textContent.toLowerCase().includes(q));
      if (opt) { sel.value = opt.value; sel.dispatchEvent(new Event("change")); return say(t("qc.model.set", { name: opt.textContent }), "info"); }
      sel.focus();
      try { sel.showPicker(); } catch {}
    },
    plan: (desc) => { setMode("ask"); if (desc) return ask(`Make a plan, step by step, before changing anything: ${desc}`); say(t("qc.plan.on"), "info"); },
    permissions: (mode) => { if (MODES.includes(mode)) return setMode(mode); $("mode").focus(); try { $("mode").showPicker(); } catch {} },
    diff: () => showSide("git"),
    review: (focus) => ask(`${PROMPTS.review}${focus ? ` Focus on: ${focus}` : ""}`),
    "security-review": () => ask(PROMPTS["security-review"]),
    simplify: (target) => ask(`${PROMPTS.simplify}${target ? ` Look at: ${target}` : ""}`),
    verify: () => ask(PROMPTS.verify),
    debug: (desc) => ask(`${PROMPTS.debug}${desc ? ` The problem: ${desc}` : ""}`),
    tasks: () => showTerminal(),
    loop: (args) => {
      if (/^stop$/i.test(args) || (!args && loopTimer)) { clearInterval(loopTimer); loopTimer = null; return say(t("qc.loop.stopped"), "info"); }
      const m = /^(\d+)\s*([smh])\b\s*([\s\S]*)$/i.exec(args);
      const every = m ? Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2].toLowerCase()] : 600;
      const prompt = (m ? m[3] : args).trim();
      if (!prompt) return say(t("qc.loop.empty"), "warn");
      clearInterval(loopTimer);
      const seconds = Math.max(60, every);
      loopTimer = setInterval(() => { if (!agentBusy()) quick.submitText(prompt); }, seconds * 1000);
      quick.submitText(prompt);
      say(t("qc.loop.on", { minutes: Math.round(seconds / 60) }), "info");
    },
    skills: async () => {
      const r = await api("/api/quick/commands", { folder }).catch(() => ({ skills: [] }));
      const lines = r.skills.length ? r.skills.map((s) => `/${s.name}${s.argumentHint ? ` ${s.argumentHint}` : ""} — ${s.description || ""}\n   ${s.file}`) : [t("qc.skills.none")];
      await showText(t("qc.skills.title"), `${lines.join("\n")}\n\n${t("qc.skills.how")}`);
    },
    "reload-skills": async () => { await quick.refreshSkills(); say(t("qc.skills.reloaded"), "info"); },
    config: () => $("settings-btn").click(),
    theme: () => $("settings-btn").click(),
    keybindings: () => showText(t("qc.keys.title"), `${t("qc.keys.file", { file: quick.keymapFile() || "~/.bitpull/keybindings.json" })}\n\n${JSON.stringify(quick.keys(), null, 2)}`),
    "shell-reply": (v) => { const on = v ? /^(on|1|yes|si|sì|true)$/i.test(v) : !shellReply(); store.set("qcShellReply", on); say(t(on ? "qc.shellreply.on" : "qc.shellreply.off"), "info"); },
    "privacy-settings": () => toPanel("rules.title"),
    help: () => { quick.set("/"); quick.update(); },
    status: () => showText(t("qc.status.title"), [
      `${t("qc.status.folder")}: ${folder || "—"}`,
      `${t("qc.status.model")}: ${(chosenModel() || {}).label || "—"}`,
      `${t("qc.status.mode")}: ${t(`pj.mode.${$("mode").value}`)}`,
      `${t("qc.status.agent")}: ${session ? `${session.title || t("ide.agent.untitled")} · ${t(`pj.status.${session.status}`)}` : "—"}`,
      session ? t("pj.used", { steps: session.used.steps, minutes: session.used.minutes, credits: Math.round(session.used.credits * 100) / 100 }) : "",
    ].filter(Boolean).join("\n")),
    usage: () => toPanel("credits.title"),
    doctor: () => toPanel("setup.title"),
    "release-notes": () => toPanel("update.title"),
    version: () => toPanel("update.title"),
    bug: () => api("/api/open", { url: "https://bitpull.cloud/help" }).catch(() => window.open("https://bitpull.cloud/help")),
    feedback: () => api("/api/open", { url: "https://bitpull.cloud/help" }).catch(() => window.open("https://bitpull.cloud/help")),
    login: () => toPanel("credits.title"),
    logout: () => toPanel("credits.title"),
    plans: () => toPanel("credits.title"),
    topup: () => toPanel("credits.title"),
    phone: () => toPanel("remote.title"),
    lend: () => toPanel("lend.title"),
    pause: () => toPanel("lend.title"),
    network: () => toPanel("mynet.title"),
    groups: () => toPanel("team.title"),
    models: () => toPanel("models.title"),
    terminal: () => showTerminal(),
    chat: () => { location.href = `${PHONE ? "/remote/" : "/"}#token=${encodeURIComponent(token)}&lang=${encodeURIComponent(lang)}&view=chat`; },
  };

  quickReady.then((Q) => {
    if (!Q) return;
    const registry = Q.createRegistry();
    Q.builtins(registry, H);
    quick = Q.attach($("prompt"), {
      t,
      surface: "projects",
      scope: () => folder,
      registry,
      busy: agentBusy,
      say,
      send: async (text) => {
        if (!(await ensureAgent())) { $("prompt").value = text; return; }
        try { renderAgent(await api("/api/projects/send", { id: session.id, text })); } catch (err) { $("prompt").value = text; output(explain(err)); say(explain(err), "warn"); }
      },
      shell: async (command) => {
        if (!(await ensureAgent())) return;
        // The command runs while the page follows its output: the answer of this request comes at the end.
        api("/api/projects/shell", { id: session.id, command, reply: shellReply() }).then(renderAgent, (err) => say(explain(err), "warn"));
        setTimeout(() => api("/api/projects/state", { id: session.id, after: cursor }).then(renderAgent, () => {}), 300);
      },
      loadSkills: async () => (await api("/api/quick/commands", { folder })).skills,
      runSkill: async (name, args) => {
        try {
          let r = await api("/api/quick/expand", { folder, name, args, session: session && session.id });
          // A command that came with the project runs commands: the person sees them and says yes once.
          if (r.needsTrust) {
            const ok = await modal(t("qc.trust.title", { name: `/${r.name}` }), [el("p", { text: t("qc.trust.text") }), el("pre", { class: "qc-pre", text: r.commands.join("\n") })], [{ label: t("pj.no"), ghost: true, value: false }, { label: t("qc.trust.yes"), value: true }]);
            if (!ok) return;
            await api("/api/quick/trust", { folder, name: r.name });
            r = await api("/api/quick/expand", { folder, name, args, session: session && session.id });
          }
          await quick.sendNow(r.prompt);
        } catch (err) {
          // "skill_command_failed: npm test": the words, then which command.
          const m = String(err.message || err), k = `pj.err.${m.split(":")[0]}`;
          say(t(k) !== k ? `${t(k)}${m.includes(":") ? ` (${m.slice(m.indexOf(":") + 1).trim()})` : ""}` : explain(err), "warn");
        }
      },
      interrupt: () => $("agent-stop").click(),
      pickModel: () => H.model(""),
      cycleMode,
    });
  });

  // The app works only while a page asks for news: this is also how it knows someone is watching.
  // Each request waits on the app until something happens, so a command's output shows while it is written.
  (async function follow() {
    for (;;) {
      if (!session || document.hidden) { await new Promise((r) => setTimeout(r, 400)); continue; }
      const id = session.id;
      try {
        const v = await api("/api/projects/state", { id, after: cursor, wait: 15000 });
        // The person may have switched agent meanwhile: news of another one are not mixed in.
        if (session && session.id === id && v.id === id) renderAgent(v);
      } catch (err) {
        if (/project_not_found/.test(err.message)) { if (session && session.id === id) { session = null; refreshAgents(); } }
        else await new Promise((r) => setTimeout(r, 1000));
      }
    }
  })();
  setInterval(() => { if (!document.hidden && folder) refreshGit(); }, 15000);

  /** Rewrites the selected text with the agent's model, shown as a change to accept. */
  async function inlineEdit() {
    if (!active) return;
    const ed = focused || editor;
    const sel = ed.getSelection();
    const model = active.model;
    const range = sel && !sel.isEmpty() ? sel : new monaco.Range(sel.startLineNumber, 1, sel.startLineNumber, model.getLineMaxColumn(sel.startLineNumber));
    const instruction = await askText(t("ide.inline"), t("ide.inline.hint"), "");
    if (!instruction) return;
    if (!session && !(await newAgent())) return;
    const selection = model.getValueInRange(range);
    const ctxStart = Math.max(1, range.startLineNumber - 40), ctxEnd = Math.min(model.getLineCount(), range.endLineNumber + 40);
    const context = model.getValueInRange(new monaco.Range(ctxStart, 1, ctxEnd, model.getLineMaxColumn(ctxEnd)));
    output(t("ide.inline.working"));
    try {
      const r = await api("/api/projects/edit-selection", { id: session.id, path: active.path, selection, instruction, context });
      const before = model.getValue();
      const after = before.slice(0, model.getOffsetAt(range.getStartPosition())) + r.replacement + before.slice(model.getOffsetAt(range.getEndPosition()));
      const tab = active;
      showReview({ title: t("ide.inline.review", { path: tab.path }), before, after, path: tab.path, pieces: true, acceptLabel: t("ide.inline.accept"), rejectLabel: t("pj.refuse"),
        accept: (text) => { tab.model.pushEditOperations([], [{ range: tab.model.getFullModelRange(), text }], () => null); activate(tab); }, reject: () => activate(tab) });
    } catch (err) { output(explain(err)); }
  }

  // ---- keys ------------------------------------------------------------------------------------------
  const KEYS = [["⇧P", "ide.palette"], ["P", "ide.key.quick"], ["⇧F", "ide.key.search"], ["B", "ide.key.side"], ["J", "ide.key.terminal"], ["L", "ide.key.agent"], ["K", "ide.key.inline"], ["S", "ide.key.save"]];
  function drawKeys() {
    const table = clear($("keys"));
    const keys = (s) => el("td", {}, ...s.split(/(?=⇧)|(?<=⇧)/).map((k) => el("kbd", { text: k })));
    for (const [k, label] of KEYS) table.append(el("tr", {}, el("td", { text: t(label) }), keys(`${MOD}${k}`)));
    table.append(el("tr", {}, el("td", { text: t("ide.key.mode") }), keys("⇧Tab")));
  }
  document.addEventListener("keydown", (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const inEditor = e.target && e.target.closest && e.target.closest(".monaco-editor");
    const inPrompt = quick && e.target === $("prompt");
    if (e.key === "Tab" && e.shiftKey && !inEditor && !inPrompt && !mentionItems.length) { e.preventDefault(); cycleMode(); return; }
    if (e.ctrlKey && e.key === "`") { e.preventDefault(); showTerminal(); return; }
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "g" && !(isMac ? e.metaKey : false)) { e.preventDefault(); showSide("git"); return; }
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === "p" && e.shiftKey) { e.preventDefault(); palette(); }
    else if (k === "p") { e.preventDefault(); quickOpen(); }
    else if (k === "f" && e.shiftKey) { e.preventDefault(); showSide("search"); }
    else if (k === "e" && e.shiftKey) { e.preventDefault(); showSide("files"); }
    else if (k === "x" && e.shiftKey) { e.preventDefault(); showSide("extensions"); }
    else if (k === "d" && e.shiftKey) { e.preventDefault(); showSide("debug"); }
    else if (k === "b" && e.altKey) { e.preventDefault(); toggle("agentOpen"); }
    else if (k === "b" && !e.shiftKey) { e.preventDefault(); toggle("sideOpen"); }
    else if (k === "j") { e.preventDefault(); if (layoutState.panelOpen && currentBottom() === "terminal") { layoutState.panelOpen = false; layout(); if (terminal) terminal.close(); } else showTerminal(); }
    else if (k === "l") { e.preventDefault(); newAgent(); }
    else if (k === "s" && !inEditor && !(inPrompt && !isMac)) { e.preventDefault(); saveActive(); }
    else if (k === "\\") { e.preventDefault(); if (active) toggleSplit(); }
  }, true);
  // Unsaved changes are kept and come back with the page: it asks only when some did not fit.
  addEventListener("beforeunload", (e) => { if (!saveWork() && tabs.some(isDirty)) { e.preventDefault(); e.returnValue = ""; } });

  // ---- file icon themes ---------------------------------------------------------------------------------
  let iconThemes = [{ id: "seti", label: "Seti (Visual Studio Code)", manifest: `${BASE}icon-themes/seti/vs-seti-icon-theme.json` }];
  const iconsReady = new Promise((resolve) => {
    if (window.BitPullIcons) return resolve();
    const s = document.createElement("script");
    s.src = `${BASE}icon-theme.js`;
    s.onload = s.onerror = () => resolve();
    document.head.appendChild(s);
  });
  /** Loads the chosen theme (Seti if it is gone), then draws again what shows icons. */
  async function useIconTheme(id, redraw = true) {
    await iconsReady;
    if (!window.BitPullIcons) return;
    try { const r = await api("/api/icon-themes"); iconThemes = [iconThemes[0], ...(r.themes || [])]; } catch { /* only the bundled one */ }
    const th = iconThemes.find((x) => x.id === id) || iconThemes[0];
    try { await window.BitPullIcons.load(th.manifest); store.set("iconTheme", th.id); }
    catch (err) { output(`${t("ide.icons.failed")} (${th.label}: ${err.message})`); if (th.id !== "seti") return useIconTheme("seti", redraw); }
    if (redraw) { refreshTree(); renderTabs(); }
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (themeChoice() === "system") { paintTheme(); if (monaco) monaco.editor.setTheme(theme()); refreshTree(); } });
  /** Who made what the editor uses, with their licences (the texts ship with the app). */
  async function showCredits() {
    const parts = [
      ["Seti file icon theme", "Microsoft Corporation (Visual Studio Code) and Jesse Weed (Seti UI)", "MIT", ["icon-themes/seti/LICENSE-vscode.txt", "icon-themes/seti/LICENSE-seti-ui.md"]],
      ["Language associations of the file icons", "Microsoft Corporation (Visual Studio Code)", "MIT", ["icon-themes/seti/LICENSE-vscode.txt"]],
      ["Codicons", "Microsoft Corporation", "CC BY 4.0 (icons) · MIT (code)", ["icon-themes/codicons/LICENSE-CC-BY-4.0.txt", "icon-themes/codicons/LICENSE-CODE-MIT.txt"]],
      ["Monaco Editor", "Microsoft Corporation", "MIT", []],
      ["vscode-textmate and vscode-oniguruma (grammars of extensions)", "Microsoft Corporation", "MIT", []],
      ["Extensions from Open VSX", "Their authors, each under its own licence (shown on open-vsx.org)", "—", []],
      ["xterm.js", "The xterm.js authors", "MIT", []],
    ];
    const body = [el("p", { class: "muted small", text: t("ide.credits.intro") })];
    for (const [name, who, licence, files] of parts) {
      const block = el("div", { class: "credit" }, el("strong", { text: name }), el("p", { class: "muted small", text: `${who} · ${licence}` }));
      for (const f of files) {
        const text = await fetch(`${BASE}${f}`, { credentials: "same-origin" }).then((r) => (r.ok ? r.text() : ""), () => "");
        if (text) block.append(el("details", {}, el("summary", { class: "small", text: f.split("/").pop() }), el("pre", { class: "qc-pre small", text })));
      }
      body.push(block);
    }
    await modal(t("ide.credits"), body, [{ label: t("ide.ok"), value: null }]);
  }

  // ---- start ------------------------------------------------------------------------------------------
  // The views' icons sit in a row at the top of the side bar, as in Cursor (not in a column of their own).
  $("side").prepend($("activity"));
  (async () => {
    drawIcons(document);
    await loadWords();
    await useIconTheme(store.get("iconTheme", "seti"), false);
    // Asked from the chat ("Integrations"): the Extensions view, on its Integrations tab.
    const openView = store.get("openView", null);
    if (openView) { try { localStorage.removeItem("bitpull.ide.openView"); } catch {} if (openView === "extensions") extTab = "mcp"; setTimeout(() => showSide(openView), 0); }
    if (PHONE) phoneSetup();
    $("ide").hidden = false;
    $("back").addEventListener("click", () => { location.href = `${PHONE ? "/remote/" : "/"}#token=${encodeURIComponent(token)}&lang=${encodeURIComponent(lang)}`; });
    $("nofolder-panel").addEventListener("click", () => { location.href = `${PHONE ? "/remote/" : "/"}#token=${encodeURIComponent(token)}&lang=${encodeURIComponent(lang)}&view=panel`; });
    renderActivity();
    for (const p of document.querySelectorAll("#side > section")) p.hidden = p.dataset.panel !== layoutState.sideView;
    layout();
    drawKeys();
    renderModeHint();
    renderProblemCounts();
    showBottom(store.get("bottom", "problems") === "terminal" ? "problems" : store.get("bottom", "problems"));
    if (PHONE) phoneShow("files");
    // Asked from the panel ("watch what the phone does"): the terminal, on the phone's copy.
    if (store.get("openPhone", false)) { try { localStorage.removeItem("bitpull.ide.openPhone"); } catch {} watchPhone(); }
    if (!PHONE) { pollPhone(); setInterval(pollPhone, 5000); }
    // An agent started from the phone shows up in the list here too.
    setInterval(() => { if (!document.hidden && folder) refreshAgents().catch(() => {}); }, 15000);
    // Folders and models while the editor loads: the tree shows before Monaco is ready.
    const lists = Promise.all([loadModels().catch((err) => output(explain(err))), loadFolders().catch((err) => output(explain(err)))]).then(() => ($("folder").value ? setFolder($("folder").value) : null));
    try { monaco = await loadMonaco(); setupEditor(); } catch (err) { output(t("ide.err.editor_missing")); }
    editorLoaded();
    if (monaco) applyContributions().catch((err) => output(`${t("ide.ext.apply.failed")} (${explain(err)})`));
    renderTabs();
    await lists;
    for (const b of document.querySelectorAll("[data-bottom]")) b.addEventListener("click", () => store.set("bottom", b.dataset.bottom));
  })();
})();
