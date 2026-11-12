// BitPull preview: added by the app's local proxy to the pages of a site under development, so that the
// person's AI can see the page, read its errors, click and type, while the person watches. It talks only
// to the proxy on this computer, with a key written into the page. It never runs on a published site.
(function () {
  "use strict";
  var cfg = window.__BITPULL_PREVIEW__;
  if (!cfg || window.__BITPULL_PREVIEW_ON__) return;
  // A frame inside the site's own page is part of that page: only the page itself talks to the app.
  try { if (window.parent !== window && window.parent.location.host === location.host) return; } catch (e) { /* the app's window: fine */ }
  window.__BITPULL_PREVIEW_ON__ = true;

  var ws = null;
  var queue = [];
  var refs = [];
  function send(m) {
    var s = JSON.stringify(m);
    if (ws && ws.readyState === 1) ws.send(s);
    else if (queue.length < 200) queue.push(s);
  }
  function str(v) {
    try {
      if (v instanceof Error) return v.stack || v.message;
      if (typeof v === "object") return JSON.stringify(v).slice(0, 1000);
      return String(v);
    } catch (e) { return String(v); }
  }

  // ---- what happens on the page --------------------------------------------------------------------
  ["log", "info", "warn", "error"].forEach(function (level) {
    var orig = console[level];
    console[level] = function () {
      try { send({ type: "log", level: level, text: Array.prototype.map.call(arguments, str).join(" ").slice(0, 2000) }); } catch (e) {}
      return orig.apply(console, arguments);
    };
  });
  window.addEventListener("error", function (e) {
    if (e.target && e.target !== window && (e.target.src || e.target.href)) send({ type: "log", level: "network", text: "failed to load " + (e.target.src || e.target.href) });
    else send({ type: "log", level: "error", text: (e.message || "error") + (e.filename ? " at " + e.filename + ":" + e.lineno : "") });
  }, true);
  window.addEventListener("unhandledrejection", function (e) { send({ type: "log", level: "error", text: "unhandled promise rejection: " + str(e.reason) }); });
  if (window.fetch) {
    var f = window.fetch;
    window.fetch = function (input, init) {
      var what = (init && init.method || "GET") + " " + (typeof input === "string" ? input : input && input.url);
      return f.apply(this, arguments).then(function (r) {
        if (!r.ok) send({ type: "log", level: "network", text: r.status + " " + what });
        return r;
      }, function (err) {
        send({ type: "log", level: "network", text: "failed " + what + ": " + str(err) });
        throw err;
      });
    };
  }
  var xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var what = method + " " + url;
    this.addEventListener("loadend", function () { if (this.status === 0 || this.status >= 400) send({ type: "log", level: "network", text: (this.status || "failed") + " " + what }); });
    return xo.apply(this, arguments);
  };
  function nav() { send({ type: "nav", url: location.pathname + location.search + location.hash, title: document.title }); }
  ["pushState", "replaceState"].forEach(function (k) {
    var o = history[k];
    history[k] = function () { var r = o.apply(this, arguments); setTimeout(nav, 0); return r; };
  });
  window.addEventListener("popstate", nav);
  window.addEventListener("hashchange", nav);

  // ---- reading the page --------------------------------------------------------------------------------
  function visible(el) {
    if (!el.getClientRects().length) return false;
    var s = getComputedStyle(el);
    return s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.02;
  }
  function label(el) {
    var t = el.getAttribute("aria-label") || "";
    if (!t && el.id) { var l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) t = l.innerText; }
    if (!t && el.closest("label")) t = el.closest("label").innerText;
    if (!t) t = el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("alt") || el.getAttribute("name") || "";
    return t.replace(/\s+/g, " ").trim().slice(0, 80);
  }
  function text(el) { return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim(); }
  var INTERACTIVE = "a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[contenteditable=true],[onclick]";
  function snapshot() {
    refs = [];
    var lines = [];
    var size = 0;
    var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
    var skip = null;
    for (var el = walker.currentNode; el && size < 14000; el = walker.nextNode()) {
      if (skip && skip.contains(el)) continue;
      skip = null;
      var tag = el.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "noscript" || tag === "svg" || tag === "template" || el.id === "__bitpull_cursor") { skip = el; continue; }
      if (!visible(el)) { skip = el; continue; }
      var line = null;
      if (el.matches(INTERACTIVE)) {
        refs.push(el);
        var n = refs.length;
        if (tag === "input") {
          var type = (el.getAttribute("type") || "text").toLowerCase();
          if (type === "hidden") { refs.pop(); continue; }
          line = "[" + n + "] input " + type + ' "' + label(el) + '"' + (type === "checkbox" || type === "radio" ? (el.checked ? " checked" : " unchecked") : type === "password" ? (el.value ? " (filled)" : "") : el.value ? ' value="' + el.value.slice(0, 80) + '"' : "") + (el.disabled ? " disabled" : "");
        } else if (tag === "select") {
          line = "[" + n + '] select "' + label(el) + '" = "' + (el.options[el.selectedIndex] ? el.options[el.selectedIndex].text : "") + '" options: ' + Array.prototype.slice.call(el.options, 0, 15).map(function (o) { return o.text; }).join(" | ");
        } else if (tag === "textarea") {
          line = "[" + n + '] textarea "' + label(el) + '"' + (el.value ? ' value="' + el.value.slice(0, 80) + '"' : "");
        } else if (tag === "a") {
          line = "[" + n + '] link "' + (text(el) || label(el)).slice(0, 80) + '" -> ' + (el.getAttribute("href") || "").slice(0, 120);
        } else {
          line = "[" + n + "] " + (el.getAttribute("role") || tag) + ' "' + (text(el) || label(el)).slice(0, 80) + '"' + (el.disabled ? " disabled" : "");
        }
        if (tag !== "select") skip = el;
      } else if (/^h[1-6]$/.test(tag)) {
        line = "#".repeat(Number(tag[1])) + " " + text(el).slice(0, 160);
        skip = el;
      } else if (tag === "img") {
        line = "image" + (el.alt ? ' "' + el.alt.slice(0, 80) + '"' : " (no alt)") + (el.naturalWidth ? "" : " (not loaded)");
      } else {
        var own = "";
        for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) own += c.nodeValue;
        own = own.replace(/\s+/g, " ").trim();
        if (own) line = own.slice(0, 300);
      }
      if (line) { lines.push(line); size += line.length + 1; }
    }
    return {
      url: location.pathname + location.search + location.hash,
      title: document.title,
      viewport: innerWidth + "x" + innerHeight,
      scroll: Math.round(scrollY) + "/" + Math.max(0, document.documentElement.scrollHeight - innerHeight),
      text: lines.join("\n") + (size >= 14000 ? "\n…(more below)" : ""),
    };
  }

  // ---- acting on the page, visibly -----------------------------------------------------------------------
  function cursor(el) {
    var r = el.getBoundingClientRect();
    var c = document.getElementById("__bitpull_cursor");
    if (!c) {
      c = document.createElement("div");
      c.id = "__bitpull_cursor";
      c.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(34,211,238,.35);border:2px solid #22d3ee;box-shadow:0 0 12px #22d3ee;transition:left .35s ease,top .35s ease,transform .15s";
      document.documentElement.appendChild(c);
    }
    c.style.left = r.left + r.width / 2 + "px";
    c.style.top = r.top + Math.min(r.height / 2, 20) + "px";
    var outline = el.style.outline;
    el.style.outline = "2px solid #22d3ee";
    setTimeout(function () { el.style.outline = outline; }, 900);
    clearTimeout(cursor.t);
    cursor.t = setTimeout(function () { if (c.parentNode) c.parentNode.removeChild(c); }, 2500);
  }
  function target(m) {
    var el = null;
    if (m.ref) el = refs[Number(m.ref) - 1];
    if (!el && m.selector) el = document.querySelector(m.selector);
    if (!el && m.text) {
      var want = String(m.text).toLowerCase();
      el = Array.prototype.find.call(document.querySelectorAll(INTERACTIVE), function (e) { return visible(e) && (text(e) || label(e)).toLowerCase().indexOf(want) >= 0; }) || null;
    }
    if (!el || !el.isConnected) throw new Error("element_not_found: look at the page again to get fresh numbers");
    return el;
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function settle() { return wait(500); }
  function setValue(el, value) {
    var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    // A copy of the page (for its picture) shows the chosen option only when it is marked in the page itself.
    if (el.tagName === "SELECT") Array.prototype.forEach.call(el.options, function (o) { if (o.selected) o.setAttribute("selected", ""); else o.removeAttribute("selected"); });
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  var commands = {
    look: function () { return snapshot(); },
    click: function (m) {
      var el = target(m);
      el.scrollIntoView({ block: "center", behavior: "instant" });
      cursor(el);
      return wait(350).then(function () {
        var r = el.getBoundingClientRect();
        var opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        el.dispatchEvent(new PointerEvent("pointerdown", opts));
        el.dispatchEvent(new MouseEvent("mousedown", opts));
        if (el.focus) el.focus();
        el.dispatchEvent(new PointerEvent("pointerup", opts));
        el.dispatchEvent(new MouseEvent("mouseup", opts));
        el.click();
        return settle();
      }).then(snapshot);
    },
    type: function (m) {
      var el = target(m);
      el.scrollIntoView({ block: "center", behavior: "instant" });
      cursor(el);
      el.focus();
      var value = String(m.value == null ? "" : m.value);
      if (el.tagName === "SELECT") {
        var opt = Array.prototype.find.call(el.options, function (o) { return o.value === value || o.text.trim().toLowerCase() === value.toLowerCase(); });
        if (!opt) throw new Error("option_not_found");
        setValue(el, opt.value);
      } else if (el.isContentEditable) {
        el.textContent = value;
        el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      } else if (el.type === "checkbox" || el.type === "radio") {
        if (el.checked !== (value !== "false" && value !== "0" && value !== "")) el.click();
      } else setValue(el, value);
      if (m.enter) {
        var k = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
        var go = el.dispatchEvent(new KeyboardEvent("keydown", k));
        el.dispatchEvent(new KeyboardEvent("keyup", k));
        if (go && el.form) { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); }
      }
      return settle().then(snapshot);
    },
    scroll: function (m) {
      if (m.ref) target(m).scrollIntoView({ block: "center" });
      else window.scrollBy(0, m.direction === "up" ? -innerHeight * 0.8 : innerHeight * 0.8);
      return wait(200).then(snapshot);
    },
    navigate: function (m) {
      var u = new URL(String(m.url || "/"), location.href);
      if (u.origin !== location.origin) throw new Error("only pages of this site");
      location.href = u.href;
      return { ok: true };
    },
    back: function () { history.back(); return { ok: true }; },
    reload: function () { location.reload(); return { ok: true }; },
    screenshot: function (m) {
      return loadCapture().then(function (lib) {
        var w = Math.min(innerWidth, 1600);
        var h = Math.min(innerHeight, 2000);
        // The page's own background, or white: a picture never has see-through (black) areas.
        var bg = [document.body, document.documentElement].map(function (n) { return n && getComputedStyle(n).backgroundColor; }).filter(function (c) { return c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c); })[0] || "#ffffff";
        return lib.toJpeg(document.documentElement, {
          quality: 0.7,
          pixelRatio: 1,
          backgroundColor: bg,
          width: w,
          height: h,
          canvasWidth: Math.round(w * Math.min(1, (m.maxWidth || 1024) / w)),
          canvasHeight: Math.round(h * Math.min(1, (m.maxWidth || 1024) / w)),
          style: { transform: "translate(" + -scrollX + "px," + -scrollY + "px)" },
          filter: function (n) { return !(n.id === "__bitpull_cursor"); },
          cacheBust: false,
          imagePlaceholder: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
        });
      }).then(function (data) { return { image: data, url: location.pathname, viewport: innerWidth + "x" + innerHeight }; });
    },
  };
  var capture = null;
  function loadCapture() {
    if (capture) return capture;
    capture = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "/__bitpull__/html-to-image.js";
      s.onload = function () { resolve(window.htmlToImage); };
      s.onerror = function () { capture = null; reject(new Error("capture_unavailable")); };
      document.head.appendChild(s);
    });
    return capture;
  }

  // ---- the channel to the app ----------------------------------------------------------------------------
  var tries = 0;
  function open() {
    try { ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/__bitpull__/ws?k=" + encodeURIComponent(cfg.key)); } catch (e) { return; }
    ws.onopen = function () {
      tries = 0;
      ws.send(JSON.stringify({ type: "hello", url: location.pathname + location.search + location.hash, title: document.title }));
      while (queue.length) ws.send(queue.shift());
    };
    ws.onmessage = function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      var fn = commands[m.cmd];
      if (!fn) return;
      Promise.resolve().then(function () { return fn(m); }).then(function (result) {
        if (m.id) send({ type: "reply", id: m.id, ok: true, result: result });
      }, function (err) {
        if (m.id) send({ type: "reply", id: m.id, ok: false, error: String(err && err.message || err) });
      });
    };
    ws.onclose = function () { if (tries++ < 20) setTimeout(open, Math.min(5000, 300 * tries)); };
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", open);
  else open();
  window.addEventListener("load", function () { setTimeout(nav, 50); });
})();
