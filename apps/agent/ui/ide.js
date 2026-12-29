// BitPull projects: an editor and an AI agent on a folder of this computer, laid out like a modern code editor.
// Rule of this file: nothing from a file, a model or the network is ever turned into HTML. Text goes in
// with textContent or into the editor's models; icons are built element by element (a test checks it).
"use strict";
(function () {
  const BP = window.__BITPULL__ || {};
  const token = BP.token || "";
  // Opened from the person's phone (app.bitpull.cloud): one screen at a time, sized for fingers.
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
  /** The real VS Code in the middle of Projects, when it runs (see "the real VS Code" below). */
  const vs = { on: false, url: null, folderShown: null, after: 0, timer: null, current: {}, checks: 0 };
  /** Settled once the page knows whether VS Code is in the middle (the import offer waits for it). */
  let vsDecided;
  const vsDecision = new Promise((r) => { vsDecided = r; });
  // VS Code was on last time: its place is ready at once, so the classic editor does not flash first.
  if (!PHONE && store.get("vscodeOn", false) && $("ide")) {
    $("ide").classList.add("vscode");
    vs.on = true;
  }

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
    back: ["M10 4 6 8l4 4"], menu: ["M2.5 4h11M2.5 8h11M2.5 12h11"], book: ["M3 3h4.5a1.5 1.5 0 0 1 1.5 1.5V13a1 1 0 0 0-1-1H3z", "M13 3H9.5A1.5 1.5 0 0 0 8 4.5V13a1 1 0 0 1 1-1h4z"], folder: ["M2 4.5h4.5l1.5 1.5h6v7H2z"], "chevron-down": ["M4 6l4 4 4-4"], "chevron-right": ["M6 4l4 4-4 4"],
    search: ["M7 3a4 4 0 1 1 0 8a4 4 0 1 1 0-8z", "M10 10l3.5 3.5"], "layout-left": ["M2 3h12v10H2z", "M6 3v10", "M2.5 3.5h3v9h-3z"],
    "layout-bottom": ["M2 3h12v10H2z", "M2 9.5h12", "M2.5 10h11v2.5h-11z"], "layout-right": ["M2 3h12v10H2z", "M10 3v10", "M10.5 3.5h3v9h-3z"],
    gear: ["M8 5.5a2.5 2.5 0 1 1 0 5a2.5 2.5 0 1 1 0-5z", "M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"],
    files: ["M4 2h5l3 3v9H4z", "M9 2v3h3", "M2 4v11h8"], git: ["M5 3a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z", "M5 10a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z", "M11 5a1.5 1.5 0 1 1 0 3a1.5 1.5 0 1 1 0-3z", "M5 6v4M11 8c0 2-6 1-6 2"],
    "new-file": ["M4 2h5l3 3v9H4z", "M9 2v3h3", "M8 8v4M6 10h4"], "new-folder": ["M2 4.5h4.5l1.5 1.5h6v7H2z", "M8 8v3.5M6.25 9.75h3.5"],
    "add-files": ["M2.5 10.5v3h11v-3", "M8 2.5v8M5 5.5l3-3 3 3"], attach: ["M10.5 4.5 5.8 9.2a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4.2-4.2"],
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
    eye: ["M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z", "M8 6a2 2 0 1 1 0 4a2 2 0 1 1 0-4z"], pointer: ["M4 2.5v10l2.8-2.6 1.8 4 1.6-.7-1.8-4H12z"], pen: ["M11 2.5 13.5 5 6 12.5 2.8 13.2l.7-3.2z", "M9.5 4 12 6.5"],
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
    for (const p of ["ide.err.", "pj.err.", "ver.err."]) if (dict[p + m] !== undefined || fallback[p + m] !== undefined) return t(p + m);
    { const bz = /\b(business_[a-z_]+|project_company_asks|company_ai_[a-z_]+)\b/.exec(m); if (bz && t(`err.${bz[1]}`) !== `err.${bz[1]}`) return t(`err.${bz[1]}`); }
    // "code: details": the code in words, then the details as they came.
    const code = m.split(":")[0];
    if (code !== m && (dict[`ide.err.${code}`] !== undefined || fallback[`ide.err.${code}`] !== undefined)) return `${t(`ide.err.${code}`)}\n${m.slice(code.length + 1).trim()}`;
    if (code !== m && (dict[`ver.err.${code}`] !== undefined || fallback[`ver.err.${code}`] !== undefined)) return `${t(`ver.err.${code}`)}\n${m.slice(code.length + 1).trim()}`;
    if (/daily_spend_cap/.test(m)) return t("err.daily_spend_cap");
    if (/Failed to fetch|NetworkError|Load failed/.test(m)) return t("ide.err.app_down");
    const pc = /^pcfiles_([a-z_]+)$/.exec(m);
    if (pc && (dict[`pc.err.${pc[1]}`] !== undefined || fallback[`pc.err.${pc[1]}`] !== undefined)) return t(`pc.err.${pc[1]}`);
    return m;
  }

  // ---- the app's local API ------------------------------------------------------------------------
  async function api(path, body) {
    const res = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": token, "x-bitpull-keepalive": "1" }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.failed) throw new Error(data.error || res.status);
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
        impl.mount($("terminal-host"), { token, folder, lang, t, phone: PHONE, onPhone: (n) => renderPhone(n), ask: () => terminalAsk() });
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
  /** Cmd+K in the terminal: what the person wants, in words, becomes a command written on the line (not run). */
  async function terminalAsk() {
    if (!terminal || !folder) return;
    const request = await askText(t("ide.term.ask.title"), t("ide.term.ask.hint"), "");
    if (!request || !request.trim()) return;
    const m = await modelForOneAnswer();
    if (!m) return;
    output(t("ide.term.ask.working"));
    try {
      const r = await api("/api/terminal/suggest", { folder, request: request.trim(), recent: (terminal.text ? terminal.text(60) : "").slice(-4000), ...m });
      if (!terminal.paste(r.command)) output(r.command);
      if (r.cost) output(t("ide.git.ai.cost", { n: Math.round(r.cost * 1000) / 1000 }));
    } catch (err) { output(explain(err)); }
  }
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
    const w = { files: tabs.map((x) => x.path), active: active ? active.path : null, agent: session && sameProject() ? session.id : (savedWork(folder) || {}).agent || null, terminal: !!(layoutState.panelOpen && currentBottom() === "terminal"), drafts };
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
  /**
   * Each project keeps its own arrangement: which parts are open (preview, terminal, agents, side bar) and how wide. One
   * for all meant that the preview opened for a video was open in every other project too (owner, 2026-12-24). A project
   * opened for the first time starts simple; where the panel sits and its icons are the person's taste, the same everywhere.
   */
  const OWN = ["side", "agent", "panel", "panelWide", "sideOpen", "agentOpen", "panelOpen", "panelMax", "sideView"];
  const FRESH = { side: 260, agent: 380, panel: 240, panelWide: 420, sideOpen: true, agentOpen: true, panelOpen: false, panelMax: false, sideView: "files" };
  let arranging = false; // while another project's arrangement is put in place, nothing is saved
  const arrangement = (f) => store.get("layouts", {})[f] || null;
  function keepArrangement(extra = {}) {
    if (!folder || arranging || PHONE) return;
    const all = store.get("layouts", {});
    const { [folder]: was, ...rest } = all;
    const now = { ...was, ...Object.fromEntries(OWN.map((k) => [k, layoutState[k]])), ...extra };
    // The last used ones, at most 60.
    store.set("layouts", Object.fromEntries([...Object.entries(rest).slice(-59), [folder, now]]));
  }
  function arrange(f) {
    if (PHONE || !f) return;
    const first = store.get("layouts", null) === null; // the update to 1.78.0: the project in use stays as it is
    const own = arrangement(f);
    arranging = true;
    try {
      if (!first) Object.assign(layoutState, FRESH, own ? Object.fromEntries(OWN.filter((k) => own[k] !== undefined).map((k) => [k, own[k]])) : {});
      const pvOn = own ? !!own.pv : first && store.get("pvOpen", false);
      if (own?.bottom && own.bottom !== "terminal") { const open = layoutState.panelOpen; showBottom(own.bottom); layoutState.panelOpen = open; }
      for (const p of document.querySelectorAll("#side > section")) p.hidden = p.dataset.panel !== layoutState.sideView;
      if (pv.open !== pvOn) previewShow(pvOn);
      else if (pvOn) previewWidth(Number(own?.pvWidth ?? store.get("pvWidth", 46)));
      layout();
      renderActivity();
    } finally { arranging = false; }
    if (first) keepArrangement({ pv: pv.open });
  }
  const narrow = () => innerWidth < 900;
  /**
   * The columns as wide as the window allows: the person's widths are kept, and only drawn smaller when the window has
   * no room (before, a wide agent's column pushed its text out of the screen). `edit` is what the editor keeps.
   */
  function fitColumns(L, width, edit) {
    const wide = L.panelOpen && !L.panelMax && (L.panelPos === "left" || L.panelPos === "right");
    const w = { side: L.sideOpen ? L.side : 0, agent: L.agentOpen ? L.agent : 0, panelWide: wide ? L.panelWide : 0 };
    let over = w.side + w.agent + w.panelWide + edit + 12 - width;
    for (const [k, least] of [["agent", 180], ["panelWide", 220], ["side", 170]]) {
      if (over <= 0) break;
      const less = Math.min(over, Math.max(0, w[k] - least));
      w[k] -= less;
      over -= less;
    }
    return w;
  }
  /** With the preview open the middle holds two parts. */
  const editorLeast = () => ($("preview-pane").hidden ? 200 : 445);
  function layout() {
    if (PHONE) return phoneLayout();
    // With VS Code in the middle, its own explorer and panel take the place of ours.
    const L = vs.on ? { ...layoutState, sideOpen: false, panelOpen: false } : layoutState;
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
      const fit = fitColumns(L, innerWidth, editorLeast());
      const side = `${fit.side}px`, agent = `${fit.agent}px`;
      const s1 = L.sideOpen ? "4px" : "0px", s3 = L.agentOpen ? "4px" : "0px";
      const panelOn = L.panelOpen;
      const max = panelOn && L.panelMax;
      if (!panelOn || L.panelPos === "bottom" || L.panelPos === "top") {
        const ph = !panelOn ? "0px" : max ? "minmax(0, 1fr)" : `${Math.min(L.panel, Math.max(90, innerHeight - 200))}px`;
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
        const pw = max ? "minmax(0, 1fr)" : `${fit.panelWide}px`;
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
    keepArrangement();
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
    // Copy and paste, which a terminal does not do by touch (owner's request, 2026-11-28).
    const sheet = () => import(`${BASE}pcfiles.js`);
    const flashKey = (b, key) => { const was = b.textContent; b.textContent = t(key); setTimeout(() => (b.textContent = was), 1400); };
    const copyBtn = el("button", { type: "button", text: t("pc.key.copy"), "data-tip": "tip.pc.key.copy", onpointerdown: (e) => e.preventDefault() });
    copyBtn.addEventListener("click", async () => {
      if (!terminal || !terminal.text) return;
      const sel = terminal.selection ? terminal.selection() : "";
      if (sel) {
        try { await navigator.clipboard.writeText(sel); return flashKey(copyBtn, "pc.copied"); } catch { /* the sheet below */ }
      }
      (await sheet()).textSheet({ t, text: sel || terminal.text() });
    });
    const pasteBtn = el("button", { type: "button", text: t("pc.key.paste"), "data-tip": "tip.pc.key.paste", onpointerdown: (e) => e.preventDefault() });
    pasteBtn.addEventListener("click", async () => {
      if (!terminal || !terminal.paste) return;
      let s = "";
      try { s = await navigator.clipboard.readText(); } catch { /* not allowed: the box below */ }
      if (s) return void terminal.paste(s);
      (await sheet()).textSheet({ t, editable: true, onSend: (v) => terminal.paste(v) });
    });
    const textBtn = el("button", { type: "button", text: t("pc.key.text"), "data-tip": "tip.pc.key.text", onpointerdown: (e) => e.preventDefault() });
    textBtn.addEventListener("click", async () => { if (terminal && terminal.text) (await sheet()).textSheet({ t, text: terminal.text() }); });
    keys.prepend(copyBtn, pasteBtn, textBtn);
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
      // From what is on the screen, up to all the room there is: the divider stays under the pointer and stops with it.
      const fit = fitColumns(vs.on ? { ...L, sideOpen: false, panelOpen: false } : L, innerWidth, editorLeast());
      const start = { x: e.clientX, y: e.clientY, side: fit.side, agent: fit.agent, panel: Math.min(L.panel, Math.max(90, innerHeight - 200)), panelWide: fit.panelWide };
      const most = (k) => innerWidth - 12 - editorLeast() - (fit.side + fit.agent + fit.panelWide - fit[k]);
      s.classList.add("drag");
      const move = (m) => {
        const dx = (m.clientX - start.x) * (rtl ? -1 : 1), dy = m.clientY - start.y;
        if (which === "side") L.side = Math.max(170, Math.min(most("side"), start.side + dx));
        // As narrow as Cursor lets it be: many keep the agent's column small.
        if (which === "agent") L.agent = Math.max(180, Math.min(most("agent"), start.agent - dx));
        if (which === "panel" && !vertical) L.panel = Math.min(innerHeight - 200, Math.max(90, start.panel + (L.panelPos === "top" ? dy : -dy)));
        if (which === "panel" && vertical) L.panelWide = Math.max(220, Math.min(most("panelWide"), start.panelWide + (L.panelPos === "left" ? dx : -dx)));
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
  // "How are you finding BitPull?" (rating.js, 2026-12-18): Projects counts as its part last touched: the assistant,
  // the editor, the terminal panel or the side view open.
  let ratingPart = "phone.editor";
  document.addEventListener("pointerdown", (e) => {
    const n = e.target.closest && e.target.closest("#agent, #editor, #panel, #side");
    if (!n) return;
    ratingPart = n.id === "agent" ? "phone.agent" : n.id === "editor" ? "phone.editor" : n.id === "panel" ? "pj.tab.terminal" : (VIEWS.find((v) => v.id === layoutState.sideView) || {}).label || "ide.explorer";
  }, true);
  {
    const sc = document.createElement("script");
    sc.src = "/ui/rating.js";
    sc.onload = () => window.BitPullRating && window.BitPullRating.start({ api, t, feature: () => `ide:${ratingPart}` });
    document.body.append(sc);
  }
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
  const output = (line) => {
    const o = $("output");
    o.textContent += `${line}\n`;
    if (o.textContent.length > 400_000) o.textContent = o.textContent.slice(-300_000);
    o.scrollTop = o.scrollHeight;
    // With VS Code in the middle BitPull's Output panel is hidden: the line shows for a few seconds instead.
    if (vs.on) notice(line);
  };
  let noticeTimer = null;
  function notice(text) {
    let box = $("vs-notice");
    if (!box) { box = el("div", { id: "vs-notice", class: "vs-notice", role: "status" }); document.body.append(box); }
    box.textContent = String(text).slice(0, 400);
    box.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { box.hidden = true; }, 7000);
  }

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
  /** VS Code in the middle follows BitPull's theme (unless the person chose another one in VS Code). */
  const syncVscodeTheme = () => { if (vs.on) api("/api/ide/vscode/theme", { dark: dark() }).catch(() => {}); };
  function setThemeChoice(choice) {
    try { localStorage.setItem("bitpull.theme", choice); } catch { /* private mode */ }
    paintTheme();
    syncVscodeTheme();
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
  const userEditorOpts = () => { const o = store.get("editorOpts", {}); return o && typeof o === "object" ? o : {}; };
  const theme = () => customTheme || (dark() ? "bitpull-dark" : "bitpull-light");
  const EDITOR_OPTS = () => ({ glyphMargin: true, automaticLayout: false, theme: theme(), minimap: { enabled: true, renderCharacters: false, scale: 1 }, fontSize: 13, lineHeight: 20, fontFamily: 'Menlo, Monaco, "Cascadia Code", Consolas, "Courier New", monospace', tabSize: 2, renderWhitespace: "selection", smoothScrolling: true, scrollBeyondLastLine: false, fixedOverflowWidgets: true, padding: { top: 4 }, stickyScroll: { enabled: true }, bracketPairColorization: { enabled: true }, guides: { bracketPairs: "active", indentation: true },
    // What the person brought from Cursor / VS Code (Settings › Import).
    ...userEditorOpts(),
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
    setupCompletion();
    setupNextEdit();
    applyKeybindings();
    applyUserSnippets();
    setupLsp();
    // The system's change counts only when "as the system" is chosen (handled with the icons, below).
    // The editors follow their boxes: one observer, not a timer per editor.
    new ResizeObserver(() => relayout()).observe($("editor-wrap"));
  }
  let outlineTimer = null;

  // ---- Tab completion: grey text from a small code model on this computer -----------------------------
  // Nothing leaves the computer and it costs no credits. Tab accepts, Esc ignores, typing goes on.
  const completion = { ready: false, checked: 0 };
  async function refreshCompletion() {
    completion.checked = Date.now();
    try { const s = await api("/api/ide/completion"); completion.ready = !!(s.enabled && s.ready); return s; } catch { completion.ready = false; return null; }
  }
  function setupCompletion() {
    // A phone types through the relay, too slow for this; older editors lack the hook.
    if (PHONE || !monaco.languages.registerInlineCompletionsProvider) return;
    refreshCompletion();
    let last = 0;
    monaco.languages.registerInlineCompletionsProvider({ pattern: "**" }, {
      async provideInlineCompletions(model, position, context, cancel) {
        // Ollama and the model may arrive while the editor is open (prepared by the app itself).
        if (!completion.ready) { if (Date.now() - completion.checked > 8000) refreshCompletion(); return { items: [] }; }
        const tab = tabs.find((x) => x.model === model);
        if (!tab || tab.secret) return { items: [] };
        // A short pause after the last key: one question when the person stops, not one per letter.
        const mine = ++last;
        await new Promise((r) => setTimeout(r, context.triggerKind === 1 ? 0 : 280));
        if (mine !== last || cancel.isCancellationRequested) return { items: [] };
        const text = model.getValue();
        const at = model.getOffsetAt(position);
        const ac = new AbortController();
        cancel.onCancellationRequested(() => ac.abort());
        try {
          const res = await fetch("/api/ide/complete", { method: "POST", signal: ac.signal, headers: { "content-type": "application/json", "x-bitpull-token": token },
            body: JSON.stringify({ prefix: text.slice(Math.max(0, at - 6000), at), suffix: text.slice(at, at + 2000), path: tab.path, language: model.getLanguageId() }) });
          const d = await res.json().catch(() => ({}));
          if (d.reason === "no_model") completion.ready = false;
          if (!d.text || cancel.isCancellationRequested) return { items: [] };
          return { items: [{ insertText: d.text, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) }] };
        } catch { return { items: [] }; }
      },
      disposeInlineCompletions() {},
      freeInlineCompletions() {},
    });
  }
  // ---- Tab "next edit": the change that follows from the last edits, a few lines away ---------------------
  // Same local model as the completion. The proposal shows under the lines it changes; Tab jumps there when it is
  // away from the cursor, then Tab applies it; Esc dismisses it.
  function setupNextEdit() {
    if (PHONE || !editor) return;
    const visible = editor.createContextKey("bitpullNextEdit", false);
    const nes = { shadow: new WeakMap(), edits: new WeakMap(), timer: null, current: null, zone: null, deco: [], asked: 0 };
    const clearShown = () => {
      if (nes.zone !== null) editor.changeViewZones((acc) => acc.removeZone(nes.zone));
      nes.zone = null;
      nes.deco = editor.deltaDecorations(nes.deco, []);
      nes.current = null;
      visible.set(false);
    };
    const show = (model, edit) => {
      clearShown();
      nes.current = { model, edit, version: model.getAlternativeVersionId() };
      const lines = edit.text === "" ? [] : edit.text.split("\n");
      if (edit.end > edit.start) nes.deco = editor.deltaDecorations([], [{ range: new monaco.Range(edit.start, 1, edit.end - 1, 1), options: { isWholeLine: true, className: "nes-old" } }]);
      const node = el("div", { class: "nes-zone" }, el("pre", { text: lines.join("\n") || t("ide.nes.delete") }), el("span", { class: "nes-hint", text: t("ide.nes.hint") }));
      editor.changeViewZones((acc) => { nes.zone = acc.addZone({ afterLineNumber: Math.max(0, edit.end - 1), heightInLines: Math.max(1, lines.length) + 1, domNode: node }); });
      visible.set(true);
    };
    const apply = () => {
      const c = nes.current;
      if (!c || c.model !== editor.getModel() || c.model.getAlternativeVersionId() !== c.version) return clearShown();
      const { start, end, text } = c.edit;
      const pos = editor.getPosition();
      // Away from the cursor: the first Tab jumps there.
      if (pos && (pos.lineNumber < start - 1 || pos.lineNumber > Math.max(start, end))) {
        editor.setPosition({ lineNumber: start, column: c.model.getLineFirstNonWhitespaceColumn(Math.min(start, c.model.getLineCount())) || 1 });
        editor.revealLineInCenterIfOutsideViewport(start);
        return;
      }
      const n = c.model.getLineCount();
      let range, insert;
      if (end > start) {
        const last = end - 1;
        range = last < n ? new monaco.Range(start, 1, last + 1, 1) : new monaco.Range(start, 1, last, c.model.getLineMaxColumn(last));
        insert = text === "" ? "" : last < n ? `${text}\n` : text;
      } else {
        range = new monaco.Range(start, 1, start, 1);
        insert = `${text}\n`;
      }
      clearShown();
      editor.executeEdits("bitpull-next-edit", [{ range, text: insert, forceMoveMarkers: true }]);
      editor.pushUndoStop();
    };
    editor.addCommand(monaco.KeyCode.Tab, apply, "bitpullNextEdit && !inlineSuggestionVisible && !suggestWidgetVisible");
    editor.addCommand(monaco.KeyCode.Escape, clearShown, "bitpullNextEdit");
    editor.onDidChangeModel(() => clearShown());
    editor.onDidChangeModelContent((e) => {
      const model = editor.getModel();
      if (!model) return;
      const tab = tabs.find((x) => x.model === model);
      const old = nes.shadow.get(model);
      const now = model.getLinesContent();
      nes.shadow.set(model, now);
      if (e.isFlush || e.isUndoing || e.isRedoing || !old || !tab || tab.secret) { clearShown(); return; }
      // What the person changed, line by line (an applied proposal counts too: it often leads to the next).
      const list = nes.edits.get(model) || [];
      for (const c of e.changes) {
        const from = c.range.startLineNumber;
        const before = old.slice(from - 1, c.range.endLineNumber).join("\n");
        const after = now.slice(from - 1, from - 1 + c.text.split("\n").length).join("\n");
        const prev = list[list.length - 1];
        if (prev && prev.line === from) prev.after = after.slice(0, 2000);
        else list.push({ line: from, before: before.slice(0, 2000), after: after.slice(0, 2000) });
      }
      nes.edits.set(model, list.slice(-8));
      if (nes.current && e.versionId !== nes.current.version) clearShown();
      clearTimeout(nes.timer);
      nes.timer = setTimeout(() => ask(model, tab), 650);
    });
    editor.onDidChangeModel(() => { const m = editor.getModel(); if (m && !nes.shadow.has(m)) nes.shadow.set(m, m.getLinesContent()); });
    async function ask(model, tab) {
      if (editor.getModel() !== model) return;
      // The local model may arrive while the editor is open.
      if (!completion.ready) { if (Date.now() - completion.checked > 8000) await refreshCompletion(); if (!completion.ready) return; }
      const pos = editor.getPosition();
      if (!pos) return;
      const n = model.getLineCount();
      const first = Math.max(1, pos.lineNumber - 25);
      const last = Math.min(n, pos.lineNumber + 25);
      const window = model.getLinesContent().slice(first - 1, last).join("\n");
      const version = model.getAlternativeVersionId();
      const mine = ++nes.asked;
      try {
        const r = await api("/api/ide/next-edit", { path: tab.path, language: model.getLanguageId(), window, firstLine: first, cursorLine: pos.lineNumber, edits: (nes.edits.get(model) || []).filter((x) => x.before !== x.after) });
        if (mine !== nes.asked || model.getAlternativeVersionId() !== version || editor.getModel() !== model || !r.edit) return;
        show(model, r.edit);
      } catch { /* the model is busy: no proposal */ }
    }
  }
  async function completionSettingsBox() {
    const toggle = el("input", { type: "checkbox" });
    const state = el("p", { class: "muted small" });
    const install = el("button", { type: "button", class: "primary", text: t("ide.complete.install"), "data-tip": "tip.ide.complete.install", hidden: true });
    const draw = (s) => {
      install.hidden = true;
      if (!s) { state.textContent = t("ide.complete.no_ollama"); return; }
      toggle.checked = s.enabled;
      if (!s.enabled) state.textContent = t("ide.complete.off");
      else if (s.preparing) { state.textContent = t("ide.complete.preparing"); setTimeout(async () => { if (!$("modal").hidden) draw(await refreshCompletion()); }, 3000); }
      else if (!s.ollama) state.textContent = s.problem === "disk_full" ? t("ide.complete.disk_full") : s.problem ? t("ide.complete.problem", { msg: s.problem }) : t("ide.complete.no_ollama");
      else if (s.ready) state.textContent = t("ide.complete.ready", { model: s.model });
      else { state.textContent = t("ide.complete.missing", { model: s.model }); install.hidden = false; }
    };
    toggle.addEventListener("change", async () => { try { draw(await api("/api/ide/completion", { enabled: toggle.checked })); await refreshCompletion(); } catch (err) { state.textContent = explain(err); } });
    install.addEventListener("click", async () => {
      install.disabled = true;
      try {
        const task = await api("/api/ide/completion/install", {});
        // The download goes on in the app if this window closes; here it shows its progress.
        for (;;) {
          await new Promise((r) => setTimeout(r, 1500));
          const tk = ((await api("/api/setup")).tasks || []).find((x) => x.id === task.id) || task;
          if (tk.state === "failed") { state.textContent = t("ide.complete.failed", { msg: tk.detail || "" }); break; }
          if (tk.state === "done") { draw(await refreshCompletion()); break; }
          state.textContent = t("ide.complete.downloading", { p: tk.progress || 0 });
          if ($("modal").hidden) break;
        }
      } catch (err) { state.textContent = explain(err); }
      install.disabled = false;
    });
    draw(await refreshCompletion());
    await modal(t("ide.complete.title"), [el("label", { class: "check" }, toggle, el("span", { text: ` ${t("ide.complete.toggle")}` })), state, install, el("p", { class: "muted small", text: t("ide.complete.privacy") })], [{ label: t("ide.ok"), value: null }]);
  }

  // ---- the voice with the agent: dictation into the box, and a spoken conversation (voice.js, as in the chat) ----
  // Whisper and Kokoro on this computer when they are there; the agent's answers are read aloud.
  let voice = null;
  const VOICE_IDS = { "chat-mic": "agent-mic", "chat-talk": "agent-talk", "chat-input": "prompt", "chat-box": "composer" };
  function setupVoice() {
    if (PHONE || voice) return;
    if (!window.BitPullVoice) {
      const sc = document.createElement("script");
      sc.src = `${BASE}voice.js`;
      sc.onload = () => { if (window.BitPullVoice) setupVoice(); };
      document.body.append(sc);
      return;
    }
    voice = window.BitPullVoice.create({
      t, api, explain, onPhone: false,
      $: (id) => $(VOICE_IDS[id] || id),
      lang: () => lang,
      whereModels: () => ({ where: t("ide.voice.where") }),
      say: (text) => {
        const b = $("voice-bar");
        b.hidden = false;
        b.dataset.state = "error";
        b.querySelector(".vb-text").textContent = text;
        clearTimeout(b.hideTimer);
        b.hideTimer = setTimeout(() => { if (b.dataset.state === "error") b.hidden = true; }, 8000);
      },
      canTalk: () => !!chosenModel(),
      ask: askAgentByVoice,
      stopAnswer: () => { if (session) api("/api/projects/stop", { id: session.id }).catch(() => {}); },
    });
  }
  /** Said aloud: sent to the agent as if typed; its words come back to be read (a question for the person is said too). */
  async function askAgentByVoice(text) {
    if (!(await ensureAgent())) throw new Error(t("pj.err.project_needs_model"));
    let v = await api("/api/projects/send", { id: session.id, text });
    renderAgent(v);
    let cursor = v.total ?? 0;
    const said = [];
    for (let i = 0; i < 240; i++) {
      v = await api("/api/projects/state", { id: session.id, after: cursor, wait: 15000 });
      renderAgent(v);
      for (const e of v.events || []) if (e.kind === "assistant" && e.text) said.push(e.text);
      cursor = v.total ?? cursor;
      if (v.status === "waiting" && v.pending) return { content: `${said.join("\n")}\n${t("ide.voice.waiting")}`.trim() };
      if (v.status === "limit") return { content: t("ide.voice.limit") };
      if (!["running", "paused"].includes(v.status)) break;
    }
    if (v.status === "error") return { error: said.join("\n") || explain(v.error || "error") };
    return { content: said.join("\n") || t("ide.voice.done") };
  }

  // ---- @docs: documentation kept on this computer ---------------------------------------------------------
  async function docsBox() {
    let list = [];
    try { list = (await api("/api/projects/docs")).docs || []; } catch (err) { output(explain(err)); return; }
    const name = el("input", { type: "text", placeholder: t("ide.docs.name.ph"), maxlength: "40" });
    const url = el("input", { type: "url", placeholder: "https://…" });
    const rows = list.map((d) => el("div", { class: "row" },
      el("span", { class: "grow", text: `@docs:${d.name} · ${d.pages} ${t("ide.docs.pages")} · ${d.url}` }),
      el("button", { type: "button", class: "ghost small", text: t("ide.docs.remove"), "data-tip": "tip.ide.docs.remove", onclick: async (e) => {
        try { await api("/api/projects/docs/remove", { name: d.name }); e.currentTarget.closest(".row").remove(); docsKnown = null; } catch (err) { output(explain(err)); }
      } })));
    const go = await modal(t("ide.docs.title"), [
      el("p", { class: "muted small", text: t("ide.docs.about") }),
      ...rows,
      el("label", {}, el("span", { text: t("ide.docs.name") }), name),
      el("label", {}, el("span", { text: t("ide.docs.url") }), url),
    ], [{ label: t("ide.close"), ghost: true, value: false }, { label: t("ide.docs.add"), value: true }]);
    if (!go || !name.value.trim() || !url.value.trim()) return;
    output(t("ide.docs.adding", { name: name.value.trim() }));
    const timer = setInterval(async () => { try { const a = (await api("/api/projects/docs")).adding; if (a) output(t("ide.docs.progress", { n: a.pages })); } catch { /* busy */ } }, 4000);
    try {
      const r = await api("/api/projects/docs/add", { name: name.value.trim(), url: url.value.trim() });
      docsKnown = null;
      output(t("ide.docs.added", { name: r.name, n: r.pages }));
    } catch (err) { output(explain(err)); }
    finally { clearInterval(timer); }
  }

  // ---- the real VS Code (VSCodium) in the middle -------------------------------------------------------
  // BitPull's agent, preview and publishing stay around it; its own extension ("BitPull bridge") links the two.
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  function vscodeLoading(text) {
    const box = $("vscode-loading");
    box.hidden = !text;
    box.textContent = text || "";
  }
  async function setupVscode() {
    try { await startVscodeView(); } finally { vsDecided(); }
  }
  async function startVscodeView() {
    if (PHONE) return;
    let st;
    if (vs.on) { layout(); vscodeLoading(t("ide.vs.starting")); }
    try { st = await api("/api/ide/vscode"); } catch {
      if (vs.on) { vs.on = false; $("ide").classList.remove("vscode"); vscodeLoading(""); layout(); }
      return;
    }
    if (!st.supported || !st.enabled) {
      store.set("vscodeOn", false);
      if (vs.on) { vs.on = false; $("ide").classList.remove("vscode"); vscodeLoading(""); layout(); }
      return;
    }
    store.set("vscodeOn", true);
    $("ide").classList.add("vscode");
    vs.on = true;
    vsDecided();
    layout();
    vscodeLoading(t("ide.vs.starting"));
    try {
      if (st.state !== "ready") st = await api("/api/ide/vscode/start", {});
      for (let i = 0; i < 1200 && st.state !== "ready"; i++) {
        if (st.state === "failed") throw new Error(st.error || "failed");
        vscodeLoading(st.state === "installing" ? t("ide.vs.downloading", { p: st.progress || 0 }) : t("ide.vs.starting"));
        await pause(500);
        st = await api("/api/ide/vscode");
      }
      if (st.state !== "ready") throw new Error("timeout");
    } catch (err) {
      // The classic editor stays: nothing is lost.
      store.set("vscodeOn", false);
      vs.on = false;
      $("ide").classList.remove("vscode");
      vscodeLoading("");
      layout();
      output(t("ide.vs.failed", { msg: err.message }));
      return;
    }
    vs.url = st.url;
    showVscodeFolder();
    syncVscodeModel();
    syncVscodeTheme();
    pollVscode();
  }
  // One VS Code window per project, kept open (hidden) while the person works on another one: its terminals
  // and the AI assistants running in them go on, and are there as they were on coming back. The oldest
  // beyond VS_KEEP closes, to spare memory. The window shown is always the one with id "vscode-frame".
  const VS_KEEP = 4;
  const vsFrames = new Map();
  function showVscodeFolder() {
    if (!vs.on || !vs.url || !folder || vs.folderShown === folder) return;
    vs.folderShown = folder;
    const u = new URL(vs.url);
    u.searchParams.set("folder", folder);
    const src = u.toString();
    const current = $("vscode-frame");
    let frame = vsFrames.get(folder);
    // VS Code moved (BitPull restarted): that window opens again at the new address.
    if (frame && frame.dataset.src !== src) { vsFrames.delete(folder); if (frame !== current) frame.remove(); else frame.dataset.src = ""; frame = null; }
    if (current && current !== frame) {
      if (current.dataset.src) { current.removeAttribute("id"); current.hidden = true; }
      else frame = current; // the page's first window, not used yet
    }
    if (!frame) {
      frame = document.createElement("iframe");
      frame.title = "VS Code";
      if (current && current !== frame) current.before(frame);
    }
    frame.id = "vscode-frame";
    frame.hidden = false;
    vsFrames.delete(folder);
    vsFrames.set(folder, frame);
    if (frame.dataset.src !== src) {
      frame.onload = () => vscodeLoading("");
      frame.dataset.src = src;
      frame.src = src;
    } else vscodeLoading("");
    for (const [f, old] of vsFrames) {
      if (vsFrames.size <= VS_KEEP) break;
      if (old === frame) continue;
      vsFrames.delete(f);
      old.remove();
    }
  }
  /** What VS Code tells: "Ask the agent" (Cmd+L) puts the selection in the agent's message. */
  async function pollVscode() {
    clearTimeout(vs.timer);
    if (!vs.on) return;
    try {
      let r = await api("/api/ide/vscode/events", { after: vs.after });
      if (vs.epoch && r.epoch !== vs.epoch) {
        // BitPull restarted: its events start again from 0.
        r = await api("/api/ide/vscode/events", { after: 0 });
        r.restarted = true;
      }
      vs.epoch = r.epoch;
      for (const e of r.events || []) {
        vs.after = e.n + 1;
        if (e.type === "applied" && e.done) {
          output(t("ide.vs.import.done", { s: e.done.settings, k: e.done.keybindings, e: e.done.extensions, n: e.done.of }));
        }
        if (e.type === "ask" && e.path) {
          const quote = e.selection ? `\n\n\`\`\`\n${e.selection.slice(0, 8000)}\n\`\`\`\n` : "";
          $("prompt").value = `${$("prompt").value}${$("prompt").value ? "\n" : ""}@${e.path}:${e.line || 1}${quote}`;
          layoutState.agentOpen = true;
          layout();
          $("prompt").focus();
        }
      }
      vs.current = r.current || {};
      // BitPull restarted (an update, a crash): VS Code's address changed, so the window opens it again.
      if (++vs.checks % 8 === 0 || r.restarted) await reopenVscodeIfMoved();
    } catch { /* the app is busy: next time */ }
    vs.timer = setTimeout(pollVscode, document.hidden ? 4000 : 1200);
  }
  async function reopenVscodeIfMoved() {
    let st = await api("/api/ide/vscode");
    if (st.state !== "ready" && st.state !== "installing" && st.state !== "starting") st = await api("/api/ide/vscode/start", {});
    if (st.state === "ready" && st.url && st.url !== vs.url) {
      // Another port: the page's rules allow only the one it was opened with, so the page opens again.
      if (vs.url && new URL(st.url).port !== new URL(vs.url).port) { saveWork(); location.reload(); return; }
      vs.url = st.url;
      vs.folderShown = null;
      vs.after = 0;
      showVscodeFolder();
      syncVscodeModel();
    }
  }
  // Files dropped from the desktop on VS Code's part of the window: to its terminal (see the bridge's "drop").
  (window.__bpTerminalDrops = window.__bpTerminalDrops || new Set()).add((x, y, paths) => {
    const frame = $("vscode-frame");
    if (!vs.on || !frame || frame.hidden) return false;
    const r = frame.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return false;
    api("/api/ide/vscode/drop", { paths, folder }).catch((err) => output(explain(err)));
    return true;
  });
  // Files dropped anywhere else in Projects: pictures go with the agent's next message (never "to the chat").
  window.bitpullAttach = (files) => {
    const pics = [...files].filter((f) => /\.(png|jpe?g|gif|webp)$/i.test(f.name));
    if (!pics.length) { output(t("ide.drop.where")); return; }
    addPromptPictures(pics.map((f) => (f.type ? f : new File([f], f.name, { type: `image/${/\.jpe?g$/i.test(f.name) ? "jpeg" : f.name.split(".").pop().toLowerCase()}` }))));
    layoutState.agentOpen = true;
    layout();
  };
  /** What the person has open in VS Code, sent with a message as Cursor does (not for files with keys). */
  function editorContext() {
    const c = vs.on && vs.current;
    if (!c || !c.path || !c.at || Date.now() - c.at > 30 * 60_000) return {};
    return { editor: { path: c.path, line: c.line || 1, selection: (c.selection || "").slice(0, 8000) } };
  }
  const vscodeCommand = (body) => api("/api/ide/vscode/command", body).catch((err) => output(explain(err)));
  async function toggleVscode() {
    try {
      const now = !(await api("/api/ide/vscode")).enabled;
      await api("/api/ide/vscode/settings", { enabled: now });
      output(t(now ? "ide.vs.on" : "ide.vs.off"));
      if (saveWork()) setTimeout(() => location.reload(), 800);
    } catch (err) { output(explain(err)); }
  }

  // ---- language servers: definition, references, rename, errors (ide-lsp.js) -------------------------------
  let lsp = null;
  let lspOn = true;
  const SECRET_NAME = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa|dsa))$/i;
  const isSecretRel = (rel) => SECRET_NAME.test(rel) || !!(tabs.find((x) => x.path === rel) || {}).secret;
  /** A file read into the editor without showing it (for "peek" at references). */
  async function loadModel(rel) {
    const uri = monaco.Uri.from({ scheme: "file", path: `/${rel}` });
    const have = monaco.editor.getModel(uri);
    if (have) return have;
    const r = await api("/api/ws/read", { folder, path: rel });
    if (r.binary || r.secret) return null;
    return monaco.editor.getModel(uri) || monaco.editor.createModel(r.text, undefined, uri);
  }
  /** A file opened as a tab without leaving the current one (a rename changes it: the person saves it). */
  async function loadTab(rel) {
    let tab = tabs.find((x) => x.path === rel);
    if (tab) return tab.model;
    const r = await api("/api/ws/read", { folder, path: rel });
    if (r.binary || r.secret) return null;
    tab = tabs.find((x) => x.path === rel);
    if (tab) return tab.model;
    const uri = monaco.Uri.from({ scheme: "file", path: `/${rel}` });
    const model = monaco.editor.getModel(uri) || monaco.editor.createModel(r.text, undefined, uri);
    tabs.push({ path: rel, model, mtime: r.mtime, saved: model.getAlternativeVersionId(), secret: r.secret });
    renderTabs();
    return model;
  }
  const lspSaid = new Set();
  async function setupLsp() {
    if (PHONE) return;
    let enabled = true;
    try { enabled = (await api("/api/ide/lsp")).enabled; } catch { /* an older app: on */ }
    try {
      const mod = await import(`${BASE}ide-lsp.js`);
      lsp = mod.startLsp({
        monaco, token, folder: () => folder, isSecret: isSecretRel, openFile: (p, line) => openFile(p, line), loadTab, loadModel,
        onStatus: (server, state, detail) => {
          // Said once per server and state: "installing" the first time, a failure with its reason.
          const key = `${server}:${state}`;
          if (lspSaid.has(key) || (state !== "installing" && state !== "failed")) return;
          lspSaid.add(key);
          const name = { typescript: "TypeScript", python: "Python", go: "Go", rust: "Rust" }[server] || server;
          output(state === "installing" ? t("ide.lsp.installing", { name }) : t(`ide.lsp.failed.${["needs_go", "needs_rust", "needs_clangd", "needs_jdtls", "needs_dotnet"].includes(detail) ? detail : "other"}`, { name, msg: detail || "" }));
        },
      });
      lspOn = enabled;
      if (!enabled) lsp.setEnabled(false);
    } catch { /* the editor works without them */ }
  }
  async function toggleLsp() {
    try {
      const now = !(await api("/api/ide/lsp")).enabled;
      await api("/api/ide/lsp", { enabled: now });
      if (lsp) lsp.setEnabled(now);
      output(t(now ? "ide.lsp.on" : "ide.lsp.off"));
      // Monaco's own TypeScript helpers change only when the editor starts: it starts again (unsaved work is kept).
      if (saveWork()) setTimeout(() => location.reload(), 1200);
    } catch (err) { output(explain(err)); }
  }

  // ---- import from Cursor / VS Code --------------------------------------------------------------------
  /** "cmd+shift+k", "ctrl+k ctrl+c" → the editor's key code (cmd is ⌘ on a Mac, ctrl elsewhere). */
  function keyCode(spec) {
    const K = monaco.KeyCode, M = monaco.KeyMod;
    const named = { enter: K.Enter, escape: K.Escape, tab: K.Tab, space: K.Space, backspace: K.Backspace, delete: K.Delete, up: K.UpArrow, down: K.DownArrow, left: K.LeftArrow, right: K.RightArrow, home: K.Home, end: K.End, pageup: K.PageUp, pagedown: K.PageDown, insert: K.Insert,
      "/": K.Slash, "\\": K.Backslash, ",": K.Comma, ".": K.Period, ";": K.Semicolon, "'": K.Quote, "`": K.Backquote, "[": K.BracketLeft, "]": K.BracketRight, "-": K.Minus, "=": K.Equal };
    const one = (part) => {
      let code = 0, key = null;
      for (const p of part.split("+")) {
        if (p === "cmd" || p === "meta" || p === "win") code |= isMac ? M.CtrlCmd : M.WinCtrl;
        else if (p === "ctrl") code |= isMac ? M.WinCtrl : M.CtrlCmd;
        else if (p === "shift") code |= M.Shift;
        else if (p === "alt" || p === "option") code |= M.Alt;
        else if (/^[a-z]$/.test(p)) key = K[`Key${p.toUpperCase()}`];
        else if (/^[0-9]$/.test(p)) key = K[`Digit${p}`];
        else if (/^f([1-9]|1[0-9])$/.test(p)) key = K[p.toUpperCase()];
        else if (p in named) key = named[p];
        else return null;
      }
      return key ? code | key : null;
    };
    const parts = spec.trim().split(/\s+/).map(one);
    if (!parts.length || parts.some((x) => x === null) || parts.length > 2) return null;
    return parts.length === 2 ? M.chord(parts[0], parts[1]) : parts[0];
  }
  function applyKeybindings() {
    const list = store.get("keybindings", []);
    if (!Array.isArray(list) || !list.length || !monaco.editor.addKeybindingRules) return;
    const rules = list.map((k) => ({ keybinding: keyCode(k.key), command: k.command, ...(k.when ? { when: k.when } : {}) })).filter((r) => r.keybinding !== null);
    try { monaco.editor.addKeybindingRules(rules); } catch { /* an unknown command: the others stay */ }
  }
  /** In the real VS Code: almost all settings, the shortcuts and every extension (they run code, as in Cursor). */
  async function importIntoVscode(offer, editors) {
    let chosen = editors[0].id;
    let pv = null;
    const pick = el("select", {}, ...editors.map((e) => el("option", { value: e.id, text: e.name })));
    const body = el("div");
    const boxes = {};
    const line = (k, text, on) => { boxes[k] = el("input", { type: "checkbox", checked: on }); return on ? el("div", {}, el("label", { class: "check" }, boxes[k], el("span", { text: ` ${text}` }))) : ""; };
    const draw = async () => {
      clear(body).append(el("p", { class: "muted small", text: t("ide.import.reading") }));
      try { pv = await api("/api/ide/vscode/import/preview", { editor: chosen }); } catch (err) { clear(body).append(el("p", { text: explain(err) })); return; }
      clear(body).append(
        line("settings", t("ide.vs.import.settings", { n: pv.settings }), pv.settings > 0),
        line("keys", t("ide.vs.import.keys", { n: pv.keybindings }), pv.keybindings > 0),
        line("ext", t("ide.vs.import.ext", { n: pv.extensions.length }), pv.extensions.length > 0),
        pv.extensions.length ? el("p", { class: "muted small", text: pv.extensions.map((x) => x.name).join(", ") }) : "",
        el("p", { class: "muted small", text: t("ide.vs.import.warn") }),
      );
    };
    pick.addEventListener("change", () => { chosen = pick.value; draw(); });
    await draw();
    if (offer && (!pv || (!pv.settings && !pv.keybindings && !pv.extensions.length))) return;
    const go = await modal(offer ? t("ide.import.offer", { name: editors[0].name }) : t("ide.import.title"),
      [...(editors.length > 1 ? [pick] : []), body],
      [{ label: offer ? t("ide.import.later") : t("pj.no"), ghost: true, value: false }, { label: t("ide.import.go"), value: true }]);
    if (!go || !pv) return;
    try {
      const r = await api("/api/ide/vscode/import", { editor: chosen, settings: !!boxes.settings?.checked, keybindings: !!boxes.keys?.checked, extensions: !!boxes.ext?.checked });
      output(t(r.now ? "ide.vs.import.sent" : "ide.vs.import.later"));
    } catch (err) { output(explain(err)); }
  }
  async function importFromEditor(offer) {
    let editors = [];
    try { editors = (await api("/api/ide/import")).editors || []; } catch { /* none */ }
    if (!editors.length) { if (!offer) await modal(t("ide.import.title"), el("p", { text: t("ide.import.none") }), [{ label: t("ide.ok"), value: null }]); return; }
    if (vs.on) return importIntoVscode(offer, editors);
    let chosen = editors[0].id;
    let pv = null;
    const pick = el("select", {}, ...editors.map((e) => el("option", { value: e.id, text: e.name })));
    const body = el("div");
    const boxes = {};
    // One choice per line, only for what there is to bring.
    const line = (k, text, on) => { boxes[k] = el("input", { type: "checkbox", checked: on }); return on ? el("div", {}, el("label", { class: "check" }, boxes[k], el("span", { text: ` ${text}` }))) : ""; };
    let something = false;
    const draw = async () => {
      clear(body).append(el("p", { class: "muted small", text: t("ide.import.reading") }));
      try { pv = await api("/api/ide/import/preview", { editor: chosen }); } catch (err) { clear(body).append(el("p", { text: explain(err) })); return; }
      const nOpts = Object.keys(pv.options).length;
      something = nOpts > 0 || !!pv.colorTheme || !!pv.iconTheme || pv.keybindings.length > 0 || pv.snippets.length > 0 || pv.extensions.length > 0;
      clear(body).append(
        line("options", t("ide.import.options", { n: nOpts }), nOpts > 0),
        line("theme", t("ide.import.theme", { name: pv.colorTheme }), !!pv.colorTheme),
        line("icons", t("ide.import.icons", { name: pv.iconTheme }), !!pv.iconTheme),
        line("keys", t("ide.import.keys", { n: pv.keybindings.length }), pv.keybindings.length > 0),
        line("snippets", t("ide.import.snippets", { n: pv.snippets.length }), pv.snippets.length > 0),
        line("ext", t("ide.import.ext", { n: pv.extensions.length }), pv.extensions.length > 0),
        pv.extensions.length ? el("p", { class: "muted small", text: pv.extensions.map((x) => x.name).join(", ") }) : "",
        el("p", { class: "muted small", text: t("ide.import.notes", { n: pv.skipped }) }),
      );
    };
    pick.addEventListener("change", () => { chosen = pick.value; draw(); });
    await draw();
    // The first time: only when there is something to bring.
    if (offer && !something) return;
    const go = await modal(offer ? t("ide.import.offer", { name: editors[0].name }) : t("ide.import.title"),
      [...(editors.length > 1 ? [pick] : []), body],
      [{ label: offer ? t("ide.import.later") : t("pj.no"), ghost: true, value: false }, { label: t("ide.import.go"), value: true }]);
    if (!go || !pv) return;
    const done = [];
    if (boxes.options?.checked && Object.keys(pv.options).length) {
      store.set("editorOpts", pv.options);
      for (const ed of [editor, editor2, diffEditor]) if (ed) ed.updateOptions(userEditorOpts());
      done.push(t("ide.import.done.options"));
    }
    if (boxes.keys?.checked && pv.keybindings.length) { store.set("keybindings", pv.keybindings); applyKeybindings(); done.push(t("ide.import.done.keys")); }
    if (boxes.snippets?.checked && pv.snippets.length) { store.set("snippets", pv.snippets); applyUserSnippets(); done.push(t("ide.import.done.snippets", { n: pv.snippets.length })); }
    if (boxes.ext?.checked && pv.extensions.length) {
      let ok = 0;
      for (const [i, x] of pv.extensions.entries()) {
        output(t("ide.import.installing", { name: x.name, i: i + 1, n: pv.extensions.length }));
        try { await api("/api/extensions/install", { id: x.id }); ok++; } catch { /* not on Open VSX: skipped */ }
      }
      await applyContributions().catch(() => {});
      done.push(t("ide.import.done.ext", { ok, n: pv.extensions.length }));
    }
    if (boxes.theme?.checked && pv.colorTheme) {
      const th = extThemes.find((x) => x.label === pv.colorTheme);
      if (th) { await useColorTheme(th.id); done.push(t("ide.import.done.theme", { name: pv.colorTheme })); }
      else if (/light/i.test(pv.colorTheme)) setThemeChoice("light");
    }
    if (boxes.icons?.checked && pv.iconTheme) {
      try {
        const list = (await api("/api/icon-themes")).themes || [];
        const th = list.find((x) => x.id.endsWith(`/${pv.iconTheme}`));
        if (th) { await useIconTheme(th.id); done.push(t("ide.import.done.icons")); }
      } catch { /* the bundled icons stay */ }
    }
    output(done.length ? t("ide.import.done", { what: done.join(", ") }) : t("ide.import.nothing"));
  }
  /** Once, the first time Projects opens on a computer with Cursor or VS Code: offer to bring their settings. */
  async function offerImport() {
    if (PHONE) return;
    await vsDecision;
    // VS Code takes much more than the classic editor: offered once more there.
    const key = vs.on ? "importOfferedVs" : "importOffered";
    if (store.get(key, false)) return;
    store.set(key, true);
    await importFromEditor(true);
  }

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
          e.dir ? el("button", { class: "ib", "data-tip": "tip.ide.add_files.here", onclick: (ev) => { ev.stopPropagation(); addFiles(e.path); } }, icon("add-files")) : null,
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
  // ---- adding files to the project by hand: the explorer's "Add files", the agent's attach button ------------
  // On the computer they are its own files (the browser's picker). On a phone too they are the COMPUTER's
  // (owner's request, 2026-11-30: "as if working from the PC"), copied there by path; the phone's own files
  // and camera stay one tap away ("From the phone"), sent in pieces.
  const filePicker = el("input", { type: "file", multiple: true, hidden: true });
  document.body.append(filePicker);
  /** Files chosen with the browser's own picker (the phone's on a phone); [] if closed. */
  const localFiles = () => new Promise((done) => {
    filePicker.value = "";
    filePicker.onchange = () => done([...filePicker.files]);
    filePicker.oncancel = () => done([]);
    filePicker.click();
  });
  /** A file of this page saved in the project, in pieces of 768 KB; gives back where it went (a free name). */
  async function uploadFile(file, dir) {
    const PIECE = 768 * 1024;
    let path = dir && dir !== "." ? `${dir}/${file.name}` : file.name;
    let at = 0;
    do {
      const part = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
      let bin = "";
      for (let i = 0; i < part.length; i += 0x8000) bin += String.fromCharCode(...part.subarray(i, i + 0x8000));
      path = (await api("/api/ws/upload", { folder, path, data: btoa(bin), offset: at })).path;
      at += part.length;
    } while (at < file.size);
    return path;
  }
  /** Lets the person pick files and puts them in `dir` of the project; gives back their paths there. */
  async function addFiles(dir = ".", fail = output) {
    if (!folder) return [];
    const added = [];
    try {
      let files = null;
      if (PHONE) {
        const { pickPcFiles } = await import(`${BASE}pcfiles.js`);
        const r = await pickPcFiles({ api, t, alt: t("pc.from.phone") });
        if (!r) return [];
        if (r === "alt") files = await localFiles();
        else added.push(...(await api("/api/ws/add-files", { folder, dir, paths: r.paths })).paths);
      } else files = await localFiles();
      for (const f of files || []) added.push(await uploadFile(f, dir));
    } catch (err) { fail(explain(err)); }
    if (added.length) {
      if (dir !== ".") opened.add(dir);
      refreshTree();
      output(t("ide.add_files.done", { n: added.length, list: added.join(", ") }));
    }
    return added;
  }
  $("add-files").addEventListener("click", () => addFiles("."));
  $("refresh").addEventListener("click", () => { refreshTree(); refreshGit(); });
  $("collapse-all").addEventListener("click", () => { opened.clear(); opened.add("."); refreshTree(); });

  // ---- tabs, breadcrumbs, the editor ------------------------------------------------------------------
  // A shared tab is saved on the host's computer as people type: never "unsaved" here.
  const isDirty = (tab) => tab.model && !tab.collab && tab.model.getAlternativeVersionId() !== tab.saved;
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
    // In VS Code the file opens there; saved tabs of the classic editor are not reopened.
    if (vs.on) { if (!quiet) vscodeCommand({ type: "open", folder, path, ...(line ? { line } : {}) }); return; }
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
      if (typeof collabHostTab === "function") collabHostTab(tab);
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
    // A host's file that runs on its computer (scripts, AI instructions, CI): a guest only reads it.
    ed.updateOptions({ readOnly: !!tab.readOnly });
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
    if (!tab || tab.collab) return;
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
  $("review-close").addEventListener("click", () => { reviewList = null; $("review-files").hidden = true; closeReview(); });

  /**
   * Every file the agent changed, one after the other in the same view (as Cursor's review): keep or undo each
   * file, or piece by piece, move with ← →, or keep or undo all of them at once.
   */
  let reviewList = null;
  function reviewAll(paths) {
    if (!paths.length) return;
    reviewList = { paths, i: 0 };
    reviewAgentChange(paths[0]);
  }
  function reviewStep(d) {
    if (!reviewList) return;
    const i = reviewList.i + d;
    if (i < 0 || i >= reviewList.paths.length) { reviewList = null; $("review-files").hidden = true; return; }
    reviewList.i = i;
    reviewAgentChange(reviewList.paths[i]);
  }
  $("review-prev").addEventListener("click", () => reviewStep(-1));
  $("review-next").addEventListener("click", () => reviewStep(1));
  async function reviewAllAt(keep) {
    if (!reviewList || !session) return;
    // Keeping loses nothing: only undoing asks.
    const ok = keep || await confirmBox(t("ide.review.undoall"), t("ide.review.undoall.q", { n: reviewList.paths.length }), t("ide.review.undoall"), true);
    if (!ok) return;
    const paths = reviewList.paths;
    reviewList = null;
    $("review-files").hidden = true;
    closeReview();
    if (keep) return output(t("ide.review.kept", { n: paths.length }));
    for (const p of paths) {
      try { const r = await api("/api/projects/original", { id: session.id, path: p }); await writeAgentFile(p, r.before ?? ""); } catch (err) { output(explain(err)); }
    }
    output(t("ide.review.undone", { n: paths.length }));
  }
  $("review-keep-all").addEventListener("click", () => reviewAllAt(true));
  $("review-undo-all").addEventListener("click", () => reviewAllAt(false));

  /** The agent's change to a file: compared with the file as it was before the agent started. */
  async function reviewAgentChange(path) {
    if (!session) return;
    if (vs.on) return vscodeCommand({ type: "diff", id: session.id, path, folder });
    // In a review of all the files: where this one is, and keeping or undoing it moves to the next one.
    const inList = reviewList && reviewList.paths[reviewList.i] === path;
    try {
      const r = await api("/api/projects/original", { id: session.id, path });
      showReview({
        title: t("ide.review.agent", { path }), before: r.before ?? "", after: r.now ?? "", path, pieces: true,
        acceptLabel: t("ide.review.keep"), rejectLabel: t("ide.review.revert_all"),
        accept: async (text) => { if (text !== r.now) await writeAgentFile(path, text); if (inList) reviewStep(1); },
        reject: async () => { await writeAgentFile(path, r.before ?? ""); if (inList) reviewStep(1); },
      });
      $("review-files").hidden = !inList;
      if (inList) $("review-pos").textContent = `${reviewList.i + 1}/${reviewList.paths.length}`;
    } catch (err) { output(explain(err)); }
  }
  /** A file the agent changed: in its own copy for an agent in a worktree, else in the project. */
  async function writeAgentFile(path, text) {
    // A file of another project (a full path): written through the agent, which knows it is allowed there.
    const elsewhere = /^(\/|[A-Za-z]:[\\/])/.test(path);
    if (!session || (!session.worktree && !elsewhere)) return writeFrom(path, text);
    try { await api("/api/projects/write", { id: session.id, path, content: text }); } catch (err) { output(explain(err)); }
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
    { label: t("ide.agent.new.wt"), run: () => newAgent("worktree") },
    { label: t("ide.agent.new.bg"), run: newBackgroundAgent },
    { label: t("cloud.new"), run: () => cloudNew(null) },
    { label: t("cloud.handoff"), run: () => (session ? cloudNew(session) : cloudNew(null)) },
    { label: t("cloud.title"), run: cloudBox },
    { label: t("ide.agents.files"), run: agentFilesBox },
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
    { label: t("ide.sub.title"), run: () => subagentSettingsBox() },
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
        // A merge conflict (UU, AA, DD, AU, UA, DU, UD): the model can propose the resolved file.
        if (CONFLICT.has(`${f.staged || " "}${f.unstaged || " "}`)) {
          changes.append(el("li", { title: f.path, class: "conflict", onclick: () => openFile(f.path) },
            fileIcon(f.path.split("/").pop(), false), el("span", { class: "name", text: f.path.split("/").pop() }), el("span", { class: "grow" }),
            el("button", { class: "ghost small", text: t("ide.git.resolve"), "data-tip": "tip.ide.git.resolve", onclick: (e) => { e.stopPropagation(); resolveWithAi(f.path); } }),
            el("span", { class: "badge bad", text: "!" })));
          continue;
        }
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
  const CONFLICT = new Set(["UU", "AA", "DD", "AU", "UA", "DU", "UD"]);
  /**
   * The model chosen for agents, for one answer. Nothing asks again whether the project may go to a model outside this
   * computer: choosing it is the yes, and the privacy policy says it (owner, 2026-12-24).
   */
  async function modelForOneAnswer() {
    const m = chosenModel();
    if (!m) { output(t("pj.err.project_needs_model")); return null; }
    return { model: m.model, paid: !!m.paid, ...(m.rented ? { rented: true } : {}), placement: m.own ? "mine" : "auto", ...(m.own ? {} : { remoteConfirmed: true }) };
  }
  // The pull request's title and description, written by the model from the branch's changes; the person copies them.
  $("git-ai-pr").addEventListener("click", async () => {
    const m = await modelForOneAnswer();
    if (!m) return;
    const btn = $("git-ai-pr");
    btn.disabled = true;
    $("git-msg").textContent = t("ide.git.ai.working");
    try {
      const r = await api("/api/projects/pr-description", { folder, ...m });
      $("git-msg").textContent = "";
      const text = `${r.title}\n\n${r.body}`;
      const area = el("textarea", { class: "pr-text", rows: 14, spellcheck: "false" });
      area.value = text;
      const choice = await modal(t("ide.git.pr.title"), [el("p", { class: "muted small", text: t("ide.git.pr.hint") }), area], [{ label: t("ide.ok"), ghost: true, value: null }, { label: t("ide.git.pr.copy"), value: "copy" }]);
      if (choice === "copy") { try { await navigator.clipboard.writeText(area.value); output(t("ide.git.pr.copied")); } catch { output(area.value); } }
      if (r.cost) output(t("ide.git.ai.cost", { n: Math.round(r.cost * 1000) / 1000 }));
    } catch (err) { $("git-msg").textContent = explain(err); }
    btn.disabled = false;
  });
  // Autopilot (as Cursor's): the pull request is followed until it is merged; failed checks, conflicts and comments are fixed and pushed.
  $("git-autopilot").addEventListener("click", () => autopilotBox());
  async function autopilotBox() {
    let list = [];
    try { list = (await api("/api/projects/autopilot/list", {})).autopilots.filter((a) => a.folder === folder); } catch {}
    const input = el("input", { type: "text", placeholder: t("ide.ap.pr"), "aria-label": t("ide.ap.pr") });
    const auto = el("input", { type: "checkbox", id: "ap-auto" });
    const runs = list.map((a) => el("div", { class: "ap-run" }, el("b", { text: `${a.pr ? `#${a.pr.replace(/^.*\/pull\//, "")}` : t("ide.ap.branch")} · ${a.end ? t(`ide.ap.end.${a.end}`) : t("ide.ap.running")}` }), el("pre", { class: "qc-pre", text: a.lines.slice(-12).join("\n") || "…" })));
    const choice = await modal(t("ide.ap.title"), [
      el("p", { class: "muted small", text: t("ide.ap.hint") }), input,
      el("label", { class: "small", "data-tip": "tip.ide.ap.auto" }, auto, ` ${t("ide.ap.auto")}`), ...runs,
    ], [
      { label: t("ide.ok"), ghost: true, value: null },
      ...(list.length ? [{ label: t("ide.ap.refresh"), ghost: true, value: "again" }] : []),
      ...(list.some((a) => !a.end) ? [{ label: t("ide.ap.stop"), ghost: true, value: "stop" }] : []),
      { label: t("ide.ap.start"), value: "start" },
    ]);
    if (choice === "again") return autopilotBox();
    if (choice === "stop") {
      for (const a of list.filter((x) => !x.end)) await api("/api/projects/autopilot/stop", { id: a.id }).catch(() => {});
      return output(t("ide.ap.stopped"));
    }
    if (choice !== "start") return;
    const m = await modelForOneAnswer();
    if (!m) return;
    try {
      await api("/api/projects/autopilot", { folder, pr: input.value.trim(), mode: auto.checked ? "auto" : "edits", ...m });
      output(t("ide.ap.started"));
      return autopilotBox();
    } catch (err) { output(explain(err)); }
  }
  $("git-ai-message").addEventListener("click", async () => {
    const m = await modelForOneAnswer();
    if (!m) return;
    const btn = $("git-ai-message");
    btn.disabled = true;
    $("git-msg").textContent = t("ide.git.ai.working");
    try {
      const r = await api("/api/projects/commit-message", { folder, ...m });
      $("git-message").value = r.message;
      $("git-msg").textContent = r.staged ? "" : t("ide.git.ai.all");
      if (r.cost) output(t("ide.git.ai.cost", { n: Math.round(r.cost * 1000) / 1000 }));
    } catch (err) { $("git-msg").textContent = explain(err); }
    finally { btn.disabled = false; }
  });
  async function resolveWithAi(path) {
    const m = await modelForOneAnswer();
    if (!m) return;
    $("git-msg").textContent = t("ide.git.resolve.working", { path });
    try {
      const r = await api("/api/projects/resolve-conflict", { folder, path, ...m });
      $("git-msg").textContent = "";
      showReview({ title: t("ide.git.resolve.title", { path }), before: r.before, after: r.after, path, pieces: false, acceptLabel: t("ide.git.resolve.accept"), rejectLabel: t("pj.refuse"),
        accept: async () => { await writeFrom(path, r.after); try { await api("/api/ws/git/stage", { folder, paths: [path] }); } catch (err) { output(explain(err)); } gitRefresh(); },
        reject: () => {} });
    } catch (err) { $("git-msg").textContent = explain(err); }
  }
  $("git-refresh").addEventListener("click", gitRefresh);
  $("sb-branch").addEventListener("click", () => showSide("git"));
  $("git-commit").addEventListener("click", async () => {
    try { const r = await api("/api/ws/git/commit", { folder, message: $("git-message").value }); $("git-message").value = ""; output(r.output); gitRefresh(); } catch (err) { $("git-msg").textContent = explain(err); }
  });
  $("git-push").addEventListener("click", async () => {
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
  const pv = { open: false, editing: false, url: "", target: "", src: "", opened: null, device: store.get("pvDevice", "desktop"), timer: null, lastLog: 0 };
  function previewShow(on) {
    pv.open = on;
    // Remembered: after a restart of BitPull the preview is there again, as it was.
    store.set("pvOpen", on);
    keepArrangement({ pv: on });
    $("preview-pane").hidden = !on;
    $("preview-sash").hidden = !on;
    $("ide").classList.toggle("with-preview", on);
    $("toggle-preview").classList.toggle("on", on);
    const pct = Number(arrangement(folder)?.pvWidth ?? store.get("pvWidth", 46));
    $("ide").style.setProperty("--preview-w", `${pct}%`);
    if (on) requestAnimationFrame(() => previewWidth(pct));
    clearTimeout(pv.timer);
    previewPoll();
    if (!on && filmBoard) filmBoard.stop();
    layout();  // the columns leave room for it
  }
  /** `url`: the proxy's address shown in the frame; `target`: the site's own address, shown to the person. */
  /**
   * On a phone the proxy's "localhost" is the phone itself: the preview is shown from BitPull's second
   * address, whose pages the phone's /app page relays to this preview only (pv-bridge.js, remote.ts).
   */
  function phonePreviewSrc(url) {
    let origin = null;
    try { origin = window.parent && window.parent.bpPreviewOrigin; } catch { /* not the phone's /app */ }
    if (!origin) return null;
    const u = new URL(url);
    return `${origin}${u.pathname}${u.search}${u.hash}`;
  }
  function previewLoad(url, target) {
    pv.url = url;
    if (target) pv.target = target;
    // Remembered with the project: coming back to it shows its own site again. How it was started stays
    // while the site is the same one (after a restart BitPull starts it again the same way).
    if (folder) {
      const sites = store.get("pvSites", {});
      const old = sites[folder] || {};
      const same = (() => { try { return new URL(old.target).origin === new URL(pv.target || url).origin; } catch { return false; } })();
      sites[folder] = { url, target: pv.target, ...(same && old.how ? { how: old.how, command: old.command } : {}) };
      store.set("pvSites", sites);
    }
    $("pv-url").value = pv.target || url;
    $("pv-empty").hidden = true;
    $("pv-frame").hidden = false;
    let src = url;
    if (PHONE) {
      src = phonePreviewSrc(url);
      // The bridge is still starting (just connected): tried again in a moment.
      if (!src) { pv.src = ""; setTimeout(() => { if (pv.url === url && !pv.src) previewLoad(url); }, 1500); return; }
    }
    if (pv.src !== src) { pv.src = src; $("pv-frame").src = src; }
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
  /** The site's servers that belong to another project than the one open: their previews are not this one's. */
  const sameFolder = (a, b) => String(a || "").replace(/[\\/]+$/, "").toLowerCase() === String(b || "").replace(/[\\/]+$/, "").toLowerCase();
  const sameOrigin = (a, b) => { try { const x = new URL(a), y = new URL(b); return x.port === y.port && x.protocol === y.protocol; } catch { return false; } };
  const otherProject = (st, target) => (st.servers || []).some((s) => s.url && sameOrigin(s.url, target) && !sameFolder(s.cwd, folder));
  /** How the preview of the project open now was started, for starting it again the same way after a restart. */
  function rememberHow(how, command) {
    if (!folder) return;
    const sites = store.get("pvSites", {});
    if (!sites[folder]) return;
    sites[folder] = { ...sites[folder], how, ...(command ? { command } : {}) };
    store.set("pvSites", sites);
  }
  /**
   * Shows the site of the project open now: its running server; else the address last shown with it, if it
   * still answers; else, if BitPull had started it (after a restart its server is gone), BitPull starts it
   * again the same way; else the "Start preview" button.
   */
  /**
   * A video's folder (film.json) has no site: the preview shows its scenes as they are made, with what is happening
   * and how far it is (2026-12-23). True when it is one.
   */
  let filmBoard = null;
  async function filmForFolder() {
    const f = folder;
    const film = !!f && (await api("/api/video/live", { folder: f }).then(() => true, () => false));
    if (f !== folder) return false;
    $("preview-pane").classList.toggle("film", film);
    $("pv-film").hidden = !film;
    $("pv-film-title").hidden = !film;
    if (!film) { filmBoard?.stop(); return false; }
    if (!window.BitPullVideoLive) await new Promise((r) => { const sc = document.createElement("script"); sc.src = "/ui/videolive.js"; sc.onload = sc.onerror = r; document.body.append(sc); });
    filmBoard ||= window.BitPullVideoLive?.mount($("pv-film"), {
      api, t, phone: PHONE, say: explain,
      session: () => (session && sameProject() && session.id) || "",
      file: (path) => fetch(`/api/video/file?path=${encodeURIComponent(path)}`, { headers: { "x-bitpull-token": BP.token } }).then((r) => (r.ok ? r.blob() : null)),
    });
    if (pv.open) filmBoard?.show(f); else filmBoard?.stop();
    return true;
  }
  async function previewForFolder() {
    if (!folder || pv.finding) return;
    if (await filmForFolder()) return;
    pv.finding = true;
    try {
      let st = null;
      try { st = await api("/api/preview/state"); } catch { return; }
      const mine = (st.servers || []).filter((s) => s.running && s.url && sameFolder(s.cwd, folder)).sort((a, b) => b.started - a.started)[0];
      const saved = store.get("pvSites", {})[folder];
      if (mine) { await previewOpen(saved && sameOrigin(saved.target, mine.url) ? saved.target : mine.url); return; }
      if (!saved || !saved.target || otherProject(st, saved.target)) { $("pv-msg").textContent = ""; return; }
      // Still running (a server left from before, or started in a terminal): opened, never started twice.
      const alive = await api("/api/preview/alive", { url: saved.target }).then((r) => r.alive, () => false);
      if (alive) { await previewOpen(saved.target); return; }
      if (saved.how === "auto") { $("pv-msg").textContent = t("ide.pv.again"); await previewAuto(); return; }
      if (saved.how === "command" && saved.command) { $("pv-command").value = saved.command; $("pv-msg").textContent = t("ide.pv.again"); await previewStart(); return; }
      // Started somewhere else (a terminal) and stopped: said plainly, with the button to start it.
      $("pv-msg").textContent = t("ide.pv.down", { url: saved.target });
    } finally { pv.finding = false; }
  }
  /** A phone app (Expo): the "On the phone" button, and its QR code for Expo Go. */
  async function phoneCheck() {
    if (!folder || PHONE) return void ($("pv-phone").hidden = true);
    const r = await api("/api/preview/phone", { folder }).catch(() => ({ expo: false }));
    $("pv-phone").hidden = !r.expo;
  }
  $("pv-phone").addEventListener("click", async () => {
    let r;
    try { r = await api("/api/preview/phone", { folder }); } catch (err) { return output(explain(err)); }
    const body = [el("p", { text: t("ide.pv.phone.steps") })];
    // As a picture: an image never runs anything, whatever its content.
    if (r.svg) body.push(el("img", { class: "phone-qr", alt: r.url, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(r.svg)}` }), el("p", { class: "muted small", text: r.url }));
    else body.push(el("p", { class: "muted", text: t("ide.pv.phone.nolan") }));
    if (!r.running) body.push(el("p", { class: "muted small", text: t("ide.pv.phone.notrunning") }));
    await modal(t("ide.pv.phone.title"), body, [{ label: t("ide.ok"), value: null }]);
  });
  /** Another project: the preview forgets the last one's site (it stays remembered with that project). */
  function previewReset() {
    if (pv.editing) editMode(false);
    marks.length = 0; marksCount = 0; drawMarks("");
    pv.url = ""; pv.target = ""; pv.src = ""; pv.lastLog = 0;
    $("pv-frame").src = "about:blank";
    $("pv-frame").hidden = true;
    $("pv-empty").hidden = false;
    $("pv-url").value = "";
    $("pv-msg").textContent = "";
    $("pv-fixrow").hidden = true;
    clear($("pv-console")).hidden = true;
    phoneCheck();
    if (pv.open) previewForFolder();
    // A video opens with its live preview beside the conversation: nothing to look for.
    // Closed by the person in this project, it stays closed.
    else if (!PHONE) { const chosen = arrangement(folder)?.pv; filmForFolder().then((film) => { if (film && !pv.open && chosen === undefined) { previewShow(true); previewForFolder(); } }); }
  }
  async function previewPoll() {
    clearTimeout(pv.timer);
    try {
      const st = await api("/api/preview/state");
      // BitPull restarted: the preview's old address is gone. The site is found again (or started again).
      if (pv.epoch && st.epoch && st.epoch !== pv.epoch) {
        pv.opened = null;
        if (pv.src || pv.open) {
          pv.url = ""; pv.src = ""; pv.lastLog = 0;
          $("pv-frame").src = "about:blank";
          if (pv.open) previewForFolder();
        }
      }
      pv.epoch = st.epoch;
      // Someone else opened a preview (the agent, an AI through MCP): it shows here, unless it is another project's site.
      if (pv.opened !== null && st.opened > pv.opened && st.current && !otherProject(st, st.current.target)) { if (!pv.open) previewShow(true); previewLoad(st.current.url, st.current.target); }
      pv.opened = st.opened;
      if (pv.open) {
        if (st.page && document.activeElement !== $("pv-url") && (pv.target || pv.url)) $("pv-url").value = new URL(st.page.url, pv.target || pv.url).href;
        const box = clear($("pv-servers"));
        const servers = st.servers.filter((s) => sameFolder(s.cwd, folder));
        for (const s of servers) box.append(el("div", { class: "srv" }, el("span", { class: `dot${s.running ? "" : " off"}` }), el("code", { text: s.command, title: s.cwd }), el("span", { class: "grow" }),
          s.url ? el("a", { href: "#", text: s.url, onclick: (e) => { e.preventDefault(); previewOpen(s.url); } }) : el("span", { class: "muted", text: t("ide.pv.starting") }),
          el("button", { class: "ib", "data-tip": "tip.ide.pv.stop", onclick: () => api("/api/preview/stop", { id: s.id }).then(previewPoll).catch((err) => output(explain(err))) }, icon("stop"))));
        box.hidden = !servers.length;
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
      if (r.preview) { previewLoad(r.preview.url, r.preview.target); rememberHow("command", command); }
      else $("pv-msg").textContent = r.running ? t("ide.pv.no_address") : `${r.notFound ? `${t("ide.pv.not_found")}\n\n` : ""}${t("ide.pv.stopped")}\n${r.output.slice(-600)}`;
      previewPoll();
    } catch (err) { $("pv-msg").textContent = explain(err); }
    $("pv-start").disabled = false;
  }
  // One click: BitPull finds what the site is, installs what it needs (Node.js, Python, the packages) and starts it.
  let pvFailure = null;
  async function previewAuto() {
    if (!folder) return;
    $("pv-auto").disabled = true;
    $("pv-fixrow").hidden = true;
    pvFailure = null;
    try {
      let job = await api("/api/preview/auto", { folder });
      while (job.status === "running") {
        $("pv-msg").textContent = t(`ide.pv.step.${job.step}`) + (job.percent !== null && job.percent !== undefined ? ` ${job.percent}%` : "");
        await new Promise((r) => setTimeout(r, 700));
        job = await api("/api/preview/auto/job", { id: job.id });
      }
      if (job.status === "done" && job.url) { $("pv-msg").textContent = ""; await previewOpen(job.url); rememberHow("auto"); }
      else {
        $("pv-msg").textContent = t(`ide.pv.err.${job.error}`) === `ide.pv.err.${job.error}` ? explain(job.error) : t(`ide.pv.err.${job.error}`);
        pvFailure = job;
        $("pv-fixrow").hidden = false;
      }
      previewPoll();
    } catch (err) { $("pv-msg").textContent = explain(err); }
    $("pv-auto").disabled = false;
  }
  // "Ask the AI to fix it": the error and the program's last lines go to the agent beside the editor.
  $("pv-fix").addEventListener("click", () => {
    const f = pvFailure || {};
    $("prompt").value = t("ide.pv.fix.prompt", { error: $("pv-msg").textContent, output: String(f.output || "").slice(-3000) || "-" });
    if (!layoutState.agentOpen) toggle("agentOpen");
    $("prompt").focus();
  });
  $("pv-auto").addEventListener("click", previewAuto);
  $("toggle-preview").addEventListener("click", () => { previewShow(!pv.open); if (pv.open && !pv.src) previewForFolder(); });
  $("pv-close").addEventListener("click", () => previewShow(false));
  $("pv-start").addEventListener("click", previewStart);
  $("pv-command").addEventListener("keydown", (e) => { if (e.key === "Enter") previewStart(); });
  $("pv-url").addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.value.trim()) previewOpen(e.target.value.trim()); });
  $("pv-reload").addEventListener("click", () => api("/api/preview/command", { cmd: "reload" }).catch(() => { const f = $("pv-frame"); if (pv.src) { f.src = "about:blank"; setTimeout(() => (f.src = pv.src), 30); } }));
  $("pv-back").addEventListener("click", () => api("/api/preview/command", { cmd: "back" }).catch((err) => output(explain(err))));
  $("pv-external").addEventListener("click", () => { if (pv.url) api("/api/ws/preview", { url: pv.url }).catch((err) => output(explain(err))); });
  for (const b of document.querySelectorAll(".pv-devices button")) b.addEventListener("click", () => previewDevice(b.dataset.device));
  // ---- "Edit": marking on the site what to change, remove or add, for people who do not program -------------
  // The page itself (preview-inject.js) draws the marks; the list lives here and goes to the agent in one go.
  const PG_KEYS = ["kind.image", "kind.button", "kind.link", "kind.title", "kind.field", "kind.form", "kind.menu", "kind.text", "kind.section", "kind.area",
    "k.change", "k.remove", "k.add", "k.move", "ph.change", "ph.remove", "ph.add", "ok", "cancel", "edittext", "parent", "texthint", "done", "movehint", "sendnow",
    "tb.drag", "tb.text", "tb.image", "tb.remove", "tb.parent", "tb.child", "tb.ask", "tb.close", "resize", "draghint", "help", "helpclose",
    "draw.pen", "draw.arrow", "draw.box", "draw.color", "draw.undo", "draw.hint", "draw.note", "draw.next", "draw.move"];
  const marks = [];
  let marksCount = 0;
  const pvWin = () => $("pv-frame").contentWindow;
  const pvOrigin = () => { try { return new URL(pv.src).origin; } catch { return null; } };
  function toPage(m) {
    const origin = pvOrigin();
    if (origin && pvWin()) pvWin().postMessage({ __bitpull: "edit", ...m }, origin);
  }
  function editMode(on) {
    pv.editing = on;
    $("pv-edit").classList.toggle("on", on);
    if (!on) $("pv-draw").classList.remove("on");
    const texts = {};
    for (const k of PG_KEYS) texts[k] = t(`ide.pv.pg.${k}`);
    toPage(on ? { on: true, texts, count: marksCount } : { on: false });
    drawMarks();
  }
  function markLine(m) {
    if (m.kind === "draw") return m.note || t("ide.pv.mk.drawnonote");
    const what = m.target.kind === "area" ? t("ide.pv.pg.kind.area") : `${t(`ide.pv.pg.kind.${m.target.kind}`)}${m.target.text ? ` “${m.target.text.slice(0, 60)}”` : ""}`;
    if (m.kind === "move" && m.dest) {
      const dest = `${t(`ide.pv.pg.kind.${m.dest.kind}`)}${m.dest.text ? ` “${m.dest.text.slice(0, 50)}”` : ""}`;
      return t(m.where === "before" ? "ide.pv.mk.moveabove" : "ide.pv.mk.movebelow", { what, dest });
    }
    if (m.kind === "resize" && m.size) return t("ide.pv.mk.resizeline", { what, w: m.size.w, h: m.size.h });
    if (m.kind === "image") return t("ide.pv.mk.imageline", { what, file: m.file });
    return m.kind === "text" ? t("ide.pv.mk.textline", { old: m.old.slice(0, 80), new: m.new.slice(0, 80) }) : `${what}${m.note ? ` — ${m.note}` : ""}`;
  }
  function drawMarks(msg) {
    const box = $("pv-marks");
    box.hidden = !pv.editing && !marks.length && !msg;
    $("pv-marks-hint").hidden = !pv.editing;
    const ol = clear($("pv-marks-list"));
    for (const m of marks) {
      ol.append(el("li", {}, el("span", { class: "n", text: String(m.n) }),
        el("span", { class: "body" }, el("span", { class: "k", text: `${t(`ide.pv.mk.k.${m.kind}`)}: ` }), el("span", { text: markLine(m) })),
        el("button", { class: "ib", "data-tip": "tip.ide.pv.mk.remove", onclick: () => { marks.splice(marks.indexOf(m), 1); toPage({ remove: m.id }); drawMarks(); } }, icon("close"))));
    }
    $("pv-marks-actions").hidden = !marks.length;
    $("pv-marks-send").textContent = t("ide.pv.mk.send", { n: marks.length });
    if (msg !== undefined) { $("pv-marks-msg").hidden = !msg; $("pv-marks-msg").textContent = msg || ""; }
  }
  /** The drawings' pictures go with the message (at most 4 pictures in all): their numbers, for the text. */
  function markPictures() {
    let room = 4 - promptImages.length;
    const pics = new Map();
    for (const m of marks) if (m.kind === "draw" && m.image && room > 0) { pics.set(m, promptImages.length + pics.size + 1); room--; }
    return pics;
  }
  function markPrompt(pics = new Map()) {
    const lines = marks.map((m, i) => {
      const g = m.target;
      const head = `${i + 1}. ${t(`ide.pv.mk.k.${m.kind}`)} — ${markLine(m)}`;
      if (m.kind === "draw") {
        return [head, `   page: ${m.url}`, "   the person drew on the page to show what they mean:", ...(g.shapes || []).map((x) => `   - ${x}`),
          pics.has(m) ? `   picture ${pics.get(m)} sent with this message shows the page with the drawing on it` : "",
          g.heading ? `   near the heading: "${g.heading}"` : "", ...(g.inside || []).map((x) => `   the drawing covers: ${x}`)].filter(Boolean).join("\n");
      }
      const where = g.kind === "area"
        ? [`   area: ${g.area}`, g.heading ? `   near the heading: "${g.heading}"` : "", ...(g.inside || []).map((x) => `   contains: ${x}`)]
        : [`   element: ${g.html}`, `   where: ${g.path}${g.heading ? `, near the heading "${g.heading}"` : ""}`, g.src ? `   image file: ${g.src}` : "",
            ...(m.kind === "image" ? [`   show this picture instead, already in the project: ${m.file}`] : []),
            ...(m.kind === "resize" && m.size ? [`   new size on the screen: about ${m.size.w} × ${m.size.h} px (it was ${m.size.w0} × ${m.size.h0}); keep it working on phones too`] : []),
            ...(m.kind === "move" && m.dest ? [`   move it ${m.where === "before" ? "just above" : "just below"} this element: ${m.dest.html}`, `   that element is at: ${m.dest.path}${m.dest.heading ? `, near the heading "${m.dest.heading}"` : ""}`] : [])];
      return [head, `   page: ${m.url}`, ...where].filter(Boolean).join("\n");
    });
    return t("ide.pv.mk.prompt", { list: lines.join("\n\n") });
  }
  addEventListener("message", async (e) => {
    const d = e.data;
    if (!d || d.__bitpull !== "edit" || e.source !== pvWin() || e.origin !== pvOrigin()) return;
    if (d.type === "ready") { if (pv.editing) editMode(true); return; }
    if (d.type === "exit") { editMode(false); return; }
    if (d.type === "draw") { $("pv-draw").classList.toggle("on", !!d.on); return; }
    // Ctrl+Z on the page: that change is gone from the list too.
    if (d.type === "unmark") { const i = marks.findIndex((m) => m.id === d.id); if (i >= 0) { marks.splice(i, 1); marks.forEach((m, k) => (m.n = k + 1)); } drawMarks(""); return; }
    if (d.type === "mark" && d.mark) {
      marksCount = Math.max(marksCount, d.mark.n);
      marks.push({ ...d.mark, n: marks.length + 1 });
      drawMarks("");
      // "Send to the AI now": this one (with the others in the list) goes to the agent at once.
      if (d.now) sendMarks();
      return;
    }
    if (d.type === "image" && d.file instanceof File) {
      // Another picture: it goes into the project, and its name into the code when the old one is used once.
      if (!folder) return;
      if (!/\.(png|jpe?g|gif|webp|avif|svg)$/i.test(d.file.name)) return drawMarks(t("ide.pv.mk.imagebad"));
      drawMarks(t("ide.pv.mk.imageup"));
      const src = String(d.src || "");
      let file;
      try {
        file = await uploadFile(d.file, (await api("/api/ws/image-place", { folder, src })).dir);
        refreshTree();
        const r = d.many ? { applied: false } : await api("/api/ws/replace-image", { folder, src, path: file });
        if (r.applied) {
          drawMarks(t("ide.pv.mk.imagedone", { file: r.file }));
          for (const tab of tabs) if (tab.path === r.file && !isDirty(tab)) reloadTab(tab).catch(() => {});
          return;
        }
      } catch (err) { if (!file) return drawMarks(explain(err)); }
      marksCount += 1;
      marks.push({ id: `i${Date.now()}`, n: marks.length + 1, kind: "image", file, url: d.url, target: d.target });
      drawMarks(t("ide.pv.mk.imageai"));
      return;
    }
    if (d.type === "text") {
      // A text changed in place: when it is written once in the site's files, BitPull changes it there at once.
      try {
        const r = folder ? await api("/api/ws/replace-text", { folder, old: d.old, new: d.new }) : { applied: false };
        if (r.applied) {
          drawMarks(t("ide.pv.mk.textdone", { file: r.path }));
          for (const tab of tabs) if (tab.path === r.path && !isDirty(tab)) reloadTab(tab).catch(() => {});
          return;
        }
      } catch { /* the AI does it */ }
      marksCount += 1;
      marks.push({ id: `t${Date.now()}`, n: marks.length + 1, kind: "text", old: d.old, new: d.new, url: d.url, target: d.target });
      drawMarks(t("ide.pv.mk.textai"));
    }
  });
  $("pv-edit").addEventListener("click", () => { if (!pv.src) return output(t("ide.pv.mk.nosite")); editMode(!pv.editing); });
  // The pen: circles, arrows and boxes drawn on the site, with a note, for the AI (the page draws them).
  $("pv-draw").addEventListener("click", () => {
    if (!pv.src) return output(t("ide.pv.mk.nosite"));
    if ($("pv-draw").classList.contains("on")) return toPage({ draw: false });
    if (!pv.editing) editMode(true);
    toPage({ draw: true });
  });
  $("pv-marks-clear").addEventListener("click", () => { marks.length = 0; marksCount = 0; toPage({ clear: true }); drawMarks(""); });
  /** The list goes to the agent that works on the site; the edit mode stays on for the next ones. */
  function sendMarks() {
    if (!marks.length) return;
    const pics = markPictures();
    $("prompt").value = markPrompt(pics);
    for (const m of pics.keys()) promptImages.push(m.image);
    drawPromptImages();
    marks.length = 0;
    marksCount = 0;
    // Sent: the page keeps showing them until the AI has changed the files.
    toPage({ clear: true, keep: true });
    drawMarks("");
    if (!layoutState.agentOpen) toggle("agentOpen");
    send();
  }
  $("pv-marks-send").addEventListener("click", sendMarks);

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
    keepArrangement({ pvWidth: Math.round(v * 10) / 10 });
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
  // On a small screen the gear is hidden and its menu opens from ☰.
  const openSettings = () => menu($("settings-btn").offsetParent ? $("settings-btn") : $("top-menu"), settingsItems());
  $("settings-btn").addEventListener("click", openSettings);
  const settingsItems = () => ([
    { label: t("ide.palette"), keys: `${MOD}⇧P`, run: palette },
    { label: t("pj.limits"), run: () => editLimits() },
    { label: t("ide.sub.title"), run: subagentSettingsBox },
    { label: t("ide.preview"), run: openPreview },
    { label: t("ide.terminal.settings"), run: terminalSettings },
    ...(PHONE ? [] : [{ label: t("ide.complete.title"), run: completionSettingsBox }]),
    ...(PHONE ? [] : [{ label: t("ide.import.menu"), run: () => importFromEditor(false) }]),
    ...(PHONE ? [] : [{ label: t("ide.lsp.menu"), check: !!lsp && lspOn, run: () => toggleLsp().then(() => { lspOn = !lspOn; }) }]),
    ...(PHONE ? [] : [{ label: t("ide.vs.menu"), check: vs.on, run: toggleVscode }]),
    { label: t("ide.docs.menu"), run: docsBox },
    { label: t("ide.appearance"), sub: ["dark", "light", "system"].map((c) => ({ label: t(`ide.appearance.${c}`), check: themeChoice() === c, run: () => setThemeChoice(c) })) },
    { label: t("ide.color.theme"), sub: [{ label: t("ide.color.default"), check: !store.get("colorTheme", null), run: () => useColorTheme(null) }, ...extThemes.map((th) => ({ label: th.label, check: store.get("colorTheme", null) === th.id, run: () => useColorTheme(th.id) }))] },
    { label: t("ide.icons.theme"), sub: iconThemes.map((th) => ({ label: th.label, check: th.id === store.get("iconTheme", "seti"), run: () => useIconTheme(th.id) })) },
    { label: t("ide.credits"), run: showCredits },
    { sep: true },
    { label: t("ide.panel.position"), sub: ["bottom", "top", "left", "right"].map((p) => ({ label: t(`ide.panel.pos.${p}`), check: layoutState.panelPos === p, run: () => { layoutState.panelPos = p; layout(); } })) },
    { label: t("ide.layout.reset"), run: () => { Object.assign(layoutState, { side: 260, agent: 380, panel: 240, panelWide: 420, sideOpen: true, agentOpen: true, panelOpen: true, panelPos: "bottom", panelAlign: "center", panelMax: false }); layout(); } },
  ]);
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
  /** A new project: a folder made now (with git, if wanted), or one that already exists; authorised in both cases. */
  async function addFolder() {
    const choice = (value, label, checked) => el("label", { class: "check" }, el("input", { type: "radio", name: "np-kind", value, ...(checked ? { checked: true } : {}) }), el("span", { text: ` ${label}` }));
    const isNew = choice("new", t("ide.np.new"), true);
    const isOld = choice("old", t("ide.np.existing"), false);
    const name = el("input", { type: "text", placeholder: t("ide.np.name.ph") });
    const parent = el("input", { type: "text", value: "~/BitPull Projects", spellcheck: "false" });
    const git = el("input", { type: "checkbox", checked: true });
    const path = el("input", { type: "text", placeholder: t("ide.np.path.ph"), spellcheck: "false" });
    const newPart = el("div", {}, el("label", { class: "blk", text: t("ide.np.name") }), name, el("label", { class: "blk", text: t("ide.np.where") }), parent,
      el("label", { class: "check" }, git, el("span", { text: ` ${t("ide.np.git")}` })), el("p", { class: "muted small", text: t("ide.np.git.hint") }));
    const oldPart = el("div", { hidden: true }, el("label", { class: "blk", text: t("pj.folder.add") }), path);
    const sync = () => { const fresh = isNew.querySelector("input").checked; newPart.hidden = !fresh; oldPart.hidden = fresh; (fresh ? name : path).focus(); };
    for (const r of [isNew, isOld]) r.querySelector("input").addEventListener("change", sync);
    setTimeout(() => name.focus(), 0);
    const ok = await modal(t("ide.project.new"), [el("p", { class: "muted small", text: t("ide.np.intro") }), el("div", { class: "row" }, isNew, isOld), newPart, oldPart],
      [{ label: t("pj.no"), ghost: true, value: false }, { label: t("ide.np.go"), value: () => (isNew.querySelector("input").checked ? !!name.value.trim() : !!path.value.trim()) }]);
    if (!ok) return;
    try {
      let target;
      if (isNew.querySelector("input").checked) {
        const r = await api("/api/projects/create", { name: name.value.trim(), parent: parent.value.trim(), git: git.checked });
        target = r.folder;
        output(t(r.git ? "ide.np.made.git" : "ide.np.made", { folder: r.folder }));
        if (git.checked && !r.git) output(t("ide.np.git.missing"));
      } else {
        await api("/api/folders", { path: path.value.trim() });
        target = (await api("/api/projects")).folders.slice(-1)[0];
      }
      await loadFolders();
      $("folder").value = target;
      setFolder(target);
    } catch (err) { output(explain(err)); }
  }

  // ---- a new site: a small Vite project the agent builds, shown in the preview -----------------------
  async function newSite() {
    const name = el("input", { type: "text", placeholder: t("ide.site.name.ph") });
    const desc = el("textarea", { rows: 4, placeholder: t("ide.site.desc.ph") });
    const tpl = el("select", {}, el("option", { value: "static", text: t("ide.site.tpl.static") }), el("option", { value: "react", text: t("ide.site.tpl.react") }), el("option", { value: "nextjs", text: t("ide.site.tpl.nextjs") }), el("option", { value: "vue", text: t("ide.site.tpl.vue") }), el("option", { value: "svelte", text: t("ide.site.tpl.svelte") }), el("option", { value: "astro", text: t("ide.site.tpl.astro") }), el("option", { value: "fullstack", text: t("ide.site.tpl.fullstack") }), el("option", { value: "fullstack-python", text: t("ide.site.tpl.fullstackpy") }), el("option", { value: "php", text: t("ide.site.tpl.php") }), el("option", { value: "app", text: t("ide.site.tpl.app") }), el("option", { value: "mobile", text: t("ide.site.tpl.mobile") }));
    const tplNote = el("p", { class: "muted small", hidden: true, text: t("ide.site.tpl.app.note") });
    tpl.addEventListener("change", () => { tplNote.hidden = tpl.value !== "app" && !tpl.value.startsWith("fullstack"); tplNote.textContent = t(tpl.value.startsWith("fullstack") ? "ide.site.tpl.fullstack.note" : "ide.site.tpl.app.note"); });
    // The gallery: a kind of site with a precise brief (the template follows from it).
    const STARTERS = { landing: "react", portfolio: "static", blog: "react", restaurant: "static", shop: "react", booking: "app", dashboard: "react", saas: "app", linkinbio: "static", event: "static", docs: "react", todo: "app", phoneapp: "mobile" };
    const gallery = el("select", { "data-tip": "tip.gallery" }, el("option", { value: "", text: t("gallery.none") }), ...Object.keys(STARTERS).map((id) => el("option", { value: id, text: t(`gallery.${id}`) })), el("option", { value: "@community", text: t("tpl.community") }), el("option", { value: "@web", text: t("web.from") }));
    gallery.addEventListener("change", () => {
      if (gallery.value === "@community") { $("modal-buttons").firstChild.click(); openCommunity(); return; }
      if (gallery.value === "@web") { $("modal-buttons").firstChild.click(); openWebProjects(); return; }
      if (gallery.value) tpl.value = STARTERS[gallery.value];
      tpl.disabled = !!gallery.value;
      tplNote.hidden = tpl.value !== "app" && !tpl.value.startsWith("fullstack");
    });
    // Where to start: nothing, a picture of the design (screenshot, mock-up, drawing), or a Figma link.
    const from = el("select", { "data-tip": "tip.site.from" }, el("option", { value: "", text: t("site.from.none") }), el("option", { value: "screenshot", text: t("site.from.screenshot") }), el("option", { value: "figma", text: t("site.from.figma") }));
    const pic = el("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", hidden: true });
    const figma = el("input", { type: "url", placeholder: "https://www.figma.com/design/…", hidden: true });
    const fromNote = el("p", { class: "muted small", hidden: true });
    from.addEventListener("change", () => {
      pic.hidden = from.value !== "screenshot";
      figma.hidden = from.value !== "figma";
      fromNote.hidden = !from.value;
      fromNote.textContent = from.value ? t(`site.from.${from.value}.note`) : "";
    });
    const ok = await modal(t("ide.site.new"), [el("p", { class: "muted small", text: t("ide.site.intro") }), el("label", { class: "blk", text: t("ide.site.name") }), name, el("label", { class: "blk", text: t("ide.site.desc") }), desc, el("label", { class: "blk", text: t("gallery") }), gallery, el("label", { class: "blk", text: t("ide.site.tpl") }), tpl, tplNote, el("label", { class: "blk", text: t("site.from") }), from, pic, figma, fromNote],
      [{ label: t("pj.no"), ghost: true, value: false }, { label: t("ide.site.create"), value: () => !!name.value.trim() }]);
    if (!ok) return;
    let picture = null;
    if (from.value === "screenshot") {
      const f = pic.files && pic.files[0];
      if (!f) return output(t("site.from.screenshot.missing"));
      if (f.size > 6_000_000) return output(t("site.from.screenshot.big"));
      picture = await new Promise((ok2) => { const fr = new FileReader(); fr.onload = () => ok2(fr.result); fr.onerror = () => ok2(null); fr.readAsDataURL(f); });
      if (!picture) return output(t("site.from.screenshot.missing"));
    }
    if (from.value === "figma") {
      // The design is read with the person's own Figma login: connected first if it is not.
      try {
        const c = (await api("/api/connectors")).connectors.find((x) => x.id === "figma");
        if (c && !c.loggedIn) {
          const r = await api(c.added ? "/api/connectors/login" : "/api/connectors/add", c.added ? { name: "figma" } : { id: "figma" });
          if (r.loginUrl) output(t("conn.waiting", { name: "Figma" }));
        }
      } catch (err) { output(explain(err)); }
    }
    try {
      const r = await api("/api/sites/new", { name: name.value.trim(), description: desc.value.trim(), template: tpl.value, ...(gallery.value ? { starter: gallery.value } : {}), ...(from.value ? { from: from.value } : {}), ...(from.value === "figma" ? { figma: figma.value.trim() } : {}) });
      if (picture) { promptImages.push(picture); drawPromptImages(); }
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

  // ---- community templates: copy someone's project, or publish one's own -----------------------------
  async function openCommunity() {
    const q = el("input", { type: "search", placeholder: t("tpl.search"), autocomplete: "off" });
    const list = el("div", { class: "pub-cards" });
    const draw = async () => {
      clear(list).append(el("p", { class: "muted small", text: t("ver.loading") }));
      let r;
      try { r = await api("/api/templates/search", { q: q.value.trim() }); } catch (err) { clear(list).append(el("p", { class: "small warn", text: explain(err) })); return; }
      clear(list);
      if (!r.templates.length) list.append(el("p", { class: "muted small", text: t("tpl.none") }));
      for (const x of r.templates) {
        const copy = el("button", { class: "primary small", text: t("tpl.copy"), "data-tip": "tip.tpl.copy" });
        copy.addEventListener("click", async () => {
          copy.disabled = true;
          try {
            const c = await api("/api/templates/copy", { id: x.id });
            $("modal-buttons").lastChild.click();
            await loadFolders();
            $("folder").value = c.folder;
            await setFolder(c.folder);
            $("prompt").value = c.prompt;
            if (!layoutState.agentOpen) toggle("agentOpen");
            output(t("tpl.copied", { title: c.title, folder: c.folder }));
          } catch (err) { copy.disabled = false; output(explain(err)); }
        });
        const live = x.liveUrl ? el("a", { href: "#", text: t("tpl.live"), onclick: (e) => { e.preventDefault(); api("/api/open", { url: x.liveUrl }).catch(() => {}); } }) : null;
        list.append(el("div", { class: "pub-card" }, el("div", { class: "name" }, el("span", { text: x.title }), el("span", { class: "muted small", text: `${t(`tpl.kind.${x.kind}`)} · ${t("tpl.copies", { n: x.copies })}` })), el("div", { class: "muted small", text: x.description }), el("div", { class: "row" }, live, copy)));
      }
    };
    let timer = null;
    q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(draw, 350); });
    draw();
    await modal(t("tpl.community"), [el("p", { class: "muted small", text: t("tpl.intro") }), q, list, el("p", { class: "pub-note", text: t("tpl.note") })], [{ label: t("ide.close"), value: null }]);
  }
  // ---- projects made with "Crea con BitPull" on a phone or in a browser (same account) -----------------
  async function openWebProjects() {
    const list = el("div", { class: "pub-cards" }, el("p", { class: "muted small", text: t("ver.loading") }));
    // Personal projects or a shared workspace's (2026-12-05); the folders already linked, with "Sync with the browser".
    const space = el("select", { "data-tip": "tip.web.space", "aria-label": t("web.space") }, el("option", { value: "", text: t("web.space.personal") }));
    const synced = el("div", { class: "pub-cards" });
    const draw = async () => {
      let r;
      clear(list).append(el("p", { class: "muted small", text: t("ver.loading") }));
      try { r = await api("/api/web-projects", space.value ? { workspace: space.value } : {}); } catch (err) { clear(list).append(el("p", { class: "small warn", text: explain(err) })); return; }
      if (space.options.length === 1) for (const w of r.workspaces || []) space.append(el("option", { value: w.id, text: w.name }));
      space.hidden = space.options.length === 1;
      clear(list);
      if (!r.projects.length) list.append(el("p", { class: "muted small", text: t("web.none") }));
      for (const x of r.projects) {
        const open = el("button", { class: "primary small", text: t("web.open"), "data-tip": "tip.web.open" });
        open.addEventListener("click", async () => {
          open.disabled = true;
          try {
            const c = await api("/api/web-projects/open", { id: x.id });
            $("modal-buttons").lastChild.click();
            await loadFolders();
            $("folder").value = c.folder;
            await setFolder(c.folder);
            $("prompt").value = c.prompt;
            if (!layoutState.agentOpen) toggle("agentOpen");
            previewShow(true);
            output(t("web.opened", { name: c.name, folder: c.folder }));
          } catch (err) { open.disabled = false; output(explain(err)); }
        });
        list.append(el("div", { class: "pub-card" }, el("div", { class: "name" }, el("span", { text: x.name }), el("span", { class: "muted small", text: `${t(x.kind === "app" ? "web.kind.app" : "web.kind.site")} · ${new Date(x.updatedAt).toLocaleString()}` })), el("div", { class: "row" }, open)));
      }
    };
    const drawSynced = async () => {
      let r;
      try { r = await api("/api/web-sync", {}); } catch { return; }
      clear(synced);
      if (!r.folders.length) return;
      synced.append(el("p", { class: "muted small", text: t("web.sync.lead") }));
      for (const f of r.folders) {
        const box = el("input", { type: "checkbox", "data-tip": "tip.web.sync" });
        box.checked = f.sync;
        box.addEventListener("change", async () => { try { await api("/api/web-sync/set", { folder: f.folder, on: box.checked }); drawSynced(); } catch (err) { output(explain(err)); } });
        const now = el("button", { class: "small", text: t("web.sync.now"), "data-tip": "tip.web.sync.now" });
        now.addEventListener("click", async () => { now.disabled = true; try { await api("/api/web-sync/now", { folder: f.folder }); } catch (err) { output(explain(err)); } drawSynced(); });
        const state = !f.sync ? t("web.sync.off") : f.last?.state === "error" ? t("web.sync.error", { error: f.last.error }) : f.syncedAt ? t("web.sync.at", { date: new Date(f.syncedAt).toLocaleString() }) : "";
        const conflict = f.conflict ? el("div", { class: "small warn" }, el("span", { text: t("web.sync.conflict", { files: f.conflict.files.join(", "), backup: f.conflict.backup }) }), " ",
          (() => { const ok = el("button", { class: "small", text: t("web.sync.conflict.ok"), "data-tip": "tip.web.sync.ok" }); ok.addEventListener("click", async () => { await api("/api/web-sync/conflict-ok", { folder: f.folder }).catch(() => {}); drawSynced(); }); return ok; })()) : null;
        synced.append(el("div", { class: "pub-card" }, el("div", { class: "name" }, el("span", { text: f.name }), el("span", { class: "muted small", text: state })),
          el("div", { class: "row" }, el("label", { class: "small" }, box, " ", t("web.sync.toggle")), now), conflict));
      }
    };
    space.addEventListener("change", draw);
    draw();
    drawSynced();
    await modal(t("web.title"), [el("p", { class: "muted small", text: t("web.intro") }), space, list, synced], [{ label: t("ide.close"), value: null }]);
  }
  // A conflict of the sync with the browser is told here too, once (websync.ts).
  {
    const told = new Set();
    setInterval(async () => {
      let r;
      try { r = await api("/api/web-sync", {}); } catch { return; }
      for (const f of r.folders || []) if (f.conflict && !told.has(`${f.folder}:${f.conflict.at}`)) { told.add(`${f.folder}:${f.conflict.at}`); output(t("web.sync.conflict", { files: f.conflict.files.join(", "), backup: f.conflict.backup })); }
    }, 60_000);
  }
  async function publishAsTemplate() {
    const title = el("input", { type: "text", placeholder: t("tpl.title.ph"), maxlength: 80 });
    const desc = el("textarea", { rows: 3, placeholder: t("tpl.desc.ph"), maxlength: 600 });
    const ok = await modal(t("tpl.publish"), [el("p", { class: "muted small", text: t("tpl.publish.intro") }), el("label", { class: "blk", text: t("tpl.title") }), title, el("label", { class: "blk", text: t("tpl.desc") }), desc], [{ label: t("pj.no"), ghost: true, value: false }, { label: t("tpl.publish"), value: () => title.value.trim().length >= 3 && desc.value.trim().length >= 10 }]);
    if (!ok) return;
    output(t("tpl.publishing"));
    try { const r = await api("/api/templates/publish", { folder, title: title.value.trim(), description: desc.value.trim() }); output(t("tpl.published", { n: r.files })); } catch (err) { output(explain(err)); }
  }

  // ---- publishing: on the person's own accounts; their keys stay on this computer ----------------------
  const PUB = { hosting: ["bitpull", "cloudflare", "vercel"], database: ["supabase", "neon"], redis: ["upstash"] };
  async function connectAccount(a) {
    const key = el("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: t("ide.acc.key.ph") });
    const email = el("input", { type: "text", placeholder: "email@example.com" });
    const msg = el("p", { class: "small" });
    const page = (signup) => api("/api/accounts/page", { provider: a.provider, signup }).catch((err) => (msg.textContent = explain(err)));
    // A guide in plain words: account first (made in a minute if missing), then the key, then paste it.
    const steps = el("ol", { class: "pub-steps" },
      el("li", {},
        el("span", { text: `${t("ide.acc.have", { name: a.name })} ` }),
        el("div", { class: "row" },
          el("button", { class: "ghost", text: t("ide.acc.signup"), "data-tip": "tip.ide.acc.signup", onclick: () => page(true) }),
          el("button", { class: "ghost", text: t("ide.acc.open", { name: a.name }), "data-tip": "tip.ide.acc.open", onclick: () => page(false) })),
        el("p", { class: "muted small", text: t(`ide.acc.signup.${a.provider}`) })),
      el("li", {}, el("span", { text: `${t(`ide.acc.step1.${a.provider}`)} ` }), el("span", { text: t(`ide.acc.step2.${a.provider}`) })),
      el("li", { text: t("ide.acc.step3") }));
    const help = el("button", { class: "ghost", text: t("ide.acc.help"), "data-tip": "tip.ide.acc.help" });
    const body = [el("p", { class: "muted small", text: t("ide.acc.intro", { name: a.name }) }), steps];
    if (a.needsEmail) body.push(el("label", { class: "blk", text: t("ide.acc.email") }), email);
    body.push(el("label", { class: "blk", text: t("ide.acc.key") }), key, el("p", { class: "pub-note", text: t("ide.acc.private") }), msg, el("div", { class: "row" }, help));
    // A pasted key is checked straight away: no need to look for the Connect button.
    key.addEventListener("paste", () => setTimeout(() => { if (key.value.trim().length >= 8 && (!a.needsEmail || email.value.trim())) $("modal-buttons").lastChild?.click(); }, 50));
    let wantHelp = false;
    help.onclick = () => { wantHelp = true; $("modal-buttons").firstChild?.click(); };
    for (;;) {
      const go = await modal(t("ide.acc.title", { name: a.name }), body, [{ label: t("pj.no"), ghost: true, value: false }, { label: t("ide.acc.connect"), value: true }]);
      if (!go) {
        // "I'm stuck": the question goes to the agent beside the editor, without the key.
        if (wantHelp) {
          $("prompt").value = t("ide.acc.help.prompt", { name: a.name });
          if (!layoutState.agentOpen) toggle("agentOpen");
          $("prompt").focus();
        }
        return false;
      }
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
  /** Visits of the folder's site: a bar per day, the most visited pages and where visitors came from. */
  async function openStats() {
    const body = el("div", {}, el("p", { class: "muted small", text: t("ver.loading") }));
    const shown = modal(t("stats.title"), body, [{ label: t("ide.close"), value: null }]);
    try {
      const r = await api("/api/sites/stats", { folder, days: 30 });
      clear(body);
      if (r.none) body.append(el("p", { class: "muted small", text: t("stats.none") }));
      else {
        const max = Math.max(1, ...r.days.map((d) => d.views));
        body.append(el("p", { text: t("stats.total", { views: r.views, visitors: r.visitors }) }),
          el("div", { class: "stats-bars", style: "display:flex;align-items:flex-end;gap:2px;height:90px;margin:8px 0" }, ...r.days.map((d) => el("div", { title: `${d.day}: ${d.views} / ${d.visitors}`, style: `flex:1;background:var(--accent,#3b82f6);opacity:.85;min-height:1px;height:${Math.round((d.views / max) * 100)}%` }))));
        const table = (title, rows) => el("div", {}, el("div", { class: "pub-sec", text: title }), rows.length ? el("ul", { class: "sec-list" }, ...rows.map((x) => el("li", {}, el("span", { text: x.key || "—" }), el("span", { class: "muted small", text: ` ${x.count}` })))) : el("p", { class: "muted small", text: "—" }));
        body.append(table(t("stats.pages"), r.pages), table(t("stats.refs"), r.referrers));
      }
      body.append(el("p", { class: "pub-note", text: t("stats.privacy") }));
    } catch (err) { clear(body).append(el("p", { class: "small warn", text: explain(err) })); }
    await shown;
  }
  /** The versions of the folder's published site (the provider's own history); an earlier one can go back online. */
  async function openVersions(hosting) {
    const body = el("div");
    const when = (iso) => new Date(iso).toLocaleString(lang, { dateStyle: "medium", timeStyle: "short" });
    const size = (b) => (b >= 1e6 ? `${Math.round((b / 1e6) * 10) / 10} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
    let note = "";
    const draw = async () => {
      clear(body).append(el("p", { class: "muted small", text: t("ver.loading") }));
      let r;
      try { r = await api("/api/sites/versions", { folder }); } catch (err) { clear(body).append(el("p", { class: "small warn", text: explain(err) })); return; }
      const msg = el("p", { class: note ? "small who" : "small", text: note });
      clear(body).append(el("p", { class: "muted small", text: t("ver.intro") }), r.rolledBack ? el("p", { class: "small warn", text: t("ver.rolledback") }) : null, msg);
      if (!r.versions.length) body.append(el("p", { class: "muted small", text: t("ver.none") }));
      const list = el("div", { class: "pub-cards" });
      for (const v of r.versions) {
        const who = v.via === "bitpull" ? t("ver.by.bitpull") : v.by ? t("ver.by.other", { who: v.by }) : "";
        const info = [who, v.files ? t("ver.size", { files: String(v.files), size: size(v.bytes || 0) }) : ""].filter(Boolean).join(" · ");
        const card = el("div", { class: "pub-card" + (v.live ? " on" : "") },
          el("div", { class: "name" }, el("span", { text: v.number ? t("ver.number", { n: v.number }) : when(v.at) }), v.live ? el("span", { class: "who", text: t("ver.live") }) : null),
          v.number ? el("div", { class: "muted small", text: when(v.at) }) : null,
          info ? el("div", { class: "muted small", text: info }) : null,
          v.message ? el("div", { class: "muted small", text: `“${v.message}”` }) : null);
        if (!v.live) {
          // Asked twice, in place: a second window would replace this one.
          let sure = false;
          const b = el("button", { class: "ghost", text: t("ver.restore"), "data-tip": "tip.ver.restore", onclick: async () => {
            if (!sure) { sure = true; b.className = "danger"; b.textContent = t("ver.restore.sure"); b.dataset.tip = "tip.ver.restore.sure"; return; }
            b.disabled = true;
            b.textContent = t("working");
            try {
              const done = await api("/api/sites/rollback", { folder, version: v.id });
              note = t(done && done.already ? "ver.already" : "ver.restored");
              output(note);
              await draw();
            } catch (err) { msg.className = "small warn"; msg.textContent = explain(err); b.disabled = false; b.textContent = t("ver.restore"); b.className = "ghost"; sure = false; }
          } });
          card.append(el("div", { class: "row" }, b));
        }
        list.append(card);
      }
      body.append(list, el("p", { class: "pub-note", text: hosting.provider === "vercel" ? t("ver.keep.vercel") : t("ver.keep", { name: hosting.provider === "bitpull" ? "BitPull" : "Cloudflare" }) }));
    };
    const shown = modal(t("ver.open"), body, [{ label: t("ide.close"), value: null }]);
    await draw();
    await shown;
  }
  async function openPublish() {
    if (!folder) return output(t("ide.err.folder_not_authorised"));
    let info;
    try { info = await api("/api/sites/info", { folder }); } catch (err) { return output(explain(err)); }
    const acc = Object.fromEntries(info.accounts.map((a) => [a.provider, a]));
    const site = info.site;
    // BitPull's own hosting first: it needs no other account.
    let chosen = (site.hosting && site.hosting.provider) || (acc.cloudflare.connected ? "cloudflare" : acc.vercel.connected ? "vercel" : "bitpull");
    const body = el("div");
    const log = el("div", { class: "pub-log", hidden: true });
    // Another window (connecting an account) first closes this one for real, then this one opens again.
    let after = null;
    const closeThen = (fn) => { after = fn; $("modal-buttons").firstChild.click(); };
    const reopen = () => closeThen(async () => {});
    if (site.hosting) body.append(el("div", { class: "pub-live" }, icon("browser"), el("span", { text: t("ide.pub.live") }), el("a", { href: "#", text: site.hosting.url, onclick: (e) => { e.preventDefault(); api("/api/open", { url: site.hosting.url }).catch(() => {}); } }),
      el("span", { class: "muted small", text: `${acc[site.hosting.provider].name} · ${new Date(site.hosting.at).toLocaleString()}` }),
      el("button", { class: "ghost", text: t("ver.open"), "data-tip": "tip.ver.open", onclick: () => closeThen(() => openVersions(site.hosting)) }),
      el("button", { class: "ghost", text: t("stats.open"), "data-tip": "tip.stats.open", onclick: () => closeThen(() => openStats()) }),
      site.hosting.provider === "bitpull" && info.server && !info.machine ? el("button", { class: "ghost", text: t("ide.pub.backend"), "data-tip": "tip.ide.pub.backend", onclick: () => api("/api/open", { url: `https://bitpull.cloud/app?site=${encodeURIComponent(site.hosting.name)}` }).catch((err) => output(explain(err))) }) : null,
      site.hosting.provider === "bitpull" ? el("button", { class: "ghost", text: t("ide.pub.unpublish"), "data-tip": "tip.ide.pub.unpublish", onclick: () => closeThen(async () => {
        if (!(await confirmBox(t("ide.pub.unpublish"), t("ide.pub.unpublish.ask", { url: site.hosting.url }), t("ide.pub.unpublish"), true))) return;
        try { await api("/api/hosting/remove", { folder }); output(t("ide.pub.unpublished")); } catch (err) { output(explain(err)); }
      }) }) : null));
    body.append(el("div", { class: "pub-sec", text: t("ide.pub.where") }));
    const cards = el("div", { class: "pub-cards" });
    const drawCards = () => {
      clear(cards);
      for (const p of PUB.hosting) {
        const a = acc[p];
        cards.append(el("div", { class: `pub-card${chosen === p ? " on" : ""}`, onclick: () => { chosen = p; drawCards(); } },
          el("div", { class: "name" }, el("span", { text: a.name }), el("input", { type: "radio", name: "pub-host", checked: chosen === p, "aria-label": a.name })),
          el("div", { class: "muted small", text: t(`ide.pub.about.${p}`) }),
          p === "bitpull" ? el("div", { class: a.connected ? "who" : "small warn", text: t(a.connected ? "ide.pub.bitpull.ready" : "ide.pub.bitpull.login") })
            : a.connected ? el("div", { class: "who", text: t("ide.acc.as", { who: a.label }) }) : el("div", { class: "row" }, el("button", { class: "ghost", text: t("ide.acc.connect"), "data-tip": "tip.ide.acc.connect", onclick: (e) => { e.stopPropagation(); closeThen(() => connectAccount(a)); } }))));
      }
    };
    drawCards();
    body.append(cards);
    // Not needed to publish: folded away unless the site already has one, so nobody thinks it is a step.
    const svc = el("div", { class: "pub-cards" });
    const extras = el("details", { class: "pub-extras" }, el("summary", { class: "pub-sec", text: t("ide.pub.services") }),
      el("p", { class: "pub-note", text: t("ide.pub.services.when") }), el("p", { class: "pub-note", text: t("ide.pub.services.note") }), svc);
    if (site.services.length) extras.open = true;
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
    const secOut = el("div");
    const secBtn = el("button", { class: "ghost", text: t("sec.check"), "data-tip": "tip.sec.check" });
    secBtn.addEventListener("click", async () => {
      secBtn.disabled = true;
      clear(secOut).append(el("p", { class: "muted small", text: t("sec.checking") }));
      try {
        const r = await api("/api/sites/check", { folder });
        clear(secOut).append(r.findings.length ? findingsList(r.findings) : el("p", { class: "small", text: t("sec.clean", { n: r.files }) }));
      } catch (err) { clear(secOut).append(el("p", { class: "small warn", text: explain(err) })); }
      secBtn.disabled = false;
    });
    // Visit statistics: on unless the person turns them off (no cookies, no IP kept). Not for Vercel, which builds the sources itself.
    const statsOn = el("input", { type: "checkbox", checked: !(site.stats && site.stats.on === false), "data-tip": "tip.stats.switch" });
    statsOn.addEventListener("change", () => api("/api/sites/stats", { folder, on: statsOn.checked }).catch((err) => output(explain(err))));
    body.append(el("label", { class: "small row" }, statsOn, ` ${t("stats.switch")}`));
    const tplBtn = el("button", { class: "ghost", text: t("tpl.publish"), "data-tip": "tip.tpl.publish" });
    tplBtn.addEventListener("click", () => closeThen(publishAsTemplate));
    body.append(extras, el("div", { class: "row" }, secBtn, tplBtn), secOut, log, el("p", { class: "pub-note", text: t("ide.pub.privacy") }));
    const go = await modal(t("ide.pub.title"), body, [{ label: t("ide.close"), ghost: true, value: false }, { label: site.hosting ? t("ide.pub.update") : t("ide.pub.go"), value: () => chosen }]);
    if (after) { await after(); return openPublish(); }
    if (!go) return;
    if (go === "bitpull" && !acc.bitpull.connected) return output(t("ide.pub.bitpull.login"));
    // An app with its own server runs on a machine BitPull rents: the person sees the price and says yes first.
    if (info.machine) {
      if (go !== "bitpull") return output(t("ide.err.backend_needs_bitpull_hosting"));
      try { if (!(await machineYes())) return; } catch (err) { return output(explain(err)); }
    }
    // Vercel's free Hobby plan is for personal, non-commercial use only: asked once per site, before the first publish there.
    if (go === "vercel" && !(site.hosting && site.hosting.provider === "vercel") && localStorage.getItem(`bp.vercel.ok.${folder}`) !== "1") {
      if (!(await confirmBox(t("ide.pub.vercel.biz.title"), t("ide.pub.vercel.biz.text"), t("ide.pub.vercel.biz.ok")))) return openPublish();
      localStorage.setItem(`bp.vercel.ok.${folder}`, "1");
    }
    if (!acc[go].connected) { if (!(await connectAccount(acc[go]))) return; }
    const plog = el("div", { class: "pub-log" });
    const result = el("div");
    const done = modal(t("ide.pub.title"), [el("p", { class: "muted small", text: t("ide.pub.working", { name: acc[go].name }) }), plog, result], [{ label: t("ide.close"), value: null }]);
    await runPublish(folder, go, plog, result, false);
    await done;
  }
  /** The problems the security check found, in words, each with where it is. */
  function findingsList(findings) {
    return el("ul", { class: "sec-list" }, ...findings.map((f) => el("li", { class: f.level === "block" ? "warn" : "muted" },
      el("strong", { text: `${f.level === "block" ? "✗" : "!"} ${t(`sec.${f.code}`) !== `sec.${f.code}` ? t(`sec.${f.code}`) : f.code}` }),
      el("span", { class: "muted small", text: `${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ""}` : ""}${f.detail ? ` (${f.detail})` : ""}` }))));
  }
  async function machineYes() {
    const q = await api("/api/sites/machine-quote", {});
    return confirmBox(t("php.title"), t("php.price", { hour: q.creditsPerHour, month: q.creditsPerMonth, have: Math.floor(q.paidCredits) }), t("ide.pub.go"));
  }
  async function runPublish(folder, go, plog, result, force) {
    clear(result);
    try {
      const job = await followJob(await api("/api/sites/publish", { folder, provider: go, force }), plog);
      if (job.status === "error" && job.findings && job.findings.length) {
        const anyway = el("button", { class: "ghost", text: t("sec.anyway"), "data-tip": "tip.sec.anyway" });
        // Twice, on purpose: the first press says what it means.
        let sure = false;
        anyway.addEventListener("click", () => {
          if (!sure) { sure = true; anyway.textContent = t("sec.anyway.confirm"); anyway.classList.add("danger"); return; }
          runPublish(folder, go, plog, result, true);
        });
        const fix = el("button", { class: "primary", text: t("sec.fix"), "data-tip": "tip.sec.fix" });
        fix.addEventListener("click", () => {
          const ta = $("prompt");
          ta.value = t("sec.fix.prompt", { list: job.findings.map((f) => `- ${f.code}${f.file ? ` ${f.file}${f.line ? `:${f.line}` : ""}` : ""}`).join("\n") });
          $("modal-buttons").lastChild.click();
          ta.focus();
        });
        result.append(el("p", { class: "small warn", text: t("sec.stopped") }), findingsList(job.findings), el("div", { class: "row" }, fix, anyway));
        return;
      }
      if (job.status === "done" && job.result && job.result.url) {
        const url = job.result.url;
        result.append(el("div", { class: "pub-live" }, el("span", { text: t("ide.pub.done") }), el("a", { href: "#", text: url, onclick: (e) => { e.preventDefault(); api("/api/open", { url }).catch(() => {}); } }),
          el("button", { class: "ghost", text: t("ide.pub.copy"), "data-tip": "tip.ide.pub.copy", onclick: () => navigator.clipboard && navigator.clipboard.writeText(url) })));
        output(`${t("ide.pub.done")} ${url}`);
        if (job.result.expiresAt) {
          const when = new Date(job.result.expiresAt).toLocaleDateString();
          result.append(el("p", { class: "small warn", text: t("ide.pub.expires", { date: when }) }),
            el("button", { text: t("ide.pub.plans"), "data-tip": "tip.ide.pub.plans", onclick: () => api("/api/open", { url: "https://bitpull.cloud/pricing" }).catch(() => {}) }));
          output(t("ide.pub.expires", { date: when }));
        }
      } else {
        result.append(el("p", { class: "small warn", text: explain(job.error || "") }));
        // A server, not a set of pages: on BitPull it can have a machine of its own.
        if (go === "bitpull" && /^(needs_server_hosting|no_index_html)/.test(job.error || "")) result.append(el("button", { text: t("ide.pub.machine"), "data-tip": "tip.ide.pub.machine", onclick: async () => {
          try {
            await api("/api/sites/machine-use", { folder });
            $("modal-buttons").lastChild.click();
            openPublish();
          } catch (err) { result.append(el("p", { class: "small warn", text: explain(err) })); }
        } }));
      }
    } catch (err) { result.append(el("p", { class: "small warn", text: explain(err) })); }
  }
  $("publish-btn").addEventListener("click", openPublish);

  // ---- working together on a project, live (collab.ts on this computer, collabot.ts for the merging) ----------
  // The same steps as src/collabot.ts: a number keeps (> 0) or deletes (< 0) characters, a string inserts.
  const OT = (() => {
    const R = (s) => typeof s === "number" && s > 0, D = (s) => typeof s === "number" && s < 0, I = (s) => typeof s === "string";
    const keep = (o, n) => { if (n <= 0) return; if (R(o[o.length - 1])) o[o.length - 1] += n; else o.push(n); };
    const ins = (o, s) => { if (!s) return; const l = o[o.length - 1]; if (I(l)) o[o.length - 1] = l + s; else if (D(l)) { const b = o[o.length - 2]; if (I(b)) o[o.length - 2] = b + s; else o.splice(o.length - 1, 0, s); } else o.push(s); };
    const del = (o, n) => { if (n <= 0) return; if (D(o[o.length - 1])) o[o.length - 1] -= n; else o.push(-n); };
    function transform(op1, op2) {
      const a1 = [], b1 = []; let i1 = 0, i2 = 0, a = op1[i1++], b = op2[i2++], n;
      for (;;) {
        if (a === undefined && b === undefined) break;
        if (I(a)) { ins(a1, a); keep(b1, a.length); a = op1[i1++]; continue; }
        if (I(b)) { keep(a1, b.length); ins(b1, b); b = op2[i2++]; continue; }
        if (a === undefined || b === undefined) throw new Error("op_length");
        if (R(a) && R(b)) { if (a > b) { n = b; a -= b; b = op2[i2++]; } else if (a === b) { n = b; a = op1[i1++]; b = op2[i2++]; } else { n = a; b -= a; a = op1[i1++]; } keep(a1, n); keep(b1, n); }
        else if (D(a) && D(b)) { if (-a > -b) { a -= b; b = op2[i2++]; } else if (a === b) { a = op1[i1++]; b = op2[i2++]; } else { b -= a; a = op1[i1++]; } }
        else if (D(a) && R(b)) { if (-a > b) { n = b; a += b; b = op2[i2++]; } else if (-a === b) { n = b; a = op1[i1++]; b = op2[i2++]; } else { n = -a; b += a; a = op1[i1++]; } del(a1, n); }
        else if (R(a) && D(b)) { if (a > -b) { n = -b; a += b; b = op2[i2++]; } else if (a === -b) { n = a; a = op1[i1++]; b = op2[i2++]; } else { n = a; b += a; a = op1[i1++]; } del(b1, n); }
      }
      return [a1, b1];
    }
    function compose(op1, op2) {
      const out = []; let i1 = 0, i2 = 0, a = op1[i1++], b = op2[i2++];
      for (;;) {
        if (a === undefined && b === undefined) break;
        if (D(a)) { del(out, -a); a = op1[i1++]; continue; }
        if (I(b)) { ins(out, b); b = op2[i2++]; continue; }
        if (a === undefined || b === undefined) throw new Error("op_length");
        if (R(a) && R(b)) { if (a > b) { keep(out, b); a -= b; b = op2[i2++]; } else if (a === b) { keep(out, a); a = op1[i1++]; b = op2[i2++]; } else { keep(out, a); b -= a; a = op1[i1++]; } }
        else if (I(a) && D(b)) { if (a.length > -b) { a = a.slice(-b); b = op2[i2++]; } else if (a.length === -b) { a = op1[i1++]; b = op2[i2++]; } else { b += a.length; a = op1[i1++]; } }
        else if (I(a) && R(b)) { if (a.length > b) { ins(out, a.slice(0, b)); a = a.slice(b); b = op2[i2++]; } else if (a.length === b) { ins(out, a); a = op1[i1++]; b = op2[i2++]; } else { ins(out, a); b -= a.length; a = op1[i1++]; } }
        else if (R(a) && D(b)) { if (a > -b) { del(out, -b); a += b; b = op2[i2++]; } else if (a === -b) { del(out, -b); a = op1[i1++]; b = op2[i2++]; } else { del(out, a); b += a; a = op1[i1++]; } }
      }
      return out;
    }
    const replacement = (len, at, removed, text) => { const o = []; keep(o, at); ins(o, text); del(o, removed); keep(o, len - at - removed); return o; };
    return { transform, compose, replacement, R, D, I };
  })();
  window.__bitpullOT = OT;

  let collabState = { role: null };
  let collabAfter = 0;
  let collabLoop = false;
  const collabDocs = new Map(); // shared path → { model, version, inflight, waiting, applying, cursors }
  const collabDo = (body) => api("/api/collab/do", body);
  /** Monaco's changes of one event, as one change of the whole text. */
  function changeOf(model, e, before) {
    let len = before;
    let op = null;
    for (const c of [...e.changes].sort((x, y) => y.rangeOffset - x.rangeOffset)) {
      const one = OT.replacement(len, c.rangeOffset, c.rangeLength, c.text);
      op = op ? OT.compose(op, one) : one;
      len = len - c.rangeLength + c.text.length;
    }
    return op;
  }
  /** Someone else's change, applied to the editor's text without counting as ours. */
  function applyRemote(d, op) {
    const edits = [];
    let i = 0;
    for (const s of op) {
      if (OT.R(s)) i += s;
      else if (OT.I(s)) edits.push({ at: i, del: 0, text: s });
      else { edits.push({ at: i, del: -s, text: "" }); i += -s; }
    }
    d.applying = true;
    d.model.applyEdits(edits.map((x) => { const a = d.model.getPositionAt(x.at), b = d.model.getPositionAt(x.at + x.del); return { range: new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column), text: x.text, forceMoveMarkers: true }; }));
    d.applying = false;
  }
  function sendOp(path, d) {
    collabDo({ t: "op", path, base: d.version, op: d.inflight }).catch((err) => output(explain(err)));
  }
  async function collabBind(path, model) {
    if (collabDocs.has(path)) return collabDocs.get(path).readOnly ? "readOnly" : "";
    const r = await collabDo({ t: "open", path });
    const d = { model, version: r.version, inflight: null, waiting: null, applying: false, cursors: [], length: r.text.length, readOnly: !!r.readOnly };
    collabDocs.set(path, d);
    if (model.getValue() !== r.text) { d.applying = true; model.setValue(r.text); d.applying = false; }
    d.length = model.getValueLength();
    model.onDidChangeContent((e) => {
      const before = d.length;
      d.length = model.getValueLength();
      if (d.applying || d.readOnly) return;
      const op = changeOf(model, e, before);
      if (!op) return;
      if (!d.inflight) { d.inflight = op; sendOp(path, d); } else d.waiting = d.waiting ? OT.compose(d.waiting, op) : op;
    });
    collabEvents();
    return d.readOnly ? "readOnly" : "";
  }
  /** The others' changes, confirmations of ours and their cursors (long poll). */
  async function collabEvents() {
    if (collabLoop) return;
    collabLoop = true;
    while (collabState.role) {
      let r;
      try { r = await api("/api/collab/events", { after: collabAfter }); } catch { await new Promise((x) => setTimeout(x, 2000)); continue; }
      collabAfter = r.last;
      for (const e of r.events) {
        if (e.t === "ended") { collabState = { role: null }; output(t("collab.ended")); break; }
        if (e.t === "people") { collabState.people = e.people; continue; }
        if (e.t === "files") { output(t("collab.created", { path: e.path, name: e.by })); if (collabState.role === "host") refreshTree(); continue; }
        const d = collabDocs.get(e.path);
        if (!d) continue;
        if (e.t === "ack") {
          d.version = e.version; d.inflight = d.waiting; d.waiting = null;
          if (d.inflight) sendOp(e.path, d);
        } else if (e.t === "op") {
          d.version = e.version;
          let o = e.op;
          if (d.inflight) [d.inflight, o] = OT.transform(d.inflight, o);
          if (d.waiting) [d.waiting, o] = OT.transform(d.waiting, o);
          applyRemote(d, o);
          d.length = d.model.getValueLength();
        } else if (e.t === "cursor") {
          const p = d.model.getPositionAt(e.pos || 0);
          d.cursors = d.model.deltaDecorations(d.cursors, [{ range: new monaco.Range(p.lineNumber, p.column, p.lineNumber, p.column), options: { className: "collab-cursor", hoverMessage: { value: e.by }, after: { content: ` ${e.by}`, inlineClassName: "collab-name" } } }]);
        }
      }
    }
    collabLoop = false;
    collabDocs.clear();
  }
  // Our cursor, a few times a second at most.
  let cursorTimer = null;
  function collabCursor() {
    if (!collabState.role || !active || !active.collabPath) return;
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => { const ed = focused || editor; const pos = ed.getModel() ? ed.getModel().getOffsetAt(ed.getPosition()) : 0; collabDo({ t: "cursor", path: active.collabPath, pos }).catch(() => {}); }, 150);
  }
  editorReady.then(() => { editor.onDidChangeCursorPosition(collabCursor); });
  /** A file of the shared folder: for the host its own tab, for a guest a tab of the host's file. */
  async function collabOpen(path) {
    let tab = tabs.find((x) => x.collabPath === path);
    if (!tab) {
      const uri = monaco.Uri.from({ scheme: "shared", path: `/${path}` });
      const model = monaco.editor.getModel(uri) || monaco.editor.createModel("", undefined, uri);
      tab = { path: `⇄ ${path}`, collabPath: path, model, saved: -1, collab: true };
      tabs.push(tab);
      try { tab.readOnly = (await collabBind(path, model)) === "readOnly"; } catch (err) { output(explain(err)); }
      if (tab.readOnly) output(t("collab.readonly"));
    }
    activate(tab);
  }
  /** While this computer shares the open folder, its own tabs of that folder are live too. */
  function collabHostTab(tab) {
    if (collabState.role !== "host" || collabState.folder !== folder || tab.collab) return;
    tab.collabPath = tab.path;
    collabBind(tab.path, tab.model).catch(() => {});
  }
  async function openCollab() {
    try { collabState = await api("/api/collab"); } catch (err) { return output(explain(err)); }
    const body = el("div");
    const s = collabState;
    if (!s.role) {
      body.append(el("p", { class: "muted small", text: t("collab.intro") }));
      const share = el("button", { class: "primary", text: t("collab.share"), "data-tip": "tip.collab.share", disabled: !folder });
      share.addEventListener("click", async () => { try { collabState = { ...(await api("/api/collab/share", { folder })), role: "host", folder }; for (const tb of tabs) collabHostTab(tb); collabEvents(); $("modal-buttons").lastChild.click(); openCollab(); } catch (err) { output(explain(err)); } });
      const link = el("input", { type: "url", placeholder: "https://bitpull.cloud/collab#c=…", autocomplete: "off" });
      const join = el("button", { class: "ghost", text: t("collab.join"), "data-tip": "tip.collab.join" });
      join.addEventListener("click", async () => { try { collabState = await api("/api/collab/join", { link: link.value.trim() }); collabEvents(); $("modal-buttons").lastChild.click(); openCollab(); } catch (err) { output(explain(err)); } });
      body.append(el("div", { class: "row" }, share), el("p", { class: "muted small", text: t("collab.join.hint") }), link, el("div", { class: "row" }, join));
    } else if (s.role === "host") {
      const copy = el("button", { class: "ghost", text: t("remote.copy"), "data-tip": "tip.collab.copy" });
      copy.addEventListener("click", () => navigator.clipboard && navigator.clipboard.writeText(s.link));
      body.append(el("p", { text: t("collab.sharing", { folder: folderLabel(s.folder) }) }), el("p", { class: "muted small", text: t("collab.link.hint") }), el("code", { style: "word-break:break-all", text: s.link }), el("div", { class: "row" }, copy));
      const list = el("ul", { class: "sec-list" });
      for (const p of s.people || []) {
        const li = el("li", {}, el("strong", { text: p.name }), el("span", { class: "muted small", text: ` ${p.email}` }));
        if (!p.approved) {
          const yes = el("button", { class: "primary small", text: t("collab.allow"), "data-tip": "tip.collab.allow" });
          const no = el("button", { class: "ghost small", text: t("collab.refuse"), "data-tip": "tip.collab.refuse" });
          yes.addEventListener("click", () => api("/api/collab/approve", { id: p.id, allow: true }).then(() => { $("modal-buttons").lastChild.click(); openCollab(); }).catch((err) => output(explain(err))));
          no.addEventListener("click", () => api("/api/collab/approve", { id: p.id, allow: false }).then(() => { $("modal-buttons").lastChild.click(); openCollab(); }).catch((err) => output(explain(err))));
          li.append(el("span", { class: "muted small", text: ` ${t("collab.waiting")} ` }), yes, no);
        } else li.append(el("span", { class: "muted small", text: ` · ${t("collab.in")}` }));
        list.append(li);
      }
      body.append(el("div", { class: "pub-sec", text: t("collab.people") }), (s.people || []).length ? list : el("p", { class: "muted small", text: t("collab.nobody") }));
    } else {
      body.append(el("p", { text: t(s.state === "joined" ? "collab.joined" : "collab.asking", { name: s.label }) }));
      if (s.state === "joined") {
        try {
          const r = await collabDo({ t: "files" });
          const list = el("ul", { class: "sec-list" });
          for (const f of r.files.slice(0, 500)) {
            const a = el("a", { href: "#", text: f });
            a.addEventListener("click", (e) => { e.preventDefault(); $("modal-buttons").lastChild.click(); collabOpen(f); });
            list.append(el("li", {}, a));
          }
          // A new file, made in the shared folder on the owner's computer.
          const name = el("input", { type: "text", placeholder: "src/new-file.js", autocomplete: "off" });
          const make = el("button", { class: "ghost small", text: t("collab.newfile"), "data-tip": "tip.collab.newfile" });
          make.addEventListener("click", async () => { const path = name.value.trim(); if (!path) return; try { await collabDo({ t: "create", path }); $("modal-buttons").lastChild.click(); collabOpen(path); } catch (err) { output(explain(err)); } });
          body.append(list, el("div", { class: "row" }, name, make));
        } catch (err) { body.append(el("p", { class: "small warn", text: explain(err) })); }
      }
    }
    const buttons = [{ label: t("ide.close"), ghost: true, value: null }];
    if (s.role) buttons.unshift({ label: t(s.role === "host" ? "collab.stop" : "collab.leave"), danger: true, value: "stop" });
    const go = await modal(t("collab.title"), body, buttons);
    if (go === "stop") { await api("/api/collab/stop", {}).catch(() => {}); collabState = { role: null }; for (const tb of [...tabs]) if (tb.collab) closeTab(tb, true); output(t("collab.ended")); }
  }
  $("collab-btn").addEventListener("click", openCollab);
  // A small screen (a phone, a narrow window): the less used buttons of the top bar go into one menu (☰),
  // so "Work together" and "Publish" no longer overlap.
  $("top-menu").addEventListener("click", (e) => menu(e.currentTarget, [
    { label: t("collab.open"), run: openCollab },
    { label: t("ide.menu.preview"), check: pv.open, run: () => $("toggle-preview").click() },
    { label: t("ide.menu.settings"), run: () => setTimeout(openSettings, 0) },
  ]));


  // ---- models, folder, mode, limits ---------------------------------------------------------------------
  // The same picker as the chats (ui/modelpicker.js): grouped by where a model runs, with filters.
  let rentedOn = false;
  const asProjectModel = (m) => ({ ...m, model: m.id, label: m.name });
  /**
   * "Automatic" (owner's request, 2026-11-29: people do not know which model can work on a site; a small one
   * kept answering in the wrong form). Free first when it is big enough (the person's own 24B or more), then a
   * capable paid model, then the largest open one: never an 18+ one.
   */
  const AUTO = { key: "auto", auto: true, model: "auto", get label() { return t("ide.model.auto"); }, available: true };
  const sizeB = (m) => { const x = /(\d+(?:\.\d+)?)\s*b\b/i.exec(`${m.label || ""} ${m.model || ""}`); return x ? Number(x[1]) : 0; };
  const PAID_FOR_CODE = ["sonnet", "qwen3-coder", "qwen3 coder", "deepseek", "gpt-5", "gemini", "kimi", "glm", "opus", "fable"];
  function codeRank(m) {
    const n = `${m.label} ${m.model}`.toLowerCase();
    if (m.paid) { const i = PAID_FOR_CODE.findIndex((w) => n.includes(w)); return 1000 - (i < 0 ? 50 : i); }
    return sizeB(m) + (/coder|code/.test(n) ? 8 : 0);
  }
  function pickAuto() {
    const ok = models.filter((m) => !m.auto && m.available !== false && !m.unrestricted && !m.adultOff);
    const best = (list) => list.sort((a, b) => codeRank(b) - codeRank(a))[0] || null;
    return best(ok.filter((m) => m.own && sizeB(m) >= 24)) || best(ok.filter((m) => m.paid)) || best(ok.filter((m) => sizeB(m) >= 14)) || best(ok);
  }
  /** Too small to work on code: a hint, once per pick. */
  const smallForCode = (m) => !m.auto && !m.paid && sizeB(m) > 0 && sizeB(m) < 14;
  async function loadModels() {
    const r = await api("/api/chat/models");
    rentedOn = !!r.rentedOn;
    models = BPModelPicker.entries(r).filter((m) => m.tasks.includes("chat") || m.paid).map(asProjectModel);
    const sel = clear($("model"));
    sel.append(el("option", { value: "auto", text: t("ide.model.auto") }));
    for (const origin of ["own", "team", "net", "rented", "paid"]) {
      const list = models.filter((m) => m.origin === origin);
      if (!list.length) continue;
      const g = el("optgroup", { label: t(`mp.origin.${origin}`) });
      for (const m of list) g.append(el("option", { value: m.key, disabled: m.available === false, text: m.label }));
      sel.append(g);
    }
    if (!models.length) sel.append(el("option", { value: "", text: t("ide.model.none") }));
    const keep = store.get("model", "auto");
    const first = keep === "auto" ? AUTO : models.find((m) => m.available !== false && m.key === keep) || AUTO;
    sel.value = first.key;
    renderStatusModel();
    syncVscodeModel();
  }
  const chosenModel = () => {
    if ($("model").value === "auto") {
      const m = pickAuto();
      return m ? { ...m, label: `${t("ide.model.auto.short")} · ${m.label}` } : null;
    }
    return models.find((m) => m.key === $("model").value && m.available !== false) || null;
  };
  function renderStatusModel() {
    const m = chosenModel();
    $("sb-model").textContent = m ? m.label : t("ide.model.none");
    // With a conversation open, the model it really works with: another one here made people believe it was that one.
    const at = session && session.modelName && `${session.modelAuto ? `${t("ide.model.auto.short")} · ` : ""}${session.modelName}`;
    if (at) $("sb-model").textContent = at;
    $("model-btn-name").textContent = at || (m ? m.label : t("ide.model.none"));
  }
  function renderModelPop() {
    BPModelPicker.render($("model-pop"), {
      list: models,
      current: $("model").value,
      auto: { entry: AUTO, label: t("ide.model.auto"), heading: t("mp.origin.auto"), hint: t("ide.model.auto.hint") },
      t,
      rentedOn,
      quote: (id) => api("/api/rented/quote", { model: id }),
      offReason: () => t("ide.model.unavailable"),
      adult: { enable: () => api("/api/rented/unrestricted", { allowed: true, adult: true, acceptRules: true }) },
      onPick: (m) => {
        if (m.auto) {
          $("model").value = "auto";
          $("model").dispatchEvent(new Event("change"));
          return openModelPop(false);
        }
        if (smallForCode(m)) output(t("ide.model.small", { name: m.label || m.name }));
        // A model typed by hand arrives without the fields of this page: it gets them, and its option.
        if (!m.model) Object.assign(m, { model: m.id, label: m.name });
        if (!models.includes(m)) models.push(m);
        if (![...$("model").options].some((x) => x.value === m.key)) $("model").append(el("option", { value: m.key, text: m.label }));
        $("model").value = m.key;
        $("model").dispatchEvent(new Event("change"));
        openModelPop(false);
      },
    });
  }
  function openModelPop(open) {
    $("model-pop").hidden = !open;
    $("model-btn").setAttribute("aria-expanded", String(open));
    if (open) { renderModelPop(); BPModelPicker.focus($("model-pop")); }
  }
  $("model-btn").addEventListener("click", (e) => { e.stopPropagation(); openModelPop($("model-pop").hidden); });
  $("model-pop").addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", () => { if (!$("model-pop").hidden) openModelPop(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("model-pop").hidden) { openModelPop(false); $("model-btn").focus(); } });
  const modelBody = (m) => ({ model: m.model, modelName: m.name || m.label, modelAuto: $("model").value === "auto", paid: !!m.paid, ...(m.rented ? { rented: true } : {}), placement: m.own ? "mine" : "auto", ...(m.own ? {} : { remoteConfirmed: true }) });
  $("model").addEventListener("change", async () => {
    store.set("model", $("model").value);
    renderStatusModel();
    syncVscodeModel();
    // The conversation open here goes on with it from the next step, also while it works.
    const m = chosenModel();
    if (!session || !m) return;
    const { modelAuto, ...body } = modelBody({ ...m, label: (models.find((x) => x.key === m.key) || m).label });
    const id = session.id;
    try { const v = await api("/api/projects/model", { id, ...body, auto: modelAuto }); if (session && session.id === id) renderAgent(v); }
    catch (err) { output(explain(err)); say(explain(err), "warn"); showSessionModel(); }
  });
  /** The menu says what the open conversation works with. */
  function showSessionModel() {
    const s = session && session.model ? models.find((m) => m.model === session.model && !!m.paid === !!session.leaves && m.available !== false) || models.find((m) => m.model === session.model && m.available !== false) : null;
    if (session && session.model) { if (session.modelAuto) $("model").value = "auto"; else if (s) $("model").value = s.key; }
    renderStatusModel();
  }
  /** VS Code's AI buttons (commit message, conflicts) use the model chosen here. */
  function syncVscodeModel() {
    if (!vs.on) return;
    const m = chosenModel();
    api("/api/ide/vscode/model", m ? { model: m.model, label: m.label, paid: !!m.paid, ...(m.rented ? { rented: true } : {}), placement: m.own ? "mine" : "auto" } : {}).catch(() => {});
  }
  $("sb-model").addEventListener("click", (e) => { e.stopPropagation(); layoutState.agentOpen = true; layout(); openModelPop(true); });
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
    // Asked from the Dock or taskbar menu (an agent by its id): that one, the first time this project opens.
    preferAgent = (BP.agent && f === BP.folder ? BP.agent : null) || (savedWork(f) || {}).agent || null;
    if (f === BP.folder) BP.agent = "";
    for (const tab of [...tabs]) closeTab(tab, true);
    folder = f;
    arrange(f);
    if (lsp) lsp.reset();
    if (vs.on) { vs.folderShown = null; setTimeout(showVscodeFolder, 0); }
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
    if (terminal && terminal.folderChanged) terminal.folderChanged(f, layoutState.panelOpen && currentBottom() === "terminal");
    previewReset();
    if (quick) quick.refreshSkills();
    try { await refreshAgents(); } finally { restoreWork(f).catch(() => {}); }
  }
  $("folder").addEventListener("change", () => setFolder($("folder").value));
  const MODES = ["ask", "edits", "auto", "plan"];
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
    try { await api("/api/projects/mode", { id: session.id, mode, remoteConfirmed: session.leaves ? true : undefined }); }
    catch (err) { $("mode").value = prev; renderModeHint(); output(explain(err)); }
  }
  const cycleMode = () => setMode(MODES[(MODES.indexOf($("mode").value) + 1) % MODES.length]);
  $("mode").addEventListener("change", () => setMode($("mode").value));
  $("plan-go").addEventListener("click", async () => {
    if (!session) return;
    await setMode(store.get("modeAfterPlan", "ask"));
    $("plan-bar").hidden = true;
    try { renderAgent(await api("/api/projects/send", { id: session.id, text: t("ide.plan.run") })); } catch (err) { output(explain(err)); }
  });
  $("sb-mode").addEventListener("click", cycleMode);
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
  let elsewhere = []; // every other agent of the app: other projects, videos, chat, tasks, cloud, Volo (allagents.ts)
  const sameProject = () => !session || !session.folder || session.folder === folder;
  /** From an agent of another project to that project, with the same conversation open. */
  async function goToAgentProject() {
    const { id, folder: f } = session;
    if (![...$("folder").options].some((o) => o.value === f)) return;
    $("folder").value = f;
    await setFolder(f);
    if (folder === f) await selectAgent(id);
  }
  // Its files are not this project's: a click on one goes there first.
  for (const id of ["agent-log", "agent-changes"]) $(id).addEventListener("click", (e) => {
    if (sameProject() || !e.target.closest("a, .row, button.restore")) return;
    e.preventDefault();
    e.stopPropagation();
    goToAgentProject().catch((err) => output(explain(err)));
  }, true);
  async function refreshAgents() {
    const [r, all] = await Promise.all([api("/api/projects"), api("/api/agents").catch(() => ({ agents: [] }))]);
    elsewhere = all.agents.filter((s) => s.folder !== folder && !s.parent);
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
    // Sub-agents right under their coordinator, a little to the right.
    const shown = agentList.filter((x) => !q || (x.title || "").toLowerCase().includes(q));
    const ordered = [];
    for (const a of shown.filter((x) => !x.parent || !shown.some((y) => y.id === x.parent))) {
      ordered.push(a);
      for (const c of shown.filter((x) => x.parent === a.id)) ordered.push(c);
    }
    for (const a of ordered) {
      list.append(el("li", { class: `${session && a.id === session.id ? "on" : ""}${a.parent ? " sub" : ""}`, title: a.title || "", onclick: () => selectAgent(a.id) },
        a.parent ? el("span", { class: "muted small", "data-tip": "tip.ide.agent.sub", text: "↳" }) : "",
        a.background ? el("span", { class: "muted small", "data-tip": "tip.ide.agent.bg", text: "☾" }) : "",
        el("span", { class: "name grow", text: a.title || t("ide.agent.untitled") }),
        // An agent working in its own copy of the project (git worktree): marked, with its branch.
        a.worktree ? el("span", { class: "muted small", title: a.worktree, "data-tip": "tip.ide.wt.badge", text: "⑂" }) : "",
        el("span", { class: "muted small", text: t(`pj.status.${a.status}`).replace(/[.…]$/, "") }),
        el("button", { type: "button", class: "ib agent-del", "data-tip": "tip.ide.agent.del", "aria-label": t("ide.agent.del"), "data-icon": "close", onclick: (e) => { e.stopPropagation(); deleteAgents([a]); } })));
    }
    // The finished ones can go all together; the open one, those at work and those with a copy of their own stay.
    const old = finishedAgents();
    if (old.length > 1 && !q) list.append(el("li", { class: "agents-clean muted small", "data-tip": "tip.ide.agents.clean", onclick: () => deleteAgents(finishedAgents()) }, el("span", { text: t("ide.agents.clean", { n: old.length }) })));
    drawIcons(list);
    // One that waits for the person must be noticed from any project.
    const asks = elsewhere.some((x) => x.status === "waiting" && x.where !== "cloud");
    $("toggle-agent").classList.toggle("asks", asks);
    const away = elsewhere.filter((x) => !q || (x.title || "").toLowerCase().includes(q));
    if (away.length) list.append(el("li", { class: "agents-away muted small", text: t("ide.agents.elsewhere") }));
    // At work first; the others only while there is room, all of them with a search.
    for (const a of q ? away : away.filter((x, n) => x.busy || n < 12)) list.append(el("li", { class: `${session && a.id === session.id ? "on" : ""}${a.status === "waiting" && a.where !== "cloud" ? " asks" : ""}${a.busy ? "" : " muted"}`, "data-tip": a.folder ? "tip.ide.agents.elsewhere" : "tip.agents.open", onclick: () => openAnyAgent(a) },
      el("span", { class: "name grow", text: `${t(`agents.where.${a.where}`)} · ${a.project && a.where === "project" ? `${a.project} · ` : ""}${a.title || t("ide.agent.untitled")}` }),
      el("span", { class: "muted small", text: t(`${a.where === "cloud" ? "cloud.st" : "pj.status"}.${a.status}`).replace(/[.…]$/, "") })));
    // The conversation shown is another project's: said on top of it, with the way there.
    const box = clear($("agent-from"));
    box.hidden = sameProject();
    if (!box.hidden) box.append(el("span", { class: "grow", text: t("ide.agent.from", { project: folderLabel(session.folder) }) }), el("button", { type: "button", class: "ghost small", text: t("ide.agent.goto"), "data-tip": "tip.ide.agent.goto", onclick: () => goToAgentProject().catch((err) => output(explain(err))) }));
  }
  $("agents-q").addEventListener("input", drawAgents);
  /** An agent of another part of the app: projects and videos open here, the others where they live. */
  function openAnyAgent(a) {
    if (a.folder) return selectAgent(a.id);
    if (a.where === "cloud") return cloudView(a.id);
    const to = a.where === "volo" ? "view=panel&section=cu.title" : a.where === "task" ? "view=chat&tasks=1" : `view=chat&chat=${encodeURIComponent(a.id)}`;
    location.href = `${PHONE ? "/remote/" : "/"}#token=${encodeURIComponent(token)}&lang=${encodeURIComponent(lang)}&${to}`;
  }
  const finishedAgents = () => agentList.filter((a) => !a.parent && !a.worktree && !STATUS_BUSY.has(a.status) && !(session && session.id === a.id) && !agentList.some((c) => c.parent === a.id && (c.worktree || STATUS_BUSY.has(c.status))));
  /** Agents removed for good, one question for all of them (the owner, 2026-12-24). The project's files stay. */
  async function deleteAgents(list) {
    if (!list.length) return;
    const one = list.length === 1 ? list[0] : null;
    const text = one ? t(STATUS_BUSY.has(one.status) ? "ide.agent.del.busy" : "ide.agent.del.q", { name: one.title || t("ide.agent.untitled") }) : t("ide.agents.clean.q", { n: list.length });
    if (!(await confirmBox(t("ide.agent.del"), text, t("ide.agent.del.yes"), true))) return;
    for (const a of list) {
      try { await api("/api/projects/close", { id: a.id }); } catch (err) { if (!/project_not_found/.test(err.message)) { output(explain(err)); say(explain(err), "warn"); } }
    }
    const { sessions = [] } = await api("/api/projects").catch(() => ({ sessions: null }));
    if (session && sessions && !sessions.some((x) => x.id === session.id)) {
      session = null;
      cursor = 0; renderAgent.live = false;
      for (const id of ["agent-log", "agent-changes", "agent-todos-list"]) clear($(id));
      $("agent-todos").hidden = true;
      drawWorktree(null);
    }
    await refreshAgents();
  }
  async function selectAgent(id) {
    session = await api("/api/projects/state", { id, after: 0 });
    cursor = 0; renderAgent.live = false;
    clear($("agent-log"));
    $("mode").value = session.mode;
    renderModeHint();
    renderAgent(session);
    showSessionModel();
    drawAgents();
  }
  /** Agents written as files of the project (.bitpull/agents/*.md): start them, write one, link a webhook. */
  async function agentFilesBox() {
    if (!folder) return output(t("pj.err.project_folder_not_authorised"));
    let list = [], hooks = [];
    try { list = (await api("/api/projects/agents", { folder })).agents || []; hooks = ((await api("/api/hooks")).hooks || []).filter((h) => h.folder === folder); } catch (err) { output(explain(err)); return; }
    const modelArgs = async () => {
      const m = chosenModel();
      if (!m) { output(t("pj.err.project_needs_model")); return null; }
      return { model: m.model, modelName: m.label, paid: !!m.paid, ...(m.rented ? { rented: true } : {}), placement: m.own ? "mine" : "auto", ...(m.own ? {} : { remoteConfirmed: true }) };
    };
    // The list closes first: what follows asks its own questions.
    const closeModal = () => $("modal-buttons").firstChild?.click();
    const start = async (a) => {
      closeModal();
      const m = await modelArgs();
      if (!m) return;
      try {
        session = await api("/api/projects/agents/start", { folder, agent: a.name, ...m });
        cursor = 0; renderAgent.live = false; clear($("agent-log")); renderAgent(session); await refreshAgents();
        layoutState.agentOpen = true; layout();
      } catch (err) { output(explain(err)); }
    };
    const link = async (a) => {
      closeModal();
      const m = await modelArgs();
      if (!m) return;
      const name = await askText(t("ide.hook.name"), t("ide.hook.name.ph"), `${a.name}`);
      if (!name) return;
      // On BitPull's cloud it also starts with this computer off: asked only where cloud agents exist and the model can go there.
      let onCloud = false;
      const quote = m.placement === "mine" ? null : await api("/api/cloud/quote", {}).catch(() => null);
      if (quote?.available && quote.github.installations.length) {
        const where = await modal(t("ide.hook.where"), [el("p", { text: t("ide.hook.where.text", { n: quote.creditsPerHour }) })], [{ label: t("ide.hook.where.here"), ghost: true, value: "here" }, { label: t("ide.hook.where.cloud"), value: "cloud" }]);
        if (!where) return;
        onCloud = where === "cloud";
      }
      try {
        const r = await api("/api/hooks/new", { folder, agent: a.name, name, ...m, ...(onCloud ? { cloud: true } : {}) });
        // Each call must be signed (2026-12-07): GitHub and Jira with this secret, Slack and Linear with their own.
        const service = el("input", { type: "text", class: "grow", placeholder: t("ide.hook.service.ph"), autocomplete: "off" });
        await modal(t("ide.hook.ready"), [el("p", { text: t("ide.hook.ready.text") }), el("pre", { class: "qc-pre small", text: r.url }),
          el("button", { type: "button", class: "primary", text: t("ide.hook.copy"), "data-tip": "tip.ide.hook.copy", onclick: () => navigator.clipboard.writeText(r.url).then(() => output(t("ide.hook.copied")), () => {}) }),
          ...(r.signingSecret ? [el("p", { text: t("ide.hook.signing") }), el("pre", { class: "qc-pre small", text: r.signingSecret }),
            el("button", { type: "button", class: "ghost small", text: t("ide.hook.signing.copy"), "data-tip": "tip.ide.hook.signing.copy", onclick: () => navigator.clipboard.writeText(r.signingSecret).then(() => output(t("ide.hook.copied")), () => {}) }),
            el("p", { class: "muted small", text: t("ide.hook.service") }),
            el("div", { class: "row" }, service, el("button", { type: "button", class: "ghost small", text: t("ide.hook.service.save"), "data-tip": "tip.ide.hook.service.save", onclick: async () => {
              try { await api("/api/hooks/service-secret", { id: r.id, secret: service.value }); output(t("ide.hook.service.saved")); } catch (err) { output(cloudErr(err)); }
            } }))] : []),
          el("p", { class: "muted small", text: t("ide.hook.github") }), el("p", { class: "muted small", text: t("ide.hook.slack") }), el("p", { class: "muted small", text: t("ide.hook.tickets") }), el("p", { class: "muted small", text: t("ide.hook.reply") }), el("p", { class: "muted small", text: t("ide.hook.safety") })],
          [{ label: t("ide.ok"), value: null }]);
      } catch (err) { output(explain(err)); }
    };
    const rows = list.map((a) => el("div", { class: "row" },
      el("span", { class: "grow" }, el("strong", { text: a.name }), el("span", { class: "muted small", text: ` · ${t(`pj.mode.${a.mode}`)}${a.description ? ` · ${a.description}` : ""}` })),
      el("button", { type: "button", class: "ghost small", text: t("ide.agents.open"), "data-tip": "tip.ide.agents.open", onclick: () => { closeModal(); openFile(`.bitpull/agents/${a.name}.md`); } }),
      el("button", { type: "button", class: "ghost small", text: t("ide.hook.link"), "data-tip": "tip.ide.hook.link", onclick: () => link(a) }),
      el("button", { type: "button", class: "primary small", text: t("ide.agents.start"), "data-tip": "tip.ide.agents.start", onclick: () => start(a) })));
    const hookRows = hooks.map((h) => el("div", { class: "row" },
      el("span", { class: "grow small", text: `${h.name} → ${h.agent} · ${h.modelName || h.model}` }),
      // The agent file changed after it was approved (or was never approved): calls wait for a new yes.
      ...(h.stale || !h.agentHash ? [el("span", { class: "small warn", text: t("ide.hook.stale") }),
        el("button", { type: "button", class: "ghost small", text: t("ide.hook.approve"), "data-tip": "tip.ide.hook.approve", onclick: async (e) => {
          closeModal(); openFile(`.bitpull/agents/${h.agent}.md`);
          if (!(await modal(t("ide.hook.approve"), [el("p", { text: t("ide.hook.approve.text") })], [{ label: t("ide.close"), ghost: true, value: false }, { label: t("ide.hook.approve"), value: true }]))) return;
          try { await api("/api/hooks/approve", { id: h.id }); output(t("ide.hook.approved")); } catch (err) { output(explain(err)); }
        } })] : []),
      el("button", { type: "button", class: "ghost small", text: t("ide.hook.remove"), "data-tip": "tip.ide.hook.remove", onclick: async (e) => { try { await api("/api/hooks/remove", { id: h.id }); e.currentTarget.closest(".row").remove(); } catch (err) { output(explain(err)); } } })));
    const make = await modal(t("ide.agents.files"), [
      el("p", { class: "muted small", text: t("ide.agents.about") }),
      ...(rows.length ? rows : [el("p", { class: "muted", text: t("ide.agents.none") })]),
      ...(hookRows.length ? [el("h4", { text: t("ide.hook.list") }), ...hookRows] : []),
    ], [{ label: t("ide.close"), ghost: true, value: false }, { label: t("ide.agents.new"), value: true }]);
    if (!make) return;
    const name = await askText(t("ide.agents.new"), t("ide.agents.new.ph"), "");
    if (!name) return;
    try { const r = await api("/api/projects/agents/new", { folder, name }); refreshTree(); openFile(r.path); } catch (err) { output(explain(err)); }
  }
  // ---- cloud agents: the agent on a machine BitPull rents, with this computer off (cloud.ts) ----
  const cloudErr = (err) => {
    const code = String(err?.message || err || "").split(":")[0].trim();
    const known = t(`cloud.err.${code}`);
    return known && known !== `cloud.err.${code}` ? known : explain(err);
  };
  async function cloudBox() {
    let list = [], quote = null;
    try { [list, quote] = await Promise.all([api("/api/cloud/list", {}).then((r) => r.agents), api("/api/cloud/quote", {})]); } catch (err) { return output(cloudErr(err)); }
    const rows = list.map((a) => el("div", { class: "ap-run" },
      el("b", { text: `${a.title}` }), " ",
      el("span", { class: "muted small", text: `· ${t(`cloud.st.${a.status}`)} · ${a.repo || t("cloud.copy")}${a.credits ? ` · ${a.credits} cr` : ""}` }), " ",
      el("button", { class: "ghost", "data-tip": "tip.cloud.open", text: t("cloud.open"), onclick: () => { $("modal").hidden = true; cloudView(a.id); } })));
    const head = el("p", { class: "muted small", text: quote ? (quote.available ? t("cloud.about", { n: quote.creditsPerHour, paid: Math.floor(quote.paidCredits) }) : t("cloud.off")) : "" });
    const choice = await modal(t("cloud.title"), [head, ...(rows.length ? rows : [el("p", { class: "muted", text: t("cloud.none") })])], [
      { label: t("ide.close"), ghost: true, value: null },
      ...(quote?.available && session ? [{ label: t("cloud.handoff"), ghost: true, value: "handoff" }] : []),
      ...(quote?.available ? [{ label: t("cloud.new"), value: "new" }] : []),
    ]);
    if (choice === "new") return cloudNew(null, quote);
    if (choice === "handoff") return cloudNew(session, quote);
  }
  /** A new cloud agent; with `from` an agent of this computer moves to the cloud with its conversation (handoff). */
  async function cloudNew(from, quote) {
    quote = quote || (await api("/api/cloud/quote", {}).catch(() => null));
    if (!quote?.available) return output(t("cloud.off"));
    const prompt = el("textarea", { rows: 4, placeholder: t("cloud.prompt"), "aria-label": t("cloud.prompt") });
    if (from) prompt.value = t("cloud.handoff.prompt");
    const src = el("select", { "aria-label": t("cloud.from"), "data-tip": "tip.cloud.from" },
      el("option", { value: "github", text: t("cloud.from.github") }), el("option", { value: "copy", text: t("cloud.from.copy") }));
    if (from || !quote.github.installations.length) src.value = "copy";
    const pr = el("input", { type: "checkbox", checked: true });
    const auto = el("input", { type: "checkbox" });
    const snap = el("select", { "aria-label": t("cloud.snapshot") }, el("option", { value: "", text: t("cloud.snapshot.none") }), ...quote.snapshots.filter((s) => s.ready).map((s) => el("option", { value: s.id, text: `${s.name} (${s.repo})` })));
    const saveSnap = el("input", { type: "text", placeholder: t("cloud.snapshot.save"), "aria-label": t("cloud.snapshot.save") });
    const setup = el("input", { type: "text", placeholder: t("cloud.setup"), "aria-label": t("cloud.setup") });
    const env = el("textarea", { rows: 2, placeholder: t("cloud.env"), "aria-label": t("cloud.env"), "data-tip": "tip.cloud.env", autocomplete: "off", spellcheck: "false" });
    const gh = quote.github.configured && !quote.github.installations.length ? el("p", { class: "small" }, t("cloud.github.connect"), " ", el("button", { class: "ghost", "data-tip": "tip.cloud.github", text: t("cloud.github.button"), onclick: async () => { const g = await api("/api/cloud/github", {}).catch(() => null); if (g?.installUrl) window.open(g.installUrl, "_blank"); } })) : null;
    const choice = await modal(from ? t("cloud.handoff") : t("cloud.new"), [
      el("p", { class: "muted small", text: t("cloud.new.hint", { n: quote.creditsPerHour }) }), prompt,
      el("label", { class: "small" }, `${t("cloud.from")} `, src), gh,
      el("label", { class: "small", "data-tip": "tip.cloud.pr" }, pr, ` ${t("cloud.pr")}`),
      el("label", { class: "small", "data-tip": "tip.cloud.autopilot" }, auto, ` ${t("cloud.autopilot")}`),
      el("label", { class: "small" }, `${t("cloud.snapshot")} `, snap), saveSnap, setup, env,
    ], [{ label: t("pj.no"), ghost: true, value: null }, { label: t("cloud.start"), value: "go" }]);
    if (choice !== "go" || !prompt.value.trim()) return;
    const m = await modelForOneAnswer();
    if (!m) return;
    output(t("cloud.starting"));
    try {
      const r = await api("/api/cloud/start", {
        folder, prompt: prompt.value.trim(), from: src.value, model: m.model, paid: m.paid, rented: m.rented,
        createPr: src.value === "github" && pr.checked, autopilot: src.value === "github" && pr.checked && auto.checked,
        ...(snap.value ? { snapshotId: snap.value } : {}), ...(saveSnap.value.trim() ? { saveSnapshot: saveSnap.value.trim() } : {}), ...(setup.value.trim() ? { setup: setup.value.trim() } : {}), ...(env.value.trim() ? { env: env.value } : {}),
        ...(from ? { session: from.id } : {}),
      });
      cloudView(r.id);
    } catch (err) { output(cloudErr(err)); }
  }
  /** One cloud agent: what it does, live; write to it, stop it, bring its work here. */
  async function cloudView(id) {
    const log = el("pre", { class: "qc-pre", text: "…" });
    const status = el("p", { class: "small" });
    const msg = el("input", { type: "text", placeholder: t("cloud.message"), "aria-label": t("cloud.message") });
    let after = 0, lines = [], agent = null, open = true;
    const poll = async () => {
      try {
        const r = await api("/api/cloud/state", { id, after });
        agent = r.agent;
        for (const e of r.events) { lines.push(e.kind === "user" ? `> ${e.text}` : e.text); after = e.seq; }
        lines = lines.slice(-300);
        log.textContent = lines.join("\n") || "…";
        log.scrollTop = log.scrollHeight;
        status.textContent = `${t(`cloud.st.${agent.status}`)}${agent.result?.prUrl ? ` · ${agent.result.prUrl}` : agent.result?.branch ? ` · ${agent.result.branch}` : ""} · ${agent.credits} cr`;
      } catch {}
      if (open) setTimeout(poll, 3000);
    };
    poll();
    const choice = await modal(t("cloud.title"), [status, log, msg], [
      { label: t("ide.close"), ghost: true, value: null },
      { label: t("cloud.stop"), ghost: true, value: "stop" },
      { label: t("cloud.back"), ghost: true, value: "back" },
      { label: t("cloud.send"), value: () => (msg.value.trim() ? `send:${msg.value.trim()}` : null) },
    ]);
    open = false;
    try {
      if (choice === "stop") { await api("/api/cloud/stop", { id }); output(t("cloud.stopped")); }
      else if (choice === "back") {
        if (agent?.result?.prUrl) window.open(agent.result.prUrl, "_blank");
        const r = await api("/api/cloud/bring-back", { folder, id });
        output(t("cloud.back.done", { branch: r.branch }));
        showSide("git");
      } else if (typeof choice === "string" && choice.startsWith("send:")) { await api("/api/cloud/send", { id, text: choice.slice(5) }); return cloudView(id); }
    } catch (err) { output(cloudErr(err)); }
  }
  /** An agent that works for hours: on with the window closed, the computer kept awake, a notification at the end. */
  async function newBackgroundAgent() {
    if (await newAgent(undefined, { background: true })) { $("prompt").focus(); output(t("ide.agent.bg.started")); }
  }
  /** The bar of an agent that works in its own copy: its branch, why, and what to do with its work. */
  function drawWorktree(v) {
    const box = $("agent-worktree");
    const wt = v && v.worktree;
    box.hidden = !wt;
    if (!wt) return clear(box);
    const busy = STATUS_BUSY.has(v.status);
    clear(box).append(
      el("div", { class: "row" }, el("span", { text: "⑂ " }), el("span", { class: "grow", text: t(`ide.wt.where.${wt.why}`, { branch: wt.branch }) })),
      el("div", { class: "row" },
        el("button", { type: "button", class: "ghost", text: t("ide.wt.diff"), "data-tip": "tip.ide.wt.diff", onclick: worktreeDiffShow }),
        el("button", { type: "button", class: "primary", text: t("ide.wt.merge"), "data-tip": "tip.ide.wt.merge", disabled: busy, onclick: worktreeMerge }),
        el("button", { type: "button", class: "ghost", text: t("ide.wt.discard"), "data-tip": "tip.ide.wt.discard", onclick: worktreeDiscard })),
    );
  }
  async function worktreeDiffShow() {
    if (!session) return;
    try {
      const d = await api("/api/projects/worktree/diff", { id: session.id });
      const pre = el("pre", { class: "wt-diff", text: d.files ? `${d.stat}\n\n${d.diff}` : t("ide.wt.nodiff") });
      await modal(t("ide.wt.diff.title", { branch: d.branch, n: d.files }), pre, [{ label: t("ide.ok"), value: null }]);
    } catch (err) { output(explain(err)); }
  }
  async function worktreeMerge() {
    if (!session) return;
    if (!(await confirmBox(t("ide.wt.merge.title"), t("ide.wt.merge.text"), t("ide.wt.merge")))) return;
    try {
      const r = await api("/api/projects/worktree/merge", { id: session.id });
      if (!r.merged) return output(t("ide.wt.conflicts", { files: (r.conflicts || []).join(", ") }));
      output(t("ide.wt.merged"));
      await selectAgent(session.id);
      refreshTree();
      for (const tab of tabs) if (!isDirty(tab)) await reloadTab(tab).catch(() => {});
    } catch (err) { output(explain(err)); }
  }
  async function worktreeDiscard() {
    if (!session) return;
    if (!(await confirmBox(t("ide.wt.discard.title"), t("ide.wt.discard.text"), t("ide.wt.discard"), true))) return;
    try {
      await api("/api/projects/worktree/discard", { id: session.id });
      session = null;
      clear($("agent-log"));
      drawWorktree(null);
      await refreshAgents();
      output(t("ide.wt.discarded"));
    } catch (err) { output(explain(err)); }
  }
  async function newAgent(workspace, extra = {}) {
    const m = chosenModel();
    if (!folder) return output(t("pj.err.project_folder_not_authorised"));
    if (!m) return output(t("pj.err.project_needs_model"));
    try {
      session = await api("/api/projects/open", { folder, model: m.model, modelName: (models.find((x) => x.key === m.key) || m).label, modelAuto: $("model").value === "auto", paid: m.paid, ...(m.rented ? { rented: true } : {}), placement: m.own ? "mine" : "auto", mode: $("mode").value, remoteConfirmed: !m.own, ...(workspace === "worktree" ? { workspace } : {}), ...extra });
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
  $("agent-new").addEventListener("click", () => newAgent());

  const STATUS_BUSY = new Set(["running", "waiting", "paused", "limit"]);
  // ---- Best of N: one request to several models at once, each in its own copy; the person keeps the best one
  async function bestOfStart(text) {
    text = (text || $("prompt").value || "").trim();
    if (!folder) return output(t("pj.err.project_folder_not_authorised"));
    if (!text) return output(t("ide.bo.notext"));
    const usable = models.filter((m) => m.available !== false);
    if (usable.length < 2) return output(t("ide.bo.fewmodels"));
    const first = chosenModel();
    const picked = new Set([first ? first.key : usable[0].key, ...usable.filter((m) => m.own).map((m) => m.key)].slice(0, 3));
    const boxes = usable.slice(0, 30).map((m) => {
      const box = el("input", { type: "checkbox" });
      box.checked = picked.has(m.key);
      return { m, box, row: el("label", { class: "row" }, box, el("span", { text: m.label }), el("span", { class: "muted small", text: m.own ? t("ide.bo.free") : "" })) };
    });
    const msg = el("p", { class: "muted small" });
    const choice = await modal(t("ide.bo.title"), [el("p", { text: t("ide.bo.intro") }), el("blockquote", { class: "small", text: text.slice(0, 300) }), ...boxes.map((b) => b.row), msg], [{ label: t("pj.no"), ghost: true, value: null }, { label: t("ide.bo.go"), value: "go" }]);
    if (choice !== "go") return;
    const chosen = boxes.filter((b) => b.box.checked).map((b) => b.m).slice(0, 4);
    if (chosen.length < 2) return output(t("ide.bo.two"));
    try {
      const r = await api("/api/projects/best-of", { folder, text, mode: $("mode").value === "ask" ? "edits" : $("mode").value, remoteConfirmed: true, models: chosen.map((m) => ({ model: m.model, modelName: m.label, paid: !!m.paid, ...(m.rented ? { rented: true } : {}), placement: m.own ? "mine" : "auto" })) });
      if ($("prompt").value.trim() === text) $("prompt").value = "";
      await refreshAgents();
      bestOfCompare(r.group);
    } catch (err) { output(explain(err)); }
  }
  async function bestOfCompare(group) {
    for (;;) {
      let r;
      try { r = await api("/api/projects/best-of/list", { group }); } catch (err) { return output(explain(err)); }
      if (!r.agents.length) return;
      const rows = r.agents.map((a) => el("div", { class: "bo-row" },
        el("div", { class: "row" }, el("strong", { class: "grow", text: a.modelName }), el("span", { class: "muted small", text: `${t(`pj.status.${a.status}`)} · ${t("pj.used", { steps: a.steps, minutes: "—", credits: a.credits })}` })),
        el("pre", { class: "wt-diff small", text: a.stat && a.stat.files ? a.stat.stat : t("ide.wt.nodiff") }),
        el("div", { class: "row" },
          el("button", { type: "button", class: "ghost", text: t("ide.bo.open"), "data-tip": "tip.ide.bo.open", onclick: () => { $("modal").hidden = true; selectAgent(a.id); } }),
          el("button", { type: "button", class: "primary", text: t("ide.bo.keep"), "data-tip": "tip.ide.bo.keep", disabled: STATUS_BUSY.has(a.status), onclick: async () => {
            $("modal").hidden = true;
            if (!(await confirmBox(t("ide.bo.keep"), t("ide.bo.keep.q", { model: a.modelName, n: r.agents.length - 1 }), t("ide.bo.keep")))) return bestOfCompare(group);
            try {
              const p = await api("/api/projects/best-of/pick", { id: a.id });
              output(p.merged ? t("ide.bo.kept", { model: a.modelName }) : t("ide.wt.conflicts", { files: (p.conflicts || []).join(", ") }));
              await refreshAgents();
            } catch (err) { output(explain(err)); }
          } }))));
      const choice = await modal(t("ide.bo.compare"), [el("p", { class: "muted small", text: t("ide.bo.compare.hint") }), ...rows], [{ label: t("ide.close"), ghost: true, value: null }, { label: t("ide.bo.refresh"), value: "again" }]);
      if (choice !== "again") return;
    }
  }

  /** "/usage" (also /stats, /cost): what the AI wrote for the person, with which models, for how much. */
  async function showStats(days = 30) {
    let r;
    try { r = await api("/api/stats", { days }); } catch (err) { return output(explain(err)); }
    const row = (k, v) => el("div", { class: "stat-row" }, el("span", { class: "muted", text: t(k) }), el("strong", { text: String(v) }));
    const max = Math.max(1, ...r.perDay.map((d) => d.added + d.removed));
    const bars = el("div", { class: "stat-bars", title: t("ide.stats.lines") }, ...r.perDay.map((d) => el("span", { style: `height:${Math.max(2, Math.round(((d.added + d.removed) / max) * 40))}px`, title: `${d.day}: +${d.added} −${d.removed} · ${d.requests}` })));
    const body = [
      el("p", { class: "muted small", text: t("ide.stats.period", { days }) }),
      row("ide.stats.requests", r.requests),
      row("ide.stats.lines", `+${r.added} −${r.removed}`),
      row("ide.stats.files", r.files),
      row("ide.stats.inline", r.inline),
      row("ide.stats.credits", r.credits),
      r.perDay.length ? bars : "",
      r.models.length ? el("div", { class: "stat-models" }, el("strong", { text: t("ide.stats.models") }), ...r.models.slice(0, 8).map((m) => el("div", { class: "stat-row" }, el("span", { text: m.name }), el("span", { class: "muted", text: String(m.requests) })))) : "",
      el("p", { class: "muted small", text: t("ide.stats.local") }),
    ];
    const choice = await modal(t("ide.stats.title"), body, [{ label: t(days === 30 ? "ide.stats.week" : "ide.stats.month"), ghost: true, value: "other" }, { label: t("ide.stats.plan"), ghost: true, value: "plan" }, { label: t("ide.ok"), value: null }]);
    if (choice === "other") showStats(days === 30 ? 7 : 30);
    if (choice === "plan") toPanel("credits.title");
  }
  /** The agent's list of steps (its "todo" action), kept above the log while it works, as Cursor shows it. */
  function drawTodos(list) {
    $("agent-todos").hidden = !list.length;
    $("agent-todos-count").textContent = list.length ? `${list.filter((i) => i.done).length}/${list.length}` : "";
    const ol = clear($("agent-todos-list"));
    const next = list.findIndex((i) => !i.done);
    list.forEach((item, k) => ol.append(el("li", { class: item.done ? "done" : k === next ? "now" : "" }, el("span", { class: "tick", text: item.done ? "✓" : k === next ? "›" : "○" }), el("span", { text: item.text }))));
  }
  function renderAgent(v) {
    if (!v) return;
    session = { ...session, ...v };
    // A plan ready: one click carries it out (the mode goes back to asking before each change).
    $("plan-bar").hidden = !(session.mode === "plan" && session.status === "done");
    const log = $("agent-log");
    for (const e of v.events || []) {
      if (e.n < cursor) continue;
      cursor = e.n + 1;
      if (!layoutState.agentOpen && !PHONE) $("toggle-agent").classList.add("news");
      // "Trying again in 10 seconds" is true only until the next thing happens: one line, never a list of old ones.
      log.querySelector(":scope > .waiting-model")?.remove();
      // Pieces of output of the same command go into one block: thousands of small blocks slow the page.
      const last = log.lastElementChild?.classList.contains("steps") ? log.lastElementChild.lastElementChild.lastElementChild : log.lastElementChild;
      if (e.kind === "output" && last && last.classList.contains("output") && last.textContent.length < 200000) last.textContent += e.text;
      else if (technical(e)) stepsOf(log, e).append(eventNode(e));
      // "Ended with code 0" says nothing: only what went wrong is worth a line.
      else if (!(e.kind === "notice" && e.code === "command_ended" && String(e.text) === "0")) log.append(eventNode(e));
      if (e.kind === "action" && e.action === "view_image" && e.path) filmPicture(log, e.path);
      if (!sameProject()) continue; // another project's: its commands and preview are not shown in this one's parts
      if (e.kind === "output") { output(e.text); if (terminal && terminal.agentOutput) terminal.agentOutput(e.text); }
      if (e.kind === "action" && e.action === "run") { output(`$ ${e.text}`); if (terminal && terminal.runVisible) terminal.runVisible(e.text); setTimeout(refreshPorts, 2500); }
      if (e.kind === "notice" && (e.code === "command_ended" || e.code === "command_timeout") && terminal && terminal.agentDone) terminal.agentDone(e.text);
      if (e.kind === "preview" && e.url && renderAgent.live) { if (!pv.open) previewShow(true); previewLoad(e.url, e.text); }
    }
    // Events already there when the page opened are history: only new previews open the pane.
    renderAgent.live = true;
    log.scrollTop = log.scrollHeight;
    drawWorktree(session);
    drawTodos(v.todos || []);
    $("agent").classList.toggle("film", !!session.film);
    if (!STATUS_BUSY.has(v.status)) log.querySelector(":scope > .waiting-model")?.remove();
    renderStatusModel();
    clear($("agent-status")).append(el("span", { text: `${t(`pj.status.${v.status}`)}  ·  ${t("pj.used", { steps: v.used.steps, minutes: v.used.minutes, credits: Math.round(v.used.credits * 100) / 100 })}` }),
      el("span", { class: "limits", text: `  ·  ${t("ide.limits.short", { steps: v.limits.steps, minutes: v.limits.minutes, credits: v.limits.credits || "—" })}` }));
    const nowBusy = STATUS_BUSY.has(v.status);
    if (quick && renderAgent.wasBusy && !nowBusy) setTimeout(() => quick.idle(), 0);
    renderAgent.wasBusy = nowBusy;
    $("agent-stop").hidden = !STATUS_BUSY.has(v.status);
    $("agent-send").hidden = STATUS_BUSY.has(v.status);
    $("agent-undo").hidden = !v.canUndo;
    $("agent-limit").hidden = v.status !== "limit";
    if (v.status === "limit") $("agent-limit-text").textContent = t("ide.limit.text", { steps: v.limits.steps, minutes: v.limits.minutes, credits: v.limits.credits || "—" });
    drawWaiting(v.waiting || []);
    renderPending(v.pending);
    const ch = clear($("agent-changes"));
    if (v.changes && v.changes.length) {
      ch.append(el("div", { class: "sub-head" }, el("span", { text: t("pj.tab.changes") }), v.changes.length > 1 ? el("a", { href: "#", class: "small", text: t("ide.review.all", { n: v.changes.length }), "data-tip": "tip.ide.review.all", onclick: (e) => { e.preventDefault(); reviewAll(v.changes.map((c) => c.path)); } }) : ""));
      for (const c of v.changes) ch.append(el("div", { class: "row" }, fileIcon(c.path.split("/").pop(), false), el("a", { href: "#", text: c.path, onclick: (e) => { e.preventDefault(); reviewAgentChange(c.path); } })));
    }
    $("agents-toggle").textContent = v.title || t("ide.agent.untitled");
    for (const tab of tabs) if (!isDirty(tab) && v.changes && v.changes.some((c) => c.path === tab.path)) reloadTab(tab).catch(() => {});
  }
  /**
   * The steps of the agent (files, commands, their output) stay together. In a video's project the person sees one line
   * that says what is being done, and opens the steps only if they want; in the others every step is shown as before.
   */
  const technical = (e) => e.kind === "action" || e.kind === "output" || (e.kind === "notice" && ["command_ended", "command_timeout", "diagnostics"].includes(e.code) && String(e.text) !== "0");
  const filmDoing = (e) => {
    const a = e.action || "";
    if (/^(view_image|look|screenshot|video_check)$/.test(a)) return "looking";
    if (/^(video_render|video_wait|video_status)$/.test(a)) return "rendering";
    if (a === "make_video") return "assembling";
    if (/^(write_file|edit_file|append_file|run)$/.test(a)) return "building";
    return "preparing";
  };
  function stepsOf(log, e) {
    let box = log.lastElementChild;
    if (!box || !box.classList.contains("steps")) {
      const head = el("button", { type: "button", class: "steps-head", "aria-expanded": "false", "data-tip": "tip.ide.steps", onclick: () => { const open = box.classList.toggle("open"); head.setAttribute("aria-expanded", String(open)); } }, el("span", { class: "grow" }), el("span", { class: "small", text: "⌄", "aria-hidden": "true" }));
      box = el("div", { class: "steps" }, head, el("div", { class: "steps-body" }));
      box.count = 0;
      log.append(box);
    }
    if (e.kind === "action") {
      box.count++;
      box.firstElementChild.firstElementChild.textContent = `${t(`vs.doing.${filmDoing(e)}`)} · ${t("ide.steps", { n: box.count })}`;
    }
    return box.lastElementChild;
  }
  /** In a video, the picture the agent looks at is shown, not its path. The last one of each scene is enough. */
  async function filmPicture(log, path) {
    if (!/\.(png|jpe?g|webp)$/i.test(path) || !session?.film) return;
    const slot = el("div", { class: "ev film-pic" });
    slot.dataset.path = path;
    log.append(slot);
    const mine = session.id;
    for (const old of log.querySelectorAll(".film-pic")) if (old !== slot && old.dataset.path === path) old.remove();
    const full = /^([\\/]|[A-Za-z]:)/.test(path) ? path : `${session.folder}/${path}`;
    const blob = await fetch(`/api/video/file?path=${encodeURIComponent(full)}`, { headers: { "x-bitpull-token": BP.token } }).then((r) => (r.ok ? r.blob() : null), () => null);
    if (!blob || !session || session.id !== mine) return slot.remove();
    const url = URL.createObjectURL(blob);
    slot.append(el("img", { src: url, alt: "", onload: () => { URL.revokeObjectURL(url); if (log.scrollHeight - log.scrollTop - log.clientHeight < 700) log.scrollTop = log.scrollHeight; } }));
  }
  function eventNode(e) {
    if (e.kind === "user") {
      // A restore point: back to how the project was just before this message.
      const back = el("button", { type: "button", class: "ib restore", text: "↺", "data-tip": "tip.ide.restore", onclick: (ev) => { ev.stopPropagation(); restoreBefore(e.n); } });
      // A request BitPull wrote for a video: its first line, with the instructions for the AI folded under it.
      const film = /^Make the video "[^\n]*make-film skill/.test(e.text || "") && e.text.indexOf("\n");
      if (film > 0) return el("div", { class: "ev user" }, el("details", {}, el("summary", { text: /^Make the video "(.+?)" in this folder/.exec(e.text)?.[1] ?? e.text.slice(0, film) }), el("span", { text: e.text.slice(film).trim() })), PHONE ? "" : back);
      return el("div", { class: "ev user" }, el("span", { text: e.text }), PHONE ? "" : back);
    }
    // **Bold** as the models write it; the rest stays plain text.
    if (e.kind === "assistant") return el("div", { class: "ev" }, ...String(e.text || "").split(/\*\*([^*\n]+)\*\*/).map((x, i) => (i % 2 ? el("strong", { text: x }) : x)));
    if (e.kind === "output") return el("div", { class: "ev output", text: e.text });
    // The step into the project's folder, at the start of every command, only hides the command.
    if (e.kind === "action" && e.action === "run") return el("div", { class: "ev action" }, icon("terminal"), el("span", { title: e.text, text: `${t("pj.act.run")} ${String(e.text || "").replace(/^cd\s+("[^"]*"|'[^']*'|\S+)\s*&&\s*/, "")}` }));
    if (e.kind === "action") return el("div", { class: "ev action" }, icon(e.action === "run" || e.action === "serve" ? "terminal" : e.action === "search" || e.action === "find_code" ? "search" : e.action === "look" || e.action === "screenshot" ? "eye" : e.action === "click" || e.action === "type" || e.action === "scroll" ? "pointer" : "files"), el("span", { title: e.path || "", text: e.action === "app" ? t(`act.${e.text}`) : `${t(`pj.act.${e.action}`)} ${(e.action === "view_image" ? String(e.path || "").split(/[\\/]/).pop() : e.path) || e.text || ""}` }));
    if (e.kind === "preview") return el("div", { class: "ev action" }, icon("browser"), el("a", { href: "#", text: `${t("pj.act.preview")} ${e.text || e.url}`, onclick: (ev) => { ev.preventDefault(); previewShow(true); previewLoad(e.url, e.text); } }));
    if (e.kind === "image") return el("div", { class: "ev action shot" }, el("div", { class: "row" }, icon("eye"), el("span", { text: `${t("pj.act.screenshot")} ${e.text || ""}` })), e.image ? el("img", { src: e.image, alt: "", onclick: (ev) => ev.currentTarget.classList.toggle("big") }) : el("span"));
    if (e.kind === "error") return el("div", { class: "ev error", text: `${explain(e.code)}${e.text ? `\n${e.text}` : ""}` });
    if (e.kind === "todo") return el("div", { class: "ev notice", text: t("ide.todos.updated") });
    const key = `pj.note.${e.code}`;
    // A service the AI needs and the person has not connected yet: one click opens it in Connectors.
    if (e.code === "connector_needed") return el("div", { class: "ev notice" }, el("span", { text: `${t(key, { code: e.text })} ` }), el("button", { type: "button", class: "primary small", "data-tip": "tip.conn.chat", text: t("conn.chat.connect", { name: e.text }), onclick: () => openConnector(e.action, e.text) }));
    if (/^search_(off|no_model|downloading)$/.test(e.code || "")) return searchNotice(e.code);
    return el("div", { class: `ev notice${e.code === "model_wait" ? " waiting-model" : ""}`, text: t(key, { code: e.text }) });
  }
  // The code search works by words only (Ollama off, or its model missing): why, and the button that turns it on.
  function searchNotice(code) {
    const get = code === "search_no_model";
    const text = el("span", { text: t(`pj.note.${code}`), role: "status" });
    const btn = el("button", { type: "button", class: "primary small", "data-tip": get ? "tip.search.get" : "tip.search.on", text: t(get ? "search.on.get" : "search.on.btn"), hidden: code === "search_downloading" });
    const box = el("div", { class: "ev notice" }, text, btn);
    const show = async (s) => {
      for (;;) {
        if (s.state === "ready") { btn.hidden = true; text.textContent = t("search.on.ready"); return; }
        if (s.state !== "downloading") break;
        btn.hidden = true;
        text.textContent = t("ide.complete.downloading", { p: s.progress || 0 });
        await new Promise((r) => setTimeout(r, 2000));
        if (!box.isConnected) return;
        s = await api("/api/ide/search");
      }
      btn.hidden = false;
      if (s.state === "no_model") { btn.textContent = t("search.on.get"); btn.dataset.tip = "tip.search.get"; }
      text.textContent = s.problem ? (s.problem === "disk_full" ? t("search.on.disk_full") : t("ide.complete.failed", { msg: s.problem })) : s.state === "off" ? t("search.on.not_started") : t(`pj.note.search_${s.state}`);
    };
    const failed = (err) => { btn.hidden = false; text.textContent = explain(err); };
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      text.textContent = t("search.on.starting");
      try { await show(await api("/api/ide/search/on", { folder: session ? session.folder : "" })); } catch (err) { failed(err); }
      btn.disabled = false;
    });
    // An old notice read again, or a download that goes on: what is true now, not what was then.
    setTimeout(async () => { try { const s = await api("/api/ide/search"); if (box.isConnected && !btn.disabled && (s.state === "ready" || s.state === "downloading")) await show(s); } catch { /* the notice stays as it was written */ } }, 0);
    return box;
  }
  async function restoreBefore(n) {
    if (!session) return;
    try {
      const { points } = await api("/api/projects/restore-points", { id: session.id });
      const p = points.find((x) => x.event === n);
      if (!p) return output(t("ide.restore.none"));
      if (!(await confirmBox(t("ide.restore.title"), t("ide.restore.text", { n: p.files.length + points.slice(p.index + 1).reduce((a, x) => a + x.files.length, 0) }), t("ide.restore.go"), true))) return;
      renderAgent(await api("/api/projects/restore", { id: session.id, index: p.index }));
      for (const tab of tabs) if (!isDirty(tab)) reloadTab(tab).catch(() => {});
      refreshTree();
      $("prompt").value = p.text;
    } catch (err) { output(explain(err)); }
  }
  /**
   * The sub-agents the agent wants to start: what each one does, with which model and for how much at most. One
   * click starts them as proposed; a menu next to each part changes its model.
   */
  function renderDelegate(box, p, refuse) {
    const parts = p.parts || [];
    const list = p.models || [];
    const byKey = new Map(list.map((m) => [m.key, m]));
    const mine = byKey.get("main");
    const cost = (m) => (m.own ? t("pj.sub.free") : m.upTo ? t("pj.sub.upto", { n: m.upTo }) : t("pj.sub.credits"));
    const keep = el("input", { type: "checkbox" });
    const keepRow = el("label", { class: "row small", hidden: true, "data-tip": "tip.pj.sub.remember" }, keep, el("span", { text: t("pj.sub.remember") }));
    const picks = [];
    const changed = () => picks.some((s, i) => s.value !== parts[i].model);
    const rows = parts.map((x) => {
      const price = el("span", { class: "muted small" });
      const sel = el("select", { "data-tip": "tip.pj.sub.model", "aria-label": `${t("pj.sub.model")}: ${x.title}` });
      const group = (label, some) => { if (some.length) sel.append(el("optgroup", { label }, ...some.map((m) => el("option", { value: m.key, text: m.name })))); };
      group(t("pj.sub.yours"), mine ? [mine] : []);
      group(t("mp.origin.own"), list.filter((m) => m.key !== "main" && m.own));
      group(t("mp.origin.paid"), list.filter((m) => m.key !== "main" && !m.own));
      sel.value = x.model;
      const draw = () => { price.textContent = cost(byKey.get(sel.value)); };
      sel.addEventListener("change", () => { draw(); keepRow.hidden = !changed(); });
      draw();
      picks.push(sel);
      return el("div", { class: "sub-part" }, el("strong", { class: "small", text: x.title }), el("div", { class: "row" }, sel, price));
    });
    const start = async (models, remember) => {
      try { renderAgent(await api("/api/projects/approve", { id: session.id, action: p.id, approved: true, models, remember, remoteConfirmed: true })); } catch (err) { output(explain(err)); }
    };
    box.append(el("strong", { text: t("pj.ask.delegate", { n: parts.length }) }), ...rows, keepRow,
      el("p", { class: "muted small", text: t("pj.ask.delegate.note") }),
      el("div", { class: "row" },
        el("button", { class: "primary", "data-tip": "tip.pj.sub.start", text: t("pj.sub.start"), onclick: () => start(picks.map((s) => s.value), !keepRow.hidden && keep.checked) }),
        parts.some((x) => x.model !== "main") ? el("button", { class: "ghost", "data-tip": "tip.pj.sub.allmine", text: t("pj.sub.allmine"), onclick: () => start(parts.map(() => "main"), false) }) : "",
        el("button", { class: "ghost", "data-tip": "tip.pj.refuse", text: t("pj.refuse"), onclick: refuse })));
  }
  /** A sub-agent waits for the person (a question, its limit): said in the coordinator's panel, one click opens it. */
  function drawWaiting(list) {
    const box = clear($("agent-waiting"));
    box.hidden = !list.length;
    for (const w of list) box.append(el("div", { class: "row" }, el("span", { class: "grow small", text: t("pj.sub.waits", { name: w.title }) }), el("button", { type: "button", class: "primary small", "data-tip": "tip.pj.sub.open", text: t("pj.sub.open"), onclick: () => selectAgent(w.id) })));
  }
  /** "Models of the sub-agents": automatic, always the person's, or ask every time. */
  async function subagentSettingsBox() {
    let now;
    try { now = await api("/api/projects/subagents"); } catch (err) { return output(explain(err)); }
    const kept = Object.keys(now.models).length;
    const radios = ["auto", "same", "ask"].map((value) => {
      const input = el("input", { type: "radio", name: "subagents", value });
      input.checked = now.choice === value;
      return { input, row: el("label", { class: "sub-choice" }, el("span", { class: "row" }, input, el("strong", { text: t(`ide.sub.${value}`) })), el("span", { class: "muted small", text: t(`ide.sub.${value}.what`) })) };
    });
    const forget = el("input", { type: "checkbox" });
    const go = await modal(t("ide.sub.title"), [el("p", { text: t("ide.sub.intro") }), ...radios.map((x) => x.row), kept ? el("label", { class: "row small" }, forget, el("span", { text: t("ide.sub.forget") })) : "", el("p", { class: "muted small", text: t("ide.sub.rules") })],
      [{ label: t("pj.no"), ghost: true, value: null }, { label: t("ide.ok"), value: true }]);
    if (!go) return;
    try { await api("/api/projects/subagents", { choice: radios.find((x) => x.input.checked).input.value, forget: forget.checked }); output(t("ide.sub.saved")); } catch (err) { output(explain(err)); }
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
    } else if (p.type === "delegate") {
      return renderDelegate(box, p, () => answer(false));
    } else if (p.type === "merge") {
      // The coordinator asks to merge the sub-agents' work into the project.
      box.append(el("strong", { text: t("pj.ask.merge", { n: (p.tasks || []).length }) }),
        el("ul", { class: "small" }, ...(p.tasks || []).map((x) => el("li", { text: x }))),
        (p.unfinished || []).length ? el("p", { class: "small", text: t("pj.ask.merge.unfinished", { list: p.unfinished.join(", ") }) }) : "",
        el("p", { class: "muted small", text: t("pj.ask.merge.note") }));
    } else if (p.type === "memory") {
      // A memory: the person decides whether to keep it, and where.
      const where = el("select", { "data-tip": "tip.pj.memory.where" },
        el("option", { value: "project", text: t("pj.memory.project") }),
        el("option", { value: "all", text: t("pj.memory.all") }));
      where.value = p.scope === "all" ? "all" : "project";
      box.append(el("strong", { text: t("pj.memory.ask") }), el("p", { class: "memory-text", text: p.memory || "" }), where);
      box.append(el("div", { class: "row" },
        el("button", { class: "primary", "data-tip": "tip.pj.memory.yes", text: t("pj.memory.yes"), onclick: async () => { try { renderAgent(await api("/api/projects/approve", { id: session.id, action: p.id, approved: true, scope: where.value })); } catch (err) { output(explain(err)); } } }),
        el("button", { class: "ghost", "data-tip": "tip.pj.memory.no", text: t("pj.memory.no"), onclick: () => answer(false) })));
      return;
    } else if (p.type === "site") {
      // A site outside the project, in the person's own browser: allowed once, kept in Control panel › Browser.
      box.append(el("strong", { text: t("pj.ask.site", { site: p.site }) }), el("p", { class: "muted small", text: t("pj.ask.site.note") }));
    } else if (p.type === "folder") {
      // Another folder of this computer: allowed for this agent only, or added to the projects for good.
      const scoped = (scope) => async () => { try { renderAgent(await api("/api/projects/approve", { id: session.id, action: p.id, approved: true, scope })); } catch (err) { output(explain(err)); } };
      box.append(el("strong", { text: t("pj.ask.folder") }), el("code", { text: p.folder }), el("p", { class: "muted small", text: t("pj.ask.folder.note") }),
        el("div", { class: "row" },
          el("button", { class: "primary", "data-tip": "tip.pj.folder.once", text: t("pj.folder.once"), onclick: scoped("once") }),
          el("button", { class: "ghost", "data-tip": "tip.pj.folder.always", text: t("pj.folder.always"), onclick: scoped("always") }),
          el("button", { class: "ghost", "data-tip": "tip.pj.refuse", text: t("pj.refuse"), onclick: () => answer(false) })));
      return;
    } else if (p.type === "tool") {
      // A tool of an integration: which one, and with what.
      let a = {};
      try { a = JSON.parse(p.args || "{}"); } catch { /* shown as it is */ }
      // What costs credits in a video, in plain words.
      const words = p.tool === "video_render" ? t("vs.ask.spend", { n: a.credits, where: t(a.place === "rented" ? "lab.uf.p.rented" : "vs.place.auto") }) : p.tool === "video_asset_get" ? t("vs.ask.resource", { what: a.what, n: a.credits }) : p.tool === "video_voice" ? t("vs.ask.voice", { what: a.what }) : p.tool === "video_budget" ? t("vs.ask.budget", { what: a.what, n: a.credits }) : "";
      if (words) box.append(el("strong", { text: words }));
      else box.append(el("strong", { text: p.app ? t(`act.${p.app}`) : t("pj.ask.tool", { tool: p.tool }) }), el("pre", { class: "qc-pre small", text: p.args || "{}" }));
      if (p.risk) box.append(el("p", { class: "small", text: t(`pj.risk.${p.risk}`) }));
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
  /** Context that is not a file: the project's git, the web, documentation kept on this computer. */
  let docsKnown = null;
  async function specialMentions(q) {
    if (docsKnown === null) { try { docsKnown = (await api("/api/projects/docs")).docs || []; } catch { docsKnown = []; } }
    const all = ["git", "pr", "web", ...docsKnown.map((d) => `docs:${d.name}`)];
    const ql = q.toLowerCase();
    return all.filter((x) => !ql || x.startsWith(ql) || (ql.startsWith("doc") && x.startsWith("docs:")));
  }
  const SPECIAL_ICON = { git: "git", pr: "git", web: "browser", docs: "book" };
  const mentionHint = (p) => (p === "git" ? t("ide.ctx.git") : p === "pr" ? t("ide.ctx.pr") : p === "web" ? t("ide.ctx.web") : p.startsWith("docs:") ? t("ide.ctx.docs") : "");
  function drawMentions() {
    const box = clear($("mention"));
    box.hidden = !mentionItems.length;
    mentionItems.forEach((p, i) => {
      const hint = mentionHint(p);
      const kind = p.startsWith("docs:") ? "docs" : p;
      box.append(el("li", { class: i === mentionSel ? "on" : "", onmousedown: (e) => { e.preventDefault(); insertMention(p); } },
        hint ? icon(SPECIAL_ICON[kind] || "files") : fileIcon(p.split("/").pop(), false),
        el("span", { class: "name", text: p }),
        hint ? el("span", { class: "muted small", text: ` ${hint}` }) : ""));
    });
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
      let files = [];
      try { files = q ? (await api("/api/ws/search", { folder, query: q, names: true })).results.slice(0, 12).map((r) => r.path) : tabs.map((x) => x.path).slice(0, 9); } catch { files = []; }
      mentionItems = [...(await specialMentions(q)), ...files].slice(0, 14);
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
    if (quick && !promptImages.length) return quick.submit();
    const text = $("prompt").value.trim();
    if (!text && !promptImages.length) return;
    if (!session && !(await newAgent())) return;
    const images = promptImages.splice(0);
    drawPromptImages();
    try {
      $("prompt").value = "";
      renderAgent(await api("/api/projects/send", { id: session.id, text, ...editorContext(), ...(images.length ? { images } : {}) }));
    } catch (err) { $("prompt").value = text; promptImages.push(...images); drawPromptImages(); output(explain(err)); }
  }
  // Pictures pasted into the message (a screenshot, a design, an error): sent with it, at most 4, made smaller first.
  const promptImages = [];
  function drawPromptImages() {
    const box = clear($("prompt-images"));
    box.hidden = !promptImages.length;
    promptImages.forEach((src, i) => box.append(el("span", { class: "prompt-image" },
      el("img", { src, alt: "" }),
      el("button", { type: "button", class: "ghost small", text: "×", "data-tip": "tip.ide.image.remove", onclick: () => { promptImages.splice(i, 1); drawPromptImages(); } }))));
  }
  function smallerPicture(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL(file.type === "image/png" && c.width * c.height < 1_200_000 ? "image/png" : "image/jpeg", 0.85));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("not a picture")); };
      img.src = url;
    });
  }
  async function addPromptPictures(files) {
    for (const f of files) {
      if (!/^image\/(png|jpeg|gif|webp)$/.test(f.type)) continue;
      if (promptImages.length >= 4) { say(t("ide.image.max"), "warn"); break; }
      try { promptImages.push(await smallerPicture(f)); } catch { /* not a picture */ }
    }
    drawPromptImages();
  }
  $("prompt").addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    addPromptPictures(files);
  });
  $("prompt").addEventListener("drop", (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    addPromptPictures(files);
  });
  $("agent-send").addEventListener("click", send);
  // Attach: the files go into the project (a file already in it is only named) and the prompt points at them.
  $("agent-attach").addEventListener("click", async () => {
    const paths = await addFiles(".", (m) => say(m, "warn"));
    if (!paths.length) return;
    const ta = $("prompt");
    const refs = paths.map((p) => (/\s/.test(p) ? `"${p}"` : `@${p}`)).join(" ");
    const at = ta.selectionStart ?? ta.value.length;
    const before = ta.value.slice(0, at);
    const ins = `${before && !/\s$/.test(before) ? " " : ""}${refs} `;
    ta.value = before + ins + ta.value.slice(at);
    ta.selectionStart = ta.selectionEnd = at + ins.length;
    if (!PHONE) ta.focus();
  });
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
    $("ext-q").placeholder = t(extTab === "mcp" ? "ide.ext.mcp.search" : extTab === "conn" ? "conn.search" : "ide.ext.search");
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
      } else if (extTab === "conn") {
        await drawConnectors(ul, q);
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
  /** After a login was opened in the browser: waits for it to come back, then says so. */
  async function waitLogin(name, title) {
    extInfo(t("conn.waiting", { name: title }));
    for (let n = 0; n < 150; n++) {
      await new Promise((ok) => setTimeout(ok, 2000));
      try {
        const r = await api("/api/mcp");
        if (r.integrations.some((i) => i.name === name && i.loggedIn)) { extInfo(t("conn.done", { name: title })); loadExtTab(); return; }
      } catch {}
      if (extTab !== "conn" && extTab !== "installed") return;
    }
    extInfo(t("conn.failed"));
  }
  const connectorResult = (r) => {
    if (r.loginUrl) {
      waitLogin(r.name, r.title);
      return;
    }
    extInfo(t("ide.ext.mcp.added.ok", { name: r.title }));
    loadExtTab();
  };
  /** The service's official logo (brand-icons.js), or its first letter; the plug when the script is missing. */
  const brandIcon = (id, name) => {
    if (!window.BitPullBrand) return el("span", { class: "ext-icon blank" }, codicon("plug"));
    const b = window.BitPullBrand.icon(id, name, "#5a5f6b");
    b.classList.add("ext-icon");
    return b;
  };
  // ---- Connectors: ONE list with the BitPull account's (as on bitpull.cloud), this computer's MCP connectors
  // merged into the same cards. Keys typed here go once to the account (encrypted) and are never shown again; the
  // AI of Projects puts them in a project's .env.local by itself (use_connector) and only sees their names.
  let connSort = (() => { try { return localStorage.getItem("bitpull.conn.sort") || "popular"; } catch { return "popular"; } })();
  /** A card to open right away (the chat's "Connect X" button). */
  let connOpen = null;
  const accCat = (c) => t(`conn.acat.${c}`) !== `conn.acat.${c}` ? t(`conn.acat.${c}`) : c;
  async function drawConnectors(ul, q) {
    const r = await api("/api/connectors/account");
    const ql = q.toLowerCase();
    const words = (c) => [c.name, c.id, c.description, ...(c.aliases || []), accCat(c.category), t(`conn.alias.${c.category}`)].join(" ").toLowerCase();
    const list = r.connectors.filter((c) => !ql || words(c).includes(ql));
    const byName = (a, b) => a.name.localeCompare(b.name);
    const byPopular = (a, b) => (a.popular || 999) - (b.popular || 999) || byName(a, b);
    list.sort(connSort === "az" ? byName : connSort === "connected" ? (a, b) => Number(b.connected) - Number(a.connected) || byPopular(a, b) : connSort === "category" ? (a, b) => accCat(a.category).localeCompare(accCat(b.category)) || byPopular(a, b) : byPopular);
    extInfo(!list.length ? t("ide.ext.none") : r.loggedIn ? (r.accountError ? explain(r.accountError) : t("conn.lead.desktop")) : t("conn.login.needed"));
    const sort = el("select", { "data-tip": "tip.conn.sort", "aria-label": t("conn.sort") }, ...["popular", "connected", "az", "category"].map((v) => el("option", { value: v, text: t(`conn.sort.${v}`), selected: v === connSort })));
    sort.addEventListener("change", () => { connSort = sort.value; try { localStorage.setItem("bitpull.conn.sort", connSort); } catch {} loadExtTab(); });
    const custom = el("button", { class: "ghost small", "data-tip": "tip.conn.custom", text: t("conn.custom.api") });
    custom.addEventListener("click", () => customConnector(r.loggedIn));
    const add = el("button", { class: "ghost small", "data-tip": "tip.conn.address", text: t("conn.address") });
    add.addEventListener("click", connectorByAddress);
    ul.append(el("li", { class: "ext-row" }, el("label", { class: "small" }, `${t("conn.sort")} `, sort), el("span", { class: "grow" }), custom, add));
    let head = null;
    for (const c of list) {
      if (connSort === "category" && head !== c.category) { head = c.category; ul.append(el("li", { class: "sub-head", text: accCat(c.category) })); }
      ul.append(connectorCard(c, r.loggedIn));
    }
    if (connOpen) {
      const c = r.connectors.find((x) => x.id === connOpen);
      connOpen = null;
      if (c && !c.connected) connectDialog(c, r.loggedIn);
    }
  }
  function connectorCard(c, loggedIn) {
    const states = [c.account ? t("conn.state.keys") : "", c.local && c.local.added ? t("conn.state.agent") : ""].filter(Boolean).join(" · ") || t("conn.state.off");
    const btns = [];
    if (!c.connected || (c.secrets.length && !c.account) || (c.local && !c.local.added)) {
      const go = el("button", { class: c.connected ? "ghost small" : "primary small", "data-tip": "tip.conn.connect", text: t("conn.add") });
      go.addEventListener("click", (ev) => { ev.stopPropagation(); connectDialog(c, loggedIn); });
      btns.push(go);
    } else if (c.account && c.secrets.length) {
      const edit = el("button", { class: "ghost small", "data-tip": "tip.conn.edit", text: t("conn.edit") });
      edit.addEventListener("click", (ev) => { ev.stopPropagation(); connectDialog(c, loggedIn); });
      btns.push(edit);
    }
    if (c.local && c.local.added && c.local.auth === "oauth" && !c.local.loggedIn) {
      const relog = el("button", { class: "ghost small", "data-tip": "tip.conn.relogin", text: t("conn.login") });
      relog.addEventListener("click", async (ev) => { ev.stopPropagation(); try { connectorResult(await api("/api/connectors/login", { name: c.local.id })); } catch (err) { extInfo(explain(err)); } });
      btns.push(relog);
    }
    if (c.account || (c.local && c.local.added)) {
      const off = el("button", { class: "ghost small", "data-tip": "tip.conn.disconnect", text: t("conn.disconnect") });
      off.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        if (!(await confirmBox(t("conn.disconnect.q", { name: c.name }), t("conn.disconnect.text.desktop"), t("conn.disconnect"), true))) return;
        try { await api("/api/connectors/account/remove", { id: c.id }); extInfo(t("conn.removed", { name: c.name })); loadExtTab(); } catch (err) { extInfo(explain(err)); }
      });
      btns.push(off);
    }
    return el("li", { class: "ext-row", title: c.description || "" }, brandIcon(c.local && window.BitPullBrand && !window.BitPullBrand.has(c.id) ? c.local.id : c.id, c.name),
      el("div", { class: "ext-body" },
        el("div", { class: "ext-title" }, el("strong", { text: c.name }), el("span", { class: "muted small", text: ` ${accCat(c.category)}` })),
        c.description ? el("div", { class: "ext-desc", text: c.description }) : null,
        el("div", { class: "ext-meta" }, el("span", { class: "muted small", text: `${c.connected ? "● " : ""}${states}` }), el("span", { class: "grow" }), ...btns)));
  }
  /** Connect: the service's keys (to the account), and/or this computer's login for the agent (MCP). */
  async function connectDialog(c, loggedIn) {
    const needKeys = c.secrets.length > 0;
    const agentToo = c.local && !c.local.added;
    if (!needKeys) return agentToo ? addLocalConnector(c) : undefined;
    if (!loggedIn) { extInfo(t("conn.login.needed")); return; }
    const inputs = new Map();
    const fields = c.secrets.map((s) => {
      const input = el("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: c.account && c.account.secrets.includes(s.name) ? t("conn.saved.field") : t("conn.paste") });
      inputs.set(s.name, input);
      return el("label", { class: "mcp-field" }, el("span", { text: `${s.name}${s.optional ? ` (${t("conn.optional")})` : ""}${s.public ? ` · ${t("conn.public")}` : ""}` }), input);
    });
    const also = agentToo ? el("input", { type: "checkbox", checked: true }) : null;
    const docs = c.docs ? el("a", { href: c.docs, target: "_blank", rel: "noopener", text: t("conn.docs") }) : null;
    const body = [c.description ? el("p", { class: "muted small", text: c.description }) : null, ...fields, docs, c.secrets.some((s) => s.public) ? el("p", { class: "muted small", text: t("conn.public.note") }) : null, also ? el("label", { class: "small" }, also, ` ${t("conn.also.agent")}`) : null, el("p", { class: "muted small", text: t("conn.keys.note.desktop") })].filter(Boolean);
    const ok = await modal(t("conn.chat.connect", { name: c.name }), body, [{ label: t("pj.no"), ghost: true, value: false }, { label: t("conn.save"), value: true }]);
    if (!ok) return;
    const secrets = Object.fromEntries([...inputs].map(([k, i]) => [k, i.value.trim()]).filter(([, v]) => v));
    try {
      if (Object.keys(secrets).length) {
        await api("/api/connectors/account/save", { connectorId: c.id, secrets });
        extInfo(t("conn.connected.ok", { name: c.name }));
      }
      if (also && also.checked) await addLocalConnector(c);
      else loadExtTab();
    } catch (err) { extInfo(explain(err)); }
  }
  /** This computer's MCP connector for the agent of Projects: the service's login page, or its key. */
  async function addLocalConnector(c) {
    let key;
    if (c.local.auth === "key") {
      const input = el("input", { type: "password", autocomplete: "off" });
      const link = c.local.keyUrl ? el("a", { href: c.local.keyUrl, target: "_blank", rel: "noopener", text: t("conn.key.where") }) : null;
      const ok = await modal(t("ide.ext.mcp.add.title", { name: c.name }), [el("label", { class: "mcp-field" }, el("span", { text: t("conn.key") }), input), link, el("p", { class: "muted small", text: t("ide.ext.mcp.privacy") })].filter(Boolean), [{ label: t("pj.no"), ghost: true, value: false }, { label: t("conn.add"), value: true }]);
      if (!ok) return;
      key = input.value;
    }
    try { connectorResult(await api("/api/connectors/add", { id: c.local.id, key })); } catch (err) { extInfo(explain(err)); }
  }
  /** Any other API, by name, with its keys: saved in the account like the others. */
  async function customConnector(loggedIn) {
    if (!loggedIn) { extInfo(t("conn.login.needed")); return; }
    const name = el("input", { type: "text", autocomplete: "off" });
    const rows = el("div", { class: "mcp-fields" });
    const pairs = [];
    const more = () => {
      const k = el("input", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: "MY_API_KEY" });
      const v = el("input", { type: "password", autocomplete: "off", placeholder: t("conn.paste") });
      k.addEventListener("input", () => { k.value = k.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"); });
      pairs.push([k, v]);
      rows.append(el("label", { class: "mcp-field" }, el("span", { text: t("conn.custom.secret") }), k), el("label", { class: "mcp-field" }, el("span", { text: t("conn.custom.value") }), v));
    };
    more();
    const plus = el("button", { type: "button", class: "ghost small", "data-tip": "tip.conn.custom", text: t("conn.custom.more"), onclick: () => { if (pairs.length < 10) more(); } });
    const ok = await modal(t("conn.custom.api"), [el("label", { class: "mcp-field" }, el("span", { text: t("conn.custom.name") }), name), rows, plus, el("p", { class: "muted small", text: t("conn.keys.note.desktop") })], [{ label: t("pj.no"), ghost: true, value: false }, { label: t("conn.save"), value: true }]);
    if (!ok) return;
    const secrets = Object.fromEntries(pairs.map(([k, v]) => [k.value.trim(), v.value.trim()]).filter(([k, v]) => k && v));
    try { await api("/api/connectors/account/save", { custom: true, name: name.value.trim(), secrets }); extInfo(t("conn.connected.ok", { name: name.value.trim() })); loadExtTab(); } catch (err) { extInfo(explain(err)); }
  }
  /** The chat's "Connect X": Connectors opens on that service, with its keys' window. */
  function openConnector(id, name) {
    connOpen = id || null;
    extTab = "conn";
    $("ext-q").value = name || "";
    showSide("extensions");
  }
  /** Any MCP server by its address, as a custom connector: a login at the service, a key, or nothing. */
  async function connectorByAddress() {
    const url = el("input", { type: "url", placeholder: "https://…/mcp", autocomplete: "off" });
    const title = el("input", { type: "text", autocomplete: "off", placeholder: t("ide.ext.mcp.optional") });
    const key = el("input", { type: "password", autocomplete: "off", placeholder: t("ide.ext.mcp.optional") });
    const ok = await modal(t("conn.address"), [el("label", { class: "mcp-field" }, el("span", { text: t("conn.address.url") }), url), el("label", { class: "mcp-field" }, el("span", { text: t("conn.address.name") }), title), el("label", { class: "mcp-field" }, el("span", { text: t("conn.key") }), el("span", { class: "muted small", text: t("conn.address.keyhint") }), key), el("p", { class: "muted small", text: t("ide.ext.mcp.privacy") })], [{ label: t("pj.no"), ghost: true, value: false }, { label: t("conn.add"), value: true }]);
    if (!ok) return;
    try { connectorResult(await api("/api/connectors/address", { url: url.value, title: title.value, key: key.value })); } catch (err) { extInfo(explain(err)); }
  }
  function integrationRow(i) {
    const on = el("input", { type: "checkbox", checked: i.enabled, "data-tip": "tip.ide.ext.mcp.enabled" });
    const ask = el("input", { type: "checkbox", checked: i.ask, "data-tip": "tip.ide.ext.mcp.ask" });
    const upd = async (b) => { try { await api("/api/mcp/update", { name: i.name, ...b }); } catch (err) { extInfo(explain(err)); } };
    on.addEventListener("change", () => upd({ enabled: on.checked }));
    ask.addEventListener("change", () => upd({ ask: ask.checked }));
    const test = el("button", { class: "ghost small", "data-tip": "tip.ide.ext.mcp.test", text: t("ide.ext.mcp.test") });
    test.addEventListener("click", async () => { test.disabled = true; extInfo(t("ide.ext.loading")); try { const r = await api("/api/mcp/test", { name: i.name }); extInfo(t("ide.ext.mcp.tools", { name: i.title, n: r.tools.length, list: r.tools.slice(0, 8).map((x) => x.name).join(", ") })); } catch (err) { extInfo(explain(err)); } test.disabled = false; });
    const relog = i.kind === "http" && !i.keys.length ? el("button", { class: "ghost small", "data-tip": "tip.conn.relogin", text: t(i.loggedIn ? "conn.relogin" : "conn.login") }) : null;
    relog?.addEventListener("click", async () => { try { connectorResult(await api("/api/connectors/login", { name: i.name })); } catch (err) { extInfo(explain(err)); } });
    const del = el("button", { class: "ghost small", "data-tip": "tip.ide.ext.mcp.remove", text: t("ide.ext.uninstall") });
    del.addEventListener("click", async () => { if (await confirmBox(t("ide.ext.mcp.remove"), i.title, t("ide.ext.uninstall"), true)) { await upd({ remove: true }); loadExtTab(); } });
    const brand = [i.connector, i.name].find((id) => id && window.BitPullBrand?.has(id));
    return el("li", { class: "ext-row" }, brand ? brandIcon(brand, i.title) : el("span", { class: "ext-icon blank" }, codicon("plug")),
      el("div", { class: "ext-body" }, el("div", { class: "ext-title" }, el("strong", { text: i.title }), el("span", { class: "muted small", text: ` ${i.name}` })),
        el("div", { class: "ext-desc muted small", text: i.command || i.url || "" }),
        el("div", { class: "ext-meta" }, el("label", { class: "small" }, on, ` ${t("ide.ext.mcp.on")}`), el("label", { class: "small" }, ask, ` ${t("ide.ext.mcp.askeach")}`), el("span", { class: "grow" }), relog, test, del)));
  }

  // ---- what the installed extensions declare, applied to the editor ---------------------------------------
  const appliedLangs = new Set();
  const snippetProviders = [];
  const userSnippetProviders = [];
  const offerSnippets = (lang, list) => monaco.languages.registerCompletionItemProvider(lang, {
    provideCompletionItems: (model, pos) => {
      const word = model.getWordUntilPosition(pos);
      const range = new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn);
      return { suggestions: list.map((x) => ({ label: x.prefix, kind: monaco.languages.CompletionItemKind.Snippet, detail: x.name, documentation: x.description, insertText: x.body, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, range })) };
    },
  });
  /** The person's own snippets, brought from Cursor or VS Code and kept in this editor's settings. */
  function applyUserSnippets() {
    for (const d of userSnippetProviders.splice(0)) d.dispose();
    const byLang = new Map();
    for (const x of store.get("snippets", [])) for (const lang of x.languages.length ? x.languages : ["*"]) byLang.set(lang, [...(byLang.get(lang) || []), x]);
    for (const [lang, list] of byLang) userSnippetProviders.push(offerSnippets(lang, list));
  }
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
    for (const [lang, list] of byLang) snippetProviders.push(offerSnippets(lang, list));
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
    try { renderAgent(await api("/api/projects/send", { id: session.id, text, ...editorContext() })); } catch (err) { output(explain(err)); say(explain(err), "warn"); }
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
    // Markdown, as Cursor's "Export chat": asked, done, said, and the commands' output.
    export: async (file) => {
      const md = session ? await api("/api/projects/export", { id: session.id }).catch(() => null) : null;
      window.BitPullQuick.download(file || `${(md && md.title) || (session && session.title) || "bitpull-agent"}.md`.replace(/[\\/:*?"<>|]/g, "_"), md ? md.markdown : logText());
    },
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
    "best-of": (text) => bestOfStart(text),
    cloud: () => cloudBox(),
    multitask: async (text) => {
      if (!text) return say(t("qc.multitask.empty"), "warn");
      if (!(await ensureAgent())) return;
      try { renderAgent(await api("/api/projects/send", { id: session.id, text, multitask: true, ...editorContext() })); } catch (err) { output(explain(err)); say(explain(err), "warn"); }
    },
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
    config: () => openSettings(),
    theme: () => openSettings(),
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
    // The person's own statistics, as Cursor's: kept on this computer only.
    usage: () => showStats(),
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
        try { renderAgent(await api("/api/projects/send", { id: session.id, text, ...editorContext() })); } catch (err) { $("prompt").value = text; output(explain(err)); say(explain(err), "warn"); }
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
    if (window.bitpullAccountGuard) window.bitpullAccountGuard({ api, t });
    await useIconTheme(store.get("iconTheme", "seti"), false);
    // Asked from the chat ("Integrations"): the Extensions view, on its Integrations tab.
    const openView = store.get("openView", null);
    if (openView) { try { localStorage.removeItem("bitpull.ide.openView"); } catch {} if (openView === "extensions") extTab = "conn"; setTimeout(() => showSide(openView), 0); }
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
    if (/^[0-9a-f-]{36}$/.test(BP.cloud || "")) cloudView(BP.cloud);
    // Folders and models while the editor loads: the tree shows before Monaco is ready.
    const lists = Promise.all([loadModels().catch((err) => output(explain(err))), loadFolders().catch((err) => output(explain(err)))]).then(() => ($("folder").value ? setFolder($("folder").value) : null))
      // From the panel's "Change in Projects": the site shows at once, ready to change.
      .then(() => {
        if (BP.preview && folder && folder === BP.folder) { previewShow(true); if (!pv.src) previewAuto(); }
        // From the Video page (2026-12-08): the request is written for the person, who sends it with the model
        // they choose, as for a new site.
        if (BP.prompt && folder && folder === BP.folder) {
          $("prompt").value = BP.prompt;
          BP.prompt = "";
          if (!layoutState.agentOpen) toggle("agentOpen");
          $("prompt").focus();
        }
      });
    try {
      monaco = await loadMonaco();
      // Before any file opens: with the language servers on, Monaco's own TypeScript helpers stay off.
      if (!PHONE) {
        try {
          const on = await api("/api/ide/lsp").then((r) => r.enabled, () => true);
          const mod = await import(`${BASE}ide-lsp.js`);
          await mod.prepareBuiltinTs(monaco, on);
        } catch { /* the editor's own helpers stay */ }
      }
      setupEditor();
    } catch (err) { output(t("ide.err.editor_missing")); }
    setupVscode();
    setupVoice();
    editorLoaded();
    if (monaco) applyContributions().catch((err) => output(`${t("ide.ext.apply.failed")} (${explain(err)})`));
    renderTabs();
    await lists;
    if (monaco) offerImport().catch(() => {});
    for (const b of document.querySelectorAll("[data-bottom]")) b.addEventListener("click", () => { store.set("bottom", b.dataset.bottom); keepArrangement({ bottom: b.dataset.bottom }); });
  })();
})();
