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
      // In the app, from its local proxy; in the browser (Crea con BitPull), from BitPull's site.
      s.src = cfg.capture || "/__bitpull__/html-to-image.js";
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
    ".size{position:fixed;pointer-events:none;background:#92400e;color:#fff;font-size:11px;padding:2px 6px;border-radius:4px}" +
    ".tools{flex-direction:column;align-items:stretch}.tools .btns{display:flex;gap:2px}" +
    ".crumbs{display:flex;flex-wrap:wrap;gap:2px;align-items:center;border-top:1px solid #1e293b;margin-top:3px;padding-top:3px;max-width:420px}" +
    ".crumbs button{min-height:24px;min-width:0;padding:2px 7px;font-size:11px;color:#94a3b8;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
    ".crumbs button.on{background:#92400e;border-color:#f59e0b;color:#fff}.crumbs .gt{color:#475569;font-size:11px}" +
    ".chip .dim{opacity:.75;margin-left:6px}" +
    ".help{position:fixed;left:50%;bottom:12px;transform:translateX(-50%);pointer-events:auto;display:flex;gap:8px;align-items:center;max-width:calc(100vw - 24px);background:#0f172a;color:#e2e8f0;border:1px solid #22d3ee;border-radius:10px;padding:7px 8px 7px 12px;font-size:12px;box-shadow:0 6px 24px rgba(0,0,0,.45)}" +
    ".help button{padding:2px 8px}" +
    ".draw{position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:auto;cursor:crosshair;touch-action:none}" +
    ".drawbar{position:fixed;left:50%;top:8px;transform:translateX(-50%);pointer-events:auto;max-width:calc(100vw - 16px);background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:10px;padding:5px;box-shadow:0 8px 30px rgba(0,0,0,.45);font-size:13px;transition:opacity .15s}" +
    ".drawbar{width:max-content}.drawbar .tools2 button{white-space:nowrap}.drawbar.placed{transform:none}.drawbar.fade{opacity:.2;pointer-events:none}.drawbar.open .nx{display:none}" +
    ".drawbar .more{display:none;margin-top:6px}.drawbar.open .more{display:block}" +
    ".drawbar .hold{cursor:grab;touch-action:none;color:#64748b;padding:4px 3px;font-size:14px;user-select:none;line-height:1}.drawbar .hold:active{cursor:grabbing}" +
    ".drawbar .tools2{display:flex;gap:4px;align-items:center;flex-wrap:wrap}.drawbar .sep{width:1px;height:22px;background:#334155;margin:0 3px}" +
    ".drawbar .sw{width:24px;height:24px;min-width:24px;padding:0;border-radius:50%;border:2px solid #334155}.drawbar .sw.on{border-color:#fff;box-shadow:0 0 0 2px #22d3ee}" +
    ".drawbar .dh{color:#94a3b8;font-size:12px;margin-top:4px;padding:0 4px}.drawbar .dh.warn{color:#f59e0b}" +
    ".drawbar textarea{min-height:44px}.drawbar.low{top:auto;bottom:8px}";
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
  // What a click means, as a person sees it: the text, the button, the picture, the card. Not the bold word
  // inside a sentence, not a path inside an icon, not an empty layer laid over the page.
  var INLINE = /^(span|strong|em|b|i|u|small|mark|abbr|code|sup|sub|s|del|ins|time|q|cite|font|br|wbr)$/i;
  function emptyLayer(el) {
    var cs = getComputedStyle(el);
    if (cs.position !== "absolute" && cs.position !== "fixed") return false;
    if (text(el) || el.querySelector("img,svg,video,canvas,picture,input,button,select,textarea")) return false;
    var clear = /^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor) && cs.backgroundImage === "none";
    return clear && !parseFloat(cs.borderTopWidth) && !parseFloat(cs.borderLeftWidth);
  }
  function meaningful(el) {
    // A part of a drawing (an icon's path): the whole drawing.
    if (el instanceof SVGElement && el.tagName.toLowerCase() !== "svg" && el.ownerSVGElement) el = el.ownerSVGElement;
    // A word in bold or a small piece of a text: the whole text, the link or the button it is in.
    for (var n = el; n && n.parentElement && n.parentElement !== document.body; n = n.parentElement) {
      if (/^(a|button|label|summary)$/i.test(n.tagName) || n.getAttribute("role") === "button") { el = n; break; }
      if (!INLINE.test(n.tagName)) break;
      el = n.parentElement;
    }
    // Too small to mean something by itself (a line, a dot): what holds it.
    var r = el.getBoundingClientRect();
    if ((r.width < 6 || r.height < 6) && el.parentElement && el.parentElement !== document.body) el = el.parentElement;
    return el;
  }
  function pick(x, y) {
    var all = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!el || el === ed.host || el === document.documentElement || el === document.body) return null;
      if (emptyLayer(el)) continue;
      return meaningful(el);
    }
    return null;
  }
  /** The same place on the screen as its only content: one of the two is enough (wrappers). */
  function sameBox(a, b) {
    var x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
    return Math.abs(x.left - y.left) < 2 && Math.abs(x.top - y.top) < 2 && Math.abs(x.width - y.width) < 2 && Math.abs(x.height - y.height) < 2;
  }
  function shown(el) { var r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && visible(el); }
  /** The larger part around it (↑), skipping wrappers that look the same. */
  function outer(el) {
    var p = el && el.parentElement;
    while (p && p !== document.body && sameBox(p, el) && p.parentElement && p.parentElement !== document.body) p = p.parentElement;
    return p && p !== document.body && p !== document.documentElement ? p : null;
  }
  /** The first part inside it (↓), skipping wrappers that look the same. */
  function inner(el) {
    var c = el && Array.prototype.find.call(el.children, shown);
    while (c && sameBox(c, el)) { var d = Array.prototype.find.call(c.children, shown); if (!d) break; c = d; }
    return c || null;
  }
  /** The part beside it (← →), among those shown. */
  function sibling(el, dir) {
    for (var n = dir < 0 ? el.previousElementSibling : el.nextElementSibling; n; n = dir < 0 ? n.previousElementSibling : n.nextElementSibling) if (shown(n)) return n;
    return null;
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
    var words = text(el);
    ed.chip.textContent = tr("kind." + kindOf(el), kindOf(el)) + (words ? " · “" + (words.length > 28 ? words.slice(0, 27) + "…" : words) + "”" : "");
    var dim = document.createElement("span"); dim.className = "dim"; dim.textContent = Math.round(r.width) + "×" + Math.round(r.height);
    ed.chip.appendChild(dim);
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
  /** What a framed area of the page (page coordinates) holds: the parts mostly inside it, the heading near them. */
  function areaInfo(rect) {
    var info = { kind: "area", tag: "", text: "", html: "", path: "", src: "", heading: "" };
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
    return info;
  }
  function openPop(target, rect) {
    closePop();
    var info = target ? describe(target) : areaInfo(rect);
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
    var leaf = leafText(target);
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

  // ---- another picture in place of one: the person picks the file, the page shows it, the app puts it in the project
  function pictureOf(el) {
    if (!el) return null;
    if (el.tagName === "IMG") return el;
    var all = el.querySelectorAll ? el.querySelectorAll("img") : [];
    return all.length === 1 ? all[0] : null;
  }
  function pickPicture(sel) {
    var img = pictureOf(sel);
    if (!img) return;
    var input = document.createElement("input");
    input.type = "file"; input.accept = ".png,.jpg,.jpeg,.gif,.webp,.avif,.svg"; input.style.display = "none";
    input.onchange = function () {
      var f = input.files && input.files[0];
      input.remove();
      if (!f || !ed) return;
      // Several sizes of the same picture (srcset, picture): the code has more than one name to change.
      var many = !!(img.getAttribute("srcset") || (img.parentElement && img.parentElement.tagName === "PICTURE"));
      toApp({ type: "image", file: f, src: img.getAttribute("src") || "", many: many, target: describe(img), url: location.pathname + location.search + location.hash });
      img.removeAttribute("srcset");
      try { img.src = URL.createObjectURL(f); } catch (e) {}
    };
    ed.root.appendChild(input);
    input.click();
  }
  function editText(el) {
    var before = text(el), html = el.innerHTML;
    var info = describe(el);
    ed.editing = { el: el, was: el.contentEditable };
    el.contentEditable = "true";
    el.focus();
    try { var range = document.createRange(); range.selectNodeContents(el); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(range); } catch (e) {}
    var pop = document.createElement("div"); pop.className = "pop";
    var hint = document.createElement("div"); hint.className = "hint"; hint.textContent = tr("texthint", "Type the new text, then Done.");
    pop.appendChild(hint);
    var row = document.createElement("div"); row.className = "row";
    row.appendChild(button(tr("cancel", "Cancel"), "", function () { el.innerHTML = html; closePop(); }));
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
  // ---- drawing on the page (owner's request, 2026-12-01): circles, arrows and boxes, with a note, for the AI.
  // The drawing sticks to the page while it scrolls; when it is added, a picture of the page with the drawing
  // on it goes to the app with the parts it covers and what each arrow points at.
  var DRAW_COLORS = ["#ef4444", "#f59e0b", "#22d3ee"];
  function startDraw() {
    if (!ed || ed.draw) return;
    endMove(); closePop(); select(null);
    if (ed.help) { ed.help.remove(); ed.help = null; }
    var cv = document.createElement("canvas"); cv.className = "draw";
    var bar = document.createElement("div"); bar.className = "drawbar";
    var d = ed.draw = { canvas: cv, bar: bar, tool: "pen", color: DRAW_COLORS[0], shapes: [], cur: null };
    var row = document.createElement("div"); row.className = "tools2";
    // The bar is small and can be dragged anywhere by its handle; it fades while a mark is drawn under it.
    var grip = document.createElement("span"); grip.className = "hold"; grip.textContent = "⠿"; grip.title = tr("draw.move", "Drag to move this bar");
    row.appendChild(grip);
    var tools = [["pen", "✏️ " + tr("draw.pen", "Pen")], ["arrow", "➚ " + tr("draw.arrow", "Arrow")], ["box", "▭ " + tr("draw.box", "Box")]];
    var toolBtns = tools.map(function (x) {
      var b = button(x[1], "", function () { d.tool = x[0]; toolBtns.forEach(function (o) { o.classList.toggle("on", o === b); }); });
      if (x[0] === d.tool) b.classList.add("on");
      row.appendChild(b);
      return b;
    });
    var sep = document.createElement("span"); sep.className = "sep"; row.appendChild(sep);
    var sws = DRAW_COLORS.map(function (c) {
      var b = button("", "sw", function () { d.color = c; sws.forEach(function (o) { o.classList.toggle("on", o === b); }); });
      b.style.background = c; b.title = tr("draw.color", "Colour");
      if (c === d.color) b.classList.add("on");
      row.appendChild(b);
      return b;
    });
    var undo = button("↶", "", function () { d.shapes.pop(); paint(); }); undo.title = tr("draw.undo", "Undo the last mark");
    row.appendChild(undo);
    var sep2 = document.createElement("span"); sep2.className = "sep"; row.appendChild(sep2);
    // "Done": the note and the sending buttons open only now, so the bar stays small while drawing.
    var next = button("✓ " + tr("draw.next", "Done"), "go nx", function () {
      if (!d.shapes.length) { hint.hidden = false; hint.classList.add("warn"); return; }
      bar.classList.add("open"); hint.hidden = true; keepIn(); note.focus();
    });
    row.appendChild(next);
    var off = button("✕", "", function () { endDraw(); }); off.title = tr("cancel", "Cancel");
    row.appendChild(off);
    var hint = document.createElement("div"); hint.className = "dh"; hint.textContent = tr("draw.hint", "Draw on the page: circle, arrow or box. Then say what to change.");
    d.hint = hint;
    var more = document.createElement("div"); more.className = "more";
    var note = document.createElement("textarea"); note.placeholder = tr("draw.note", "What should the AI do here?");
    d.note = note;
    var btns = document.createElement("div"); btns.className = "row";
    btns.appendChild(button(tr("cancel", "Cancel"), "grow", function () { endDraw(); }));
    btns.appendChild(button(tr("sendnow", "Send to the AI now"), "", function () { commitDraw(true); }));
    btns.appendChild(button(tr("ok", "Add to the list"), "go", function () { commitDraw(false); }));
    more.appendChild(note); more.appendChild(btns);
    bar.appendChild(row); bar.appendChild(hint); bar.appendChild(more);
    // Where the person put it last time stays, while editing this page.
    var keepIn = function () {
      if (!bar.classList.contains("placed")) return;
      var r = bar.getBoundingClientRect();
      bar.style.left = Math.max(4, Math.min(r.left, innerWidth - r.width - 4)) + "px";
      bar.style.top = Math.max(4, Math.min(r.top, innerHeight - r.height - 4)) + "px";
      ed.drawPos = { left: bar.style.left, top: bar.style.top };
    };
    if (ed.drawPos) { bar.classList.add("placed"); bar.style.left = ed.drawPos.left; bar.style.top = ed.drawPos.top; }
    grip.addEventListener("pointerdown", function (e) {
      e.preventDefault(); e.stopPropagation();
      try { grip.setPointerCapture(e.pointerId); } catch (err) {}
      var r = bar.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      bar.classList.add("placed"); bar.classList.remove("low");
      var move = function (ev) { bar.style.left = ev.clientX - dx + "px"; bar.style.top = ev.clientY - dy + "px"; keepIn(); };
      move(e);
      var stopIt = function () { grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", stopIt); grip.removeEventListener("pointercancel", stopIt); };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", stopIt);
      grip.addEventListener("pointercancel", stopIt);
    });
    ed.root.appendChild(cv); ed.root.appendChild(bar);
    var at = function (e) { return [e.clientX + scrollX, e.clientY + scrollY]; };
    cv.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
      d.cur = { tool: d.tool, color: d.color, pts: [at(e), at(e)] };
      // While a mark is drawn the bar fades and lets it pass under; starting right next to a bar that was not
      // moved by hand sends it to the other edge.
      var br = bar.getBoundingClientRect();
      if (!bar.classList.contains("placed") && e.clientY >= br.top - 30 && e.clientY <= br.bottom + 30) bar.classList.toggle("low");
      bar.classList.add("fade");
      if (d.tool === "pen") d.cur.pts.pop();
    });
    cv.addEventListener("pointermove", function (e) {
      if (!d.cur) return;
      if (d.cur.tool === "pen") d.cur.pts.push(at(e)); else d.cur.pts[1] = at(e);
      paint();
    });
    var up = function () {
      var c = d.cur; d.cur = null;
      bar.classList.remove("fade");
      if (!c) return;
      var a = c.pts[0], b = c.pts[c.pts.length - 1];
      if (c.pts.length > 1 && (c.tool === "pen" || Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) > 8)) d.shapes.push(c);
      hint.classList.remove("warn");
      if (d.shapes.length) hint.hidden = true;
      paint();
    };
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
    d.onScroll = paint;
    window.addEventListener("scroll", paint, true);
    window.addEventListener("resize", paint);
    paint();
    toApp({ type: "draw", on: true });
  }
  function strokes(ctx, shapes, dx, dy, k) {
    shapes.forEach(function (sh) {
      ctx.strokeStyle = sh.color; ctx.fillStyle = sh.color;
      ctx.lineWidth = 4 * k; ctx.lineCap = "round"; ctx.lineJoin = "round";
      var p = sh.pts.map(function (q) { return [(q[0] - dx) * k, (q[1] - dy) * k]; });
      ctx.beginPath();
      if (sh.tool === "box") ctx.rect(Math.min(p[0][0], p[1][0]), Math.min(p[0][1], p[1][1]), Math.abs(p[1][0] - p[0][0]), Math.abs(p[1][1] - p[0][1]));
      else p.forEach(function (q, i) { if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
      ctx.stroke();
      if (sh.tool === "arrow") {
        var a = p[0], b = p[1], ang = Math.atan2(b[1] - a[1], b[0] - a[0]), L = 16 * k;
        ctx.beginPath();
        ctx.moveTo(b[0], b[1]);
        ctx.lineTo(b[0] - L * Math.cos(ang - 0.45), b[1] - L * Math.sin(ang - 0.45));
        ctx.lineTo(b[0] - L * Math.cos(ang + 0.45), b[1] - L * Math.sin(ang + 0.45));
        ctx.closePath(); ctx.fill();
      }
    });
  }
  function paint() {
    var d = ed && ed.draw;
    if (!d) return;
    var cv = d.canvas, r = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(innerWidth * r) || cv.height !== Math.round(innerHeight * r)) { cv.width = Math.round(innerWidth * r); cv.height = Math.round(innerHeight * r); }
    var ctx = cv.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    strokes(ctx, d.cur ? d.shapes.concat([d.cur]) : d.shapes, scrollX, scrollY, r);
  }
  function endDraw() {
    var d = ed && ed.draw;
    if (!d) return;
    window.removeEventListener("scroll", paint, true);
    window.removeEventListener("resize", paint);
    d.canvas.remove(); d.bar.remove();
    ed.draw = null;
    toApp({ type: "draw", on: false });
  }
  /** In words, for the AI: each mark, and what an arrow starts from and points at. */
  function shapeWords(sh) {
    var at = function (q) { var el = pick(q[0] - scrollX, q[1] - scrollY); if (!el) return "an empty place"; var g = describe(el); return g.kind + " <" + g.tag + "> " + JSON.stringify(g.text.slice(0, 50)) + " (" + g.path + ")"; };
    var xs = sh.pts.map(function (q) { return q[0]; }), ys = sh.pts.map(function (q) { return q[1]; });
    var box = Math.round(Math.max.apply(null, xs) - Math.min.apply(null, xs)) + "x" + Math.round(Math.max.apply(null, ys) - Math.min.apply(null, ys)) + " px at " + Math.round(Math.min.apply(null, xs)) + "," + Math.round(Math.min.apply(null, ys));
    if (sh.tool === "arrow") return "an arrow from " + at(sh.pts[0]) + " pointing at " + at(sh.pts[1]);
    var r = { x: Math.min.apply(null, xs), y: Math.min.apply(null, ys) };
    r.w = Math.max.apply(null, xs) - r.x; r.h = Math.max.apply(null, ys) - r.y;
    var inside = areaInfo(r).inside.slice(0, 3);
    return (sh.tool === "box" ? "a box around " : "a hand-drawn line or circle around ") + box + " of the page" + (inside.length ? ", over: " + inside.join("; ") : "");
  }
  function picture(shapes) {
    var w = Math.min(innerWidth, 1600), h = Math.min(innerHeight, 2000), k = Math.min(1, 1280 / w);
    var bg = [document.body, document.documentElement].map(function (n) { return n && getComputedStyle(n).backgroundColor; }).filter(function (c) { return c && c !== "transparent" && !/rgba\(.*,\s*0\)$/.test(c); })[0] || "#ffffff";
    var sx = scrollX, sy = scrollY;
    return loadCapture().then(function (lib) {
      return lib.toJpeg(document.documentElement, {
        quality: 0.8, pixelRatio: 1, backgroundColor: bg, width: w, height: h,
        canvasWidth: Math.round(w * k), canvasHeight: Math.round(h * k),
        style: { transform: "translate(" + -sx + "px," + -sy + "px)" },
        filter: function (n) { return !(n.id === "__bitpull_cursor") && !(n.tagName === "BITPULL-EDIT"); },
        cacheBust: false, imagePlaceholder: "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
      });
    }).then(function (data) {
      return new Promise(function (resolve) {
        var img = new Image();
        img.onload = function () {
          var c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
          var ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
          strokes(ctx, shapes, sx, sy, k);
          resolve(c.toDataURL("image/jpeg", 0.85));
        };
        img.onerror = function () { resolve(null); };
        img.src = data;
      });
    }).catch(function () { return null; });
  }
  function commitDraw(now) {
    var d = ed && ed.draw;
    if (!d) return;
    if (!d.shapes.length) { d.hint.classList.add("warn"); return; }
    var xs = [], ys = [];
    d.shapes.forEach(function (sh) { sh.pts.forEach(function (q) { xs.push(q[0]); ys.push(q[1]); }); });
    var rect = { x: Math.min.apply(null, xs) - 8, y: Math.min.apply(null, ys) - 8 };
    rect.w = Math.max.apply(null, xs) + 8 - rect.x; rect.h = Math.max.apply(null, ys) + 8 - rect.y;
    // The picture shows the drawing: the page scrolls to it first if it is out of sight.
    if (rect.y < scrollY || rect.y + Math.min(rect.h, innerHeight - 60) > scrollY + innerHeight) scrollTo(scrollX, Math.max(0, rect.y - 40));
    var shapes = d.shapes.slice(), note = d.note.value.trim();
    // What is under the drawing: read with the drawing sheet out of the way.
    d.canvas.style.display = "none"; d.bar.style.visibility = "hidden";
    var info = areaInfo(rect);
    info.kind = "draw";
    info.shapes = shapes.map(shapeWords);
    picture(shapes).then(function (image) {
      endDraw();
      var n = (ed.count = (ed.count || 0) + 1);
      var m = { id: "m" + n + "-" + Date.now(), n: n, kind: "draw", note: note, el: null, rect: rect, url: here() };
      addMark(m);
      ed.undos[m.id] = function () {}; ed.order.push(m.id);
      toApp({ type: "mark", now: now, mark: { id: m.id, n: n, kind: "draw", note: note, url: m.url, target: info, image: image } });
    });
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
  // A text, also with a word in bold or a link inside it ("Welcome to <strong>my</strong> site").
  function leafText(el) {
    if (!el || text(el).length <= 1 || /^(input|textarea|select|img|svg|video|canvas)$/i.test(el.tagName)) return false;
    return Array.prototype.every.call(el.children, function (c) { return INLINE.test(c.tagName) || (c.tagName === "A" && !c.children.length); });
  }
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
    // The first choice made: the short help has done its job.
    if (ed.sel && ed.help) { ed.help.remove(); ed.help = null; }
    drawHover(null);
    drawCrumbs();
    drawSel();
  }
  /** Where the selected part sits, from the larger parts to it: a click picks one, hovering shows it. */
  function drawCrumbs() {
    var box = ed.crumbs;
    box.replaceChildren();
    if (!ed.sel) return;
    var chain = [ed.sel];
    for (var p = outer(ed.sel); p && chain.length < 5; p = outer(p)) chain.unshift(p);
    chain.forEach(function (n, i) {
      if (i) { var gt = document.createElement("span"); gt.className = "gt"; gt.textContent = "›"; box.appendChild(gt); }
      var words = n === ed.sel ? text(n) : "";
      var b = button(tr("kind." + kindOf(n), kindOf(n)) + (words ? " “" + words.slice(0, 18) + (words.length > 18 ? "…" : "") + "”" : ""), n === ed.sel ? "on" : "", function () { select(n); });
      b.addEventListener("pointerenter", function () { if (n !== ed.sel) drawHover(n); });
      b.addEventListener("pointerleave", function () { drawHover(null); });
      box.appendChild(b);
    });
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
    ed.imgBtn.style.display = ed.t["tb.image"] && pictureOf(el) ? "" : "none";
    ed.parentBtn.style.display = outer(el) ? "" : "none";
    ed.childBtn.style.display = inner(el) ? "" : "none";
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
      if (Math.abs(e.clientX - ed.press.x) + Math.abs(e.clientY - ed.press.y) > 10) { var p = ed.press; ed.press = null; startDrag(p.x, p.y); dragMove(e); }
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
    // A click inside the selected part: the smaller part under the pointer (texts change with a double-click).
    if (ed.press) { ed.press = null; var deeper = pick(e.clientX, e.clientY); if (deeper && deeper !== ed.sel && ed.sel.contains(deeper)) select(deeper); return; }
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
    // A tap on the selected text edits it (a finger has no double-click); elsewhere it selects.
    if (d.touch && el && el === ed.sel && leafText(el)) { select(null); editText(el); return; }
    select(el);
  }
  function onCancel() { if (ed) { ed.down = null; ed.press = null; } }
  function onDbl(e) {
    if (!ed || ours(e) || inEditing(e)) return;
    stop(e);
    var el = pick(e.clientX, e.clientY);
    if (!leafText(el) && ed.sel && leafText(ed.sel) && ed.sel.contains(e.target)) el = ed.sel;
    if (leafText(el)) { closePop(); select(null); editText(el); }
  }
  function onKey(e) {
    if (!ed) return;
    // Typing in the note: the site's own shortcuts must not see it.
    if (ours(e) && e.key !== "Escape") { e.stopPropagation(); return; }
    if (ed.draw) { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); endDraw(); } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.stopPropagation(); ed.draw.shapes.pop(); paint(); } return; }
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
    // The arrows choose the part: ↑ the larger one around it, ↓ the one inside, ← → the ones beside it.
    if (ed.sel && !ed.pop && !ed.moving && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
      e.preventDefault(); e.stopPropagation();
      var next = e.key === "ArrowUp" ? outer(ed.sel) : e.key === "ArrowDown" ? inner(ed.sel) : sibling(ed.sel, e.key === "ArrowLeft" ? -1 : 1);
      if (next) { select(next); try { next.scrollIntoView({ block: "nearest" }); } catch (err) {} drawSel(); }
      return;
    }
    // Enter: change the text, or say to the AI what to change.
    if (e.key === "Enter" && ed.sel && !ed.pop) { e.preventDefault(); e.stopPropagation(); var s = ed.sel; if (leafText(s)) { select(null); editText(s); } else openPop(s); return; }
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
    ed.imgBtn = button("🖼 " + tr("tb.image", "Change the picture"), "", function () { pickPicture(ed.sel); });
    var delBtn = button("🗑", "", removeSel); delBtn.title = tr("tb.remove", "Remove");
    ed.parentBtn = button("⬆", "", function () { var p = outer(ed.sel); if (p) select(p); }); ed.parentBtn.title = tr("tb.parent", "Whole section");
    ed.childBtn = button("⬇", "", function () { var c = inner(ed.sel); if (c) select(c); }); ed.childBtn.title = tr("tb.child", "Part inside");
    var askBtn = button("💬 " + tr("tb.ask", "Ask the AI"), "", function () { var s = ed.sel; openPop(s); });
    var offBtn = button("✕", "", function () { select(null); }); offBtn.title = tr("tb.close", "Deselect");
    var btns = document.createElement("div"); btns.className = "btns";
    [dragBtn, ed.textBtn, ed.imgBtn, delBtn, ed.parentBtn, ed.childBtn, askBtn, offBtn].forEach(function (b) { btns.appendChild(b); });
    ed.crumbs = document.createElement("div"); ed.crumbs.className = "crumbs";
    ed.tools.appendChild(btns); ed.tools.appendChild(ed.crumbs);
    // How it works, in one line, until the first part is chosen.
    ed.help = document.createElement("div"); ed.help.className = "help";
    var helpText = document.createElement("span"); helpText.textContent = tr("help", "Click a part to select it · double-click a text to change it · ↑ ↓ larger or smaller part · Esc to stop");
    var helpOff = button("✕", "", function () { if (ed.help) { ed.help.remove(); ed.help = null; } }); helpOff.title = tr("helpclose", "Hide this help");
    ed.help.appendChild(helpText); ed.help.appendChild(helpOff); root.appendChild(ed.help);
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
    endDraw();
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
    if (ed && m.draw === true) startDraw();
    else if (ed && m.draw === false) endDraw();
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
