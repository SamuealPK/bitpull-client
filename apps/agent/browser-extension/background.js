// BitPull's browser extension: joins this browser to the BitPull app on the same computer, so that the
// person's AI can read and use the sites they allowed (owner's request, 2026-11-28). It speaks only to
// 127.0.0.1. It works in its own tab, grouped as "BitPull"; Chrome shows its bar while BitPull uses a tab,
// and closing that bar stops it. The app decides which sites; this file refuses on its own to type a
// password or a card number, and stops before a click or a key that could send, buy or publish unless the
// person confirmed that very step in the app.
import { focusAndClear, readPage, RISKY_WORDS, target } from "./page.js";

const DEFAULT_PORT = 47801;
let ws = null;
let aiTab = null;
const attached = new Set();

const settings = async () => {
  const s = await chrome.storage.local.get(["port", "token"]);
  return { port: Number(s.port) || DEFAULT_PORT, token: s.token || "" };
};
const base = async () => `http://127.0.0.1:${(await settings()).port}`;
const browserName = () => {
  const ua = navigator.userAgent;
  return /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Brave/.test(ua) ? "Brave" : "Chrome";
};

// ---- the link to the app ---------------------------------------------------------------------------------
async function connect() {
  const { port, token } = await settings();
  if (!token || (ws && ws.readyState <= 1)) return;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${port}/api/browser/ws?k=${encodeURIComponent(token)}`);
  } catch {
    return;
  }
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", browser: browserName() }));
  ws.onmessage = async (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    try {
      const result = await run(m.cmd, m.args || {});
      ws?.send(JSON.stringify({ id: m.id, ok: true, result }));
    } catch (err) {
      ws?.send(JSON.stringify({ id: m.id, ok: false, error: String((err && err.message) || err) }));
    }
  };
  ws.onclose = (e) => {
    ws = null;
    // The person unlinked it in the app: the token is no good any more.
    if (e.code === 4002) chrome.storage.local.remove("token");
  };
}
// A service worker sleeps: the alarm wakes it to keep the link (and the open socket keeps it awake).
chrome.alarms.create("bitpull-link", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "ping" }));
  else connect();
});
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();

// ---- joining, from the popup -----------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    const b = await base();
    const post = (path, body) => fetch(b + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
    if (msg.type === "state") return { linked: !!(await settings()).token, connected: !!ws && ws.readyState === 1, port: (await settings()).port };
    if (msg.type === "pair") return post("/api/browser/pair", { name: browserName() });
    if (msg.type === "pairStatus") {
      const r = await post("/api/browser/pair/status", { pair: msg.pair });
      if (r.state === "approved" && r.token) {
        await chrome.storage.local.set({ token: r.token });
        connect();
      }
      return r;
    }
    if (msg.type === "port") {
      await chrome.storage.local.set({ port: Number(msg.port) || DEFAULT_PORT });
      return { ok: true };
    }
    if (msg.type === "unlink") {
      await chrome.storage.local.remove("token");
      ws?.close();
      for (const t of attached) await chrome.debugger.detach({ tabId: t }).catch(() => {});
      return { ok: true };
    }
    return null;
  })().then(reply, (err) => reply({ error: String(err) }));
  return true;
});

// ---- the tabs and the pages --------------------------------------------------------------------------------
async function ownTab(url) {
  if (aiTab !== null) {
    const t = await chrome.tabs.get(aiTab).catch(() => null);
    if (t) return t;
  }
  const t = await chrome.tabs.create({ url: url || "about:blank", active: false });
  aiTab = t.id;
  try {
    const group = await chrome.tabs.group({ tabIds: [t.id] });
    await chrome.tabGroups.update(group, { title: "BitPull", color: "cyan" });
  } catch {
    /* tab groups are not everywhere */
  }
  return t;
}
const tabOf = async (tab) => (typeof tab === "number" ? chrome.tabs.get(tab) : ownTab());

function loaded(tabId) {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(on);
      clearTimeout(timer);
      resolve();
    };
    const on = (id, info) => id === tabId && info.status === "complete" && done();
    const timer = setTimeout(done, 20000);
    chrome.tabs.onUpdated.addListener(on);
  });
}

async function attach(tabId) {
  if (attached.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, "1.3");
  attached.add(tabId);
}
// The person closed Chrome's bar, or the tab: BitPull lets go of it.
chrome.debugger.onDetach.addListener((src) => attached.delete(src.tabId));
chrome.tabs.onRemoved.addListener((id) => {
  attached.delete(id);
  if (id === aiTab) aiTab = null;
});

const cdp = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);
async function inPage(tabId, fn, ...args) {
  await attach(tabId);
  const r = await cdp(tabId, "Runtime.evaluate", { expression: `(${fn.toString()})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`page_error: ${r.exceptionDetails.text || "script failed"}`);
  return r.result.value;
}
async function mouseClick(tabId, x, y) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await cdp(tabId, "Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}
const KEYS = { Enter: 13, Tab: 9, Escape: 27, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, PageDown: 34, PageUp: 33, Home: 36, End: 35, Backspace: 8 };
async function pressKey(tabId, key) {
  const code = KEYS[key];
  const base = { key, code: key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...(key === "Enter" ? { text: "\r" } : {}) });
  if (key === "Enter") await cdp(tabId, "Input.dispatchKeyEvent", { type: "char", ...base, text: "\r" });
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
const settle = (ms = 900) => new Promise((r) => setTimeout(r, ms));
const where = async (tabId) => {
  const t = await chrome.tabs.get(tabId);
  return { tab: tabId, url: t.url, title: t.title };
};

async function run(cmd, a) {
  switch (cmd) {
    case "tabs": {
      const tabs = await chrome.tabs.query({});
      return { tabs: tabs.filter((t) => /^https?:/.test(t.url || "")).map((t) => ({ id: t.id, title: (t.title || "").slice(0, 120), url: (t.url || "").slice(0, 300), active: t.active, bitpull: t.id === aiTab })) };
    }
    case "info": {
      const t = await tabOf(a.tab);
      return { tab: t.id, url: t.url || t.pendingUrl || "" };
    }
    case "open": {
      const t = typeof a.tab === "number" ? await chrome.tabs.get(a.tab) : await ownTab();
      await chrome.tabs.update(t.id, { url: a.url });
      await loaded(t.id);
      return where(t.id);
    }
    case "read": {
      const t = await tabOf(a.tab);
      return { tab: t.id, ...(await inPage(t.id, readPage)) };
    }
    case "scroll": {
      const t = await tabOf(a.tab);
      await inPage(t.id, (dy) => window.scrollBy(0, dy), Number(a.dy) || 600);
      return where(t.id);
    }
    case "back": {
      const t = await tabOf(a.tab);
      await chrome.tabs.goBack(t.id).catch(() => {});
      await settle();
      return where(t.id);
    }
    case "click":
    case "type":
    case "key": {
      const t = await tabOf(a.tab);
      const kind = cmd === "type" && a.submit ? "key" : cmd;
      const g = await inPage(t.id, target, cmd === "key" ? null : String(a.ref || ""), kind, cmd === "key" ? a.key : "Enter", RISKY_WORDS.source);
      if (!g || !g.found) throw new Error("browser_element_not_found: read the page again");
      if (cmd === "type" && g.secret) throw new Error("browser_secret_field: passwords and card numbers are typed only by the person");
      if (cmd === "type" && !g.editable) throw new Error("browser_not_a_field");
      // Only described, for the person's proposal.
      if (a.dry) return { what: g.what, needsPerson: g.needsPerson };
      // Typing a text is fine; pressing Enter after it may send: that part waits like a click.
      const stop = cmd === "type" ? a.submit && g.needsPerson : g.needsPerson;
      if (stop && !a.person) return { needsPerson: true, what: g.what };
      if (cmd === "click") await mouseClick(t.id, g.x, g.y);
      if (cmd === "type") {
        await inPage(t.id, focusAndClear, String(a.ref));
        await cdp(t.id, "Input.insertText", { text: String(a.text ?? "") });
        if (a.submit) await pressKey(t.id, "Enter");
      }
      if (cmd === "key") await pressKey(t.id, a.key);
      await settle();
      return { done: g.what, ...(await where(t.id)) };
    }
    default:
      throw new Error("browser_unknown_command");
  }
}
