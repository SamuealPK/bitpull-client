// The Models tab (2026-12-12): any open-weight model from Hugging Face, for the person or their group; trained with
// Soup in versions; the finished version is the model's current one, used everywhere, and lent if the owner wants.
// Loaded by index.html the first time the tab opens: window.BitPullModelLab.mount(box, { api, t, explain, lang }).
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
    box.innerHTML = `
      <section class="lab-sec">
        <h2>${esc(t("lab.mine.title"))}</h2>
        <p class="hint">${esc(t("lab.mine.hint"))}</p>
        <div id="lab-models"></div>
        <div class="msg" id="lab-msg"></div>
      </section>
      <section class="lab-sec">
        <h2>${esc(t("lab.get.title"))}</h2>
        <p class="hint">${esc(t("lab.get.hint"))}</p>
        <div class="row"><input id="lab-q" type="search" maxlength="100" placeholder="${esc(t("lab.get.placeholder"))}" data-tip="tip.lab.search"><button id="lab-search" data-tip="tip.lab.search">${esc(t("lab.get.search"))}</button></div>
        <div id="lab-results"></div>
        <div id="lab-files"></div>
        <div id="lab-engine"></div>
      </section>
      <section class="lab-sec" id="lab-train" hidden></section>
      <section class="lab-sec" id="lab-stretch">
        <h2>${esc(t("st.title"))}</h2>
        <p class="hint">${esc(t("st.text"))}</p>
        <div id="st-box"></div>
        <div class="msg" id="st-msg"></div>
      </section>
      <section class="lab-sec" id="lab-stored">
        <h2>${esc(t("ms.title"))}</h2>
        <p class="hint">${esc(t("ms.hint"))}</p>
        <p id="ms-total"></p>
        <div class="row"><input id="ms-q" type="text" maxlength="60" placeholder="${esc(t("ms.search"))}" aria-label="${esc(t("ms.search"))}" data-tip="tip.ms.search"><select id="ms-sort" aria-label="${esc(t("tip.ms.sort"))}" data-tip="tip.ms.sort"><option value="size">${esc(t("ms.sort.size"))}</option><option value="used">${esc(t("ms.sort.used"))}</option><option value="name">${esc(t("ms.sort.name"))}</option></select></div>
        <div id="ms-list"></div>
        <div class="msg" id="ms-msg"></div>
      </section>
      <section class="lab-sec">
        <h2>${esc(t("lab.token.title"))}</h2>
        <p class="hint">${esc(t("lab.token.hint"))}</p>
        <div class="row"><input id="lab-token" type="password" autocomplete="off" maxlength="200" placeholder="hf_…" data-tip="tip.lab.token"><button class="secondary" id="lab-token-save" data-tip="tip.lab.token">${esc(t("lab.token.save"))}</button></div>
        <p class="hint" id="lab-token-state"></p>
      </section>`;
    const $ = (id) => box.querySelector(`#${id}`);
    const msg = (text, bad) => { $("lab-msg").className = bad ? "msg error" : "msg"; $("lab-msg").textContent = text || ""; };
    let timer = null;
    let accepted = false;

    async function draw() {
      let r;
      try { r = await api("/api/lab"); } catch (err) { return msg(say(err), true); }
      $("lab-token-state").textContent = t(r.hfToken ? "lab.token.set" : "lab.token.none");
      const running = r.tasks.filter((x) => x.state === "running");
      accepted = !!r.unfilterAccepted;
      const lastFailed = r.tasks.filter((x) => x.state === "failed").slice(-1)[0];
      $("lab-models").innerHTML = r.models.length ? r.models.map((m) => {
        const task = running.find((x) => x.model === m.id);
        const lendOk = m.license && m.lendable !== false;
        return `<div class="lab-model card" data-id="${esc(m.id)}">
          <div class="lab-head"><b>${esc(m.name)}</b> <span class="hint">${esc(m.repo)} · ${esc(m.license || t("lab.license.unknown"))} · ${esc(t(m.scope === "group" ? "lab.scope.group" : "lab.scope.me"))}</span></div>
          ${m.current ? `<p class="hint">${esc(t("lab.current", { n: m.current, name: `lab-${m.name}:latest` }))}</p>` : ""}
          <label class="check"><input type="checkbox" data-lend="${esc(m.id)}" ${m.lend ? "checked" : ""} ${m.current ? "" : "disabled"} data-tip="tip.lab.lend"><span>${esc(t("lab.lend"))}</span></label>
          ${!lendOk ? `<p class="hint">${esc(t("lab.lend.license"))}</p>` : ""}
          <table class="lab-versions"><tbody>${m.versions.map((v) => `<tr>
            <td>v${v.n}</td>
            <td>${esc(t(v.kind === "unfilter" ? "lab.v.unfiltered" : v.kind === "train" ? "lab.v.trained" : "lab.v.downloaded"))}${v.kind === "train" && v.unfiltered ? ` · ${esc(t("lab.v.unfiltered"))}` : ""}${v.unfiltered?.refusals ? ` · <span title="${esc(t("lab.uf.kept"))}">${esc(v.unfiltered.before ? t("lab.uf.measured", { before: v.unfiltered.before, after: v.unfiltered.refusals }) : v.unfiltered.refusals)}</span>` : ""}${v.data ? ` · ${esc(t("lab.v.rows", { n: v.data.rows }))}` : ""}</td>
            <td>${esc(v.status === "running" ? t("lab.v.running") : v.status === "failed" ? t("lab.v.failed") : v.finished ? t("lab.v.finished") : t("lab.v.draft"))}${v.error ? ` <span class="hint" title="${esc(say(v.error))}">⚠</span>` : ""}</td>
            <td class="lab-actions">
              ${v.status === "ready" && !v.finished ? `<button class="secondary" data-finish="${v.n}" data-tip="tip.lab.finish">${esc(t("lab.finish"))}</button>` : ""}
              ${v.status !== "running" && !(m.current === v.n && m.versions.length > 1) ? `<button class="secondary" data-remove="${v.n}" data-tip="tip.lab.remove">${esc(t("lab.remove"))}</button>` : ""}
            </td></tr>`).join("")}</tbody></table>
          ${task ? `<div class="lab-task"><progress max="100" value="${task.progress}"></progress> <span class="hint">${esc(task.lines.slice(-1)[0] || t("lab.working"))}</span>${task.what === "download" ? "" : ` <button class="secondary" data-stop="${esc(m.id)}" data-tip="tip.lab.stop">${esc(t("vs.stop"))}</button>`}</div>` : ""}
          ${m.scope === "me" && !task && m.canUnfilter ? `<button data-unfilter="${esc(m.id)}" data-tip="tip.lab.uf">${esc(t("lab.uf"))}</button>` : ""}
          ${m.scope === "me" && !task ? `<button class="secondary" data-train="${esc(m.id)}" data-tip="tip.lab.train">${esc(t("lab.train"))}</button>` : ""}
        </div>`;
      }).join("") : `<p class="hint">${esc(t("lab.mine.none"))}</p>`;
      // Models of the catalogue already here, with open weights: the same button.
      if (r.installed?.length) $("lab-models").insertAdjacentHTML("beforeend", `<h3>${esc(t("lab.uf.installed"))}</h3><ul class="lab-list">${r.installed.map((m) => `<li><b>${esc(m.name)}</b> <span class="hint">${esc(m.id)} · ${esc(m.license)}</span> <button data-unfilter="${esc(m.id)}" data-name="${esc(m.name)}" data-tip="tip.lab.uf">${esc(t("lab.uf"))}</button></li>`).join("")}</ul>`);
      for (const b of $("lab-models").querySelectorAll("[data-unfilter]")) b.addEventListener("click", () => openUnfilter(b.dataset.unfilter, b.dataset.name || r.models.find((m) => m.id === b.dataset.unfilter)?.name || ""));
      for (const b of $("lab-models").querySelectorAll("[data-stop]")) b.addEventListener("click", async () => {
        b.disabled = true;
        try { await api("/api/lab/stop", { id: b.dataset.stop }); msg(t("lab.stopped")); } catch (err) { msg(say(err), true); }
        draw();
      });
      if (lastFailed && !running.length && lastFailed.error !== "lab_stopped") msg(`${t("lab.failed")}: ${say(lastFailed.error || "")}`, true);
      clearTimeout(timer);
      if (running.length) timer = setTimeout(() => draw().catch(() => {}), 2000);
      for (const m of r.models) {
        const card = $("lab-models").querySelector(`[data-id="${CSS.escape(m.id)}"]`);
        card?.querySelector("[data-lend]")?.addEventListener("change", async (e) => {
          const on = e.target.checked;
          // Not clearly allowed by its licence (or none stated): the person is told which, and confirms.
          if (on && !m.lendable && !confirm(t("lab.lend.confirm", { license: m.license || t("lab.license.unknown") }))) { e.target.checked = false; return; }
          try { await api("/api/lab/lend", { id: m.id, on, accept: on && !m.lendable }); } catch (err) { e.target.checked = !on; msg(say(err), true); }
        });
        for (const b of card?.querySelectorAll("[data-finish]") || []) b.addEventListener("click", async () => {
          try { await api("/api/lab/finish", { id: m.id, n: Number(b.dataset.finish) }); msg(t("lab.finished.ok", { n: b.dataset.finish })); draw(); } catch (err) { msg(say(err), true); }
        });
        for (const b of card?.querySelectorAll("[data-remove]") || []) b.addEventListener("click", async () => {
          if (!confirm(t("lab.remove.ask", { n: b.dataset.remove, name: m.name }))) return;
          try { await api("/api/lab/remove", { id: m.id, n: Number(b.dataset.remove) }); draw(); } catch (err) { msg(say(err), true); }
        });
        card?.querySelector("[data-train]")?.addEventListener("click", () => openTrain(m));
      }
    }

    async function search() {
      const q = $("lab-q").value.trim();
      if (!q) return;
      $("lab-results").innerHTML = `<p class="hint">${esc(t("lab.searching"))}</p>`;
      $("lab-files").innerHTML = "";
      try {
        const r = await api("/api/lab/search", { q });
        $("lab-results").innerHTML = r.models.length ? `<ul class="lab-list">${r.models.map((m) => `<li><button class="link" data-repo="${esc(m.repo)}" data-tip="tip.lab.pick">${esc(m.repo)}</button> <span class="hint">${esc(num(m.downloads))} ↓ · ${esc(m.license || t("lab.license.unknown"))}${m.lendable ? ` · ${esc(t("lab.lendable"))}` : ""}${m.gated ? ` · ${esc(t("lab.gated"))}` : ""}</span></li>`).join("")}</ul>` : `<p class="hint">${esc(t("lab.none"))}</p>`;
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

    async function files(repo) {
      $("lab-files").innerHTML = `<p class="hint">${esc(t("lab.searching"))}</p>`;
      try {
        const r = await api("/api/lab/files", { repo });
        const fit = r.fit || { me: "unknown", group: "unknown" };
        // Said before the download: it starts here, after updating Ollama, or in no version yet.
        const bad = fit.me === "update" || fit.me === "unsupported";
        const fitLine = fit.me === "unknown" ? "" : `<p class="${bad ? "missing" : "hint"}">${esc(t(`lab.fit.${fit.me}`, { arch: fit.arch, version: fit.newest || "" }))}${fit.group === "unsupported" && fit.me !== "unsupported" ? ` ${esc(t("lab.fit.group.no"))}` : ""}${fit.me === "update" ? ` <button class="secondary" data-engine-update data-tip="tip.lab.engine.update">${esc(t("lab.engine.update"))}</button>` : ""}${fit.me === "unsupported" ? ` <button class="secondary" data-watch data-tip="tip.lab.watch">${esc(t(r.watched ? "lab.watch.off" : "lab.watch.on"))}</button>` : ""}</p>`;
        $("lab-files").innerHTML = `<div class="card"><b>${esc(repo)}</b> <span class="hint">${esc(r.license || t("lab.license.unknown"))} · ${esc(r.lendable ? t("lab.lendable") : t("lab.notlendable"))}${r.trainBase ? ` · ${esc(t("lab.trainbase", { base: r.trainBase }))}` : ` · ${esc(t("lab.notrainbase"))}`}</span>${fitLine}
          <table class="lab-versions"><tbody>${r.files.map((f) => `<tr><td>${esc(f.quant || f.file)}</td><td>${esc(gb(f.bytes))}</td><td class="lab-actions"><button class="secondary" data-get="${esc(f.file)}" data-scope="me" data-tip="tip.lab.get.me">${esc(t("lab.get.me"))}</button> <button class="secondary" data-get="${esc(f.file)}" data-scope="group" data-tip="tip.lab.get.group">${esc(t("lab.get.group"))}</button></td></tr>`).join("") || `<tr><td>${esc(t("lab.nofiles"))}</td></tr>`}</tbody></table></div>`;
        $("lab-files").querySelector("[data-engine-update]")?.addEventListener("click", (e) => updateEngine(e.target));
        $("lab-files").querySelector("[data-watch]")?.addEventListener("click", async (e) => {
          e.target.disabled = true;
          try { await api("/api/lab/watch", { repo, on: !r.watched }); msg(t(r.watched ? "lab.watch.off.ok" : "lab.watch.on.ok")); files(repo); engine(); } catch (err) { msg(say(err), true); e.target.disabled = false; }
        });
        for (const b of $("lab-files").querySelectorAll("[data-get]")) b.addEventListener("click", async () => {
          // No licence stated: said, and confirmed by the person.
          if (!r.license && !confirm(t("lab.license.none.confirm", { repo }))) return;
          const wont = b.dataset.get.endsWith(".gguf") && (b.dataset.scope === "group" ? fit.group === "unsupported" : bad);
          if (wont && !confirm(t("lab.fit.anyway", { repo }))) return;
          b.disabled = true;
          try {
            await api("/api/lab/download", { repo, file: b.dataset.get, scope: b.dataset.scope, accept: !r.license, force: wont });
            msg(t(b.dataset.scope === "group" ? "lab.get.group.ok" : "lab.get.me.ok"));
            draw();
          } catch (err) { msg(say(err), true); b.disabled = false; }
        });
      } catch (err) { $("lab-files").innerHTML = `<p class="msg error">${esc(say(err))}</p>`; }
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
          try { await api("/api/lab/unfilter", { id, place, accept: !!yes?.checked }); d.remove(); msg(t("lab.uf.started")); draw(); } catch (err) { bad(err); ready(); }
        };
      }
      places();
    }

    function openTrain(m) {
      const s = $("lab-train");
      s.hidden = false;
      s.innerHTML = `<h2>${esc(t("lab.train.title", { name: m.name }))}</h2>
        <p class="hint">${esc(t("lab.train.hint"))}</p>
        <label>${esc(t("lab.train.data"))} <input type="file" id="lab-data" accept=".jsonl,.json,application/json" data-tip="tip.lab.data"></label>
        <label>${esc(t("lab.train.task"))} <select id="lab-task" data-tip="tip.lab.task"><option value="sft">${esc(t("lab.task.sft"))}</option><option value="dpo">${esc(t("lab.task.dpo"))}</option></select></label>
        <label>${esc(t("lab.train.epochs"))} <input type="number" id="lab-epochs" min="1" max="20" value="3" data-tip="tip.lab.epochs"></label>
        <label>${esc(t("lab.train.base"))} <input id="lab-base" maxlength="200" value="${esc(m.trainBase || "")}" placeholder="owner/model" data-tip="tip.lab.base"></label>
        <label>${esc(t("lab.train.place"))} <select id="lab-place" data-tip="tip.lab.place"><option value="mine">${esc(t("lab.place.mine"))}</option><option value="group">${esc(t("lab.place.group"))}</option><option value="community">${esc(t("lab.place.community"))}</option><option value="rented">${esc(t("lab.place.rented"))}</option><option value="kaggle">${esc(t("lab.place.kaggle"))}</option></select></label>
        <label class="check"><input type="checkbox" id="lab-uf" data-tip="tip.lab.uf.train"><span>${esc(t("lab.uf.train"))}</span></label>
        <label class="check" id="lab-uf-yes-row" hidden><input type="checkbox" id="lab-uf-yes"><span>${esc(t("lab.uf.accept"))}</span></label>
        <p class="hint" id="lab-place-hint">${esc(t("lab.place.mine.hint"))}</p>
        <div class="row"><button id="lab-go" data-tip="tip.lab.go">${esc(t("lab.train.go"))}</button> <button class="secondary" id="lab-cancel" data-tip="tip.lab.cancel">${esc(t("lab.cancel"))}</button></div>
        <div class="msg" id="lab-train-msg"></div>`;
      const place = s.querySelector("#lab-place");
      place.addEventListener("change", () => { s.querySelector("#lab-place-hint").textContent = t(`lab.place.${place.value}.hint`); });
      s.querySelector("#lab-uf").addEventListener("change", (e) => { s.querySelector("#lab-uf-yes-row").hidden = !e.target.checked || accepted; });
      s.querySelector("#lab-cancel").addEventListener("click", () => { s.hidden = true; });
      s.querySelector("#lab-go").addEventListener("click", async () => {
        const out = s.querySelector("#lab-train-msg");
        const f = s.querySelector("#lab-data").files[0];
        if (!f) { out.className = "msg error"; out.textContent = t("lab.train.needdata"); return; }
        if (f.size > 140_000_000) { out.className = "msg error"; out.textContent = t("lab.err.lab_data_too_large"); return; }
        try {
          // What it needs and costs, said first; paid places only after a yes.
          const q = await api("/api/lab/quote", { id: m.id, base: s.querySelector("#lab-base").value.trim(), place: place.value });
          const parts = place.value === "kaggle" ? [t("lab.kaggle.as", { user: q.kaggleUser }), t("lab.quote.kaggle", { n: q.kaggleHoursLeft ?? "?" })] : [t("lab.quote.card", { gpu: q.gpu })];
          if (q.stream) parts.push(t("lab.quote.stream"));
          if (q.creditsPerHour > 0) parts.push(t("lab.quote.price", { n: q.creditsPerHour }));
          if (q.gated) parts.push(t("lab.quote.gated"));
          if (!confirm(`${parts.join("\n")}\n\n${t("lab.quote.go")}`)) return;
          await api("/api/lab/train", { id: m.id, dataText: await f.text(), task: s.querySelector("#lab-task").value, epochs: Number(s.querySelector("#lab-epochs").value) || 3, base: s.querySelector("#lab-base").value.trim(), place: place.value, ...(s.querySelector("#lab-uf").checked ? { unfilter: true, accept: s.querySelector("#lab-uf-yes").checked } : {}) });
          s.hidden = true;
          msg(t("lab.train.started"));
          draw();
        } catch (err) {
          out.className = "msg error"; out.textContent = say(err);
          // No account yet: the guided window, then the person presses Start again.
          if (/kaggle_not_connected/.test(String(err.message || err))) window.BitPullKaggle.open(() => { out.textContent = ""; });
        }
      });
      s.scrollIntoView({ behavior: "smooth" });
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
      for (const b of $("ms-list").querySelectorAll("[data-ms]")) b.addEventListener("click", async () => {
        const m = have.models.find((x) => x.key === b.dataset.ms);
        if (!confirm(t("ms.ask", { name: nameOf(m), gb: gb(m.bytes) }))) return;
        b.disabled = true;
        try {
          const r = await api("/api/models/remove", { key: m.key });
          const why = (w) => (t(`ms.why.${w}`) === `ms.why.${w}` ? w : t(`ms.why.${w}`));
          tell("ms-msg", r.ok ? t("ms.done", { gb: gb(r.freedBytes) }) : t("ms.left", { list: r.left.map((x) => `${x.path} (${why(x.why)})`).join("; ") }), !r.ok);
        } catch (err) { tell("ms-msg", say(err), true); }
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
    $("lab-search").addEventListener("click", search);
    $("lab-q").addEventListener("keydown", (e) => { if (e.key === "Enter") search(); });
    draw();
    engine();
    stretch();
    stored();
    return { refresh: () => { engine(); stretch(); stored(); return draw(); } };
  }

  window.BitPullModelLab = { mount };
})();
