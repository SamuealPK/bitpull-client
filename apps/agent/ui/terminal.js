// The person's own terminal in the dashboard: real shells on this computer, in tabs and split panes.
// What an agent runs is shown in its own read-only tab: it never types in the person's shells.
//
//   const term = mountTerminal(el, { cwd, token, t });
//   term.newTab(); term.split(); term.close(); term.runVisible("npm test");
//
// The server refuses anything but this page, on 127.0.0.1, with the dashboard's token.
import { Terminal } from "./vendor/xterm.mjs";
import { FitAddon } from "./vendor/addon-fit.mjs";

// The graphics card draws the text: much faster on long output. Loaded apart, so a computer without
// WebGL still gets a working terminal, drawn the ordinary way.
let webgl = null;
const webglReady = import("./vendor/addon-webgl.mjs").then((m) => (webgl = m.WebglAddon), () => null);

const MAX_INPUT = 200 * 1024;
let cssAdded = false;

function addCss() {
  if (cssAdded) return;
  cssAdded = true;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./vendor/xterm.css", import.meta.url).href;
  document.head.appendChild(link);
  const style = document.createElement("style");
  style.textContent = `
  .bp-term { display:flex; flex-direction:column; height:100%; min-height:160px; background:var(--surface,#1e1e1c); color:var(--text,#ecebe6); }
  .bp-term-bar { display:flex; align-items:center; gap:4px; padding:4px 6px; border-bottom:1px solid var(--line,#33322f); overflow-x:auto; }
  .bp-term-bar .bp-tabs { display:flex; gap:2px; flex:1; min-width:0; }
  .bp-term-bar button { background:transparent; color:var(--muted,#a2a19b); border:1px solid transparent; border-radius:6px; padding:3px 9px; font:inherit; font-size:12.5px; cursor:pointer; white-space:nowrap; }
  .bp-term-bar button.on, .bp-term-bar button:hover { color:var(--text,#ecebe6); border-color:var(--line,#33322f); }
  .bp-term-panes { flex:1; display:flex; min-height:0; }
  .bp-term-pane { flex:1; min-width:0; padding:4px 0 0 6px; touch-action:none; }
  .bp-term-pane.mirror { overflow:auto; touch-action:auto; }
  .bp-term-pane + .bp-term-pane { border-inline-start:1px solid var(--line,#33322f); }
  .bp-term-msg { padding:14px; font-size:13px; color:var(--muted,#a2a19b); }
  .bp-term-msg button { margin-top:8px; }
  .bp-term-pane .xterm { height:100%; direction:ltr; }
  .bp-term.phone .bp-term-pane { -webkit-touch-callout:none; -webkit-user-select:none; user-select:none; }
  .bp-term.phone .bp-term-pane .xterm-helper-textarea { -webkit-user-select:text; user-select:text; }`;
  document.head.appendChild(style);
}

function theme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  return { background: v("--surface", "#1e1e1c"), foreground: v("--text", "#ecebe6"), cursor: v("--accent", "#7c9cf2"), selectionBackground: "#7c9cf255" };
}

async function call(token, path, body) {
  const res = await fetch(path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-bitpull-token": token || "" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || String(res.status));
  return data;
}

/** Whether the terminal is on, and whether this computer has the component it needs. */
export const terminalStatus = (token) => call(token, "/api/terminal");
export const setTerminalEnabled = (token, enabled) => call(token, "/api/terminal/settings", { enabled });

/** The switch for the settings: off by default, with what turning it on means. */
export function mountTerminalSetting(el, { token, t = (k) => k, onChange } = {}) {
  const render = (s) => {
    el.replaceChildren();
    const label = document.createElement("label");
    const name = document.createElement("span");
    name.textContent = t("term.setting");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !!s.enabled;
    box.disabled = !s.available;
    box.dataset.tip = "tip.term.setting";
    label.append(name, " ", box);
    const help = document.createElement("p");
    help.className = "help";
    help.textContent = s.available ? t("term.setting.hint") : t("term.unavailable");
    el.append(label, help);
    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        const r = await setTerminalEnabled(token, box.checked);
        onChange && onChange(r.enabled);
        render({ ...s, enabled: r.enabled });
      } catch {
        box.checked = !box.checked;
        box.disabled = false;
      }
    });
  };
  terminalStatus(token).then(render, () => render({ enabled: false, available: false }));
}

/** This page's name for its shells on the computer (a phone's, or the computer's own): the same every time it opens. */
function keptName() {
  try {
    let n = localStorage.getItem("bitpull_term_keep");
    if (!n || !/^[A-Za-z0-9_-]{16,64}$/.test(n)) {
      n = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
      localStorage.setItem("bitpull_term_keep", n);
    }
    return n;
  } catch {
    return Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
  }
}

/**
 * Mounts the terminal in `el`. `cwd` must be a folder the person authorised; `t` translates.
 * Returns the controls the page and the Projects view use.
 */
export function mountTerminal(el, { cwd, token, t = (k) => k, fontSize = 13, keep = false, watch = false, onPhone, onAsk } = {}) {
  const ended = (code) => String(t("term.exited", { code })).replace("{code}", String(code));
  addCss();
  el.replaceChildren();
  const root = document.createElement("div");
  root.className = token === "phone" ? "bp-term phone" : "bp-term";
  const bar = document.createElement("div");
  bar.className = "bp-term-bar";
  const tabsEl = document.createElement("div");
  tabsEl.className = "bp-tabs";
  const button = (key, tip, fn) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = t(key);
    b.dataset.tip = tip;
    b.dataset.action = key;
    b.addEventListener("click", fn);
    return b;
  };
  const panesEl = document.createElement("div");
  panesEl.className = "bp-term-panes";
  root.append(bar, panesEl);
  el.appendChild(root);

  const tabs = []; // { title, panes: [{ term, fit, id?, box, readonly }] }
  let ctrlNext = false;
  let ctrlDone = null;
  let active = null;
  let ws = null;
  let ready = false;
  let disposed = false;
  const waiting = new Map();
  let nextRef = 1;
  const byId = new Map();
  // The shells wait on the computer when the page goes away (a phone locked; the chats or the panel opened
  // on the computer), under this name, and show up again when it comes back.
  const keepName = keep ? keptName() : null;
  let firstReady = true;

  const message = (key, withEnable) => {
    panesEl.replaceChildren();
    const m = document.createElement("div");
    m.className = "bp-term-msg";
    m.textContent = t(key);
    if (withEnable) {
      const on = button("term.enable", "tip.term.enable", async () => {
        try {
          await setTerminalEnabled(token, true);
          connect();
          newTab();
        } catch {
          /* the switch stays off */
        }
      });
      m.append(document.createElement("br"), on);
    }
    panesEl.appendChild(m);
  };

  const renderTabs = () => {
    tabsEl.replaceChildren(
      ...tabs.map((tab, i) => {
        const b = button(tab.title, "tip.term.tab", () => show(tab));
        b.textContent = tab.title || `${t("term.title")} ${i + 1}`;
        if (tab === active) b.classList.add("on");
        return b;
      }),
    );
  };

  const fitAll = () => {
    if (!active) return;
    for (const p of active.panes) {
      // A phone's shell keeps the phone's size: the copy here shows it as the phone does.
      if (p.mirror) continue;
      try {
        p.fit.fit();
      } catch {
        /* hidden */
      }
      if (p.id && ready) ws.send(JSON.stringify({ t: "resize", id: p.id, cols: p.term.cols, rows: p.term.rows }));
    }
  };

  const show = (tab) => {
    active = tab;
    panesEl.replaceChildren(...tab.panes.map((p) => p.box));
    renderTabs();
    requestAnimationFrame(fitAll);
    tab.panes[tab.panes.length - 1]?.term.focus();
  };

  /**
   * Shift+Enter (and Alt/Option+Enter) start a new line instead of sending the message or running the line.
   * Programs that ask for the kitty keyboard protocol ("ESC [ > flags u"), like "bitpull chat" and
   * "bitpull code", get "ESC [ 13 ; 2 u". For the others the agent picks what the program in front reads
   * as a new line (Esc+Enter for Claude Code, Codex, zsh; Ctrl+V Ctrl+J for bash): see newlineInput.
   */
  const shiftEnter = (term) => {
    const modes = [];
    try {
      term.parser.registerCsiHandler({ prefix: ">", final: "u" }, (p) => (modes.push(Number(p[0]) || 0), false));
      term.parser.registerCsiHandler({ prefix: "<", final: "u" }, (p) => (modes.splice(Math.max(0, modes.length - (Number(p[0]) || 1))), false));
      term.parser.registerCsiHandler({ prefix: "=", final: "u" }, (p) => ((modes.length ? (modes[modes.length - 1] = Number(p[0]) || 0) : modes.push(Number(p[0]) || 0)), false));
    } catch {
      return;
    }
    term.attachCustomKeyEventHandler((ev) => {
      // Cmd+K (Ctrl+K elsewhere), as Cursor: a sentence becomes a command, written on the line for the person to run.
      const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
      if (onAsk && !term.options.disableStdin && (ev.key === "k" || ev.key === "K") && !ev.altKey && !ev.shiftKey && (mac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey)) {
        if (ev.type === "keydown") onAsk();
        return false;
      }
      if (ev.key !== "Enter" || !(ev.shiftKey || ev.altKey) || ev.ctrlKey || ev.metaKey || ev.isComposing) return true;
      if (ev.type !== "keydown") return false;
      if (ev.shiftKey && !ev.altKey && modes.length && modes[modes.length - 1] & 1) term.input("\x1b[13;2u", true);
      else if (term.bpNewline) term.bpNewline();
      else return true;
      return false;
    });
  };

  const makePane = (readonly) => {
    const box = document.createElement("div");
    box.className = "bp-term-pane";
    const term = new Terminal({ cursorBlink: !readonly, disableStdin: readonly, fontSize, fontFamily: "ui-monospace, Menlo, Consolas, monospace", theme: theme(), scrollback: 20000, convertEol: readonly });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box);
    touchScroll(box, term);
    shiftEnter(term);
    const fast = () => {
      // On Windows the app's window (WebView2) can draw nothing at all with WebGL on some graphics cards,
      // without saying so: the ordinary drawing always shows the text.
      if (!webgl || /Windows/i.test(navigator.userAgent)) return;
      try {
        const gl = new webgl();
        // The graphics card can take the context back (sleep, driver update): then the ordinary drawing resumes.
        gl.onContextLoss(() => gl.dispose());
        term.loadAddon(gl);
      } catch {
        /* no WebGL here: the ordinary drawing stays */
      }
    };
    if (webgl) fast();
    else webglReady.then(fast);
    const pane = { term, fit, box, readonly };
    if (token === "phone") holdMenuOn(pane);
    return pane;
  };

  // A finger held on the terminal (a phone): a small menu with Copy, Paste and Select text, as on any phone
  // text (owner's request, 2026-11-30). A tap still opens the keyboard and a drag still scrolls.
  const sheet = () => import("./pcfiles.js");
  function holdMenuOn(pane) {
    sheet().then(({ holdMenu, pressMenu, termMenuItems, textSheet }) => holdMenu(pane.box, (x, y) => {
      const selection = pane.term.getSelection();
      const canPaste = !pane.readonly && !pane.mirror;
      pressMenu({ t, x, y, items: termMenuItems({ selection, canPaste }), onPick: async (id) => {
        const copy = async (text) => {
          try {
            await navigator.clipboard.writeText(text);
          } catch {
            textSheet({ t, text });
          }
        };
        if (id === "copy") return copy(pane.term.getSelection() || selection);
        if (id === "copyVisible") return copy(bufferText(pane.term, true));
        if (id === "selectAll") return pane.term.selectAll();
        if (id === "text") return textSheet({ t, text: bufferText(pane.term) });
        if (id === "paste" && canPaste) {
          let s = "";
          try {
            s = await navigator.clipboard.readText();
          } catch {
            /* not allowed: the box below */
          }
          if (s) return void pane.term.paste(s);
          textSheet({ t, editable: true, onSend: (v) => v && pane.term.paste(v) });
        }
      } });
    }), () => {});
  }

  const startShell = (pane, existing) => {
    if (existing) {
      pane.id = existing;
      byId.set(existing, pane);
    } else {
      pane.ref = nextRef++;
      pane.go = () => ws.send(JSON.stringify({ t: "open", ref: pane.ref, cwd, cols: pane.term.cols, rows: pane.term.rows }));
      waiting.set(pane.ref, pane);
      if (ready) pane.go();
    }
    wheelToProgram(pane, (d) => pane.id && ready && ws.send(JSON.stringify({ t: "in", id: pane.id, d })));
    pane.term.bpNewline = () => pane.id && ready && ws.send(JSON.stringify({ t: "newline", id: pane.id }));
    pane.term.onData((d) => {
      // "Ctrl" pressed on a phone's extra keys: the next letter becomes Ctrl+letter.
      if (ctrlNext && d.length === 1) {
        const c = d.toUpperCase().charCodeAt(0);
        if (c >= 64 && c <= 95) d = String.fromCharCode(c - 64);
        ctrlNext = null;
        if (ctrlDone) ctrlDone();
      }
      if (!pane.id || !ready) return;
      // Huge pastes go in pieces: a message has a size limit.
      for (let i = 0; i < d.length; i += MAX_INPUT) ws.send(JSON.stringify({ t: "in", id: pane.id, d: d.slice(i, i + MAX_INPUT) }));
    });
  };

  // ---- what a phone runs, watched here (the computer's own page only) --------------------------------
  const mirrors = new Map(); // id → { tab, pane }
  let phoneWanted = false;
  const phoneCount = () => {
    let n = 0;
    for (const m of mirrors.values()) if (!m.ended) n++;
    return n;
  };
  const mirrorOpen = (m) => {
    if (mirrors.has(m.id)) return;
    const pane = makePane(true);
    pane.mirror = true;
    pane.box.classList.add("mirror");
    pane.term.resize(m.cols || 80, m.rows || 24);
    const folderName = String(m.cwd || "").split(/[\\/]/).filter(Boolean).pop() || "";
    const tab = { title: `📱 ${m.phone || t("term.phone")}${folderName ? ` · ${folderName}` : ""}`, panes: [pane], readonly: true };
    pane.term.write(`\x1b[2m${t("term.phone.mirror")}\x1b[0m\r\n`);
    mirrors.set(m.id, { tab, pane });
    tabs.push(tab);
    if (phoneWanted) {
      phoneWanted = false;
      show(tab);
    } else renderTabs();
    onPhone && onPhone(phoneCount(), true);
  };

  const connect = () => {
    if (ws && ws.readyState <= 1) return;
    ready = false;
    ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/terminal`);
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token, ...(keepName ? { keep: keepName } : {}) }));
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.t === "wopen") return mirrorOpen(m);
      if (m.t === "wout") return mirrors.get(m.id)?.pane.term.write(m.d);
      if (m.t === "wsize") return mirrors.get(m.id)?.pane.term.resize(m.cols, m.rows);
      if (m.t === "wend") {
        const w = mirrors.get(m.id);
        if (!w || w.ended) return;
        w.ended = true;
        w.pane.term.write(`\r\n\x1b[2m${typeof m.code === "number" ? ended(m.code) : t("term.phone.closed")}\x1b[0m\r\n`);
        onPhone && onPhone(phoneCount(), false);
        return;
      }
      if (m.t === "ready") {
        ready = true;
        if (watch) ws.send(JSON.stringify({ t: "watch" }));
        if (keepName) pickUp(m.kept || []);
        for (const p of waiting.values()) p.go();
        if (keepName && firstReady && !tabs.length) newTab();
        firstReady = false;
      } else if (m.t === "attached") {
        // The computer sends the screen again as it is now: it replaces what this page still showed.
        byId.get(m.id)?.term.reset();
        for (const w of mirrors.values()) if (!w.ended) w.pane.term.reset();
        fitAll();
      } else if (m.t === "opened") {
        const p = waiting.get(m.ref);
        if (!p) return;
        waiting.delete(m.ref);
        p.id = m.id;
        byId.set(m.id, p);
        fitAll();
      } else if (m.t === "out") byId.get(m.id)?.term.write(m.d);
      else if (m.t === "exit") {
        const p = byId.get(m.id);
        if (p) {
          p.term.write(`\r\n\x1b[2m${ended(m.code)}\x1b[0m\r\n`);
          byId.delete(m.id);
          p.id = undefined;
        }
      } else if (m.t === "error" && m.error === "no_terminal" && typeof m.id === "number") {
        // Gone while the phone was away (more than an hour, or the computer restarted).
        const p = byId.get(m.id);
        if (p) {
          byId.delete(m.id);
          p.id = undefined;
          p.term.write(`\r\n\x1b[2m${t("term.gone")}\x1b[0m\r\n`);
        }
      } else if (m.t === "error") {
        const p = waiting.get(m.ref);
        waiting.delete(m.ref);
        const text = m.error === "folder_not_authorised" ? t("term.folder") : m.error === "too_many_terminals" ? t("term.many") : t("term.failed");
        if (p) p.term.write(`\x1b[31m${text}\x1b[0m\r\n`);
      }
    };
    ws.onclose = (e) => {
      ready = false;
      if (disposed) return;
      // The connection comes back by itself: the shells are still there.
      if (keepName && e.code !== 4409 && e.code !== 4410 && e.code !== 4401) setTimeout(() => !disposed && connect(), 2000);
      if (e.code === 4409 || e.code === 1006) {
        terminalStatus(token).then((s) => {
          if (!s.available) message("term.unavailable", false);
          else if (!s.enabled) message("term.off", true);
        }, () => undefined);
      }
    };
  };

  /** Shows again the shells this phone left running: those of this page first, then the others in this folder. */
  function pickUp(kept) {
    for (const p of byId.values()) ws.send(JSON.stringify({ t: "attach", id: p.id, cols: p.term.cols, rows: p.term.rows }));
    for (const k of kept) {
      if (byId.has(k.id) || k.cwd !== cwd) continue;
      const pane = makePane(false);
      const tab = { title: "", panes: [pane] };
      tabs.push(tab);
      show(tab);
      startShell(pane, k.id);
      ws.send(JSON.stringify({ t: "attach", id: k.id, cols: pane.term.cols, rows: pane.term.rows }));
    }
  }

  function newTab() {
    const pane = makePane(false);
    const tab = { title: "", panes: [pane] };
    tabs.push(tab);
    show(tab);
    startShell(pane);
    return tab;
  }

  function split() {
    if (!active || active.readonly) return newTab();
    if (active.panes.length >= 2) return active;
    const pane = makePane(false);
    active.panes.push(pane);
    show(active);
    startShell(pane);
    return active;
  }

  function close() {
    if (!active) return;
    // A phone's shell is the phone's: closing its copy here only hides it.
    if (active.panes.some((p) => p.mirror)) {
      for (const [id, w] of mirrors) if (w.tab === active) mirrors.delete(id);
    }
    for (const p of active.panes) {
      if (p.id && ready) ws.send(JSON.stringify({ t: "close", id: p.id }));
      byId.delete(p.id);
      p.term.dispose();
    }
    tabs.splice(tabs.indexOf(active), 1);
    if (tabs.length) show(tabs[tabs.length - 1]);
    else {
      active = null;
      panesEl.replaceChildren();
      renderTabs();
    }
  }

  let agentTab = null;
  /** Shows what an agent runs (approved in Projects): read-only, nothing is typed into a shell. */
  function runVisible(cmd) {
    if (!agentTab || !tabs.includes(agentTab)) {
      const pane = makePane(true);
      agentTab = { title: t("term.agent"), panes: [pane], readonly: true };
      tabs.push(agentTab);
    }
    show(agentTab);
    const term = agentTab.panes[0].term;
    term.write(`\x1b[2m$ ${String(cmd).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")}\x1b[0m\r\n`);
    return {
      write: (text) => term.write(String(text)),
      done: (code) => term.write(`\x1b[2m${ended(code)}\x1b[0m\r\n\r\n`),
    };
  }

  /** `end`: the shells end too (another folder); otherwise they wait for this page to come back. */
  // A file or folder dropped on a shell (desktop app): its path is typed there, as in any terminal, so a
  // program running in it (an AI assistant) can read it. It is not a project to open.
  const dropAt = (x, y, paths) => {
    if (disposed || !active || !paths.length) return false;
    const hit = document.elementFromPoint(x, y);
    // The terminal, or the panel it sits in (its bar of tabs too), while it is shown.
    const zone = el.closest("[data-drop-zone]") || el;
    if (!hit || !el.offsetParent || !zone.contains(hit)) return false;
    // On a shell, that shell; on the terminal's bar or its edges, the shell last used in this tab.
    const usable = (p) => p && !p.readonly && !p.mirror && p.id;
    const under = active.panes.find((p) => p.box.contains(hit));
    const pane = usable(under) ? under : active.panes.find((p) => usable(p) && p.box.contains(document.activeElement)) || active.panes.find(usable);
    if (!pane) return false;
    pane.term.paste(`${paths.map(quotePath).join(" ")} `);
    pane.term.focus();
    return true;
  };
  terminalDrops.add(dropAt);

  function dispose(end) {
    disposed = true;
    terminalDrops.delete(dropAt);
    if (end === true && ws && ready) for (const p of byId.values()) if (p.id) ws.send(JSON.stringify({ t: "close", id: p.id }));
    try {
      ws && ws.close();
    } catch {
      /* closed */
    }
    for (const tab of tabs) for (const p of tab.panes) p.term.dispose();
    resize.disconnect();
    window.removeEventListener("pagehide", dispose);
    el.replaceChildren();
  }

  // A file for the program in the shell (an AI assistant): picked here, saved on the computer, its path typed.
  // On a phone it is the only way; on the computer dragging the file onto the terminal does the same.
  const picker = document.createElement("input");
  picker.type = "file";
  picker.multiple = true;
  picker.hidden = true;
  const fileBtn = button("term.file", "tip.term.file", async () => {
    const p = active && active.panes[active.panes.length - 1];
    if (!p || p.readonly || p.mirror || !p.id) return;
    // On a phone the files are the computer's (owner's request, 2026-11-28), with the phone's own one tap away.
    if (token === "phone") {
      const { pickPcFiles, quoteFor } = await import("./pcfiles.js");
      const r = await pickPcFiles({ api: (path, body) => call(token, path, body), t, alt: t("pc.from.phone") });
      if (r === "alt") {
        picker.value = "";
        return picker.click();
      }
      if (r && r.paths.length) p.term.paste(`${r.paths.map((x) => quoteFor(r.platform, x)).join(" ")} `);
      p.term.focus();
      return;
    }
    picker.value = "";
    picker.click();
  });
  picker.addEventListener("change", async () => {
    const p = active && active.panes[active.panes.length - 1];
    const files = [...picker.files];
    if (!p || p.readonly || p.mirror || !p.id || !files.length) return;
    fileBtn.disabled = true;
    const label = fileBtn.textContent;
    const paths = [];
    try {
      for (const f of files) {
        fileBtn.textContent = String(t("term.file.sending", { name: f.name })).replace("{name}", f.name);
        paths.push(await sendFile(token, f));
      }
    } catch (err) {
      const k = `term.file.err.${err.message}`;
      p.term.write(`\r\n\x1b[33m${t(k) !== k ? t(k) : `${t("term.file.failed")} (${err.message})`}\x1b[0m\r\n`);
    } finally {
      fileBtn.textContent = label;
      fileBtn.disabled = false;
    }
    if (paths.length) p.term.paste(`${paths.map((x) => (typeof x === "string" ? quotePath(x) : quoteAs(x.platform, x.path))).join(" ")} `);
    p.term.focus();
  });
  bar.append(tabsEl, fileBtn, picker, button("term.new", "tip.term.new", () => newTab()), button("term.split", "tip.term.split", () => split()), button("term.close", "tip.term.close", () => close()));
  const resize = new ResizeObserver(() => fitAll());
  resize.observe(panesEl);
  // Closing the page ends its shells, unless it keeps them: then they wait on the computer for it.
  window.addEventListener("pagehide", dispose);

  terminalStatus(token).then(
    (s) => {
      if (disposed) return;
      if (!s.available) return message("term.unavailable", false);
      if (!s.enabled) return message("term.off", true);
      connect();
      // On a phone, the first answer says whether shells are waiting; a new one opens only if none is.
      if (!keepName) newTab();
    },
    () => message("term.failed", false),
  );

  /** Keys from outside the terminal (a phone's extra keys): typed into the shell shown now. */
  function input(d) {
    const p = active && !active.readonly ? active.panes[active.panes.length - 1] : null;
    if (!p) return;
    if (p.id && ready) ws.send(JSON.stringify({ t: "in", id: p.id, d: String(d).slice(0, MAX_INPUT) }));
    p.term.focus();
  }
  /** Makes the next letter typed a Ctrl+letter; done() runs once it is used. */
  function ctrl(on, done) {
    ctrlNext = !!on;
    ctrlDone = on ? done : null;
    const p = active && active.panes[active.panes.length - 1];
    if (p) p.term.focus();
  }

  /** Shows the copy of a phone's shell, if any (the first still running). */
  function showPhone() {
    const w = [...mirrors.values()].find((x) => !x.ended) || [...mirrors.values()].pop();
    if (w) show(w.tab);
    // Not here yet (the connection is opening): shown as soon as it comes.
    else phoneWanted = true;
    return !!w;
  }

  /** The shell shown now, for copy and paste from outside it (a phone's keys). */
  const shown = () => (active ? active.panes[active.panes.length - 1] : null);
  /** What is selected in the shell shown now ("" if nothing). */
  function selection() {
    const p = shown();
    return p ? p.term.getSelection() : "";
  }
  /** The shell's text, the last lines of its history included: to select and copy it as any text on a phone. */
  function text(maxLines = 3000) {
    const p = shown();
    return p ? bufferText(p.term, false, maxLines) : "";
  }
  /** Pastes text into the shell shown now, as a paste (a program sees it as pasted, nothing runs by itself). */
  function paste(s) {
    const p = active && !active.readonly ? shown() : null;
    if (!p || p.mirror || !s) return false;
    p.term.paste(String(s));
    p.term.focus();
    return true;
  }

  return { newTab, split, close, runVisible, dispose, fit: fitAll, input, ctrl, showPhone, phones: phoneCount, selection, text, paste };
}

/**
 * A terminal's text: its last `maxLines` lines with the history, or only what is on the screen now. A wrapped
 * line continues the one before it; empty lines at the end are dropped.
 */
export function bufferText(term, visible = false, maxLines = 3000) {
  const buf = term.buffer.active;
  const from = visible ? buf.viewportY : Math.max(0, buf.length - maxLines);
  const to = visible ? Math.min(buf.length, buf.viewportY + term.rows) : buf.length;
  const lines = [];
  for (let i = from; i < to; i++) {
    const line = buf.getLine(i);
    if (!line) continue;
    if (line.isWrapped && lines.length) lines[lines.length - 1] += line.translateToString(true);
    else lines.push(line.translateToString(true));
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.join("\n");
}

/**
 * A finger moves the terminal's text, as on any page of a phone. xterm.js takes the mouse wheel only: each
 * move becomes one, so it scrolls what was printed, or goes to the program when it has a full screen of its own.
 */
function touchScroll(box, term) {
  let lastY = null;
  let rest = 0;
  box.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return (lastY = null);
    lastY = e.touches[0].clientY;
    rest = 0;
  }, { passive: true });
  box.addEventListener("touchmove", (e) => {
    if (lastY === null || e.touches.length !== 1) return;
    const y = e.touches[0].clientY;
    rest += lastY - y;
    lastY = y;
    const target = term.element && term.element.querySelector(".xterm-screen");
    if (!target) return;
    const line = Math.max(8, (box.clientHeight || 300) / Math.max(1, term.rows));
    const lines = Math.trunc(rest / line);
    if (!lines) return;
    rest -= lines * line;
    e.preventDefault();
    // Plain output scrolls back to its start; a program with a screen of its own gets the wheel.
    if (term.buffer.active.type === "normal" && (!term.modes || term.modes.mouseTrackingMode === "none")) return term.scrollLines(lines);
    const at = target.getBoundingClientRect();
    target.dispatchEvent(new WheelEvent("wheel", { deltaY: lines * line, deltaMode: 0, bubbles: true, cancelable: true, clientX: at.left + 4, clientY: at.top + 4 }));
  }, { passive: false });
  box.addEventListener("touchend", () => (lastY = null), { passive: true });
}

/** Sends a picked file to the computer in pieces (a phone's messages are small); gives back its path there. */
async function sendFile(token, file) {
  const PIECE = 768 * 1024;
  if (file.size > 50 * 1024 * 1024) throw new Error("file_too_large");
  let upload;
  for (let at = 0; ; at += PIECE) {
    const part = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
    let bin = "";
    for (let i = 0; i < part.length; i += 0x8000) bin += String.fromCharCode.apply(null, part.subarray(i, i + 0x8000));
    const done = at + PIECE >= file.size;
    const r = await call(token, "/api/terminal/file", { upload, name: file.name, data: btoa(bin), done });
    if (done) return r.platform ? { path: r.path, platform: r.platform } : r.path;
    upload = r.upload;
  }
}

/** The shells shown on this page that can take a dropped file's path (drop.js asks them first). */
const terminalDrops = (window.__bpTerminalDrops = window.__bpTerminalDrops || new Set());

/** A path as the computer's shell reads it, by the computer's own system (a phone's page is not on it). */
function quoteAs(platform, p) {
  if (platform === "win32") return /[\s&()^%!;,'`]/.test(p) ? `"${p}"` : p;
  return String(p).replace(/[^A-Za-z0-9_\-.,:/@+=%]/g, (c) => `\\${c}`);
}

/** A path as a shell reads it: quoted on Windows, with backslashes elsewhere (as Terminal.app types it). */
function quotePath(p) {
  if (/Windows/i.test(navigator.userAgent)) return /[\s&()^%!;,'`]/.test(p) ? `"${p}"` : p;
  return String(p).replace(/[^A-Za-z0-9_\-.,:/@+=%]/g, (c) => `\\${c}`);
}

/**
 * The wheel over a program that draws its own screen and asks for the mouse (Claude Code in full-screen
 * mode, vim, htop…). xterm.js sends one wheel report per event and, on a trackpad, only about one every few
 * events: scrolling was slow and came in jumps, and each report made the program redraw its whole screen.
 * Here the movement is measured in lines, as in a native terminal, and once per frame all the lines go in
 * one message, so the program redraws once. Plain output (no mouse mode) keeps xterm.js's own scrolling.
 */
function wheelToProgram(pane, send) {
  const term = pane.term;
  let partial = 0;
  let lines = 0;
  let at = { col: 1, row: 1 };
  let frame = 0;
  const flush = () => {
    frame = 0;
    const n = Math.min(Math.abs(lines), 3 * term.rows);
    const button = lines < 0 ? 64 : 65; // 64 = wheel up, 65 = wheel down
    lines = 0;
    if (!n) return;
    const enc = encoding(term);
    let one;
    if (enc === "SGR") one = `\x1b[<${button};${at.col};${at.row}M`;
    else if (enc === "DEFAULT") one = `\x1b[M${String.fromCharCode(32 + button, 32 + Math.min(at.col, 223), 32 + Math.min(at.row, 223))}`;
    else return;
    send(one.repeat(n));
  };
  term.attachCustomWheelEventHandler((ev) => {
    const enc = encoding(term);
    if (!term.modes || term.modes.mouseTrackingMode === "none" || (enc !== "SGR" && enc !== "DEFAULT")) return true;
    // Modifiers keep xterm.js's own meaning (faster scrolling, selection).
    if (ev.ctrlKey || ev.altKey || ev.shiftKey || ev.metaKey || !ev.deltaY) return true;
    const screen = term.element && term.element.querySelector(".xterm-screen");
    if (!screen) return true;
    const r = screen.getBoundingClientRect();
    if (!r.height || !r.width) return true;
    const cell = r.height / term.rows;
    partial += ev.deltaMode === 1 ? ev.deltaY : ev.deltaMode === 2 ? ev.deltaY * term.rows : ev.deltaY / cell;
    const whole = Math.trunc(partial);
    partial -= whole;
    if (whole) {
      // A change of direction drops what was still waiting the other way.
      if (lines && Math.sign(lines) !== Math.sign(whole)) lines = 0;
      lines += whole;
      at = {
        col: Math.max(1, Math.min(term.cols, Math.floor((ev.clientX - r.left) / (r.width / term.cols)) + 1)),
        row: Math.max(1, Math.min(term.rows, Math.floor((ev.clientY - r.top) / cell) + 1)),
      };
      if (!frame) frame = requestAnimationFrame(flush);
    }
    ev.preventDefault();
    return false;
  });
}

/** How the program asked for mouse reports (xterm.js keeps it inside; read carefully, it may change). */
function encoding(term) {
  try {
    return (term._core && term._core.coreMouseService && term._core.coreMouseService.activeEncoding) || "";
  } catch {
    return "";
  }
}
