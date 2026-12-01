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

  // ---- marking changes on the page, for people who do not program ----------------------------------------
  // The app's "Edit" button turns this on (a message from the app's own window, which holds this page in a
  // frame). A click picks a part of the page, a drag frames an area, a double-click on a text changes it in
  // place. Each mark goes to the app, which lists them and sends them to the AI together. All of it draws in
  // a shadow root, so the site's own styles neither break it nor see it.
  var ed = null;
  var EDIT_CSS = ":host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',sans-serif}" +
    ".box{position:fixed;pointer-events:none;border:2px solid #22d3ee;background:rgba(34,211,238,.08);border-radius:3px;transition:all .06s}" +
    ".chip{position:fixed;pointer-events:none;background:#0e7490;color:#fff;font-size:11px;padding:2px 6px;border-radius:4px;white-space:nowrap}" +
    ".rect{position:fixed;pointer-events:none;border:2px dashed #22d3ee;background:rgba(34,211,238,.12)}" +
    ".pin{position:fixed;pointer-events:none;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:#0891b2;color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,.4)}" +
    ".mark{position:fixed;pointer-events:none;border:2px solid #0891b2;border-radius:3px}" +
    ".pop{position:fixed;pointer-events:auto;width:300px;max-width:calc(100vw - 16px);background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:10px;padding:10px;box-shadow:0 8px 30px rgba(0,0,0,.45);font-size:13px}" +
    ".pop .what{font-weight:600;color:#fff;margin-bottom:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".kinds{display:flex;gap:4px;margin-bottom:6px}.kinds button{flex:1}" +
    "button{font-size:12px;border:1px solid #334155;background:#1e293b;color:#e2e8f0;border-radius:6px;padding:5px 6px;cursor:pointer}" +
    "button:hover{border-color:#22d3ee}button.on{background:#0e7490;border-color:#22d3ee;color:#fff}button.go{background:#0891b2;border-color:#0891b2;color:#fff}" +
    "textarea{width:100%;min-height:58px;resize:vertical;border:1px solid #334155;background:#020617;color:#e2e8f0;border-radius:6px;padding:6px;font-size:13px}" +
    ".row{display:flex;gap:6px;justify-content:flex-end;margin-top:6px;flex-wrap:wrap}.row .grow{margin-right:auto}" +
    ".hint{color:#94a3b8;font-size:12px;margin-top:4px}" +
    ".drop{position:fixed;pointer-events:none;height:4px;margin-top:-2px;background:#f59e0b;border-radius:2px;box-shadow:0 0 0 1px rgba(0,0,0,.3)}" +
    ".moving{position:fixed;pointer-events:none;border:2px dashed #f59e0b;border-radius:3px}" +
    ".banner{position:fixed;left:50%;top:8px;transform:translateX(-50%);pointer-events:none;background:#92400e;color:#fff;font-size:12px;padding:5px 10px;border-radius:6px}" +
    ".sel{position:fixed;pointer-events:none;border:2px solid #f59e0b;border-radius:3px;box-shadow:0 0 0 1px rgba(0,0,0,.25)}" +
    ".tools{position:fixed;pointer-events:auto;display:flex;gap:2px;background:#0f172a;border:1px solid #334155;border-radius:9px;padding:3px;box-shadow:0 4px 14px rgba(0,0,0,.45)}" +
    ".tools button{padding:6px 9px;font-size:13px;min-height:34px;min-width:34px;border-color:transparent;background:transparent}" +
    ".tools button:hover{background:#1e293b}.tools .drag{cursor:grab;touch-action:none;font-size:16px}" +
    ".grip{position:fixed;pointer-events:auto;width:20px;height:20px;margin:-10px 0 0 -10px;background:#f59e0b;border:2px solid #fff;border-radius:5px;cursor:nwse-resize;touch-action:none;box-shadow:0 1px 4px rgba(0,0,0,.45)}" +
    ".ghost{position:fixed;pointer-events:none;border:2px dashed #f59e0b;background:rgba(245,158,11,.15);border-radius:4px}" +
    ".size{position:fixed;pointer-events:none;background:#92400e;color:#fff;font-size:11px;padding:2px 6px;border-radius:4px}";
  function tr(k, fallback) { return (ed && ed.t && ed.t[k]) || fallback; }
  function toApp(m) { m.__bitpull = "edit"; try { window.parent.postMessage(m, "*"); } catch (e) {} }
  function kindOf(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === "img" || tag === "picture" || tag === "svg" || tag === "video" || tag === "canvas") return "image";
    if (tag === "button" || el.getAttribute("role") === "button" || (tag === "input" && /^(submit|button)$/i.test(el.type))) return "button";
    if (tag === "a") return "link";
    if (/^h[1-6]$/.test(tag)) return "title";
    if (tag === "input" || tag === "select" || tag === "textarea") return "field";
    if (tag === "form") return "form";
    if (tag === "nav") return "menu";
    if (/^(p|span|li|label|strong|em|b|i|small|blockquote|td|th|figcaption)$/.test(tag)) return "text";
    return "section";
  }
  function cssPath(el) {
    var parts = [];
    for (var n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 6; n = n.parentElement) {
      var tag = n.tagName.toLowerCase();
      if (n.id) { parts.unshift(tag + "#" + CSS.escape(n.id)); break; }
      var same = n.parentElement ? Array.prototype.filter.call(n.parentElement.children, function (c) { return c.tagName === n.tagName; }) : [];
      parts.unshift(tag + (same.length > 1 ? ":nth-of-type(" + (same.indexOf(n) + 1) + ")" : ""));
    }
    return parts.join(" > ");
  }
  function nearHeading(el) {
    for (var n = el; n && n !== document.body; n = n.parentElement) {
      var h = n.querySelector && n.querySelector("h1,h2,h3,h4");
      if (h && h !== el) return text(h).slice(0, 80);
    }
    return "";
  }
  function describe(el) {
    var html = el.outerHTML.replace(/\s+/g, " ");
    var inner = el.innerHTML ? el.innerHTML.replace(/\s+/g, " ") : "";
    if (html.length > 700) html = html.slice(0, html.length - inner.length - (el.tagName.length + 3)).slice(0, 400) + "…</" + el.tagName.toLowerCase() + ">";
    return {
      kind: kindOf(el),
      tag: el.tagName.toLowerCase(),
      text: (text(el) || label(el)).slice(0, 200),
      html: html.slice(0, 700),
      path: cssPath(el),
      src: el.currentSrc || el.getAttribute("src") || "",
      heading: nearHeading(el),
    };
  }
  function pick(x, y) {
    var el = document.elementFromPoint(x, y);
    if (!el || el === ed.host || el === document.documentElement || el === document.body) return null;
    return el;
  }
  function place(node, r) {
    node.style.left = r.left + "px"; node.style.top = r.top + "px";
    node.style.width = r.width + "px"; node.style.height = r.height + "px";
  }
  function drawHover(el) {
    if (!el) { ed.box.style.display = ed.chip.style.display = "none"; return; }
    var r = el.getBoundingClientRect();
    ed.box.style.display = ed.chip.style.display = "block";
    place(ed.box, r);
    ed.chip.textContent = tr("kind." + kindOf(el), kindOf(el));
    ed.chip.style.left = Math.max(2, r.left) + "px";
    ed.chip.style.top = (r.top > 22 ? r.top - 20 : r.bottom + 2) + "px";
  }
  function drawMarks() {
    if (!ed) return;
    ed.marks.forEach(function (m) {
      var r = m.el ? m.el.getBoundingClientRect() : { left: m.rect.x - scrollX, top: m.rect.y - scrollY, width: m.rect.w, height: m.rect.h };
      // Taken away from the page (🗑): no frame to draw.
      var gone = m.el && !r.width && !r.height;
      m.frame.style.display = m.pin.style.display = gone ? "none" : "";
      place(m.frame, r);
      m.pin.style.left = r.left + "px"; m.pin.style.top = r.top + "px";
    });
    drawSel();
  }
  function addMark(m) {
    m.frame = document.createElement("div"); m.frame.className = "mark";
    m.pin = document.createElement("div"); m.pin.className = "pin"; m.pin.textContent = String(m.n);
    ed.root.appendChild(m.frame); ed.root.appendChild(m.pin);
    ed.marks.push(m);
    drawMarks();
  }
  function closePop() {
    if (ed && ed.pop) { ed.pop.remove(); ed.pop = null; }
    if (ed && ed.editing) { ed.editing.el.contentEditable = ed.editing.was; ed.editing = null; }
    drawSel();
  }
  function button(label, cls, fn) {
    var b = document.createElement("button");
    b.textContent = label; b.title = label;
    if (cls) b.className = cls;
    b.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); fn(b); });
    return b;
  }
  function openPop(target, rect) {
    closePop();
    var info = target ? describe(target) : { kind: "area", tag: "", text: "", html: "", path: "", src: "", heading: "" };
    if (!target) {
      var inside = [];
      document.querySelectorAll("body *").forEach(function (n) {
        if (inside.length >= 8 || ed.host === n) return;
        var r = n.getBoundingClientRect();
        if (r.width < 8 || r.height < 8 || !visible(n)) return;
        // Mostly inside the frame (half of it or more), and not already counted through a larger part.
        var ix = Math.max(0, Math.min(r.right, rect.x - scrollX + rect.w) - Math.max(r.left, rect.x - scrollX));
        var iy = Math.max(0, Math.min(r.bottom, rect.y - scrollY + rect.h) - Math.max(r.top, rect.y - scrollY));
        if (ix * iy >= 0.5 * r.width * r.height && !inside.some(function (o) { return o.contains(n); })) inside.push(n);
      });
      if (!inside.length) { var mid = pick(rect.x - scrollX + rect.w / 2, rect.y - scrollY + rect.h / 2); if (mid) inside.push(mid); }
      info.inside = inside.map(function (n) { var d = describe(n); return d.kind + " <" + d.tag + "> " + JSON.stringify(d.text.slice(0, 60)) + " (" + d.path + ")"; });
      info.heading = inside[0] ? nearHeading(inside[0]) : "";
      info.area = Math.round(rect.w) + "x" + Math.round(rect.h) + " px at " + Math.round(rect.x) + "," + Math.round(rect.y) + " of the page";
    }
    var kind = target ? "change" : "add";
    var pop = document.createElement("div"); pop.className = "pop";
    var what = document.createElement("div"); what.className = "what";
    what.textContent = tr("kind." + info.kind, info.kind) + (info.text ? " · “" + info.text.slice(0, 50) + "”" : "");
    pop.appendChild(what);
    var kinds = document.createElement("div"); kinds.className = "kinds";
    var note = document.createElement("textarea");
    var setKind = function (k) {
      kind = k;
      Array.prototype.forEach.call(kinds.children, function (b) { b.classList.toggle("on", b.dataset.k === k); });
      note.placeholder = tr("ph." + k, "");
    };
    (target ? ["change", "add"] : ["change", "remove", "add"]).forEach(function (k) {
      // Moving: the next click on the page says where it goes (see startMove).
      var b = button(tr("k." + k, k), "", function () { if (k === "move") { closePop(); startMove(target, info); return; } setKind(k); note.focus(); });
      b.dataset.k = k; kinds.appendChild(b);
    });
    pop.appendChild(kinds);
    pop.appendChild(note);
    var row = document.createElement("div"); row.className = "row";
    var leaf = target && target.children.length === 0 && text(target).length > 1 && !/^(input|textarea|select|img)$/i.test(target.tagName);
    if (leaf) row.appendChild(button(tr("edittext", "Edit the text"), "grow", function () { closePop(); editText(target); }));
    else if (target && target.parentElement && target.parentElement !== document.body) row.appendChild(button(tr("parent", "Whole section"), "grow", function () { openPop(target.parentElement); }));
    row.appendChild(button(tr("cancel", "Cancel"), "", closePop));
    var commit = function (now) {
      var n = (ed.count = (ed.count || 0) + 1);
      var m = { id: "m" + n + "-" + Date.now(), n: n, kind: kind, note: note.value.trim(), el: target, rect: rect, url: location.pathname + location.search + location.hash };
      if (kind !== "remove" && !m.note) { note.focus(); note.style.borderColor = "#f59e0b"; return; }
      addMark(m);
      toApp({ type: "mark", now: now, mark: { id: m.id, n: n, kind: kind, note: m.note, url: m.url, target: info } });
      closePop();
    };
    // Straight to the AI that works on the site, or into the list sent later in one go.
    row.appendChild(button(tr("sendnow", "Send to the AI now"), "", function () { commit(true); }));
    row.appendChild(button(tr("ok", "Add to the list"), "go", function () { commit(false); }));
    pop.appendChild(row);
    ed.root.appendChild(pop);
    ed.pop = pop;
    setKind(kind);
    var r = target ? target.getBoundingClientRect() : { left: rect.x - scrollX, top: rect.y - scrollY, bottom: rect.y - scrollY + rect.h };
    var w = Math.min(300, innerWidth - 16);
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + "px";
    var h = pop.offsetHeight || 170;
    pop.style.top = (r.bottom + h + 8 < innerHeight ? r.bottom + 6 : Math.max(8, r.top - h - 6)) + "px";
    setTimeout(function () { note.focus(); }, 0);
  }
  // ---- moving an element: the next click says where (above or below another one); the page shows it at once
  function startMove(el, info) {
    ed.moving = { el: el, info: info, dest: null, where: "after" };
    ed.movingBox = document.createElement("div"); ed.movingBox.className = "moving";
    ed.drop = document.createElement("div"); ed.drop.className = "drop"; ed.drop.style.display = "none";
    ed.banner = document.createElement("div"); ed.banner.className = "banner"; ed.banner.textContent = tr("movehint", "Click where it goes: above or below another element. Esc to cancel.");
    ed.root.appendChild(ed.movingBox); ed.root.appendChild(ed.drop); ed.root.appendChild(ed.banner);
    place(ed.movingBox, el.getBoundingClientRect());
  }
  function endMove() {
    if (!ed || !ed.moving) return;
    [ed.movingBox, ed.drop, ed.banner].forEach(function (n) { if (n) n.remove(); });
    ed.moving = null;
  }
  function moveTarget(x, y, moving) {
    var el = pick(x, y);
    // Not into itself, and not on the page's whole body.
    while (el && moving && (moving === el || moving.contains(el))) el = el.parentElement;
    if (!el || el === document.body || el === document.documentElement || el.contains(moving)) return null;
    var r = el.getBoundingClientRect();
    return { el: el, where: y < r.top + r.height / 2 ? "before" : "after", rect: r };
  }
  function drawDrop(t) {
    if (!t) { ed.drop.style.display = "none"; return; }
    ed.drop.style.display = "block";
    ed.drop.style.left = t.rect.left + "px"; ed.drop.style.width = Math.max(20, t.rect.width) + "px";
    ed.drop.style.top = (t.where === "before" ? t.rect.top : t.rect.bottom) + "px";
  }
  function finishMove(t) {
    var mv = ed.moving;
    endMove();
    if (!t) return;
    moveTo(mv.el, mv.info, t);
  }
  /** Moves an element above or below another one, at once in the page, and lists it for the AI (undoable). */
  function moveTo(el, info, t) {
    var dest = describe(t.el);
    var parent = el.parentNode, next = el.nextSibling;
    try { t.el.parentNode.insertBefore(el, t.where === "before" ? t.el : t.el.nextSibling); } catch (e) { return; }
    newMark("move", el, info, { dest: dest, where: t.where }, function () { try { parent.insertBefore(el, next); } catch (e) {} });
  }

  function editText(el) {
    var before = text(el);
    var info = describe(el);
    ed.editing = { el: el, was: el.contentEditable };
    el.contentEditable = "true";
    el.focus();
    try { var range = document.createRange(); range.selectNodeContents(el); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); } catch (e) {}
    var pop = document.createElement("div"); pop.className = "pop";
    var hint = document.createElement("div"); hint.className = "hint"; hint.textContent = tr("texthint", "Type the new text, then Done.");
    pop.appendChild(hint);
    var row = document.createElement("div"); row.className = "row";
    row.appendChild(button(tr("cancel", "Cancel"), "", function () { el.textContent = before; closePop(); }));
    var done = function () {
      var after = text(el);
      closePop();
      if (after && after !== before) toApp({ type: "text", old: before, new: after, target: info, url: location.pathname + location.search + location.hash });
    };
    row.appendChild(button(tr("done", "Done"), "go", done));
    pop.appendChild(row);
    ed.root.appendChild(pop);
    ed.pop = pop;
    ed.done = done;
    var r = el.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - 308)) + "px";
    pop.style.top = (r.bottom + 90 < innerHeight ? r.bottom + 6 : Math.max(8, r.top - 90)) + "px";
  }
  function ours(e) { return ed && (e.target === ed.host || (ed.host.contains && ed.host.contains(e.target))); }
  function inEditing(e) { return ed && ed.editing && ed.editing.el.contains(e.target); }
  var stop = function (e) {
    if (!ed || ours(e) || inEditing(e)) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
  };
  // A finger keeps scrolling the page: the site does not see the touch, but the page still scrolls.
  var hush = function (e) { if (ed && !ours(e) && !inEditing(e)) { e.stopPropagation(); e.stopImmediatePropagation(); } };

  // ---- select, drag, resize, remove (owner's request, 2026-11-29: drag and change things as in a visual editor)
  // A click selects an element: a frame, a small bar (✥ drag, ✏️ text, 🗑 remove, ⬆ whole section, 💬 ask the
  // AI) and a corner to resize. Each change shows at once in the page and goes to the app's list; removing it
  // from the list (or Ctrl+Z) puts the page back.
  function leafText(el) { return !!el && el.children.length === 0 && text(el).length > 1 && !/^(input|textarea|select|img)$/i.test(el.tagName); }
  function here() { return location.pathname + location.search + location.hash; }
  function newMark(kind, el, info, extra, undo) {
    var n = (ed.count = (ed.count || 0) + 1);
    var m = { id: "m" + n + "-" + Date.now(), n: n, kind: kind, note: "", el: el, url: here() };
    addMark(m);
    if (undo) { ed.undos[m.id] = undo; ed.order.push(m.id); }
    var msg = { id: m.id, n: n, kind: kind, note: "", url: m.url, target: info };
    for (var k in extra) msg[k] = extra[k];
    toApp({ type: "mark", mark: msg });
    return m;
  }
  function undoMark(id) {
    if (ed.undos[id]) { try { ed.undos[id](); } catch (e) {} delete ed.undos[id]; }
    ed.order = ed.order.filter(function (x) { return x !== id; });
    ed.marks = ed.marks.filter(function (k) { if (k.id !== id) return true; k.frame.remove(); k.pin.remove(); return false; });
    drawMarks();
  }
  function select(el) {
    ed.sel = el && el !== document.body && el !== document.documentElement ? el : null;
    drawHover(null);
    drawSel();
  }
  function drawSel() {
    if (!ed || !ed.selBox) return;
    var el = ed.sel;
    var show = !!el && document.documentElement.contains(el) && !ed.pop && !ed.drag && !ed.moving;
    var r = show ? el.getBoundingClientRect() : null;
    if (r && !r.width && !r.height) show = false;
    ed.selBox.style.display = ed.tools.style.display = ed.grip.style.display = show ? "" : "none";
    if (!show) return;
    place(ed.selBox, r);
    ed.textBtn.style.display = leafText(el) ? "" : "none";
    ed.parentBtn.style.display = el.parentElement && el.parentElement !== document.body ? "" : "none";
    ed.tools.style.display = "flex";
    var tw = ed.tools.offsetWidth || 220, th = ed.tools.offsetHeight || 40;
    ed.tools.style.left = Math.max(4, Math.min(r.left, innerWidth - tw - 4)) + "px";
    ed.tools.style.top = (r.top > th + 10 ? r.top - th - 6 : Math.min(innerHeight - th - 4, r.bottom + 8)) + "px";
    ed.grip.style.left = Math.min(r.right, innerWidth - 12) + "px";
    ed.grip.style.top = Math.min(r.bottom, innerHeight - 12) + "px";
  }
  function removeSel() {
    var el = ed.sel;
    if (!el) return;
    var info = describe(el), was = el.style.display;
    el.style.display = "none";
    select(null);
    newMark("remove", el, info, {}, function () { el.style.display = was; });
  }
  // Dragging: the ✥ of the bar (mouse, finger, pen), or the selected element itself with a mouse.
  function startDrag(x, y) {
    var el = ed.sel;
    if (!el) return;
    var r = el.getBoundingClientRect();
    ed.drag = { el: el, info: describe(el), dx: x - r.left, dy: y - r.top, w: r.width, h: r.height, t: null };
    ed.ghost = document.createElement("div"); ed.ghost.className = "ghost";
    ed.drop = document.createElement("div"); ed.drop.className = "drop"; ed.drop.style.display = "none";
    ed.banner = document.createElement("div"); ed.banner.className = "banner"; ed.banner.textContent = tr("draghint", "Drop it where it goes: the orange line shows the place.");
    ed.root.appendChild(ed.ghost); ed.root.appendChild(ed.drop); ed.root.appendChild(ed.banner);
    place(ed.ghost, r);
    drawSel();
  }
  function dragMove(e) {
    var d = ed.drag;
    place(ed.ghost, { left: e.clientX - d.dx, top: e.clientY - d.dy, width: Math.min(d.w, innerWidth), height: Math.min(d.h, innerHeight / 2) });
    d.t = moveTarget(e.clientX, e.clientY, d.el);
    drawDrop(d.t);
    // Near the top or the bottom the page scrolls, to drop it further away.
    if (e.clientY < 40) scrollBy(0, -14); else if (e.clientY > innerHeight - 40) scrollBy(0, 14);
  }
  function dragEnd() {
    var d = ed.drag;
    [ed.ghost, ed.drop, ed.banner].forEach(function (n) { if (n) n.remove(); });
    ed.drag = null;
    if (d.t) moveTo(d.el, d.info, d.t);
    select(d.el);
  }
  // Resizing: the corner of the frame. Images keep their proportions.
  function startResize(e) {
    var el = ed.sel;
    if (!el) return;
    var r = el.getBoundingClientRect();
    ed.resize = { el: el, info: describe(el), x: e.clientX, y: e.clientY, w0: r.width, h0: r.height, was: { w: el.style.width, h: el.style.height, mw: el.style.maxWidth }, img: /^(img|video|svg|picture|canvas)$/i.test(el.tagName) };
    ed.size = document.createElement("div"); ed.size.className = "size"; ed.root.appendChild(ed.size);
  }
  function resizeMove(e) {
    var z = ed.resize;
    var w = Math.max(16, Math.round(z.w0 + e.clientX - z.x)), h = Math.max(12, Math.round(z.h0 + e.clientY - z.y));
    z.el.style.maxWidth = "none";
    z.el.style.width = w + "px";
    if (z.img) z.el.style.height = "auto"; else z.el.style.height = h + "px";
    var r = z.el.getBoundingClientRect();
    z.w = Math.round(r.width); z.h = Math.round(r.height);
    ed.size.textContent = z.w + " × " + z.h;
    ed.size.style.left = (r.right + 8 < innerWidth - 60 ? r.right + 8 : r.right - 70) + "px"; ed.size.style.top = Math.max(4, r.bottom - 20) + "px";
    drawSel();
  }
  function resizeEnd() {
    var z = ed.resize;
    ed.resize = null;
    if (ed.size) { ed.size.remove(); ed.size = null; }
    if (!z.w || (Math.abs(z.w - z.w0) < 3 && Math.abs(z.h - z.h0) < 3)) { z.el.style.width = z.was.w; z.el.style.height = z.was.h; z.el.style.maxWidth = z.was.mw; drawSel(); return; }
    newMark("resize", z.el, z.info, { size: { w: z.w, h: z.h, w0: Math.round(z.w0), h0: Math.round(z.h0) } }, function () { z.el.style.width = z.was.w; z.el.style.height = z.was.h; z.el.style.maxWidth = z.was.mw; });
    drawSel();
  }
  function grab(node, fn) {
    node.addEventListener("pointerdown", function (e) {
      e.preventDefault(); e.stopPropagation();
      try { node.setPointerCapture(e.pointerId); } catch (err) {}
      fn(e);
    });
  }

  function onDown(e) {
    if (!ed || ours(e) || inEditing(e) || e.button !== 0) return;
    stop(e);
    // Stopping the press also stops the frame from taking the keyboard: taken here, for Delete and Ctrl+Z.
    try { window.focus(); } catch (err) {}
    if (ed.moving) { ed.ignoreUp = true; finishMove(moveTarget(e.clientX, e.clientY, ed.moving.el)); return; }
    if (ed.pop) { if (ed.editing && ed.done) ed.done(); else closePop(); ed.ignoreUp = true; return; }
    // On the selected element with a mouse: a drag moves it, a click edits its text.
    if (ed.sel && ed.sel.contains(e.target) && e.pointerType === "mouse") { ed.press = { x: e.clientX, y: e.clientY }; return; }
    ed.down = { x: e.clientX, y: e.clientY, touch: e.pointerType !== "mouse" };
  }
  function onMove(e) {
    if (!ed) return;
    if (ed.drag) { dragMove(e); return; }
    if (ed.resize) { resizeMove(e); return; }
    if (ours(e)) return;
    if (ed.moving) { drawDrop(moveTarget(e.clientX, e.clientY, ed.moving.el)); return; }
    if (ed.press) {
      if (Math.abs(e.clientX - ed.press.x) + Math.abs(e.clientY - ed.press.y) > 6) { var p = ed.press; ed.press = null; startDrag(p.x, p.y); dragMove(e); }
      return;
    }
    if (ed.down) {
      // A finger moving scrolls the page: framing an area is for the mouse.
      if (ed.down.touch) return;
      var dx = e.clientX - ed.down.x, dy = e.clientY - ed.down.y;
      if (ed.dragging || Math.abs(dx) + Math.abs(dy) > 8) {
        ed.dragging = true;
        drawHover(null);
        ed.rect.style.display = "block";
        place(ed.rect, { left: Math.min(e.clientX, ed.down.x), top: Math.min(e.clientY, ed.down.y), width: Math.abs(dx), height: Math.abs(dy) });
      }
      return;
    }
    if (!ed.pop && e.pointerType === "mouse") { var h = pick(e.clientX, e.clientY); drawHover(h === ed.sel ? null : h); }
  }
  function onUp(e) {
    if (!ed) return;
    if (ed.drag) { stop(e); dragEnd(); return; }
    if (ed.resize) { stop(e); resizeEnd(); return; }
    if (ours(e) || inEditing(e)) return;
    stop(e);
    if (ed.ignoreUp) { ed.ignoreUp = false; ed.down = null; return; }
    if (ed.press) { ed.press = null; if (leafText(ed.sel)) { var s = ed.sel; select(null); editText(s); } return; }
    var d = ed.down; ed.down = null;
    if (!d) return;
    if (ed.dragging) {
      ed.dragging = false;
      ed.rect.style.display = "none";
      var x = Math.min(e.clientX, d.x), y = Math.min(e.clientY, d.y);
      select(null);
      openPop(null, { x: x + scrollX, y: y + scrollY, w: Math.abs(e.clientX - d.x), h: Math.abs(e.clientY - d.y) });
      return;
    }
    var el = pick(e.clientX, e.clientY);
    // A tap on the selected text edits it; elsewhere it selects.
    if (el && el === ed.sel && leafText(el)) { select(null); editText(el); return; }
    select(el);
  }
  function onCancel() { if (ed) { ed.down = null; ed.press = null; } }
  function onDbl(e) {
    if (!ed || ours(e) || inEditing(e)) return;
    stop(e);
    var el = pick(e.clientX, e.clientY);
    if (leafText(el)) { closePop(); select(null); editText(el); }
  }
  function onKey(e) {
    if (!ed) return;
    // Typing in the note: the site's own shortcuts must not see it.
    if (ours(e) && e.key !== "Escape") { e.stopPropagation(); return; }
    if (ed.editing) {
      if (e.key === "Escape") { e.preventDefault(); ed.editing.el.blur(); closePop(); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ed.done && ed.done(); }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && ed.order.length) {
      e.preventDefault(); e.stopPropagation();
      var id = ed.order[ed.order.length - 1];
      undoMark(id);
      toApp({ type: "unmark", id: id });
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && ed.sel && !ed.pop) { e.preventDefault(); e.stopPropagation(); removeSel(); return; }
    if (e.key === "Escape" && ed.moving) { e.preventDefault(); endMove(); return; }
    if (e.key === "Escape") { e.preventDefault(); if (ed.pop) closePop(); else if (ed.sel) select(null); else toApp({ type: "exit" }); return; }
  }
  var EVENTS = { keyup: function (e) { if (ours(e)) e.stopPropagation(); }, keypress: function (e) { if (ours(e)) e.stopPropagation(); }, pointerdown: onDown, mousedown: stop, pointermove: onMove, pointerup: onUp, pointercancel: onCancel, mouseup: stop, click: stop, dblclick: onDbl, submit: stop, touchstart: hush, touchend: hush, contextmenu: stop, keydown: onKey };
  function editOn(texts) {
    if (ed) { ed.t = texts; return; }
    var host = document.createElement("bitpull-edit");
    host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block";
    var root = host.attachShadow ? host.attachShadow({ mode: "closed" }) : host;
    var style = document.createElement("style"); style.textContent = EDIT_CSS; root.appendChild(style);
    ed = { t: texts, host: host, root: root, marks: [], pop: null, sel: null, undos: {}, order: [] };
    ["box", "chip", "rect", "sel", "tools", "grip"].forEach(function (c) { var d = document.createElement("div"); d.className = c; d.style.display = "none"; root.appendChild(d); ed[c === "sel" ? "selBox" : c] = d; });
    var dragBtn = button("✥", "drag", function () {});
    dragBtn.title = tr("tb.drag", "Drag to move it");
    grab(dragBtn, function (e) { startDrag(e.clientX, e.clientY); });
    ed.textBtn = button("✏️ " + tr("tb.text", "Text"), "", function () { var s = ed.sel; select(null); editText(s); });
    var delBtn = button("🗑", "", removeSel); delBtn.title = tr("tb.remove", "Remove");
    ed.parentBtn = button("⬆", "", function () { if (ed.sel && ed.sel.parentElement) select(ed.sel.parentElement); }); ed.parentBtn.title = tr("tb.parent", "Whole section");
    var askBtn = button("💬 " + tr("tb.ask", "Ask the AI"), "", function () { var s = ed.sel; openPop(s); });
    var offBtn = button("✕", "", function () { select(null); }); offBtn.title = tr("tb.close", "Deselect");
    [dragBtn, ed.textBtn, delBtn, ed.parentBtn, askBtn, offBtn].forEach(function (b) { ed.tools.appendChild(b); });
    ed.grip.title = tr("resize", "Drag the corner to resize");
    grab(ed.grip, startResize);
    document.documentElement.appendChild(host);
    Object.keys(EVENTS).forEach(function (k) { window.addEventListener(k, EVENTS[k], true); });
    window.addEventListener("scroll", drawMarks, true);
    window.addEventListener("resize", drawMarks);
    document.documentElement.style.cursor = "crosshair";
  }
  function editOff() {
    if (!ed) return;
    endMove();
    if (ed.drag) dragEnd();
    if (ed.resize) resizeEnd();
    closePop();
    Object.keys(EVENTS).forEach(function (k) { window.removeEventListener(k, EVENTS[k], true); });
    window.removeEventListener("scroll", drawMarks, true);
    window.removeEventListener("resize", drawMarks);
    ed.host.remove();
    document.documentElement.style.cursor = "";
    ed = null;
  }
  window.addEventListener("message", function (e) {
    // Only the app's window, which holds this page, can turn this on.
    if (e.source !== window.parent || window.parent === window || !e.data || e.data.__bitpull !== "edit") return;
    var m = e.data;
    if (m.on === true) editOn(m.texts || {});
    else if (m.on === false) editOff();
    if (ed && m.remove) undoMark(m.remove);
    if (ed && m.clear) {
      // "Clear" throws the changes away: the page goes back. Sent to the AI: the page keeps them until it reloads.
      if (!m.keep) ed.order.slice().reverse().forEach(function (id) { try { ed.undos[id](); } catch (e) {} });
      ed.undos = {}; ed.order = [];
      ed.marks.forEach(function (k) { k.frame.remove(); k.pin.remove(); }); ed.marks = []; ed.count = 0;
      drawSel();
    }
    if (ed && typeof m.count === "number") ed.count = m.count;
  });
  if (window.parent !== window) toApp({ type: "ready" });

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
