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
      const code = /^((?:lab|kaggle)_[a-z_]+)/.exec(m)?.[1];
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
      </section>
      <section class="lab-sec" id="lab-train" hidden></section>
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

    async function files(repo) {
      $("lab-files").innerHTML = `<p class="hint">${esc(t("lab.searching"))}</p>`;
      try {
        const r = await api("/api/lab/files", { repo });
        $("lab-files").innerHTML = `<div class="card"><b>${esc(repo)}</b> <span class="hint">${esc(r.license || t("lab.license.unknown"))} · ${esc(r.lendable ? t("lab.lendable") : t("lab.notlendable"))}${r.trainBase ? ` · ${esc(t("lab.trainbase", { base: r.trainBase }))}` : ` · ${esc(t("lab.notrainbase"))}`}</span>
          <table class="lab-versions"><tbody>${r.files.map((f) => `<tr><td>${esc(f.quant || f.file)}</td><td>${esc(gb(f.bytes))}</td><td class="lab-actions"><button class="secondary" data-get="${esc(f.file)}" data-scope="me" data-tip="tip.lab.get.me">${esc(t("lab.get.me"))}</button> <button class="secondary" data-get="${esc(f.file)}" data-scope="group" data-tip="tip.lab.get.group">${esc(t("lab.get.group"))}</button></td></tr>`).join("") || `<tr><td>${esc(t("lab.nofiles"))}</td></tr>`}</tbody></table></div>`;
        for (const b of $("lab-files").querySelectorAll("[data-get]")) b.addEventListener("click", async () => {
          // No licence stated: said, and confirmed by the person.
          if (!r.license && !confirm(t("lab.license.none.confirm", { repo }))) return;
          b.disabled = true;
          try {
            await api("/api/lab/download", { repo, file: b.dataset.get, scope: b.dataset.scope, accept: !r.license });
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

    $("lab-token-save").addEventListener("click", async () => {
      try { await api("/api/lab/token", { token: $("lab-token").value }); $("lab-token").value = ""; msg(t("lab.token.saved")); draw(); } catch (err) { msg(say(err), true); }
    });
    $("lab-search").addEventListener("click", search);
    $("lab-q").addEventListener("keydown", (e) => { if (e.key === "Enter") search(); });
    draw();
    return { refresh: draw };
  }

  window.BitPullModelLab = { mount };
})();
