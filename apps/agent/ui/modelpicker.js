// One model picker for the chats and for Projects (owner's request, 2026-11-28): simple, grouped by where a
// model runs, and filtered by origin, by cost and by content. A model that is not in the list can be typed and
// run on a GPU BitPull rents. Used as window.BPModelPicker by ui/index.html and ui/ide.js.
(() => {
  /** Words model makers use for models trained not to refuse (the server decides; this only labels the list). */
  const UNRESTRICTED = /uncensor|abliterat|unchain|unfilter|unalign|nsfw|lewd|erotic|dolphin/i;
  // "team": a shared group's model, on other members' computers (never "own": they read the questions).
  const ORIGINS = ["own", "team", "net", "rented", "paid"];
  const FILTERS_KEY = "bitpull.modelFilters";
  const CUSTOM_KEY = "bitpull.customRented";
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* lasts until the page closes */ } },
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  /** Looks like a model name Ollama or Hugging Face would take. */
  const looksLikeModel = (q) => /^(hf\.co\/[\w.-]+\/[\w.-]+(:[\w.-]+)?|([\w.-]+\/)?[\w.-]+:[\w.-]+)$/.test(q.trim());

  /**
   * Every model the person can talk to, from /api/chat/models, in one list. Each keeps the fields the pages
   * already used (key, id, name, tasks, own, paid, available, rate, inRate, outRate) and gains origin, rented,
   * free and unrestricted.
   */
  function entries(r) {
    const base = (origin, x) => ({
      key: `${origin}:${x.model || x.id}`,
      id: x.model || x.id,
      name: x.name || x.model || x.id,
      tasks: x.tasks || ["chat"],
      origin,
      own: origin === "own",
      paid: origin === "paid",
      rented: origin === "rented",
      group: !!x.group,
      available: x.available !== false,
      free: origin === "own",
      unrestricted: typeof x.unrestricted === "boolean" ? x.unrestricted : UNRESTRICTED.test(`${x.model || x.id} ${x.name || ""}`),
      rate: x.creditsPerMillion,
      company: x.company || "",
      busy: !!x.busy,
    });
    const list = [
      ...(r.own || []).map((x) => base("own", x)),
      ...(r.network || []).filter((x) => (x.tasks || []).some((k) => !["embed", "rerank"].includes(k))).map((x) => base(x.team ? "team" : "net", x)),
      ...(r.rented || []).map((x) => ({ ...base("rented", x), perMinute: x.creditsPerMinute, entry: x.entryCredits, rate: x.creditsPerMillionTokens, gpu: x.gpu, machine: x.machine, startMinutes: x.startMinutes, adultOff: x.unrestricted && x.allowedForYou === false })),
      ...(r.paid || []).map((x) => ({ ...base("paid", x), tasks: [x.modality === "image" ? "image" : "chat"], inRate: x.creditsPerMillionInputTokens, outRate: x.creditsPerMillionOutputTokens, long: x.longTexts })),
    ];
    // Models the person typed before, for rented GPUs: kept on this computer, checked again by the server.
    if (r.rentedOn) {
      for (const id of store.get(CUSTOM_KEY, [])) {
        if (!list.some((m) => m.rented && m.id === id)) list.push(custom(id));
      }
    }
    return list;
  }

  function custom(id) {
    return { key: `rented:${id}`, id, name: id, tasks: ["chat"], origin: "rented", own: false, paid: false, rented: true, available: true, free: false, unrestricted: UNRESTRICTED.test(id), custom: true };
  }

  /** Remembers a typed model, so it is in the list next time too (at most 12). */
  function remember(id) {
    store.set(CUSTOM_KEY, [id, ...store.get(CUSTOM_KEY, []).filter((x) => x !== id)].slice(0, 12));
  }

  /**
   * A rented GPU's state as the person reads it (owner's request, 2026-11-30): its start step by step, ready,
   * or why it did not start. session: from /api/rented/status (null when it was not started from here).
   */
  function rentedState(m, session, t, fmt) {
    if (session && session.state === "starting") {
      const st = session.startup;
      if (!st) return t("mp.rented.state.asking");
      const active = (st.phases || []).find((p) => p.state === "active") || (st.phases || [])[0];
      return t("mp.rented.state.starting", { gpu: st.gpu || m.gpu || "GPU", step: t(`mp.rented.step.${active ? active.phase : "machine"}`), p: fmt(st.percent || 0), n: Math.max(1, Math.ceil((st.secondsLeft || 0) / 60)) });
    }
    if (session && session.state === "failed") return t("mp.rented.state.failed", { why: session.error || "" });
    if ((session && session.state === "ready") || m.machine === "ready") return t("mp.rented.state.ready");
    if (session && session.state === "stopped") return t("mp.rented.state.stopped");
    return "";
  }

  function filters() {
    const f = store.get(FILTERS_KEY, {});
    return { origin: f.origin || "all", cost: f.cost || "all", content: f.content || "all" };
  }

  const STYLE = `
    .bpm-search { width:100%; box-sizing:border-box; margin:2px 0 8px; padding:8px 10px; border-radius:10px; border:1px solid var(--line); background:var(--bg); color:var(--text); font:inherit; }
    .bpm-filters { display:flex; flex-direction:column; gap:6px; margin-bottom:6px; }
    .bpm-row { display:flex; flex-wrap:wrap; align-items:center; gap:4px; }
    .bpm-row > span { font-size:12px; color:var(--muted); min-width:68px; }
    .bpm-chip { padding:3px 10px !important; border-radius:999px !important; border:1px solid var(--line) !important; background:transparent !important; color:var(--text) !important; font-size:12.5px !important; font-weight:500 !important; width:auto !important; display:inline-block !important; }
    .bpm-chip.on { background:var(--accent) !important; border-color:var(--accent) !important; color:var(--accent-ink, #fff) !important; }
    .bpm-list h4 { margin:12px 6px 4px; font-size:12.5px; color:var(--muted); font-weight:600; text-transform:uppercase; letter-spacing:.03em; }
    .bpm-item { display:block !important; width:100% !important; text-align:start; background:transparent !important; color:var(--text) !important; font-weight:400 !important; padding:9px 10px !important; border-radius:10px !important; border:0 !important; }
    .bpm-item:hover:not(:disabled), .bpm-item.on { background:var(--hover, var(--bg)) !important; }
    .bpm-item:disabled { opacity:.5; cursor:default; }
    .bpm-name { font-weight:600; display:flex; align-items:center; gap:6px; }
    .bpm-name .grow { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .bpm-badge { font-size:11px; font-weight:600; padding:1px 7px; border-radius:999px; border:1px solid var(--line); color:var(--muted); white-space:nowrap; }
    .bpm-badge.free { color:var(--good, #2e9d5b); border-color:currentColor; }
    .bpm-badge.adult { color:var(--bad, #c0392b); border-color:currentColor; }
    .bpm-adult { padding:4px 6px 8px; font-size:13px; line-height:1.45; }
    .bpm-adult p { margin:0 0 8px; color:var(--muted); }
    .bpm-adult-check { display:flex !important; gap:8px; align-items:flex-start; margin:10px 0; color:var(--text); }
    .bpm-adult-row { display:flex; gap:8px; justify-content:flex-end; align-items:center; }
    .bpm-adult-on { padding:7px 14px !important; border-radius:8px !important; width:auto !important; }
    .bpm-adult-msg { color:var(--bad, #c0392b) !important; }
    .bpm-facts { display:block; font-size:12.5px; color:var(--muted); }
    .bpm-intro { margin:0 6px 6px; font-size:12.5px; color:var(--muted); line-height:1.4; }
    .bpm-bar { display:block; height:4px; border-radius:2px; background:var(--line); margin-top:5px; overflow:hidden; }
    .bpm-bar > i { display:block; height:100%; background:var(--accent); transition:width .6s; }
    .bpm-under { display:flex; justify-content:flex-end; margin:-4px 6px 6px; }
    .bpm-empty { color:var(--muted); font-size:13px; margin:10px 6px; }
  `;
  function ensureStyle() {
    if (document.getElementById("bpm-style")) return;
    const s = document.createElement("style");
    s.id = "bpm-style";
    s.textContent = STYLE;
    document.head.appendChild(s);
  }

  /**
   * Draws the picker in a box. o: { list, current (key), t (translate), fmt (numbers), onPick(entry),
   * facts(entry) → text (optional: the page's own details), offReason(entry) → text (optional),
   * rented: { state(id) → session or null, stop(id), leave(id) } (optional: rented GPUs started from the page) }.
   */
  /**
   * 18+ models, turned on in the app (owner's request, 2026-11-29): the rules, a box the person ticks
   * themselves, and the button. o.adult.enable() asks the computer, which asks BitPull's server.
   */
  function adultAsk(box, o, m) {
    const t = o.t;
    const list = box.querySelector(".bpm-list");
    list.innerHTML = `<div class="bpm-adult"><h4>${esc(t("mp.adult.title"))}</h4><p>${esc(t("mp.adult.lead"))}</p><p>${esc(t("mp.adult.rules"))}</p>` +
      `<label class="bpm-adult-check"><input type="checkbox"> <span>${esc(t("mp.adult.check"))}</span></label>` +
      `<p class="bpm-adult-msg" hidden></p><div class="bpm-adult-row"><button type="button" class="bpm-chip" data-adult-cancel="1">${esc(t("mp.adult.cancel"))}</button><button type="button" class="bpm-adult-on" disabled>${esc(t("mp.adult.on"))}</button></div></div>`;
    const check = list.querySelector("input"), on = list.querySelector(".bpm-adult-on"), msg = list.querySelector(".bpm-adult-msg");
    check.addEventListener("change", () => { on.disabled = !check.checked; });
    list.querySelector("[data-adult-cancel]").addEventListener("click", (e) => { e.stopPropagation(); render(box, o); });
    on.addEventListener("click", async (e) => {
      e.stopPropagation();
      on.disabled = true;
      try {
        await o.adult.enable();
        for (const x of o.list) if (x.adultOff) x.adultOff = false;
        o.onPick(m);
      } catch (err) {
        msg.hidden = false;
        msg.textContent = (err && err.message) || "error";
        on.disabled = false;
      }
    });
  }

  function render(box, o) {
    ensureStyle();
    const t = o.t;
    const fmt = o.fmt || ((n) => String(n));
    const f = filters();
    const q = (box.querySelector(".bpm-search")?.value ?? "").trim();
    const ql = q.toLowerCase();
    const chips = (name, values) =>
      `<div class="bpm-row" role="group" aria-label="${esc(t(`mp.${name}`))}"><span>${esc(t(`mp.${name}`))}</span>${values
        .map((v) => `<button type="button" class="bpm-chip${f[name] === v ? " on" : ""}" data-bpm-filter="${name}" data-bpm-value="${v}" aria-pressed="${f[name] === v}" data-tip="tip.mp.filter">${esc(t(`mp.${name}.${v}`))}</button>`)
        .join("")}</div>`;
    const keep = (m) =>
      (f.origin === "all" || m.origin === f.origin) &&
      (f.cost === "all" || (f.cost === "free" ? m.free : !m.free)) &&
      (f.content === "all" || (f.content === "unrestricted" ? m.unrestricted : !m.unrestricted)) &&
      (!ql || `${m.name} ${m.id}`.toLowerCase().includes(ql));
    const shown = o.list.filter(keep);
    // A typed model: its price and GPU are asked once, then the list is drawn again.
    for (const m of o.list) {
      if (!m.custom || m.quoted || !o.quote) continue;
      m.quoted = "pending";
      o.quote(m.id).then(
        (q) => {
          m.quoted = "yes";
          m.perMinute = q.creditsPerMinute;
          m.entry = q.entryCredits;
          m.rate = q.creditsPerMillionTokens;
          if (q.gpu) m.gpu = `${q.gpu.count > 1 ? `${q.gpu.count}× ` : ""}${String(q.gpu.id).replace(/^NVIDIA (GeForce )?/, "")}`;
          m.machine = q.machine;
          m.startMinutes = q.startMinutes;
          m.unrestricted = !!q.unrestricted;
          m.adultOff = !!q.unrestricted && q.allowedForYou === false;
          if (!q.available && !m.adultOff) { m.available = false; m.why = q.explanation || q.reason || ""; }
          if (box.bpm === o) render(box, o);
        },
        (err) => {
          m.quoted = "yes";
          m.available = false;
          m.why = (err && err.message) || "";
          if (box.bpm === o) render(box, o);
        },
      );
    }
    const facts = (m) => {
      if (o.facts && !m.rented) return o.facts(m);
      if (m.rented) {
        if (m.why) return m.why;
        const parts = [];
        // Since 2026-12-06: an entry, then the minutes of stay.
        if (m.perMinute) parts.push(t("mp.rented.rate", { e: fmt(m.entry || 0), m: fmt(m.perMinute) }));
        if (m.gpu) parts.push(m.gpu);
        // Started from this computer: its state replaces the expected start time.
        const state = o.rented ? rentedState(m, o.rented.state(m.id), t, fmt) : "";
        if (state) parts.push(state);
        else if (m.custom && !m.perMinute) parts.push(t("mp.rented.typed"));
        else parts.push(m.machine === "ready" ? t("mp.rented.ready") : t("mp.rented.start", { n: m.startMinutes || 3 }));
        return parts.join(" · ");
      }
      return "";
    };
    const badges = (m) =>
      `${m.company ? `<span class="bpm-badge">${esc(m.company)}</span>` : ""}${m.busy ? `<span class="bpm-badge">${esc(t("co.busy"))}</span>` : ""}${m.free ? `<span class="bpm-badge free">${esc(t("mp.badge.free"))}</span>` : `<span class="bpm-badge">${esc(t("mp.badge.credits"))}</span>`}${m.unrestricted ? `<span class="bpm-badge adult">${esc(t("mp.badge.adult"))}</span>` : ""}`;
    const item = (m) => {
      // 18+ and not turned on: a tap asks the person to confirm (when the page can turn them on).
      const off = !m.available || (m.adultOff && !o.adult);
      const why = m.adultOff ? t("mp.adult.off") : off && o.offReason ? o.offReason(m) : "";
      const line = [facts(m), why].filter(Boolean).join(" · ");
      // A rented GPU starting from here: a bar of the whole start, and a button to cancel it.
      const session = m.rented && o.rented ? o.rented.state(m.id) : null;
      const starting = session && session.state === "starting";
      const bar = starting ? `<span class="bpm-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${(session.startup && session.startup.percent) || 0}"><i style="width:${Math.max(3, (session.startup && session.startup.percent) || 0)}%"></i></span>` : "";
      // On a machine that answers: "Leave" ends the stay (the minutes stop; coming back pays the entry again).
      const inside = session && session.state === "ready" && o.rented && o.rented.leave;
      const under = starting
        ? `<div class="bpm-under"><button type="button" class="bpm-chip" data-bpm-stop="${esc(m.id)}" data-tip="tip.mp.rented.stop">${esc(t("mp.rented.stop"))}</button></div>`
        : inside
          ? `<div class="bpm-under"><button type="button" class="bpm-chip" data-bpm-leave="${esc(m.id)}" data-tip="tip.mp.rented.leave">${esc(t("mp.rented.leave"))}</button></div>`
          : "";
      return `<button type="button" class="bpm-item${m.key === o.current ? " on" : ""}" data-bpm-pick="${esc(m.key)}" data-tip="${m.rented ? "tip.mp.rented.pick" : "tip.mp.pick"}"${off ? " disabled" : ""}><span class="bpm-name"><span class="grow">${esc(m.name)}</span>${badges(m)}<span aria-hidden="true">${m.key === o.current ? "✓" : ""}</span></span>${line ? `<span class="bpm-facts">${esc(line)}</span>` : ""}${bar}</button>${under}`;
    };
    let html = "";
    // "Automatic": the page chooses a model fit for the work (Projects), above the lists and their filters.
    if (o.auto && (!ql || o.auto.label.toLowerCase().includes(ql))) {
      html += `<h4>${esc(o.auto.heading)}</h4><button type="button" class="bpm-item${o.current === "auto" ? " on" : ""}" data-bpm-auto="1"><span class="bpm-name"><span class="grow">${esc(o.auto.label)}</span><span aria-hidden="true">${o.current === "auto" ? "✓" : ""}</span></span><span class="bpm-facts">${esc(o.auto.hint)}</span></button>`;
    }
    for (const origin of ORIGINS) {
      const list = shown.filter((m) => m.origin === origin);
      // Rented GPUs: what they cost and who pays, in plain words, before the list.
      const intro = origin === "rented" && list.length ? `<p class="bpm-intro">${esc(t("mp.rented.intro"))}</p>` : "";
      if (list.length) html += `<h4>${esc(t(`mp.origin.${origin}`))}</h4>${intro}${list.map(item).join("")}`;
    }
    // A model that is not in the list: on a rented GPU, if the name looks like one.
    if (q && looksLikeModel(q) && !o.list.some((m) => m.id.toLowerCase() === ql) && o.rentedOn !== false) {
      html += `<h4>${esc(t("mp.origin.rented"))}</h4><button type="button" class="bpm-item" data-bpm-custom="${esc(q)}" data-tip="tip.mp.custom"><span class="bpm-name"><span class="grow">${esc(t("mp.rented.custom", { id: q }))}</span><span class="bpm-badge">${esc(t("mp.badge.credits"))}</span></span><span class="bpm-facts">${esc(t("mp.rented.custom.hint"))}</span></button>`;
    }
    if (!html) html = `<p class="bpm-empty">${esc(t(o.list.length ? "mp.none" : "mp.none.at.all"))}</p>${o.list.length ? `<button type="button" class="bpm-chip" data-bpm-reset="1" data-tip="tip.mp.reset">${esc(t("mp.reset"))}</button>` : ""}`;

    if (!box.querySelector(".bpm-search")) {
      box.innerHTML = `<input class="bpm-search" type="search" autocomplete="off" spellcheck="false"><div class="bpm-filters"></div><div class="bpm-list"></div>`;
      const input = box.querySelector(".bpm-search");
      input.placeholder = t("mp.search");
      input.setAttribute("aria-label", t("mp.search"));
      input.addEventListener("input", () => render(box, box.bpm));
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        const first = box.querySelector(".bpm-list button:not(:disabled)");
        if (first) { e.preventDefault(); first.click(); }
      });
      box.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b || !box.contains(b)) return;
        const opts = box.bpm;
        if (b.dataset.bpmFilter) {
          const now = filters();
          now[b.dataset.bpmFilter] = b.dataset.bpmValue;
          store.set(FILTERS_KEY, now);
          render(box, opts);
        } else if (b.dataset.bpmStop && opts.rented) {
          b.disabled = true;
          Promise.resolve(opts.rented.stop(b.dataset.bpmStop)).finally(() => { if (box.bpm === opts) render(box, opts); });
        } else if (b.dataset.bpmLeave && opts.rented && opts.rented.leave) {
          b.disabled = true;
          Promise.resolve(opts.rented.leave(b.dataset.bpmLeave)).finally(() => { if (box.bpm === opts) render(box, opts); });
        } else if (b.dataset.bpmReset) {
          store.set(FILTERS_KEY, {});
          box.querySelector(".bpm-search").value = "";
          render(box, opts);
        } else if (b.dataset.bpmAuto && opts.auto) {
          opts.onPick(opts.auto.entry);
        } else if (b.dataset.bpmPick) {
          const m = opts.list.find((x) => x.key === b.dataset.bpmPick);
          if (m && m.adultOff && opts.adult) adultAsk(box, opts, m);
          else if (m) opts.onPick(m);
        } else if (b.dataset.bpmCustom) {
          const id = b.dataset.bpmCustom.trim();
          remember(id);
          const m = custom(id);
          opts.list.push(m);
          opts.onPick(m);
        }
      });
    }
    box.bpm = o;
    box.querySelector(".bpm-filters").innerHTML =
      chips("origin", ["all", ...ORIGINS.filter((x) => o.list.some((m) => m.origin === x) || (x === "rented" && o.rentedOn))]) + chips("cost", ["all", "free", "credits"]) + chips("content", ["all", "standard", "unrestricted"]);
    box.querySelector(".bpm-list").innerHTML = html;
  }

  /** Focuses the search, for the keyboard. */
  function focus(box) {
    const s = box.querySelector(".bpm-search");
    if (s) s.focus();
  }

  window.BPModelPicker = { entries, render, focus, custom, remember, looksLikeModel, rentedState };
})();
