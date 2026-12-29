// The Models tab (2026-12-12): any open-weight model from Hugging Face, for the person or their group; trained with
// Soup in versions; the finished version is the model's current one, used everywhere, and lent if the owner wants.
// Made simple on 2026-12-29 (owner: "simplicity of use is everything"): Discover, My models, Activity, Settings; one main
// button per model; BitPull picks the file; what cannot be done says why and offers the way out.
// Loaded by index.html the first time the tab opens: window.BitPullModelLab.mount(box, { api, t, explain, lang, useInChat }).
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const gb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
  const num = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

  function mount(box, o) {
    const { api, t, explain } = o;
    const say = (err) => {
      const m = String((err && err.message) || err);
      const code = /^((?:lab|kaggle|models|stretch)_[a-z_]+)/.exec(m)?.[1];
      if (!code || t(`lab.err.${code}`) === `lab.err.${code}`) return explain(err);
      // Kaggle's own words, or the last lines of the run, after ours.
      const why = code.startsWith("kaggle_") ? m.slice(code.length).replace(/^[:\s]+/, "").slice(0, 500) : "";
      return t(`lab.err.${code}`) + (why && !/^\d+$/.test(why) ? `\n${t("kg.original")} ${why}` : "");
    };
    const tab = (id, n) => `<button type="button" role="tab" data-tab="${id}" data-tip="tip.lm.tab.${id}">${esc(t(`lm.tab.${id}`))}${n ? ` <span class="badge">${n}</span>` : ""}</button>`;
    box.innerHTML = `
      <div class="lm-tabs" role="tablist">${tab("find")}${tab("mine")}${tab("work")}<span class="lm-grow"></span>${tab("set")}</div>
      <div class="msg" id="lab-msg" role="status"></div>
      <div data-page="find">
        <div id="lm-ollama"></div>
        <form class="lm-search" id="lab-form"><input id="lab-q" type="search" maxlength="100" placeholder="${esc(t("lm.find.q"))}" aria-label="${esc(t("lm.find.q"))}" data-tip="tip.lab.search"><button id="lab-search" data-tip="tip.lab.search">${esc(t("lab.get.search"))}</button></form>
        <div id="lab-results"></div>
        <div id="lm-find"></div>
      </div>
      <div data-page="mine" hidden><div id="lab-models"></div></div>
      <div data-page="work" hidden><div id="lm-work"></div></div>
      <div data-page="set" hidden>
        <details class="lab-sec" id="lab-stored" open><summary>${esc(t("lm.set.space"))}</summary>
          <p id="ms-total"></p>
          <div class="row"><input id="ms-q" type="text" maxlength="60" placeholder="${esc(t("ms.search"))}" aria-label="${esc(t("ms.search"))}" data-tip="tip.ms.search"><select id="ms-sort" aria-label="${esc(t("tip.ms.sort"))}" data-tip="tip.ms.sort"><option value="size">${esc(t("ms.sort.size"))}</option><option value="used">${esc(t("ms.sort.used"))}</option><option value="name">${esc(t("ms.sort.name"))}</option></select></div>
          <div id="ms-list"></div>
          <div class="msg" id="ms-msg"></div>
        </details>
        <details class="lab-sec" id="lm-engine-sec"><summary>${esc(t("lm.set.engine"))}</summary><div id="lab-engine"></div></details>
        <details class="lab-sec" id="lab-stretch"><summary>${esc(t("st.title"))}</summary>
          <p class="hint">${esc(t("st.text"))}</p>
          <div id="st-box"></div>
          <div class="msg" id="st-msg"></div>
        </details>
        <details class="lab-sec"><summary>${esc(t("lab.token.title"))}</summary>
          <p class="hint">${esc(t("lab.token.hint"))}</p>
          <div class="row"><input id="lab-token" type="password" autocomplete="off" maxlength="200" placeholder="hf_…" data-tip="tip.lab.token"><button class="secondary" id="lab-token-save" data-tip="tip.lab.token">${esc(t("lab.token.save"))}</button></div>
          <p class="hint" id="lab-token-state"></p>
        </details>
      </div>`;
    const $ = (id) => box.querySelector(`#${id}`);
    const msg = (text, bad) => { $("lab-msg").className = bad ? "msg error" : "msg"; $("lab-msg").textContent = text || ""; };
    let timer = null, accepted = false, lab = null, found = null, page = "find";

    function show(name) {
      page = name;
      for (const b of box.querySelectorAll("[data-tab]")) { b.classList.toggle("on", b.dataset.tab === name); b.setAttribute("aria-selected", String(b.dataset.tab === name)); }
      for (const p of box.querySelectorAll("[data-page]")) p.hidden = p.dataset.page !== name;
    }
    for (const b of box.querySelectorAll("[data-tab]")) b.addEventListener("click", () => { msg(""); show(b.dataset.tab); });

    /** A window over the page, with its title and a Close button; Escape closes it. */
    function sheet(title, html) {
      const d = document.createElement("div");
      d.className = "sk-ask";
      d.innerHTML = `<div class="sheet sk-detail lm-sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sheet-head"><h3>${esc(title)}</h3><button type="button" class="secondary" data-no data-tip="tip.lm.close">${esc(t("lm.close"))}</button></div>${html}<div class="msg" data-msg></div></div>`;
      d.addEventListener("keydown", (e) => { if (e.key === "Escape") d.remove(); });
      d.addEventListener("mousedown", (e) => { if (e.target === d) d.remove(); });
      d.querySelector("[data-no]").onclick = () => d.remove();
      document.body.append(d);
      d.querySelector("[data-no]").focus();
      d.say = (text, bad) => { const m = d.querySelector("[data-msg]"); m.className = bad ? "msg error" : "msg"; m.textContent = text || ""; };
      return d;
    }

    const fitTag = (fit) => `<span class="lm-fit ${fit}">${esc(t(`lm.fit.${fit}`))}</span>`;
    const card = (m) => `<article class="lm-card" ${m.attr || ""}><div class="lm-main"><b>${esc(m.name)}</b>${m.tag || ""}<p class="hint">${esc(m.about)}</p>${m.extra || ""}</div><div class="lm-do">${m.actions || ""}</div>${m.foot || ""}</article>`;
    const use = (name) => `<button type="button" data-use="${esc(name)}" data-tip="tip.lm.use">${esc(t("lm.use"))}</button>`;
    const wireUse = (el) => { for (const b of el.querySelectorAll("[data-use]")) b.addEventListener("click", () => o.useInChat(b.dataset.use)); };

    // How long is left, from how fast it has gone since this page saw it.
    const seen = new Map();
    function left(id, progress) {
      const now = Date.now(), first = seen.get(id);
      if (!first || progress < first.p) { seen.set(id, { p: progress, at: now }); return ""; }
      if (progress <= first.p || now - first.at < 5000 || progress >= 100) return "";
      return t("lm.left", { n: Math.max(1, Math.round(((now - first.at) * (100 - progress)) / (progress - first.p) / 60000)) });
    }
    const bar = (id, progress, text) => `<div class="lm-bar"><progress max="100" value="${progress}"></progress><span class="hint">${esc([text, `${progress}%`, left(id, progress)].filter(Boolean).join(" · "))}</span></div>`;

    // ---- Discover ----
    async function discover() {
      found = await api("/api/lab/discover");
      const el = $("lm-find");
      $("lm-ollama").innerHTML = found.ollama ? "" : `<div class="lm-note"><span>${esc(t("lm.ollama.off"))}</span> <button type="button" data-tip="tip.lm.ollama.on">${esc(t("lm.ollama.on"))}</button></div>`;
      $("lm-ollama").querySelector("button")?.addEventListener("click", async (e) => {
        e.target.disabled = true;
        // Installed: it starts. Not installed: its installer is downloaded and opened.
        try {
          const s = await api("/api/setup");
          await api(s.ollama.installed ? "/api/setup/start" : "/api/setup/download", { id: "ollama" });
          msg(t(s.ollama.installed ? "lm.ollama.wait" : "lm.ollama.install"));
          for (let i = 0; i < 40 && box.isConnected; i++) { await new Promise((r) => setTimeout(r, 3000)); if ((await api("/api/lab/discover")).ollama) { msg(""); break; } }
        } catch (err) { msg(say(err), true); }
        refresh();
      });
      const row = (m) => card({
        name: m.name, tag: fitTag(m.fit),
        about: [m.chat ? t("lm.can.chat") : "", m.vision ? t("lm.can.vision") : "", `${m.sizeGb} GB`].filter(Boolean).join(" · "),
        extra: m.pull?.state === "failed" ? `<p class="msg error">${esc(`${t("lab.failed")}: ${m.pull.error}`)}</p>` : "",
        actions: m.installed ? use(m.id) : m.pull?.state === "running" ? "" : `<button type="button" class="${m.fit === "good" ? "" : "secondary"}" data-pull="${esc(m.id)}" ${found.ollama ? "" : "disabled"} data-tip="tip.lm.get">${esc(t("lm.get"))}</button>`,
        foot: m.pull?.state === "running" ? bar(`pull-${m.id}`, m.pull.progress, t("lm.work.download")) : "",
      });
      const ok = found.models.filter((m) => m.fit !== "big" || m.installed), big = found.models.filter((m) => m.fit === "big" && !m.installed);
      const wasOpen = el.querySelector("details")?.open;
      el.innerHTML = `<h2>${esc(t("lm.find.title"))}</h2>${ok.map(row).join("")}${big.length ? `<details ${wasOpen ? "open" : ""}><summary>${esc(t("lm.find.big", { n: big.length }))}</summary>${big.map(row).join("")}</details>` : ""}`;
      wireUse(el);
      for (const b of el.querySelectorAll("[data-pull]")) b.addEventListener("click", async () => {
        const m = found.models.find((x) => x.id === b.dataset.pull);
        if (m.fit === "big" && !confirm(t("lm.big.ask", { name: m.name }))) return;
        b.disabled = true;
        try { await api("/api/setup/pull", { model: m.id }); } catch (err) { msg(say(err), true); }
        refresh();
      });
    }

    // ---- My models: one card each, with what they are for ----
    const V = (m, n) => m.versions.find((v) => v.n === n);
    const versionName = (v) => [t(v.kind === "unfilter" ? "lab.v.unfiltered" : v.kind === "train" ? "lab.v.trained" : "lm.v.original"), v.kind === "train" && v.unfiltered ? t("lab.v.unfiltered") : "", v.data ? t("lab.v.rows", { n: v.data.rows }) : "", v.unfiltered?.refusals ? (v.unfiltered.before ? t("lab.uf.measured", { before: v.unfiltered.before, after: v.unfiltered.refusals }) : v.unfiltered.refusals) : ""].filter(Boolean).join(" · ");
    function mine() {
      const el = $("lab-models");
      const opened = [...el.querySelectorAll("details[open]")].map((d) => d.dataset.k);
      const names = new Set(lab.models.flatMap((m) => [`lab-${m.name}:latest`, ...m.versions.map((v) => v.ollama)]));
      const custom = (id) => `<button type="button" class="secondary" data-custom="${esc(id)}" data-tip="tip.lm.custom">${esc(t("lm.custom"))}</button>`;
      const labCard = (m) => {
        const task = lab.tasks.find((x) => x.model === m.id && x.state === "running");
        // A newer version waits for the person's yes: said on the card, with one button to try it and one to keep it.
        const fresh = m.versions.filter((v) => v.status === "ready" && !v.finished && v.n > (m.current || 0)).slice(-1)[0];
        const rows = m.versions.map((v) => `<li><span><b>v${v.n}</b> ${esc(versionName(v))}${m.current === v.n ? ` · <b>${esc(t("lm.v.now"))}</b>` : v.status === "running" ? ` · ${esc(t("lab.v.running"))}` : v.status === "failed" ? ` · ${esc(t("lab.v.failed"))}${v.error ? `: ${esc(say(v.error))}` : ""}` : ""}</span><span class="lm-do">${v.status === "ready" && m.current !== v.n && v.ollama ? `<button type="button" class="secondary" data-finish="${v.n}" data-tip="tip.lab.finish">${esc(t("lm.v.use"))}</button>` : ""}${v.status !== "running" && !(m.current === v.n && m.versions.length > 1) ? `<button type="button" class="secondary" data-remove="${v.n}" data-tip="tip.lab.remove">${esc(t("lab.remove"))}</button>` : ""}</span></li>`).join("");
        const current = V(m, m.current);
        return card({
          attr: `data-id="${esc(m.id)}"`, name: m.name, tag: m.scope === "group" ? `<span class="lm-fit">${esc(t("lab.scope.group"))}</span>` : "",
          about: current ? versionName(current) : m.versions.some((v) => v.status === "failed") ? t("lab.v.failed") : "",
          extra: fresh ? `<div class="lm-note"><span>${esc(t("lm.v.fresh", { n: fresh.n, what: versionName(fresh) }))}</span> <button type="button" class="secondary" data-try="${fresh.n}" data-tip="tip.tr.compare">${esc(t("lm.v.try"))}</button> <button type="button" data-finish="${fresh.n}" data-tip="tip.lab.finish">${esc(t("lm.v.use"))}</button></div>` : "",
          actions: `${m.scope === "me" && current && !fresh ? use(`lab-${m.name}:latest`) : ""}${task ? "" : custom(m.id)}`,
          foot: `${task ? bar(task.id, task.progress, t(`lm.work.${task.what}`)) : ""}<details data-k="${esc(m.id)}" ${opened.includes(m.id) ? "open" : ""}><summary data-tip="tip.lm.menu">${esc(t("lm.menu"))}</summary><p class="hint">${esc(`${m.repo} · ${m.license || t("lab.license.unknown")}`)}</p><ul class="lm-versions">${rows}</ul><label class="check" ${current?.unfiltered ? "hidden" : ""}><input type="checkbox" data-lend ${m.lend ? "checked" : ""} ${m.current ? "" : "disabled"} data-tip="tip.lab.lend"><span>${esc(t("lab.lend"))}</span></label></details>`,
        });
      };
      // Everything else Ollama has here: usable in the chat and customisable when its original is known.
      const others = (have?.models || []).filter((m) => m.engine === "ollama" && m.kind === "whole" && ![m.name, ...m.names].some((n) => names.has(n)) && !/embed|bge-|rerank/i.test(m.name));
      const otherCard = (m) => {
        const id = m.name.replace(/:latest$/, "");
        return card({ name: found?.models.find((x) => x.id === id)?.name || id, about: gb(m.bytes), actions: use(m.name) + custom(id), foot: `<details data-k="${esc(m.key)}" ${opened.includes(m.key) ? "open" : ""}><summary data-tip="tip.lm.menu">${esc(t("lm.menu"))}</summary><button type="button" class="secondary" data-ms="${esc(m.key)}" data-tip="tip.ms.delete">${esc(t("ms.delete"))}</button></details>` });
      };
      el.innerHTML = lab.models.map(labCard).join("") + others.map(otherCard).join("") || `<div class="lm-empty"><p>${esc(t("lm.mine.none"))}</p><button type="button" data-go-find data-tip="tip.lm.tab.find">${esc(t("lm.tab.find"))}</button></div>`;
      el.querySelector("[data-go-find]")?.addEventListener("click", () => show("find"));
      wireUse(el);
      wireDelete(el);
      for (const b of el.querySelectorAll("[data-custom]")) b.addEventListener("click", () => customize(b.dataset.custom));
      for (const m of lab.models) {
        const c = el.querySelector(`[data-id="${CSS.escape(m.id)}"]`);
        c.querySelector("[data-lend]").addEventListener("change", async (e) => {
          const on = e.target.checked;
          // Not clearly allowed by its licence (or none stated): the person is told which, and confirms.
          if (on && !m.lendable && !confirm(t("lab.lend.confirm", { license: m.license || t("lab.license.unknown") }))) { e.target.checked = false; return; }
          try { await api("/api/lab/lend", { id: m.id, on, accept: on && !m.lendable }); } catch (err) { e.target.checked = !on; msg(say(err), true); }
        });
        for (const b of c.querySelectorAll("[data-finish]")) b.addEventListener("click", async () => {
          b.disabled = true;
          try { await api("/api/lab/finish", { id: m.id, n: Number(b.dataset.finish) }); msg(t("lab.finished.ok", { n: b.dataset.finish })); } catch (err) { msg(say(err), true); }
          draw();
        });
        c.querySelector("[data-try]")?.addEventListener("click", (e) => openTry(m, Number(e.target.dataset.try)));
        for (const b of c.querySelectorAll("[data-remove]")) b.addEventListener("click", async () => {
          if (!confirm(t("lab.remove.ask", { n: b.dataset.remove, name: m.name }))) return;
          b.disabled = true;
          try { await api("/api/lab/remove", { id: m.id, n: Number(b.dataset.remove) }); } catch (err) { msg(say(err), true); }
          await stored();
          draw();
        });
      }
    }

    // ---- Activity: what is being done, how long is left, and why something stopped ----
    function work() {
      const nameOfTask = (x) => lab.models.find((m) => m.id === x.model)?.name || x.model;
      const pulls = (found?.models || []).filter((m) => m.pull).map((m) => ({ id: `pull-${m.id}`, name: m.name, what: "download", state: m.pull.state, progress: m.pull.progress, error: m.pull.error }));
      const all = [...lab.tasks.filter((x) => x.what !== "realistic").map((x) => ({ ...x, name: nameOfTask(x), stop: x.what === "download" ? null : x.model })), ...pulls].reverse();
      const running = all.filter((x) => x.state === "running");
      const b = box.querySelector("[data-tab=work]");
      b.innerHTML = `${esc(t("lm.tab.work"))}${running.length ? ` <span class="badge">${running.length}</span>` : ""}`;
      const opened = [...$("lm-work").querySelectorAll("details[open]")].map((d) => d.dataset.k);
      $("lm-work").innerHTML = all.sort((a, z) => Number(z.state === "running") - Number(a.state === "running")).map((x) => card({
        name: x.name, about: t(`lm.work.${x.what}`), tag: x.state === "running" ? "" : `<span class="lm-fit ${x.state === "done" ? "good" : "big"}">${esc(x.state === "done" ? t("lm.work.done") : x.error === "lab_stopped" ? t("lab.stopped") : t("lab.failed"))}</span>`,
        extra: x.state === "failed" && x.error && x.error !== "lab_stopped" ? `<p class="msg error">${esc(say(x.error))}</p>` : "",
        actions: x.state === "running" && x.stop ? `<button type="button" class="secondary" data-stop="${esc(x.stop)}" data-tip="tip.lab.stop">${esc(t("vs.stop"))}</button>` : "",
        foot: (x.state === "running" ? bar(x.id, x.progress, "") : "") + (x.lines?.length ? `<details data-k="${esc(x.id)}" ${opened.includes(x.id) ? "open" : ""}><summary data-tip="tip.lm.log">${esc(t("lm.log"))}</summary><pre class="lm-log">${esc(x.lines.slice(-12).join("\n"))}</pre></details>` : ""),
      })).join("") || `<div class="lm-empty"><p>${esc(t("lm.work.none"))}</p></div>`;
      for (const s of $("lm-work").querySelectorAll("[data-stop]")) s.addEventListener("click", async () => {
        s.disabled = true;
        try { await api("/api/lab/stop", { id: s.dataset.stop }); msg(t("lab.stopped")); } catch (err) { msg(say(err), true); }
        draw();
      });
      return running.length > 0;
    }

    async function draw() {
      if (!box.isConnected) return;
      try { [lab] = await Promise.all([api("/api/lab"), discover()]); } catch (err) { return msg(say(err), true); }
      $("lab-token-state").textContent = t(lab.hfToken ? "lab.token.set" : "lab.token.none");
      accepted = !!lab.unfilterAccepted;
      const before = draw.busy;
      draw.busy = work();
      if (before && !draw.busy) await stored();
      mine();
      clearTimeout(timer);
      if (draw.busy) timer = setTimeout(() => draw().catch(() => {}), 2000);
    }

    /** "Customise": two clear choices, always shown; one that cannot be used says why, with the way out. */
    function customize(id) {
      const m = lab.models.find((x) => x.id === id), name = m?.name || found?.models.find((x) => x.id === id)?.name || id;
      const known = m ? !!(m.trainBase || m.canUnfilter) : lab.installed.some((x) => x.id === id);
      const why = m?.scope === "group" ? "group" : !known ? "base" : null;
      const done = m && V(m, m.current)?.unfiltered;
      const choice = (k, title, text, off) => `<button type="button" class="lm-choice" data-do="${k}" ${off ? "disabled" : ""} data-tip="${k === "teach" ? "tip.lab.train" : "tip.lab.uf"}"><b>${esc(title)}</b><span class="hint">${esc(text)}</span>${off && off !== why ? `<span class="hint">${esc(t(`lm.why.${off}`))}</span>` : ""}</button>`;
      const d = sheet(t("lm.custom.title", { name }), `${why ? `<div class="lm-note"><span>${esc(t(`lm.why.${why}`))}</span> <button type="button" data-fix data-tip="${why === "group" ? "tip.lm.forme" : "tip.lm.tab.find"}">${esc(t(why === "group" ? "lm.forme" : "lm.tab.find"))}</button></div>` : ""}
        ${choice("teach", t("lm.teach"), t("lm.teach.text"), why)}${choice("unfilter", t("lab.uf"), t("lm.uf.text"), why || (done ? "done" : null))}`);
      d.querySelector("[data-fix]")?.addEventListener("click", () => { d.remove(); if (why === "group") return files(m.repo); show("find"); });
      d.querySelector("[data-do=teach]").addEventListener("click", () => { d.remove(); openTrain(m || { id, name, trainBase: "" }); });
      d.querySelector("[data-do=unfilter]").addEventListener("click", () => { d.remove(); openUnfilter(id, name); });
    }

    async function search() {
      const q = $("lab-q").value.trim();
      $("lm-find").hidden = !!q;
      if (!q) { $("lab-results").innerHTML = ""; return; }
      $("lab-results").innerHTML = `<p class="hint">${esc(t("lab.searching"))}</p>`;
      try {
        const r = await api("/api/lab/search", { q });
        $("lab-results").innerHTML = r.models.length ? r.models.map((m) => card({
          name: m.repo.split("/")[1], about: [m.repo.split("/")[0], t("lm.downloads", { n: num(m.downloads) }), m.gated ? t("lab.gated") : ""].filter(Boolean).join(" · "),
          actions: `<button type="button" class="secondary" data-repo="${esc(m.repo)}" data-tip="tip.lm.open">${esc(t("lm.open"))}</button>`,
        })).join("") : `<p class="hint">${esc(t("lab.none"))}</p>`;
        for (const b of $("lab-results").querySelectorAll("[data-repo]")) b.addEventListener("click", () => files(b.dataset.repo));
      } catch (err) { $("lab-results").innerHTML = `<p class="msg error">${esc(say(err))}</p>`; }
    }

    // Ollama: its version, its automatic updates, the models waited for (2026-12-25).
    async function updateEngine(b) {
      b.disabled = true;
      try {
        const r = await api("/api/engines/update", {});
        msg(t(r.state === "none" ? "lab.engine.none" : "lab.engine.started", { version: r.version || "" }));
      } catch (err) {
        // The person's own Ollama: its page opens, and they update it.
        if (/lab_ollama_theirs/.test(String((err && err.message) || err))) await api("/api/open", { url: "https://ollama.com/download" }).catch(() => undefined);
        msg(say(err), true);
      }
      b.disabled = false;
    }
    async function engine() {
      let r;
      try { r = await api("/api/engines"); } catch { return; }
      const o = r.ollama;
      $("lab-engine").innerHTML = `${o.version ? `<p class="hint">${esc(t(o.update ? "lab.engine.new" : "lab.engine.now", { version: o.version, newest: o.newest || "" }))}${o.update ? ` <button class="secondary" data-engine-update data-tip="tip.lab.engine.update">${esc(t("lab.engine.update"))}</button>` : ""}</p>` : ""}
        ${o.ours ? `<label class="check"><input type="checkbox" id="lab-engine-auto" ${o.auto ? "checked" : ""} data-tip="tip.lab.engine.auto"><span>${esc(t("lab.engine.auto"))}</span></label>` : ""}
        ${r.watched.length ? `<p class="hint">${esc(t("lab.watch.list"))}</p><ul class="lab-list">${r.watched.map((w) => `<li><button class="link" data-watched="${esc(w.repo)}" data-tip="tip.lab.pick">${esc(w.repo)}</button> <span class="hint">${esc(t(w.ready ? "lab.watch.yes" : "lab.watch.no"))}</span></li>`).join("")}</ul>` : ""}`;
      $("lab-engine").querySelector("[data-engine-update]")?.addEventListener("click", (e) => updateEngine(e.target));
      $("lab-engine").querySelector("#lab-engine-auto")?.addEventListener("change", async (e) => { const on = e.target.checked; try { await api("/api/engines/auto", { on }); } catch (err) { e.target.checked = !on; msg(say(err), true); } });
      for (const b of $("lab-engine").querySelectorAll("[data-watched]")) b.addEventListener("click", () => files(b.dataset.watched));
    }

    /** One model of Hugging Face: BitPull picks the file for this computer; the others are one click away. */
    async function files(repo) {
      const d = sheet(repo.split("/")[1] || repo, `<div data-body><p class="hint">${esc(t("lab.searching"))}</p></div>`);
      const body = d.querySelector("[data-body]");
      try {
        const r = await api("/api/lab/files", { repo });
        const fit = r.fit || { me: "unknown", group: "unknown" };
        // Said before the download: it starts here, after updating Ollama, or in no version yet.
        const bad = fit.me === "update" || fit.me === "unsupported";
        const best = r.files.find((f) => f.file === r.pick);
        const get = (f, main) => `<button type="button" class="${main ? "" : "secondary"}" data-get="${esc(f.file)}" data-scope="me" data-tip="tip.lab.get.me">${esc(t(main ? "lm.get" : "lab.get.me"))}</button> <button type="button" class="secondary" data-get="${esc(f.file)}" data-scope="group" data-tip="tip.lab.get.group">${esc(t("lab.get.group"))}</button>`;
        body.innerHTML = `${bad ? `<div class="lm-note"><span>${esc(t(`lab.fit.${fit.me}`, { arch: fit.arch, version: fit.newest || "" }))}</span> ${fit.me === "update" ? `<button type="button" data-engine-update data-tip="tip.lab.engine.update">${esc(t("lab.engine.update"))}</button>` : `<button type="button" class="secondary" data-watch data-tip="tip.lab.watch">${esc(t(r.watched ? "lab.watch.off" : "lab.watch.on"))}</button>`}</div>` : ""}
          <p>${esc(!r.files.length ? t("lab.nofiles") : best ? t("lm.pick", { gb: gb(best.bytes) }) : t("lm.pick.none"))} ${best ? fitTag(best.here) : ""}</p>
          ${best ? `<div class="row">${get(best, !bad)}</div>` : ""}
          <p class="hint">${esc(`${r.license || t("lab.license.unknown")} · ${r.lendable ? t("lab.lendable") : t("lab.notlendable")}`)}<br>${esc(t(r.trainBase ? "lm.custom.yes" : "lm.custom.no"))}</p>
          ${r.files.length ? `<details ${best ? "" : "open"}><summary>${esc(t("lm.other"))}</summary><table class="lab-versions"><tbody>${r.files.map((f) => `<tr><td>${esc(f.quant || f.file)}</td><td>${esc(gb(f.bytes))}</td><td>${fitTag(f.here)}</td><td class="lab-actions">${get(f)}</td></tr>`).join("")}</tbody></table></details>` : ""}`;
        body.querySelector("[data-engine-update]")?.addEventListener("click", async (e) => { await updateEngine(e.target); d.remove(); });
        body.querySelector("[data-watch]")?.addEventListener("click", async (e) => {
          e.target.disabled = true;
          try { await api("/api/lab/watch", { repo, on: !r.watched }); d.say(t(r.watched ? "lab.watch.off.ok" : "lab.watch.on.ok")); engine(); } catch (err) { d.say(say(err), true); e.target.disabled = false; }
        });
        for (const b of body.querySelectorAll("[data-get]")) b.addEventListener("click", async () => {
          // No licence stated: said, and confirmed by the person.
          if (!r.license && !confirm(t("lab.license.none.confirm", { repo }))) return;
          const wont = b.dataset.get.endsWith(".gguf") && (b.dataset.scope === "group" ? fit.group === "unsupported" : bad);
          if (wont && !confirm(t("lab.fit.anyway", { repo }))) return;
          b.disabled = true;
          try {
            await api("/api/lab/download", { repo, file: b.dataset.get, scope: b.dataset.scope, accept: !r.license, force: wont });
            d.remove();
            msg(t(b.dataset.scope === "group" ? "lab.get.group.ok" : "lm.get.ok"));
            show(b.dataset.scope === "group" ? "mine" : "work");
            draw();
          } catch (err) { d.say(say(err), true); b.disabled = false; }
        });
      } catch (err) { body.innerHTML = ""; d.say(say(err), true); }
    }

    /** "Without refusals": where, a yes the first time, Start. The best place is already chosen. */
    async function openUnfilter(id, name) {
      const d = document.createElement("div");
      d.className = "sk-ask";
      d.innerHTML = `<div class="sheet sk-detail" role="dialog" aria-modal="true" aria-label="${esc(t("lab.uf.title", { name }))}"><h3>${esc(t("lab.uf.title", { name }))}</h3><p class="hint">${esc(t("lab.uf.text"))}</p><div data-places><p class="hint">${esc(t("lab.searching"))}</p></div><div class="msg" data-msg></div><div class="row"><button data-go data-tip="tip.lab.uf.go" disabled>${esc(t("lab.uf.go"))}</button><button class="secondary" data-no data-tip="tip.lab.cancel">${esc(t("lab.cancel"))}</button></div></div>`;
      d.addEventListener("keydown", (e) => { if (e.key === "Escape") d.remove(); });
      d.querySelector("[data-no]").onclick = () => d.remove();
      document.body.append(d);
      d.querySelector("[data-no]").focus();
      const bad = (err) => { d.querySelector("[data-msg]").className = "msg error"; d.querySelector("[data-msg]").textContent = say(err); };
      async function places() {
        let r;
        try { r = await api("/api/lab/unfilter/places", { id }); } catch (err) { d.querySelector("[data-places]").innerHTML = ""; return bad(err); }
        const first = r.places.findIndex((p) => p.ok);
        const note = (p) => !p.ok ? t(`lab.uf.why.${p.why}`) : p.place === "rented" ? t("lab.uf.price", { n: p.creditsPerHour }) : p.place === "kaggle" ? t("lab.uf.kaggle", { n: p.hoursLeft ?? "?" }) : t(p.slow ? "lab.uf.slow" : "lab.uf.free");
        d.querySelector("[data-places]").innerHTML = `<p><b>${esc(t("lab.uf.where"))}</b></p>${r.places.map((p, i) => `<label class="check"><input type="radio" name="uf-place" value="${p.place}" ${p.ok ? "" : "disabled"} ${i === first ? "checked" : ""}><span><b>${esc(t(`lab.uf.p.${p.place}`))}</b><br><span class="hint">${esc(note(p))}</span>${p.why === "connect" ? ` <button type="button" class="secondary" data-connect data-tip="tip.lab.uf.connect">${esc(t("kg.setup"))}</button>` : ""}</span></label>`).join("")}${r.accepted ? "" : `<label class="check"><input type="checkbox" data-yes><span>${esc(t("lab.uf.accept"))}</span></label>`}`;
        const go = d.querySelector("[data-go]"), yes = d.querySelector("[data-yes]");
        const ready = () => { go.disabled = first < 0 || (yes && !yes.checked); };
        yes?.addEventListener("change", ready);
        d.querySelector("[data-connect]")?.addEventListener("click", () => window.BitPullKaggle.open(places));
        ready();
        go.onclick = async () => {
          const place = d.querySelector("[name=uf-place]:checked")?.value;
          go.disabled = true;
          try { await api("/api/lab/unfilter", { id, place, accept: !!yes?.checked }); d.remove(); msg(t("lab.uf.started")); show("work"); draw(); } catch (err) { bad(err); ready(); }
        };
      }
      places();
    }

    /** Teaching in three steps: what to learn (documents, turned into examples the person corrects), where, and the trial. */
    function openTrain(m) {
      const s = sheet(t("lm.teach.title", { name: m.name }), `<ol class="lm-steps">${[1, 2, 3].map((n) => `<li data-s="${n}">${esc(t(`tr.s${n}`))}</li>`).join("")}</ol><div data-body></div>`);
      const body = s.querySelector("[data-body]");
      const step = (n) => { for (const x of s.querySelectorAll("[data-s]")) x.classList.toggle("on", Number(x.dataset.s) === n); s.say(""); };
      const set = { epochs: 3, base: m.trainBase || "", task: "sft", unfilter: false, yes: false };
      let ex = [], shown = 8, plain = false;
      const keep = () => api("/api/lab/examples", { id: m.id, keep: ex.filter((e) => e.raw || e.a.trim()) });

      async function what() {
        step(1);
        let job;
        try { ({ job } = await api("/api/lab/examples", { id: m.id })); } catch (err) { return s.say(say(err), true); }
        if (!s.isConnected) return;
        if (job?.state === "running") {
          body.innerHTML = `<p>${esc(t("tr.making", { n: job.examples.length }))}</p><div class="lm-bar"><progress max="${job.total}" value="${job.done}"></progress></div><div class="row"><button type="button" class="secondary" data-stop data-tip="tip.tr.stop">${esc(t("tr.stop"))}</button></div>`;
          body.querySelector("[data-stop]").onclick = (e) => { e.target.disabled = true; api("/api/lab/examples", { id: m.id, stop: true }).catch(() => {}); };
          return void setTimeout(() => { if (s.isConnected) what(); }, 2000);
        }
        if (job) { ex = job.examples; plain = !job.writer && job.id !== "saved" && ex.length > 0 && ex.every((e) => !e.q && !e.raw); }
        list();
      }
      function list() {
        const row = (e, i) => `<div class="tr-ex" data-i="${i}">${e.raw ? `<p class="hint">${esc(e.a)}</p>` : `<input data-q maxlength="4000" value="${esc(e.q || "")}" placeholder="${esc(t("tr.q"))}" aria-label="${esc(t("tr.q"))}" data-tip="tip.tr.edit"><textarea data-a rows="3" placeholder="${esc(t("tr.a"))}" aria-label="${esc(t("tr.a"))}" data-tip="tip.tr.edit">${esc(e.a)}</textarea>`}<button type="button" class="link" data-del data-tip="tip.tr.del">${esc(t("tr.del"))}</button></div>`;
        body.innerHTML = `<button type="button" class="${ex.length ? "secondary" : "tr-pick"}" data-pick data-tip="tip.tr.pick">${esc(t(ex.length ? "tr.pick.more" : "tr.pick"))}</button><input type="file" multiple hidden accept=".pdf,.docx,.csv,.tsv,.txt,.md,.markdown,.json,.jsonl">
          ${ex.length ? `<p>${esc(t("tr.count", { n: ex.length }))}</p>${plain ? `<p class="hint">${esc(t("tr.plain"))}</p>` : ""}` : `<p class="hint">${esc(t("tr.pick.hint"))}</p>`}
          <div class="tr-list">${ex.slice(0, shown).map(row).join("")}</div>
          <div class="row">${ex.length > shown ? `<button type="button" class="secondary" data-more data-tip="tip.tr.more">${esc(t("tr.more"))}</button>` : ""}<button type="button" class="secondary" data-add data-tip="tip.tr.add">${esc(t("tr.add"))}</button></div>
          ${ex.length && ex.length < 10 ? `<p class="hint">${esc(t("tr.few"))}</p>` : ""}
          <div class="row"><button type="button" data-next ${ex.length < 10 ? "disabled" : ""} data-tip="tip.tr.next">${esc(t("tr.next"))}</button></div>`;
        const input = body.querySelector("input[type=file]");
        body.querySelector("[data-pick]").onclick = () => input.click();
        input.onchange = () => read([...input.files]);
        for (const el of body.querySelectorAll("[data-i]")) {
          const e = ex[Number(el.dataset.i)];
          el.querySelector("[data-q]")?.addEventListener("input", (x) => { e.q = x.target.value; });
          el.querySelector("[data-a]")?.addEventListener("input", (x) => { e.a = x.target.value; });
          el.querySelector("[data-del]").onclick = () => { ex.splice(ex.indexOf(e), 1); list(); };
        }
        body.querySelector("[data-more]")?.addEventListener("click", () => { shown += 30; list(); });
        body.querySelector("[data-add]").onclick = () => { ex.unshift({ q: "", a: "" }); list(); body.querySelector("[data-q]").focus(); };
        body.querySelector("[data-next]").onclick = async (e) => {
          ex = ex.filter((x) => x.raw || x.a.trim());
          if (ex.length < 10) return list();
          e.target.disabled = true;
          try { await keep(); where(); } catch (err) { s.say(say(err), true); e.target.disabled = false; }
        };
      }
      async function read(files) {
        if (!files.length) return;
        if (files.reduce((n, f) => n + f.size, 0) > 60_000_000) return s.say(t("lab.err.lab_data_too_large"), true);
        s.say(t("tr.reading"));
        const b64 = (f) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.onerror = ko; r.readAsDataURL(f); });
        try {
          if (ex.length) await keep();
          await api("/api/lab/examples", { id: m.id, files: await Promise.all(files.map(async (f) => ({ name: f.name, data: await b64(f) }))) });
          await what();
        } catch (err) { s.say(say(err), true); }
      }

      const span = ([a, b]) => (b < 90 ? t("tr.time", { a, b }) : t("tr.hours", { a: Math.max(1, Math.round(a / 60)), b: Math.max(2, Math.ceil(b / 60)) }));
      async function where(open) {
        step(2);
        body.innerHTML = `<div data-places><p class="hint">${esc(t("lab.searching"))}</p></div>
          <details ${open ? "open" : ""}><summary>${esc(t("lm.advanced"))}</summary>
            <label>${esc(t("lab.train.base"))} <input data-base maxlength="200" value="${esc(set.base)}" placeholder="owner/model" data-tip="tip.lab.base"></label>
            <label>${esc(t("lab.train.epochs"))} <input type="number" data-epochs min="1" max="20" value="${set.epochs}" data-tip="tip.lab.epochs"></label>
            <label>${esc(t("lab.train.task"))} <select data-task data-tip="tip.lab.task"><option value="sft">${esc(t("lab.task.sft"))}</option><option value="dpo" ${set.task === "dpo" ? "selected" : ""}>${esc(t("lab.task.dpo"))}</option></select></label>
            <label class="check"><input type="checkbox" data-uf ${set.unfilter ? "checked" : ""} data-tip="tip.lab.uf.train"><span>${esc(t("lab.uf.train"))}</span></label>
            <label class="check" data-yes-row ${set.unfilter && !accepted ? "" : "hidden"}><input type="checkbox" data-yes ${set.yes ? "checked" : ""}><span>${esc(t("lab.uf.accept"))}</span></label>
          </details>
          <p class="hint">${esc(t("tr.then"))}</p>
          <div class="row"><button type="button" class="secondary" data-back data-tip="tip.tr.back">${esc(t("tr.back"))}</button><button type="button" data-go disabled data-tip="tip.lab.go">${esc(t("lab.train.go"))}</button></div>`;
        const q = (x) => body.querySelector(x), go = q("[data-go]");
        q("[data-back]").onclick = () => { step(1); list(); };
        q("[data-base]").onchange = (e) => { set.base = e.target.value.trim(); where(true); };
        q("[data-epochs]").onchange = (e) => { set.epochs = Math.max(1, Math.min(20, Number(e.target.value) || 3)); where(true); };
        q("[data-task]").onchange = (e) => { set.task = e.target.value; };
        q("[data-uf]").onchange = (e) => { set.unfilter = e.target.checked; q("[data-yes-row]").hidden = !set.unfilter || accepted; };
        q("[data-yes]").onchange = (e) => { set.yes = e.target.checked; };
        let r;
        try { r = await api("/api/lab/places", { id: m.id, chars: ex.reduce((n, e) => n + (e.raw || `${e.q || ""}${e.a}`).length, 0), epochs: set.epochs, base: set.base }); } catch (err) {
          if (!go.isConnected) return;
          q("[data-places]").innerHTML = "";
          // Which original it comes from is not known: the person writes it.
          if (/lab_needs_base/.test(String(err.message || err))) q("details").open = true;
          return s.say(say(err), true);
        }
        if (!go.isConnected) return;
        const why = (p) => (p.why === "cpu" ? t("tr.why.cpu") : p.why === "memory" ? t("lab.uf.why.memory") : say({ message: p.why }));
        const facts = (p) => (p.ok ? [p.card, span(p.minutes), p.credits ? t("tr.cost", { a: p.credits[0], b: p.credits[1] }) : t("tr.nocost")].filter(Boolean).join(" · ") : why(p));
        q("[data-places]").innerHTML = `${r.places.map((p) => `<label class="check tr-place"><input type="radio" name="tr-place" value="${p.place}" ${p.ok ? "" : "disabled"} ${p.recommended ? "checked" : ""} data-tip="tip.lab.place"><span><b>${esc(t(`lab.place.${p.place}`))}</b>${p.recommended ? ` <span class="lm-fit good">${esc(t("tr.best"))}</span>` : ""}<br><span class="hint">${esc(facts(p))}${p.ok ? `<br>${esc(t(`lab.place.${p.place}.hint`))}` : ""}</span>${p.why === "kaggle_not_connected" ? ` <button type="button" class="secondary" data-kaggle data-tip="tip.lab.uf.connect">${esc(t("kg.setup"))}</button>` : ""}</span></label>`).join("")}<p class="hint">${esc(t("tr.rough"))}</p>`;
        q("[data-kaggle]")?.addEventListener("click", (e) => { e.preventDefault(); window.BitPullKaggle.open(() => where()); });
        go.disabled = !r.places.some((p) => p.ok);
        go.onclick = async () => {
          const p = r.places.find((x) => x.place === q("[name=tr-place]:checked")?.value);
          if (!p) return;
          // Paid places only after a yes to the price.
          if (p.credits && !confirm(t("tr.pay", { a: p.credits[0], b: p.credits[1] }))) return;
          go.disabled = true;
          try {
            await api("/api/lab/train", { id: m.id, examples: true, task: set.task, epochs: set.epochs, base: set.base, place: p.place, ...(set.unfilter ? { unfilter: true, accept: set.yes } : {}) });
            s.remove();
            msg(t("lab.train.started"));
            show("work");
            draw();
          } catch (err) { s.say(say(err), true); go.disabled = false; }
        };
      }
      what();
    }

    /** The third step: the same question to the model as it was and to the new version, then the person decides. */
    async function openTry(m, n) {
      const s = sheet(t("tr.try.title", { name: `${m.name} v${n}` }), `<p class="hint">${esc(t("tr.try.hint"))}</p><div class="tr-chips"></div>
        <textarea data-ask rows="2" maxlength="4000" placeholder="${esc(t("tr.ask"))}" aria-label="${esc(t("tr.ask"))}" data-tip="tip.tr.ask"></textarea>
        <div class="row"><button type="button" data-cmp data-tip="tip.tr.compare">${esc(t("tr.compare"))}</button></div>
        <div class="tr-two" hidden><div><b>${esc(t("tr.before"))}</b><p data-before></p></div><div><b>${esc(t("tr.after"))}</b><p data-after></p></div></div>
        <div class="row"><button type="button" class="secondary" data-keep data-tip="tip.tr.keep">${esc(t("tr.keep"))}</button><button type="button" data-use-it data-tip="tip.lab.finish">${esc(t("lm.v.use"))}</button></div>`);
      const q = (x) => s.querySelector(x), cmp = q("[data-cmp]");
      cmp.onclick = async () => {
        const question = q("[data-ask]").value.trim();
        if (!question) return q("[data-ask]").focus();
        cmp.disabled = true;
        s.say(t("tr.wait"));
        try {
          const r = await api("/api/lab/compare", { id: m.id, n, question });
          q(".tr-two").hidden = false;
          q("[data-before]").textContent = r.before ?? "–";
          q("[data-after]").textContent = r.after;
          s.say("");
        } catch (err) { s.say(say(err), true); }
        cmp.disabled = false;
      };
      q("[data-keep]").onclick = () => s.remove();
      q("[data-use-it]").onclick = async (e) => {
        e.target.disabled = true;
        try { await api("/api/lab/finish", { id: m.id, n }); s.remove(); msg(t("lab.finished.ok", { n })); draw(); } catch (err) { s.say(say(err), true); e.target.disabled = false; }
      };
      // Questions from the person's own examples, ready to press.
      const { job } = await api("/api/lab/examples", { id: m.id }).catch(() => ({}));
      const asks = (job?.examples || []).filter((e) => e.q && e.q.length < 160).slice(0, 3);
      q(".tr-chips").innerHTML = asks.map((e, i) => `<button type="button" class="secondary" data-c="${i}" data-tip="tip.tr.example">${esc(e.q)}</button>`).join("");
      for (const b of s.querySelectorAll("[data-c]")) b.onclick = () => { q("[data-ask]").value = asks[Number(b.dataset.c)].q; cmp.click(); };
    }

    const tell = (id, text, bad) => { $(id).className = bad ? "msg error" : "msg"; $(id).textContent = text || ""; };
    // BitPull Stretch (2026-12-22): a model larger than the graphics card, on this computer alone.
    let stTimer = null, stWas = null;
    async function stretch() {
      if (!box.isConnected) return;
      let r;
      try { r = await api("/api/stretch"); } catch (err) { return tell("st-msg", say(err), true); }
      const now = r.state, busy = ["installing", "downloading", "loading"].includes(now.state);
      const name = (id) => r.models.find((m) => m.id === id)?.name || id;
      const speed = (m) => m.realSpeed ? t("st.speed.real", { n: m.realSpeed }) : t("st.speed.guess", { a: m.speed[0], b: m.speed[1] });
      const row = (m) => {
        const mine = now.model === m.id && now.state !== "failed" && now.state !== "off";
        return `<tr><td><b>${esc(m.name)}</b> <span class="hint">${esc(`${m.gb} GB · ${m.license}`)}</span><br><span class="hint">${esc(m.ok ? `${t(`st.mode.${m.mode}`)} · ${speed(m)}` : t(`st.why.${m.why}`, { need: m.needGb, have: m.haveGb }))}</span></td><td class="lab-actions">${mine ? `<button class="secondary" data-st-stop data-tip="tip.st.stop">${esc(t("st.stop"))}</button>` : m.ok ? `<button class="${m.id === r.suggestion ? "" : "secondary"}" data-st="${esc(m.id)}" ${busy ? "disabled" : ""} data-tip="tip.st.start">${esc(t(m.installed ? "st.start" : "st.download"))}</button>` : ""}</td></tr>`;
      };
      const table = (list) => `<table class="lab-versions"><tbody>${list.map(row).join("")}</tbody></table>`;
      // The best first, then what is installed, then the others from the largest that stays in memory.
      const rank = (m) => (m.id === now.model ? 0 : m.id === r.suggestion ? 1 : m.installed ? 2 : m.mode === "disk" ? 4 : 3);
      const good = r.models.filter((m) => m.ok).sort((a, b) => rank(a) - rank(b) || (a.mode === "disk" ? a.gb - b.gb : b.gb - a.gb));
      const no = r.models.filter((m) => !m.ok);
      const running = r.models.find((m) => m.id === now.model);
      const opened = [...$("st-box").querySelectorAll("details[open]")].map((d) => d.dataset.k);
      const more = (k, list) => (list.length ? `<details data-k="${k}" ${opened.includes(k) ? "open" : ""}><summary>${esc(t(`st.${k}`, { n: list.length }))}</summary>${table(list)}</details>` : "");
      $("st-box").innerHTML = `<p class="hint">${esc(t(r.machine.unified ? "st.machine.unified" : "st.machine", { ram: r.machine.ramGb, vram: r.machine.vramGb }))} ${esc(r.suggestion ? t("st.suggest", { name: name(r.suggestion) }) : t("st.suggest.none"))}</p>
        ${now.state !== "off" ? `<p class="status ${now.state === "ready" ? "ok" : now.state === "failed" ? "missing" : ""}">${esc(name(now.model))}: ${esc(t(`st.state.${now.state}`, { d: now.state === "loading" ? "" : now.detail || "", name: `${name(now.model)} · BitPull Stretch` }))}</p>` : ""}
        ${now.state === "ready" && running?.slow ? `<p class="hint">${esc(t("st.nolend", { n: running.realSpeed }))}</p>` : ""}
        <label class="check"><input type="checkbox" id="st-lend" ${r.lend ? "checked" : ""} data-tip="tip.st.lend"><span>${esc(t("st.lend", { n: r.minSpeed }))}</span></label>
        ${good.length ? table(good.slice(0, 6)) : ""}${more("others", good.slice(6))}${more("more", no)}`;
      for (const b of $("st-box").querySelectorAll("[data-st]")) b.addEventListener("click", async () => {
        const m = r.models.find((x) => x.id === b.dataset.st);
        if (m.mode === "disk" && !confirm(t("st.confirm", { name: m.name, a: m.speed[0], b: m.speed[1], gb: m.gb }))) return;
        b.disabled = true;
        try { await api("/api/stretch/start", { model: m.id, accept: m.mode === "disk" }); tell("st-msg", ""); } catch (err) { tell("st-msg", say(err), true); }
        stretch();
      });
      $("st-box").querySelector("[data-st-stop]")?.addEventListener("click", async () => {
        try { await api("/api/stretch/stop", {}); } catch (err) { tell("st-msg", say(err), true); }
        stretch();
      });
      $("st-lend").addEventListener("change", async (e) => { try { await api("/api/stretch/lend", { on: e.target.checked }); } catch (err) { e.target.checked = !e.target.checked; tell("st-msg", say(err), true); } });
      if (stWas !== null && stWas !== now.state && !busy) stored();
      stWas = now.state;
      clearTimeout(stTimer);
      if (busy) stTimer = setTimeout(() => stretch().catch(() => {}), 2000);
    }

    // Every model on this computer, and its complete removal.
    let have = null;
    async function stored() {
      try { have = await api("/api/models/stored"); } catch (err) { return tell("ms-msg", say(err), true); }
      list();
    }
    const nameOf = (m) => (m.kind === "part" ? t("ms.part.name") : m.name);
    function list() {
      if (!have) return;
      $("ms-total").textContent = t("ms.total", { used: gb(have.totalBytes), free: have.freeBytes === null ? "?" : gb(have.freeBytes) }) + (have.testing ? ` · ${t("ms.testing", { name: have.testing })}` : "");
      const q = $("ms-q").value.trim().toLowerCase(), by = $("ms-sort").value;
      const rows = have.models.filter((m) => !q || [nameOf(m), ...m.names].join(" ").toLowerCase().includes(q))
        .sort((a, b) => by === "name" ? nameOf(a).localeCompare(nameOf(b)) : by === "used" ? String(a.usedAt || "").localeCompare(String(b.usedAt || "")) : b.bytes - a.bytes);
      $("ms-list").innerHTML = rows.length ? `<table class="lab-versions"><tbody>${rows.map((m) => {
        const facts = [gb(m.bytes), { ollama: "Ollama", llamacpp: "llama.cpp", lemonade: "Lemonade", clm: "llama.cpp", lab: "Soup" }[m.engine], t(`ms.kind.${m.kind}`), m.speed ? t("st.speed.real", { n: m.speed }) : "", m.lent ? t("ms.lent") : "", m.running ? t("ms.running") : "", m.usedAt ? t("ms.used", { date: new Date(m.usedAt).toLocaleDateString(o.lang) }) : ""].filter(Boolean).join(" · ");
        const note = m.slow && m.speed ? t("ms.slow", { n: m.speed, min: have.minSpeed }) : m.lent && m.speed && have.costBelow && m.speed < have.costBelow ? t("ms.cost", { n: m.speed }) : "";
        return `<tr><td><b>${esc(nameOf(m))}</b>${m.names.length ? ` <span class="hint">${esc(m.names.join(", "))}</span>` : ""}<br><span class="hint" title="${esc(m.folder)}">${esc(facts)}</span>${note ? `<br><span class="hint">${esc(note)}</span>` : ""}</td><td class="lab-actions"><button class="secondary" data-ms="${esc(m.key)}" data-tip="tip.ms.delete">${esc(t("ms.delete"))}</button></td></tr>`;
      }).join("")}</tbody></table>` : `<p class="hint">${esc(t("ms.none"))}</p>`;
      wireDelete($("ms-list"));
    }
    function wireDelete(el) {
      for (const b of el.querySelectorAll("[data-ms]")) b.addEventListener("click", async () => {
        const m = have.models.find((x) => x.key === b.dataset.ms);
        if (!confirm(t("ms.ask", { name: nameOf(m), gb: gb(m.bytes) }))) return;
        b.disabled = true;
        try {
          const r = await api("/api/models/remove", { key: m.key });
          const why = (w) => (t(`ms.why.${w}`) === `ms.why.${w}` ? w : t(`ms.why.${w}`));
          msg(r.ok ? t("ms.done", { gb: gb(r.freedBytes) }) : t("ms.left", { list: r.left.map((x) => `${x.path} (${why(x.why)})`).join("; ") }), !r.ok);
        } catch (err) { msg(say(err), true); }
        await stored();
        draw();
        stretch();
      });
    }
    $("ms-q").addEventListener("input", list);
    $("ms-sort").addEventListener("change", list);

    $("lab-token-save").addEventListener("click", async () => {
      try { await api("/api/lab/token", { token: $("lab-token").value }); $("lab-token").value = ""; msg(t("lab.token.saved")); draw(); } catch (err) { msg(say(err), true); }
    });
    $("lab-form").addEventListener("submit", (e) => { e.preventDefault(); search(); });
    // The box emptied: the suggestions come back.
    $("lab-q").addEventListener("input", () => { if (!$("lab-q").value.trim()) search(); });
    const refresh = async () => { engine(); stretch(); await stored(); return draw(); };
    show(page);
    refresh();
    return { refresh };
  }

  window.BitPullModelLab = { mount };
})();
