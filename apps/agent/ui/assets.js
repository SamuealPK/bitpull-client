// Resources for videos (owner's decision, 2026-12-09): BitPull's shared list (free or for credits, stars, reports),
// free libraries (Poly Haven, ambientCG) and "My resources" (made, got, taken; published with their price).
// Mounted by the Video page: window.BitPullAssets.mount(box, host).
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const CATS = ["character", "creature", "environment", "prop", "vehicle", "material", "animation", "lighting", "effect", "audio", "other"];
  const REASONS = ["malicious", "broken", "copyright", "preview", "spam", "other"];
  const https = (u) => (/^https:\/\//.test(String(u || "")) ? String(u) : "");

  function sheet(html) {
    const d = document.createElement("div");
    d.className = "sk-ask";
    d.innerHTML = `<div class="sheet sk-detail" role="dialog" aria-modal="true">${html}</div>`;
    d.addEventListener("click", (e) => { if (e.target === d) d.remove(); });
    d.addEventListener("keydown", (e) => { if (e.key === "Escape") d.remove(); });
    document.body.append(d);
    return d;
  }

  /** A yes/no in the page (the desktop window may not show the browser's own dialogs). */
  function ask(text, t) {
    return new Promise((resolve) => {
      const d = sheet(`<p></p><div class="row"><button class="secondary" data-no data-tip="as.tip.cancel"></button><button data-yes data-tip="as.tip.yes"></button></div>`);
      d.querySelector("p").textContent = text;
      d.querySelector("[data-no]").textContent = t("as.no");
      d.querySelector("[data-yes]").textContent = t("as.yes");
      const done = (v) => { d.remove(); resolve(v); };
      d.querySelector("[data-no]").onclick = () => done(false);
      d.querySelector("[data-yes]").onclick = () => done(true);
      d.addEventListener("click", (e) => { if (e.target === d) resolve(false); });
      d.querySelector("[data-yes]").focus();
    });
  }

  function mount(box, host) {
    const { api, t, explain, fileUrl, videos } = host;
    host = { ...host, confirm: host.confirm || ((text) => ask(text, t)) };
    const st = { tab: "shared", q: "", cat: "", sort: "popular", free: false, kind: "", offset: 0, mine: null };
    let timer = null;
    box.innerHTML = `
      <div class="sk-head"><h2>${esc(t("as.title"))}</h2></div>
      <p class="hint">${esc(t("as.lead"))}</p>
      <div class="sk-tabs" role="tablist">${["shared", "library", "mine"].map((k) => `<button role="tab" data-as-tab="${k}" data-tip="as.tip.tab.${k}">${esc(t(`as.tab.${k}`))}</button>`).join("")}</div>
      <div class="sk-search"><input type="search" id="as-q" placeholder="${esc(t("as.search"))}" autocomplete="off"></div>
      <div class="sk-kinds" id="as-filters"></div>
      <div class="msg" id="as-msg"></div>
      <div id="as-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px"></div>
      <div class="row" style="margin-top:10px"><button class="secondary" id="as-more" hidden data-tip="as.tip.more">${esc(t("as.more"))}</button></div>`;
    const $ = (id) => box.querySelector(`#${id}`);
    const msg = (text, bad) => { $("as-msg").textContent = text || ""; $("as-msg").className = `msg${bad ? " bad" : ""}`; };
    const fail = (e) => msg(explain ? explain(e) : String(e.message || e), true);
    const stars = (r) => (r.rating == null ? `<span class="hint">${esc(t("as.nostars"))}</span>` : `<span class="sk-stars">★ ${esc(r.rating)} <span class="hint">(${esc(r.ratings)})</span></span>`);
    const price = (p) => (p ? esc(t("as.price", { n: p })) : esc(t("as.free")));
    const card = (img, title, line, foot, attrs) =>
      `<button class="sk-card" style="text-align:left;cursor:pointer;padding:0;overflow:hidden" ${attrs}>${img ? `<img src="${esc(img)}" alt="" loading="lazy" style="width:100%;aspect-ratio:1;object-fit:cover;background:var(--bg)">` : `<div style="width:100%;aspect-ratio:1;background:var(--bg)"></div>`}
        <div style="padding:8px 10px;display:flex;flex-direction:column;gap:4px"><strong>${esc(title)}</strong><span class="hint">${line}</span><div class="row">${foot}</div></div></button>`;

    function filters() {
      const f = $("as-filters");
      if (st.tab === "shared") {
        f.innerHTML = `${["", ...CATS].map((c) => `<button data-as-cat="${c}" class="${st.cat === c ? "on" : ""}" data-tip="as.tip.cat">${esc(t(c ? `as.cat.${c}` : "as.cat.all"))}</button>`).join("")}
          <select id="as-sort" aria-label="${esc(t("as.sort"))}" data-tip="as.tip.sort">${["popular", "rating", "new", "price"].map((s) => `<option value="${s}" ${st.sort === s ? "selected" : ""}>${esc(t(`as.sort.${s}`))}</option>`).join("")}</select>
          <label class="hint"><input type="checkbox" id="as-free" ${st.free ? "checked" : ""}> ${esc(t("as.onlyfree"))}</label>`;
        f.querySelectorAll("[data-as-cat]").forEach((b) => b.addEventListener("click", () => { st.cat = b.dataset.asCat; st.offset = 0; load(); }));
        $("as-sort").addEventListener("change", (e) => { st.sort = e.target.value; st.offset = 0; load(); });
        $("as-free").addEventListener("change", (e) => { st.free = e.target.checked; st.offset = 0; load(); });
        // Counts per category, when the list has them.
        api("/api/assets/categories").then((r) => f.querySelectorAll("[data-as-cat]").forEach((b) => { const n = r.categories?.[b.dataset.asCat]; if (n) b.textContent += ` ${n}`; })).catch(() => {});
      } else if (st.tab === "library") {
        f.innerHTML = ["", "model", "hdri", "texture", "material"].map((k) => `<button data-as-kind="${k}" class="${st.kind === k ? "on" : ""}" data-tip="as.tip.kind">${esc(t(k ? `as.kind.${k}` : "as.cat.all"))}</button>`).join("") + `<span class="hint">${esc(t("as.library.note"))}</span>`;
        f.querySelectorAll("[data-as-kind]").forEach((b) => b.addEventListener("click", () => { st.kind = b.dataset.asKind; load(); }));
      } else f.innerHTML = "";
    }

    async function load(append) {
      box.querySelectorAll("[data-as-tab]").forEach((b) => b.classList.toggle("on", b.dataset.asTab === st.tab));
      $("as-q").closest(".sk-search").hidden = st.tab === "mine";
      if (!append) filters();
      msg(t("as.loading"));
      try {
        if (st.tab === "shared") await loadShared(append);
        else if (st.tab === "library") await loadLibrary();
        else await loadMine();
        msg("");
      } catch (e) { fail(e); }
    }

    async function loadShared(append) {
      const r = await api("/api/assets/search", { q: st.q || undefined, category: st.cat || undefined, sort: st.sort, free: st.free || undefined, offset: st.offset || undefined });
      const html = r.assets.map((a) => card(https(a.previews[0]), a.title, `${esc(t(`as.cat.${a.category}`))} · ${esc(a.byBitpull ? "BitPull" : a.by)}`, `${stars(a)}<strong>${price(a.price)}</strong>`, `data-as-id="${esc(a.id)}" data-tip="as.tip.open"`)).join("");
      $("as-list").innerHTML = (append ? $("as-list").innerHTML : "") + (html || (append ? "" : `<p class="hint">${esc(t("as.none"))}</p>`));
      $("as-more").hidden = !r.more;
      $("as-list").querySelectorAll("[data-as-id]").forEach((b) => (b.onclick = () => detail(b.dataset.asId)));
    }

    async function loadLibrary() {
      const r = await api("/api/assets/library", { q: st.q, kind: st.kind || undefined });
      $("as-list").innerHTML = r.items.map((i) => card(https(i.thumb), i.title, `${esc(i.provider === "polyhaven" ? "Poly Haven" : "ambientCG")} · CC0 · ${esc(t(`as.kind.${i.kind}`))}`, `<span class="hint">${esc(t("as.free"))}</span><span class="sk-badge" data-tip="as.tip.take">${esc(t("as.take"))}</span>`, `data-as-prov="${esc(i.provider)}" data-as-lib="${esc(i.id)}" data-tip="as.tip.take"`)).join("") || `<p class="hint">${esc(t("as.none"))}</p>`;
      $("as-more").hidden = true;
      $("as-list").querySelectorAll("[data-as-lib]").forEach((b) => (b.onclick = async () => {
        msg(t("as.taking"));
        try { const x = await api("/api/assets/library/take", { provider: b.dataset.asProv, id: b.dataset.asLib }); msg(t("as.taken", { name: x.name })); } catch (e) { fail(e); }
      }));
    }

    async function loadMine() {
      const r = await api("/api/assets/mine");
      st.mine = r;
      const pub = new Map(r.published.map((p) => [p.name, p]));
      const items = await Promise.all(r.local.map(async (a) => {
        const img = a.previews[0] ? await fileUrl(a.previews[0]) : "";
        const p = a.published ? pub.get(a.name) : null;
        const from = a.from === "bitpull" ? t("as.from.bitpull", { by: a.by || "" }) : a.from === "library" ? t("as.from.library", { by: a.by || "" }) : p ? t("as.from.published", { price: p.price ? t("as.price", { n: p.price }) : t("as.free") }) : t("as.from.mine");
        return card(img, a.title, `${esc(t(`as.cat.${a.category}`))} · ${esc(from)}`, p ? stars(p) : "", `data-as-local="${esc(a.name)}" data-tip="as.tip.open"`);
      }));
      $("as-list").innerHTML = `<p class="hint" style="grid-column:1/-1">${esc(t("as.mine.hint", { dir: r.dir }))}${r.earned ? ` · <strong>${esc(t("as.earned", { n: Math.round(r.earned * 100) / 100 }))}</strong>` : ""}</p>` + (items.join("") || `<p class="hint">${esc(t("as.mine.none"))}</p>`);
      $("as-more").hidden = true;
      $("as-list").querySelectorAll("[data-as-local]").forEach((b) => (b.onclick = () => localDetail(b.dataset.asLocal)));
    }

    /** Asks which video, among the person's. */
    async function pickVideo(name) {
      const list = await videos();
      if (!list.length) return msg(t("as.novideo"), true);
      const d = sheet(`<h3>${esc(t("as.use.title"))}</h3><select id="as-vsel">${list.map((v) => `<option value="${esc(v.folder)}">${esc(v.title)}</option>`).join("")}</select>
        <div class="row"><button data-ok data-tip="as.tip.use">${esc(t("as.use"))}</button><button class="secondary" data-no data-tip="as.tip.cancel">${esc(t("as.cancel"))}</button></div>`);
      d.querySelector("[data-no]").onclick = () => d.remove();
      d.querySelector("[data-ok]").onclick = async () => {
        try { await api("/api/assets/use", { folder: d.querySelector("#as-vsel").value, name }); d.remove(); msg(t("as.used")); } catch (e) { d.remove(); fail(e); }
      };
    }

    const facts = (s, extra = []) => {
      const rows = [["objects", s.objects], ["polygons", s.polygons], ["materials", s.materials], ["animations", s.animations], ["frames", s.frames], ["code", s.codeLines], ...extra].filter(([, v]) => v !== undefined && v !== null);
      return rows.length ? `<p class="hint">${rows.map(([k, v]) => `${esc(t(`as.fact.${k}`))}: <strong>${esc(typeof v === "number" ? v.toLocaleString() : v)}</strong>`).join(" · ")}</p>` : "";
    };

    async function detail(id) {
      let a;
      try { a = await api("/api/assets/item", { id }); } catch (e) { return fail(e); }
      const d = sheet(`<h3>${esc(a.title)}</h3>
        <p class="hint">${esc(t(`as.cat.${a.category}`))} · ${esc(a.byBitpull ? "BitPull" : a.by)} · ${esc(t(`as.license.${a.license}`))} · Blender ${esc(a.blender)} · ${esc(t("as.version", { n: a.version }))}</p>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:6px">${a.previews.map((u) => `<img src="${esc(https(u))}" alt="" style="width:100%;border-radius:8px;background:var(--bg)">`).join("")}</div>
        <p>${esc(a.description)}</p>
        ${a.tags.length ? `<p class="hint">${a.tags.map((x) => `#${esc(x)}`).join(" ")}</p>` : ""}
        ${facts(a.stats, [["files", a.filesBytes ? `${Math.round(a.filesBytes / 1e5) / 10} MB` : null], ["gets", a.gets]])}
        ${a.source ? `<p class="hint">${esc(t("as.source"))}: <a href="${esc(https(a.source.url))}" target="_blank" rel="noopener noreferrer">${esc(a.source.provider)}</a></p>` : ""}
        <p>${stars(a)}</p>
        <div class="row">
          <button data-get data-tip="${a.price && !a.got && !a.own ? "as.tip.buy" : "as.tip.get"}">${esc(a.got || a.own ? t("as.getagain") : a.price ? t("as.buy", { n: a.price }) : t("as.get"))}</button>
          ${a.got ? `<span class="sk-rate">${[1, 2, 3, 4, 5].map((n) => `<button class="secondary" data-star="${n}" data-tip="as.tip.star" aria-label="${n}">${n <= (a.myStars || 0) ? "★" : "☆"}</button>`).join("")}</span>` : ""}
          ${a.own ? "" : `<button class="secondary" data-report data-tip="as.tip.report">${esc(t("as.report"))}</button>`}
          <button class="secondary" data-close data-tip="as.tip.cancel">${esc(t("as.close"))}</button>
        </div><div class="msg" data-m></div>`);
      const m = (x, bad) => { const el = d.querySelector("[data-m]"); el.textContent = x; el.className = `msg${bad ? " bad" : ""}`; };
      d.querySelector("[data-close]").onclick = () => d.remove();
      d.querySelector("[data-get]").onclick = async () => {
        if (a.price && !a.got && !a.own && !(await host.confirm(t("as.buy.confirm", { n: a.price, title: a.title })))) return;
        m(t("as.getting"));
        try {
          const r = await api("/api/assets/get", { id });
          m("");
          d.remove();
          msg(t("as.got", { name: r.name }));
          pickVideo(r.name);
        } catch (e) { m(explain ? explain(e) : e.message, true); }
      };
      d.querySelectorAll("[data-star]").forEach((b) => (b.onclick = async () => {
        try { await api("/api/assets/rate", { id, stars: Number(b.dataset.star) }); d.remove(); detail(id); } catch (e) { m(explain ? explain(e) : e.message, true); }
      }));
      d.querySelector("[data-report]")?.addEventListener("click", () => {
        const r = sheet(`<h3>${esc(t("as.report.title"))}</h3><div class="sk-reasons">${REASONS.map((x, i) => `<label><input type="radio" name="as-r" value="${x}" ${i ? "" : "checked"}> ${esc(t(`as.report.${x}`))}</label>`).join("")}</div>
          <label class="field">${esc(t("as.report.note"))}<textarea rows="3" maxlength="500"></textarea></label>
          <div class="row"><button data-ok data-tip="as.tip.report.send">${esc(t("as.report.send"))}</button><button class="secondary" data-no data-tip="as.tip.cancel">${esc(t("as.cancel"))}</button></div>`);
        r.querySelector("[data-no]").onclick = () => r.remove();
        r.querySelector("[data-ok]").onclick = async () => {
          try { await api("/api/assets/report", { id, reason: r.querySelector("input[name=as-r]:checked").value, note: r.querySelector("textarea").value.trim() || undefined }); r.remove(); m(t("as.reported")); } catch (e) { r.remove(); m(explain ? explain(e) : e.message, true); }
        };
      });
    }

    async function localDetail(name) {
      const a = st.mine.local.find((x) => x.name === name);
      if (!a) return;
      const p = a.published ? st.mine.published.find((x) => x.name === name) : null;
      const pics = await Promise.all(a.previews.map((x) => fileUrl(x)));
      const mineToPublish = a.from === "mine";
      const d = sheet(`<h3>${esc(a.title)}</h3>
        <p class="hint">${esc(t(`as.cat.${a.category}`))} · ${esc(t(`as.license.${a.license}`))} · <code>${esc(a.name)}</code></p>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:6px">${pics.filter(Boolean).map((u) => `<img src="${esc(u)}" alt="" style="width:100%;border-radius:8px;background:var(--bg)">`).join("") || `<p class="hint">${esc(t("as.nopics"))}</p>`}</div>
        <p>${esc(a.description)}</p>
        ${facts(a.stats || {}, [["files", a.bytes ? `${Math.round(a.bytes / 1e5) / 10} MB` : null]])}
        ${p ? `<p class="hint">${esc(t("as.published", { price: p.price ? t("as.price", { n: p.price }) : t("as.free"), gets: p.gets }))} ${stars(p)}</p>` : ""}
        ${mineToPublish ? `<div class="row"><label>${esc(t("as.publish.price"))} <input type="number" min="0" step="1" value="${esc(p ? p.price : 0)}" style="width:110px" data-price></label><label>${esc(t("as.publish.author"))} <input maxlength="40" data-author style="width:150px"></label></div><p class="hint">${esc(t("as.publish.hint"))}</p>` : ""}
        <div class="row">
          <button data-use data-tip="as.tip.use">${esc(t("as.use"))}</button>
          ${mineToPublish ? `<button class="secondary" data-pics data-tip="as.tip.pics">${esc(t("as.pics"))}</button><button class="secondary" data-pub data-tip="as.tip.publish">${esc(t(p ? "as.republish" : "as.publish"))}</button>` : ""}
          ${p ? `<button class="secondary" data-unpub data-tip="as.tip.unpublish">${esc(t("as.unpublish"))}</button>` : ""}
          <button class="secondary" data-del data-tip="as.tip.remove">${esc(t("as.remove"))}</button>
          <button class="secondary" data-close data-tip="as.tip.cancel">${esc(t("as.close"))}</button>
        </div><div class="msg" data-m></div>`);
      const m = (x, bad) => { const el = d.querySelector("[data-m]"); el.textContent = x; el.className = `msg${bad ? " bad" : ""}`; };
      const run = async (label, fn, done) => { m(label); try { await fn(); m(done || ""); } catch (e) { m(explain ? explain(e) : e.message, true); } };
      d.querySelector("[data-close]").onclick = () => d.remove();
      d.querySelector("[data-use]").onclick = () => { d.remove(); pickVideo(name); };
      d.querySelector("[data-pics]")?.addEventListener("click", () => run(t("as.making"), async () => { await api("/api/assets/previews", { name }); d.remove(); await loadMine(); localDetail(name); }));
      d.querySelector("[data-pub]")?.addEventListener("click", async () => {
        const priceN = Math.max(0, Math.floor(Number(d.querySelector("[data-price]").value) || 0));
        if (!(await host.confirm(t(priceN ? "as.publish.confirm.paid" : "as.publish.confirm.free", { title: a.title, n: priceN, you: Math.round(priceN * 0.7 * 100) / 100 })))) return;
        run(t("as.publishing"), async () => { await api("/api/assets/publish", { name, price: priceN, author: d.querySelector("[data-author]").value.trim() || undefined }); }, t("as.published.ok"));
      });
      d.querySelector("[data-unpub]")?.addEventListener("click", async () => {
        if (!(await host.confirm(t("as.unpublish.confirm", { title: a.title })))) return;
        run("…", async () => { await api("/api/assets/unpublish", { id: a.published.id }); d.remove(); loadMine(); });
      });
      d.querySelector("[data-del]").onclick = async () => {
        if (!(await host.confirm(t("as.remove.confirm", { title: a.title })))) return;
        run("…", async () => { await api("/api/assets/remove", { name }); d.remove(); loadMine(); });
      };
    }

    box.querySelectorAll("[data-as-tab]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.asTab; st.offset = 0; load(); }));
    $("as-q").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => { st.q = e.target.value.trim(); st.offset = 0; load(); }, 350); });
    $("as-more").addEventListener("click", () => { st.offset += 48; load(true); });
    return { load: () => load() };
  }

  window.BitPullAssets = { mount };
})();
