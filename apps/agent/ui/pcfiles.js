// The computer's files, chosen from a page that is not on it (a phone): "Choose a file" opens these, so one
// works from the phone as from the computer (owner's request, 2026-11-28). The computer answers
// POST /api/pc/list and /api/pc/read: the whole computer with the terminal on, else the authorised folders.

const CSS = `
.pcf{position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;justify-content:center}
.pcf-box{background:var(--surface,#fff);color:var(--text,#111);width:min(640px,100%);max-height:92vh;height:92vh;display:flex;flex-direction:column;border-radius:14px 14px 0 0;box-shadow:0 -8px 30px rgba(0,0,0,.3);font:14px/1.4 system-ui,sans-serif}
@media (min-width:700px){.pcf{align-items:center}.pcf-box{border-radius:14px;height:80vh}}
.pcf-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--line,#ddd)}
.pcf-head b{flex:1}
.pcf-path{padding:8px 14px;font:12px ui-monospace,monospace;color:var(--muted,#666);word-break:break-all;display:flex;gap:8px;align-items:center}
.pcf-roots{display:flex;gap:6px;flex-wrap:wrap;padding:0 14px 8px}
.pcf-roots button,.pcf-path button{font-size:12px;padding:4px 10px;border-radius:999px;border:1px solid var(--line,#ccc);background:transparent;color:inherit}
.pcf-list{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;border-top:1px solid var(--line,#eee)}
.pcf-row{display:flex;align-items:center;gap:10px;width:100%;text-align:start;padding:11px 14px;border:0;border-bottom:1px solid var(--line,#eee);background:transparent;color:inherit;font:inherit;min-height:44px}
.pcf-row.sel{background:color-mix(in srgb,var(--accent,#0891b2) 18%,transparent)}
.pcf-row .n{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pcf-row .s{color:var(--muted,#777);font-size:12px}
.pcf-note{padding:14px;color:var(--muted,#777)}
.pcf-foot{display:flex;align-items:center;gap:10px;padding:10px 14px calc(10px + env(safe-area-inset-bottom));border-top:1px solid var(--line,#ddd)}
.pcf-foot label{flex:1;display:flex;gap:6px;align-items:center;font-size:13px}
.pcf-foot button{padding:10px 16px;border-radius:10px;border:0;background:var(--accent,#0891b2);color:#fff;font:inherit}
.pcf-foot button:disabled{opacity:.5}
.pcm-veil{position:fixed;inset:0;z-index:10060;background:transparent;-webkit-tap-highlight-color:transparent}
.pcm{position:fixed;z-index:10061;display:flex;flex-wrap:wrap;max-width:calc(100vw - 16px);background:#2c2c2e;color:#fff;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.35);overflow:hidden;font:15px/1.2 system-ui,-apple-system,sans-serif;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;animation:pcm-in .12s ease-out}
.pcm button{border:0;background:transparent;color:inherit;font:inherit;padding:11px 14px;min-height:44px;white-space:nowrap}
.pcm button + button{border-inline-start:1px solid rgba(255,255,255,.18)}
.pcm button:active{background:rgba(255,255,255,.16)}
.pcm button:disabled{opacity:.4}
@keyframes pcm-in{from{opacity:0;transform:scale(.92)}to{opacity:1;transform:none}}
`;

function addCss() {
  if (document.getElementById("pcf-css")) return;
  const s = document.createElement("style");
  s.id = "pcf-css";
  s.textContent = CSS;
  document.head.append(s);
}

const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  e.append(...kids);
  return e;
};

const size = (n) => (n == null ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/**
 * Opens the computer's files; resolves with the chosen paths (on the computer), or null if closed.
 * api(path, body) calls the computer; t(key, vars) translates.
 */
export function pickPcFiles({ api, t = (k) => k, multiple = true, alt = null } = {}) {
  addCss();
  return new Promise((done) => {
    let hidden = false;
    let state = null;
    const chosen = new Set();
    const list = el("div", { class: "pcf-list", role: "list" });
    const path = el("div", { class: "pcf-path" });
    const roots = el("div", { class: "pcf-roots" });
    const go = el("button", { type: "button", disabled: true, onclick: () => finish([...chosen]) });
    const hiddenBox = el("input", { type: "checkbox", onchange: () => { hidden = hiddenBox.checked; load(state && state.dir); } });
    const close = (v) => { box.remove(); removeEventListener("keydown", onKey); done(v); };
    const finish = (v) => close(v && v.length ? { paths: v, platform: state && state.platform } : null);
    const onKey = (e) => { if (e.key === "Escape") close(null); };
    const box = el("div", { class: "pcf", onclick: (e) => { if (e.target === box) close(null); } },
      el("div", { class: "pcf-box", role: "dialog", "aria-modal": "true", "aria-label": t("pc.title") },
        el("div", { class: "pcf-head" }, el("b", { text: t("pc.title") }), el("button", { type: "button", class: "secondary", "aria-label": t("pc.cancel"), text: "✕", onclick: () => close(null) })),
        path, roots, list,
        el("div", { class: "pcf-foot" }, el("label", {}, hiddenBox, el("span", { text: t("pc.hidden") })),
          ...(alt ? [el("button", { type: "button", class: "secondary", style: "background:transparent;color:inherit;border:1px solid var(--line,#ccc)", text: alt, onclick: () => close("alt") })] : []), go)));
    const label = () => { go.textContent = chosen.size ? `${t("pc.choose")} (${chosen.size})` : t("pc.choose"); go.disabled = !chosen.size; };
    label();
    addEventListener("keydown", onKey);
    document.body.append(box);

    async function load(dir) {
      list.replaceChildren(el("div", { class: "pcf-note", text: t("pc.loading") }));
      try {
        state = await api("/api/pc/list", { ...(dir ? { dir } : {}), hidden });
      } catch (err) {
        const k = `pc.err.${String(err.message || "").replace(/^pcfiles_/, "")}`;
        list.replaceChildren(el("div", { class: "pcf-note", text: t(k) !== k ? t(k) : `${t("pc.err.generic")} (${err.message})` }));
        return;
      }
      path.replaceChildren(
        ...(state.parent ? [el("button", { type: "button", text: `↑ ${t("pc.up")}`, onclick: () => load(state.parent) })] : []),
        el("span", { text: state.dir || t("pc.places") }),
      );
      roots.replaceChildren(...(state.scope === "folders" ? [el("span", { class: "pcf-note", style: "padding:0", text: t("pc.only.folders") })] : []),
        ...(state.dir ? state.roots.map((r) => el("button", { type: "button", text: r === state.roots[0] && state.scope === "computer" ? `⌂ ${t("pc.home")}` : r, onclick: () => load(r) })) : []));
      list.replaceChildren(...state.entries.map((e) => {
        const row = el("button", { type: "button", class: `pcf-row${chosen.has(e.path) ? " sel" : ""}`, role: "listitem" },
          el("span", { "aria-hidden": "true", text: e.dir ? "📁" : chosen.has(e.path) ? "☑️" : "📄" }), el("span", { class: "n", text: e.name }), el("span", { class: "s", text: e.dir ? "›" : size(e.size) }));
        row.addEventListener("click", () => {
          if (e.dir) return load(e.path);
          if (!multiple) return finish([e.path]);
          if (chosen.has(e.path)) chosen.delete(e.path);
          else chosen.add(e.path);
          row.classList.toggle("sel", chosen.has(e.path));
          row.firstChild.textContent = chosen.has(e.path) ? "☑️" : "📄";
          label();
        });
        return row;
      }));
      if (!state.entries.length) list.append(el("div", { class: "pcf-note", text: t("pc.empty") }));
      if (state.more) list.append(el("div", { class: "pcf-note", text: t("pc.more") }));
      list.scrollTop = 0;
    }
    load(null);
  });
}

/** A file of the computer as a File, read in pieces (the phone's link carries 2 MB a message at most). */
export async function readPcFile(api, path) {
  const parts = [];
  let offset = 0, name = "file";
  for (;;) {
    const r = await api("/api/pc/read", { path, offset });
    name = r.name;
    parts.push(Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)));
    if (r.next == null) break;
    offset = r.next;
  }
  return new File(parts, name, { type: mimeOf(name) });
}

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", svg: "image/svg+xml", pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json", html: "text/html", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", webm: "audio/webm", mp4: "video/mp4", mov: "video/quicktime", zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation" };
function mimeOf(name) {
  return MIME[String(name).split(".").pop().toLowerCase()] || "";
}

/**
 * A sheet with text one selects with the finger as anywhere on a phone (a terminal's own selection does
 * not work by touch), with "Copy all"; editable, it is where one pastes when the browser may not read the
 * clipboard, then sends it.
 */
export function textSheet({ t = (k) => k, text = "", editable = false, onSend = null } = {}) {
  addCss();
  const area = el("textarea", { style: "flex:1;width:100%;box-sizing:border-box;border:0;padding:12px 14px;font:12px/1.45 ui-monospace,monospace;background:transparent;color:inherit;resize:none;outline:none", spellcheck: "false", autocapitalize: "off", autocorrect: "off" });
  area.value = text;
  if (!editable) area.readOnly = true;
  const close = () => box.remove();
  const copyAll = el("button", { type: "button", text: t("pc.copy.all"), onclick: async () => {
    try { await navigator.clipboard.writeText(area.value); } catch { area.select(); document.execCommand("copy"); }
    copyAll.textContent = t("pc.copied");
    setTimeout(() => (copyAll.textContent = t("pc.copy.all")), 1500);
  } });
  const box = el("div", { class: "pcf", onclick: (e) => { if (e.target === box) close(); } },
    el("div", { class: "pcf-box", role: "dialog", "aria-modal": "true", "aria-label": t(editable ? "pc.paste.title" : "pc.text.title") },
      el("div", { class: "pcf-head" }, el("b", { text: t(editable ? "pc.paste.title" : "pc.text.title") }), el("button", { type: "button", class: "secondary", "aria-label": t("pc.cancel"), text: "✕", onclick: close })),
      el("div", { class: "pcf-note", style: "padding:6px 14px", text: t(editable ? "pc.paste.hint" : "pc.text.hint") }),
      area,
      el("div", { class: "pcf-foot" }, el("span", { style: "flex:1" }),
        editable ? el("button", { type: "button", text: t("pc.paste.send"), onclick: () => { if (onSend) onSend(area.value); close(); } }) : copyAll)));
  document.body.append(box);
  if (editable) area.focus();
  else requestAnimationFrame(() => (area.scrollTop = area.scrollHeight));
  return close;
}

/** A path as the computer's shell reads it: quoted on Windows, with backslashes elsewhere. */
export function quoteFor(platform, p) {
  if (platform === "win32") return /[\s&()^%!;,'`]/.test(p) ? `"${p}"` : p;
  return String(p).replace(/[^A-Za-z0-9_\-.,:/@+=%]/g, (c) => `\\${c}`);
}

/**
 * A finger held still: fires after `delay` ms, unless it moved more than `slop` px or lifted first (then it
 * was a tap or a scroll, left alone). up() says whether it fired, so the lift can be kept from becoming a
 * tap. The timers are given so tests drive it without waiting.
 */
export function longPress({ delay = 500, slop = 10, onFire = null, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let start = null;
  let timer = null;
  let fired = false;
  const stop = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    start = null;
  };
  return {
    down(x, y) {
      stop();
      fired = false;
      const at = { x, y };
      start = at;
      timer = setTimer(() => {
        timer = null;
        fired = true;
        if (onFire) onFire(at.x, at.y);
      }, delay);
    },
    move(x, y) {
      if (start && timer !== null && Math.hypot(x - start.x, y - start.y) > slop) stop();
    },
    up() {
      const was = fired;
      stop();
      fired = false;
      return was;
    },
    cancel() {
      stop();
      fired = false;
    },
    get fired() {
      return fired;
    },
  };
}

/**
 * Where a small menu of `w`×`h` goes for a finger at (x, y) on a `vw`×`vh` screen: above the finger as on a
 * phone (below when there is no room), centred on it, always whole on the screen.
 */
export function menuPlace(x, y, w, h, vw, vh, { gap = 14, margin = 8 } = {}) {
  const left = Math.round(Math.max(margin, Math.min(x - w / 2, vw - w - margin)));
  let top = y - gap - h;
  if (top < margin) top = y + gap;
  top = Math.round(Math.max(margin, Math.min(top, vh - h - margin)));
  return { left, top };
}

/**
 * What a terminal's hold menu offers: Copy when something is selected, else Select all and Copy visible
 * text; Paste (not in a shell one may not type in); Select text (the sheet where the finger selects).
 */
export function termMenuItems({ selection = "", canPaste = true } = {}) {
  return [
    ...(selection ? [{ id: "copy", key: "pc.key.copy" }] : [{ id: "selectAll", key: "pc.menu.select_all" }, { id: "copyVisible", key: "pc.menu.copy_visible" }]),
    { id: "paste", key: "pc.key.paste", disabled: !canPaste },
    { id: "text", key: "pc.menu.select_text" },
  ];
}

/** The phone's own small menu at the finger; a tap anywhere else closes it. Gives back close(). */
export function pressMenu({ t = (k) => k, x, y, items, onPick }) {
  addCss();
  const veil = el("div", { class: "pcm-veil" });
  const menu = el("div", { class: "pcm", role: "menu", style: "visibility:hidden;left:0;top:0" });
  const close = () => {
    veil.remove();
    menu.remove();
    removeEventListener("keydown", onKey);
    removeEventListener("resize", close);
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  for (const it of items) {
    menu.append(el("button", { type: "button", role: "menuitem", disabled: !!it.disabled, text: t(it.key),
      onpointerdown: (e) => e.preventDefault(),
      onclick: () => { close(); if (onPick) onPick(it.id); } }));
  }
  // Pressing outside closes it; that press does nothing else (as a phone's own menu).
  veil.addEventListener("pointerdown", (e) => { e.preventDefault(); close(); });
  veil.addEventListener("contextmenu", (e) => e.preventDefault());
  document.body.append(veil, menu);
  const r = menu.getBoundingClientRect();
  const at = menuPlace(x, y, r.width, r.height, innerWidth, innerHeight);
  menu.style.left = `${at.left}px`;
  menu.style.top = `${at.top}px`;
  menu.style.visibility = "";
  addEventListener("keydown", onKey);
  addEventListener("resize", close);
  return close;
}

/**
 * A hold (about half a second, the finger still) on `node` calls open(x, y); a tap and a scroll stay what
 * they were. The phone's own callout and magnifier do not show there.
 */
export function holdMenu(node, open, opts = {}) {
  const lp = longPress({ ...opts, onFire: (x, y) => {
    try { if (navigator.vibrate) navigator.vibrate(10); } catch { /* not on this phone */ }
    open(x, y);
  } });
  node.addEventListener("touchstart", (e) => (e.touches.length === 1 ? lp.down(e.touches[0].clientX, e.touches[0].clientY) : lp.cancel()), { passive: true });
  node.addEventListener("touchmove", (e) => (e.touches.length === 1 ? lp.move(e.touches[0].clientX, e.touches[0].clientY) : lp.cancel()), { passive: true });
  // After the menu opened, lifting the finger must not be a tap (it would open the keyboard).
  node.addEventListener("touchend", (e) => { if (lp.up() && e.cancelable) e.preventDefault(); }, { passive: false });
  node.addEventListener("touchcancel", () => lp.cancel(), { passive: true });
  node.addEventListener("contextmenu", (e) => e.preventDefault());
  return lp;
}

if (typeof window !== "undefined") window.bpPcFiles = { pickPcFiles, readPcFile, quoteFor, textSheet, pressMenu, holdMenu };
