// Videos for everyone (owner's decision, 2026-12-10): ideas to start from, help to describe, the choice between
// staying here (a plain chat with pictures) and Projects, where the video is made, and the chat itself with what is
// happening, how long it may take, and the finished video with Download and Share. No code, no files, no jargon.
// Loaded by the Video page: window.BitPullVideoStudio = { ideas, describe, mount }.
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  /** Ideas to start from: a title, a description and the right shape and length. */
  const IDEAS = [
    { id: "product", aspect: "9:16", seconds: 15 },
    { id: "kids", aspect: "16:9", seconds: 60 },
    { id: "insta", aspect: "4:5", seconds: 15 },
    { id: "shop", aspect: "9:16", seconds: 20 },
    { id: "logo", aspect: "1:1", seconds: 8 },
    { id: "wishes", aspect: "9:16", seconds: 10 },
    { id: "explain", aspect: "16:9", seconds: 45 },
    { id: "nature", aspect: "16:9", seconds: 30 },
  ];

  function sheet(html) {
    const d = document.createElement("div");
    d.className = "sk-ask";
    d.innerHTML = `<div class="sheet sk-detail" role="dialog" aria-modal="true">${html}</div>`;
    d.addEventListener("keydown", (e) => { if (e.key === "Escape") d.remove(); });
    document.body.append(d);
    return d;
  }

  /** The idea cards above the new-video form; `fill` writes title, description, shape and length. */
  function ideas(box, t, fill) {
    box.innerHTML = `<p class="hint" style="margin:0 0 6px">${esc(t("vs.ideas"))}</p><div style="display:flex;gap:6px;flex-wrap:wrap">${IDEAS.map((i) => `<button type="button" class="secondary" data-idea="${i.id}" data-tip="vs.tip.idea">${esc(t(`vs.idea.${i.id}`))}</button>`).join("")}</div>`;
    box.querySelectorAll("[data-idea]").forEach((b) => b.addEventListener("click", () => {
      const i = IDEAS.find((x) => x.id === b.dataset.idea);
      fill({ title: t(`vs.idea.${i.id}`), brief: t(`vs.idea.${i.id}.brief`), aspect: i.aspect, seconds: i.seconds });
    }));
  }

  /** "Help me describe it": three plain questions that become the description. */
  function describe(t, fill) {
    const d = sheet(`<h3>${esc(t("vs.describe.title"))}</h3>
      ${["who", "where", "mood", "end"].map((k) => `<label class="field">${esc(t(`vs.describe.${k}`))}<textarea rows="2" maxlength="800" data-k="${k}" placeholder="${esc(t(`vs.describe.${k}.eg`))}"></textarea></label>`).join("")}
      <div class="row"><button data-ok data-tip="vs.tip.describe.ok">${esc(t("vs.describe.ok"))}</button><button class="secondary" data-no data-tip="vs.tip.cancel">${esc(t("vs.cancel"))}</button></div>`);
    d.querySelector("[data-no]").onclick = () => d.remove();
    d.querySelector("[data-ok]").onclick = () => {
      const v = Object.fromEntries([...d.querySelectorAll("textarea")].map((x) => [x.dataset.k, x.value.trim()]));
      const parts = [v.who && `${t("vs.describe.who")} ${v.who}`, v.where && `${t("vs.describe.where")} ${v.where}`, v.mood && `${t("vs.describe.mood")} ${v.mood}`, v.end && `${t("vs.describe.end")} ${v.end}`].filter(Boolean);
      if (parts.length) fill({ brief: parts.join("\n") });
      d.remove();
    };
    d.querySelector("textarea").focus();
  }

  /**
   * Where the video is made: the person's computers, a group's, the community's, the cloud; each with what
   * it costs or why it cannot now. Asked only when there is something to decide: the place the person asked to remember,
   * else their own computers when they can do it (no credits), are taken by themselves; "Change" is always one click away (`ask`).
   */
  async function choosePlace(api, t, folder, ask) {
    const prefs = await api("/api/video/studio/prefs").catch(() => ({}));
    const [e, r] = await Promise.all([api("/api/video/studio/estimate", { folder }).catch(() => null), api("/api/video/places", {}).catch(() => ({ places: [{ place: "mine", ok: true }, { place: "auto", ok: true }] }))]);
    const usable = (p) => p.place === prefs.placement && p.ok && (!prefs.teamId || p.teamId === prefs.teamId);
    if (!ask && r.places.some(usable)) return { placement: prefs.placement, teamId: prefs.teamId || undefined };
    if (!ask && r.places.some((p) => p.place === "mine" && p.ok)) return { placement: "mine" };
    const name = (p) => (p.place === "group" ? t("vs.place.group", { name: p.name }) : t({ mine: "vs.place.mine", auto: "vs.place.auto", rented: "lab.uf.p.rented", kaggle: "lab.uf.p.kaggle" }[p.place]));
    const note = (p) => {
      if (p.place === "mine") return p.ok && e && e.minutes ? t("vs.place.mine.time", { lo: e.minutes.lo, hi: e.minutes.hi, n: e.computers }) : t("vs.place.mine.none");
      if (!p.ok) return t(p.place === "auto" && p.why === "none" ? "vs.place.auto.none" : p.place === "group" ? "vs.place.group.none" : `lab.uf.why.${p.why}`);
      if (p.place === "group") return t("vs.place.group.time", { n: p.computers });
      if (p.place === "auto") return t("vs.place.auto.time");
      if (p.place === "kaggle") return `${t("vs.place.kaggle")}${p.hoursLeft == null ? "" : ` ${t("vs.kg.hours", { n: p.hoursLeft })}`}`;
      return `${t("vs.place.rented.time")} ${t("lab.uf.price", { n: p.creditsPerHour })}`;
    };
    const free = (p) => p.place !== "auto" && p.place !== "rented";
    return new Promise((resolve) => {
      const d = sheet(`<h3>${esc(t("vs.place.title"))}</h3>
        ${r.places.map((p, i) => `<button ${i ? 'class="secondary" ' : ""}data-p="${i}" ${p.ok ? "" : "disabled"} style="text-align:left;padding:12px" data-tip="${p.place === "mine" ? "vs.tip.place.mine" : p.place === "auto" ? "vs.tip.place.auto" : "vs.tip.place.other"}"><strong>${esc(name(p))}</strong> · ${esc(t(free(p) ? "vs.free" : "vs.paid"))}<br><span class="hint">${esc(note(p))}</span></button>`).join("")}
        <label class="hint" style="display:flex;gap:8px;justify-content:flex-start;align-items:center"><input type="checkbox" data-remember style="width:auto;flex:none"> ${esc(t("vs.place.remember"))}</label>
        <p class="hint">${esc(t("vs.ai.note"))}</p>
        <div class="row"><button class="secondary" data-no data-tip="vs.tip.cancel">${esc(t("vs.cancel"))}</button></div>`);
      d.querySelector("[data-no]").onclick = () => { d.remove(); resolve(null); };
      d.querySelectorAll("[data-p]").forEach((b) => (b.onclick = async () => {
        const p = r.places[Number(b.dataset.p)];
        // Kaggle: the person reads what they risk and says what the video is for, every time.
        if (p.place === "kaggle") {
          d.remove();
          return resolve((await forAi(t)) ? { placement: "kaggle", aiPurpose: true, remember: false } : null);
        }
        const remember = d.querySelector("[data-remember]").checked;
        d.remove();
        resolve({ placement: p.place, teamId: p.teamId, remember });
      }));
    });
  }

  /** The warning before a video goes to the person's Kaggle account: only with their own tick. Resolves true or false. */
  function forAi(t) {
    return new Promise((resolve) => {
      const d = sheet(`<h3>${esc(t("vs.kg.title"))}</h3><p>${esc(t("vs.kg.rules"))}</p><p>${esc(t("vs.kg.risk"))}</p>
        <label style="display:flex;gap:8px;align-items:flex-start;justify-content:flex-start"><input type="checkbox" data-ai style="width:auto;flex:none;margin-top:3px"> <span>${esc(t("vs.kg.confirm"))}</span></label>
        <p class="hint"><a href="https://www.kaggle.com/aup" target="_blank" rel="noopener">${esc(t("vs.kg.read"))}</a></p>
        <div class="row"><button data-yes data-tip="vs.tip.kg.yes" disabled>${esc(t("vs.kg.yes"))}</button><button class="secondary" data-no data-tip="vs.tip.cancel">${esc(t("vs.cancel"))}</button></div>`);
      const yes = d.querySelector("[data-yes]");
      d.querySelector("[data-ai]").onchange = (e) => (yes.disabled = !e.target.checked);
      d.querySelector("[data-no]").onclick = () => { d.remove(); resolve(false); };
      yes.onclick = () => { d.remove(); resolve(true); };
    });
  }

  /** A place that costs credits: the most it can cost, and a yes, before anything starts. Resolves { maxCredits } or null. */
  async function agree(api, t, folder, place) {
    const d = sheet(`<h3>${esc(t("vs.place.title"))}</h3><p data-text>${esc(t("lab.searching"))}</p><div class="row"><button data-yes data-tip="vs.tip.yes" disabled>${esc(t("vs.yes"))}</button><button class="secondary" data-no data-tip="vs.tip.no">${esc(t("vs.no"))}</button></div>`);
    return new Promise((resolve, reject) => {
      d.querySelector("[data-no]").onclick = () => { d.remove(); resolve(null); };
      api("/api/video/cost", { folder, placement: place }).then((c) => {
        d.querySelector("[data-text]").textContent = t("vs.ask.spend", { n: c.credits, where: t(place === "rented" ? "lab.uf.p.rented" : "vs.place.auto") });
        const yes = d.querySelector("[data-yes]");
        yes.disabled = false;
        yes.onclick = () => { d.remove(); resolve({ maxCredits: c.each }); };
        yes.focus();
      }, (err) => { d.remove(); reject(err); });
    });
  }

  /**
   * "Make it realistic", in `box`, once the Blender video is ready: one button, one choice (which AI, with its price),
   * and the two videos side by side to switch between. host: { api, t, say(error), look(which), refresh() }.
   */
  function realistic(box, host) {
    const { api, t, say } = host;
    let key = "";
    let look = "render";
    const fail = (m, e) => { m.className = "msg error"; m.textContent = say(e); };

    async function choose(folder) {
      const d = sheet(`<h3>${esc(t("vs.real.title"))}</h3><p class="hint">${esc(t("vs.real.text"))}</p><div data-list><p class="hint">${esc(t("lab.searching"))}</p></div><div class="msg" data-msg></div><div class="row"><button data-go data-tip="vs.tip.real.go" disabled>${esc(t("lab.uf.go"))}</button><button class="secondary" data-no data-tip="vs.tip.cancel">${esc(t("vs.cancel"))}</button></div>`);
      const q = (x) => d.querySelector(x);
      q("[data-no]").onclick = () => d.remove();
      q("[data-no]").focus();
      let c;
      try { c = await api("/api/video/realistic/choices", { folder }); } catch (e) { q("[data-list]").innerHTML = ""; return fail(q("[data-msg]"), e); }
      if (!c.ready) { q("[data-list]").innerHTML = `<p>${esc(t("err.realistic_needs_render"))}</p>`; return; }
      const open = c.open.places.map((p) => ({ model: "open", place: p.place, ok: p.ok, why: p.why, title: `${c.open.name} · ${t(`lab.uf.p.${p.place}`)}`, cost: p.place === "rented" ? null : 0, note: !p.ok ? t(p.why === "nvidia" ? "vs.real.why.nvidia" : `lab.uf.why.${p.why}`) : p.place === "rented" ? `${t("vs.real.open.large")} ${t("lab.uf.price", { n: p.creditsPerHour })} ${t("vs.real.most", { n: p.most })}` : p.place === "kaggle" ? t("lab.uf.kaggle", { n: p.hoursLeft ?? "?" }) : t("vs.real.open") }));
      // BitPull Studio's models (1.73.0): a range, every scene checked against the render and made again once if wrong.
      const paid = c.paid.map((m) => ({ model: m.id, resolution: m.resolution, qualities: m.qualities || [], ok: m.ok, title: m.name, cost: m.credits, low: m.low, note: !m.ok ? t("vs.real.why.length", { n: m.longest ?? "?" }) : `${t(m.follows ? "vs.real.follows" : "vs.real.loose")} ${m.low != null ? t("vs.real.range", { low: m.low, n: m.credits }) : t("vs.real.credits", { n: m.credits })}${m.unused >= 1 ? ` ${t("vs.real.unused", { n: m.unused })}` : ""}` }));
      // The best result first (a paid model that follows every movement), then the free ones; what cannot be used now, last.
      const all = [...paid, ...open].sort((a, b) => Number(b.ok) - Number(a.ok));
      const item = (o) => `<label style="display:flex;gap:10px;align-items:flex-start;justify-content:flex-start;text-align:left;padding:8px 0"><input type="radio" name="vs-real" value="${all.indexOf(o)}" style="width:auto;flex:none;margin-top:4px" ${o.ok ? "" : "disabled"}><span><strong>${esc(o.title)}</strong> · ${esc(t(o.cost === 0 ? "vs.free" : "vs.paid"))}<br><span class="hint">${esc(o.note)}</span>${o.why === "connect" ? ` <button type="button" class="secondary" data-connect data-tip="tip.lab.uf.connect">${esc(t("kg.setup"))}</button>` : ""}</span></label>`;
      const ok = all.filter((o) => o.ok), no = all.filter((o) => !o.ok);
      q("[data-list]").innerHTML = `<p><strong>${esc(t("vs.real.which"))}</strong></p>${ok.map(item).join("") || `<p class="hint">${esc(t("vs.real.none"))}</p>`}${no.length ? `<details ${ok.length ? "" : "open"}><summary>${esc(t("vs.real.more"))}</summary>${no.map(item).join("")}</details>` : ""}<fieldset data-scenes style="text-align:left;border:0;padding:0;margin:8px 0"><legend><strong>${esc(t("vs.real.scenes"))}</strong></legend>${c.scenes.map((x) => `<label style="display:flex;gap:8px;align-items:center;justify-content:flex-start;padding:4px 0"><input type="checkbox" value="${esc(x.id)}" checked style="width:auto;flex:none"><span>${esc(x.title || x.id)} <span class="hint">· ${esc(String(x.seconds))} s</span></span></label>`).join("")}<p class="hint">${esc(t("vs.real.scenes.hint"))}</p></fieldset><p class="hint" data-refs>${esc(c.pictures?.used.length ? t("vs.real.refs", { list: c.pictures.used.join(" · ") }) : t("vs.real.refs.none"))}${c.pictures?.left.length ? `<br>${esc(t("vs.real.refs.left", { list: c.pictures.left.join(" · ") }))}` : ""}</p><label class="field" data-quality-row hidden style="display:block;text-align:left">${esc(t("vs.real.quality"))}<select data-quality style="display:block;width:100%;max-width:100%;margin-top:4px"></select></label><label style="display:flex;gap:8px;align-items:center;text-align:left"><input type="checkbox" data-sound style="width:auto;flex:none" ${c.effects || c.mix ? "" : "checked"}><span>${esc(t("vs.real.sound"))}<br><span class="hint">${esc(t("vs.real.sound.hint"))}</span></span></label>${c.mix ? `<label data-mix-row hidden style="display:flex;gap:8px;align-items:center;text-align:left"><input type="checkbox" data-mix style="width:auto;flex:none"><span>${esc(t("vs.real.mix"))}<br><span class="hint">${esc(t("vs.real.mix.hint"))}</span></span></label>` : ""}<label class="field" style="display:block;text-align:left">${esc(t("vs.real.note"))}<textarea rows="4" data-note placeholder="${esc(t("vs.real.note.eg"))}"></textarea><span class="hint" data-count></span></label><p class="hint">${esc(t("vs.real.provider"))}</p>`;
      const go = q("[data-go]");
      const picked = () => all[Number(q("[name=vs-real]:checked")?.value ?? -1)];
      // One scene at a time, or a few, or all: the price follows the scenes chosen.
      const shots = () => [...d.querySelectorAll("[data-scenes] input:checked")].map((i) => i.value);
      const share = () => shots().length / Math.max(1, c.scenes.length);
      // The quality, with its price: the one nearest to the video first (2026-12-26).
      const quality = q("[data-quality]");
      const row = (el, on) => { if (el) { el.hidden = !on; el.style.display = on ? (el.matches("[data-mix-row]") ? "flex" : "block") : "none"; } };
      const priced = () => {
        const p = picked();
        const x = p?.qualities?.find((y) => y.resolution === quality.value);
        return x ? { ...p, resolution: x.resolution, cost: x.credits, low: x.low } : p;
      };
      const fillQualities = () => {
        const p = picked();
        const all = p?.qualities ?? [];
        quality.innerHTML = all.map((x) => `<option value="${esc(x.resolution)}" ${x.resolution === p.resolution ? "selected" : ""}>${esc(x.resolution)}</option>`).join("");
        row(q("[data-quality-row]"), all.length > 1);
      };
      const labels = () => { const p = picked(); for (const x of quality.options) { const y = p?.qualities.find((z) => z.resolution === x.value); if (y?.credits != null) x.textContent = `${y.resolution} · ${t("vs.real.most", { n: Math.ceil(y.credits * share() * 100) / 100 })}`; } };
      const noteLeft = () => (c.noteMax || 1500) - q("[data-note]").value.trim().length;
      const costOf = (p) => (p.cost ? Math.ceil(p.cost * share() * 100) / 100 : p.cost);
      const ready = () => { const p = priced(); labels(); row(q("[data-mix-row]"), q("[data-sound]").checked && p?.model !== "open"); const left = noteLeft(); const max = c.noteMax || 1500; q("[data-count]").textContent = left < 0 ? t("vs.real.note.long", { n: -left, max }) : t("vs.real.note.count", { n: max - left, max }); q("[data-count]").className = left < 0 ? "msg error" : "hint"; const none = !shots().length; const cost = p ? costOf(p) : 0; const short = p && p.model !== "open" && c.usable != null && (p.low != null ? p.low * share() : cost) > c.usable; go.disabled = !p || !!short || none || left < 0; q("[data-msg]").className = short || none ? "msg error" : "msg"; q("[data-msg]").textContent = none ? t("vs.real.scenes.none") : short ? t("vs.real.short", { have: c.usable, n: cost }) : ""; go.textContent = !p ? t("lab.uf.go") : cost && p.low != null ? t("vs.real.go.most", { n: cost }) : cost ? t("vs.real.go.paid", { n: cost }) : cost === 0 ? t("vs.real.go.free") : t("lab.uf.go"); };
      // A free one is ready to start; one that costs is always the person's own click.
      const first = ok.find((o) => o.cost === 0);
      if (first) q(`[name=vs-real][value="${all.indexOf(first)}"]`).checked = true;
      d.querySelectorAll("[name=vs-real]").forEach((r) => r.addEventListener("change", () => { fillQualities(); ready(); }));
      quality.addEventListener("change", ready);
      q("[data-sound]").addEventListener("change", ready);
      q("[data-note]").addEventListener("input", ready);
      d.querySelectorAll("[data-scenes] input").forEach((r) => r.addEventListener("change", ready));
      d.querySelectorAll("[data-connect]").forEach((b) => (b.onclick = () => { d.remove(); window.BitPullKaggle.open(() => choose(folder)); }));
      fillQualities();
      ready();
      go.onclick = async () => {
        const p = priced();
        go.disabled = true;
        const chosen = shots();
        try { await api("/api/video/realistic", { folder, model: p.model, ...(chosen.length < c.scenes.length ? { shots: chosen } : {}), ...(p.place ? { place: p.place } : {}), ...(q("[data-note]").value.trim() ? { note: q("[data-note]").value.trim() } : {}), ...(p.qualities?.length && p.resolution ? { resolution: p.resolution } : {}), ...(q("[data-mix]")?.checked ? { keepMix: true } : {}), sound: q("[data-sound]").checked }); d.remove(); key = ""; host.refresh(); } catch (e) { fail(q("[data-msg]"), e); ready(); }
      };
    }

    /**
     * The video's sound with BitPull Studio (1.73.0), apart from the pictures: each voice made again (system voice,
     * BitPull's or the person's own), music and sound effects added where wanted; the old voice kept to put back.
     * Every price is shown before anything is made.
     */
    async function audio(folder) {
      const d = sheet(`<h3>${esc(t("vs.au.title"))}</h3><p class="hint">${esc(t("vs.au.text"))}</p><div data-list><p class="hint">${esc(t("lab.searching"))}</p></div><div class="msg" data-msg></div><div class="row"><button data-apply data-tip="vs.tip.au.apply">${esc(t("vs.au.apply"))}</button><button class="secondary" data-no data-tip="vs.tip.cancel">${esc(t("vs.au.close"))}</button></div>`);
      const q = (x) => d.querySelector(x);
      const msg = (text, bad) => { q("[data-msg]").className = bad ? "msg error" : "msg"; q("[data-msg]").textContent = text || ""; };
      q("[data-no]").onclick = () => d.remove();
      // The scenes are not made again: only the sounds are put in the video, in a minute or so.
      q("[data-apply]").onclick = async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        msg(t("vs.doing.assembling"));
        try { await api("/api/video/sounds/apply", { folder }); msg(t("vs.au.applied")); host.refresh(); } catch (err) { msg(say(err), true); } finally { b.disabled = false; }
      };
      let voices = { system: [], bitpull: [], own: [] };
      const voiceOptions = () => [
        ...voices.own.map((v) => `<option value="${esc(v.id)}">${esc(t("vs.au.v.own", { name: v.name }))}</option>`),
        ...voices.bitpull.map((v) => `<option value="${esc(v.id)}">${esc(t("vs.au.v.bp", { name: v.name || v.id }))}</option>`),
        ...voices.system.map((v) => `<option value="${esc(v.id)}">${esc(`${v.id} · ${v.sex || ""} ${v.age || ""} ${v.style || ""}`.trim())}</option>`),
      ].join("");
      // Two clicks: the first shows the price on the button, the second (same request) makes it; nothing else spends.
      const make = async (ask, btn) => {
        btn.disabled = true;
        msg("");
        try {
          const same = btn.dataset.ask === JSON.stringify(ask) && btn.dataset.price;
          if (!same) {
            const price = await api("/api/video/audio/quote", { folder, ask });
            btn.dataset.ask = JSON.stringify(ask);
            btn.dataset.price = String(price.credits);
            btn.dataset.label ||= btn.textContent;
            btn.textContent = t("vs.au.confirm", { n: price.credits });
            return;
          }
          msg(t("vs.au.making"));
          const r = await api("/api/video/audio/make", { folder, ask, maxCredits: Number(btn.dataset.price) });
          msg(r.redo?.length ? t("vs.au.redo", { scenes: r.redo.join(", ") }) : t("vs.au.done"));
          await draw();
        } catch (e) { msg(say(e), true); if (btn.dataset.label) btn.textContent = btn.dataset.label; delete btn.dataset.price; } finally { btn.disabled = false; }
      };
      async function draw() {
        const list = await api("/api/video/audio", { folder });
        const row = (x) => `<div class="card" style="text-align:left;margin:6px 0;padding:10px" data-i="${x.index}">
          <p><strong>${esc(t(`vs.au.role.${x.role}`))}</strong> · ${esc(x.name)} <span class="hint">· ${esc(t("vs.au.at", { n: x.startSec }))}</span>${x.replaced ? ` <span class="hint">· ${esc(t("vs.au.replaced"))}</span>` : ""}</p>
          ${x.words ? `<p class="hint">“${esc(x.words)}”</p>` : ""}
          <div class="row">${x.role === "voice" ? `<button type="button" data-redo data-tip="vs.tip.au.redo">${esc(t("vs.au.redo.btn"))}</button>` : ""}${x.replaced ? `<button type="button" class="secondary" data-undo data-tip="vs.tip.au.undo">${esc(t("vs.au.undo"))}</button>` : ""}${x.role !== "voice" ? `<button type="button" class="secondary" data-remove data-tip="vs.tip.au.remove">${esc(t("vs.au.remove"))}</button>` : ""}</div>
          <details><summary>${esc(t("vs.au.mix"))}</summary><div class="row">
            <label class="field">${esc(t("vs.au.vol"))}<input data-m="volume" type="range" min="0" max="2" step="0.05" value="${Number(x.volume)}"></label>
            <label class="field">${esc(t("vs.au.scene"))}<select data-m="shot"><option value="">${esc(t("vs.au.scene.none"))}</option>${(list.shots || []).map((s) => `<option value="${esc(s.id)}" ${x.at?.shot === s.id ? "selected" : ""}>${esc(s.title || s.id)}</option>`).join("")}</select></label>
            <label class="field">${esc(t("vs.au.start"))}<input data-m="startSec" type="number" min="0" step="0.1" value="${Number(x.at ? x.at.sec : x.startSec)}"></label>
            <label class="field">${esc(t("vs.au.fadein"))}<input data-m="fadeIn" type="number" min="0" max="60" step="0.1" value="${Number(x.fadeIn)}"></label>
            <label class="field">${esc(t("vs.au.fadeout"))}<input data-m="fadeOut" type="number" min="0" max="60" step="0.1" value="${Number(x.fadeOut)}"></label>
            <label style="display:flex;gap:8px;align-items:center"><input data-m="loop" type="checkbox" style="width:auto" ${x.loop ? "checked" : ""}>${esc(t("vs.au.loop"))}</label></div>
            <button type="button" class="secondary" data-mix data-tip="vs.tip.au.mix">${esc(t("vs.au.mix.save"))}</button></details>
          <div data-form hidden></div></div>`;
        q("[data-list]").innerHTML = `${list.sounds.map(row).join("") || `<p class="hint">${esc(t("vs.au.none"))}</p>`}
          <div class="card" style="text-align:left;margin:6px 0;padding:10px"><p><strong>${esc(t("vs.au.add"))}</strong></p>
          <label class="field">${esc(t("vs.au.kind"))}<select data-kind><option value="music">${esc(t("vs.au.role.music"))}</option><option value="sound">${esc(t("vs.au.role.sound"))}</option><option value="ambience">${esc(t("vs.au.role.ambience"))}</option></select></label>
          <label class="field">${esc(t("vs.au.prompt"))}<input data-prompt maxlength="2000" placeholder="${esc(t("vs.au.prompt.eg"))}"></label>
          <div class="row"><label class="field">${esc(t("vs.au.seconds"))}<input data-seconds type="number" min="1" max="300" value="20"></label><label class="field">${esc(t("vs.au.start"))}<input data-start type="number" min="0" step="0.1" value="0"></label></div>
          <button type="button" data-add data-tip="vs.tip.au.add">${esc(t("vs.au.add.btn"))}</button></div>`;
        q("[data-add]").onclick = (e) => { const p = q("[data-prompt]").value.trim(); if (!p) return msg(t("vs.au.needwords"), true); make({ kind: q("[data-kind]").value, prompt: p, seconds: Number(q("[data-seconds]").value) || 20, startSec: Number(q("[data-start]").value) || 0 }, e.currentTarget); };
        d.querySelectorAll("[data-i]").forEach((card) => {
          const index = Number(card.dataset.i);
          card.querySelector("[data-mix]").onclick = async (e) => {
            const v = (k) => card.querySelector(`[data-m=${k}]`);
            e.currentTarget.disabled = true;
            try {
              await api("/api/video/mix", { folder, changes: [{ index, volume: Number(v("volume").value), shot: v("shot").value || null, startSec: Number(v("startSec").value) || 0, fadeIn: Number(v("fadeIn").value) || 0, fadeOut: Number(v("fadeOut").value) || 0, loop: v("loop").checked }] });
              await draw();
              msg(t("vs.au.mix.saved"));
            } catch (err) { msg(say(err), true); }
          };
          const sound = list.sounds.find((x) => x.index === index);
          const undo = card.querySelector("[data-undo]");
          if (undo) undo.onclick = async () => { try { await api("/api/video/audio/undo", { folder, index }); msg(t("vs.au.done")); await draw(); } catch (e) { msg(say(e), true); } };
          const rm = card.querySelector("[data-remove]");
          if (rm) rm.onclick = async () => { try { await api("/api/video/audio/remove", { folder, index }); await draw(); } catch (e) { msg(say(e), true); } };
          const redo = card.querySelector("[data-redo]");
          if (redo) redo.onclick = async () => {
            const f = card.querySelector("[data-form]");
            if (!f.hidden) { f.hidden = true; return; }
            if (!voices.system.length) voices = await api("/api/video/audio/voices", {}).catch(() => voices);
            f.innerHTML = `<label class="field">${esc(t("vs.au.words"))}<textarea rows="3" maxlength="5000" data-text>${esc(sound?.words || "")}</textarea></label>
              <label class="field">${esc(t("vs.au.voice"))}<select data-voice>${voiceOptions()}</select></label>
              <div class="row"><label class="field">${esc(t("vs.au.lang"))}<input data-lang maxlength="10" placeholder="it"></label><label class="field">${esc(t("vs.au.emotion"))}<select data-emotion><option value="">${esc(t("vs.au.emotion.none"))}</option>${["happy", "sad", "angry", "calm", "excited", "whispering", "serious"].map((x) => `<option value="${x}">${esc(t(`vs.au.e.${x}`))}</option>`).join("")}</select></label></div>
              <button type="button" data-go data-tip="vs.tip.au.go">${esc(t("vs.au.go"))}</button>`;
            f.hidden = false;
            f.querySelector("[data-go]").onclick = (e) => {
              const text = f.querySelector("[data-text]").value.trim();
              if (!text) return msg(t("vs.au.needwords"), true);
              make({ kind: "voice", index, text, voice: f.querySelector("[data-voice]").value, ...(f.querySelector("[data-lang]").value.trim() ? { language: f.querySelector("[data-lang]").value.trim() } : {}), ...(f.querySelector("[data-emotion]").value ? { emotion: f.querySelector("[data-emotion]").value } : {}) }, e.currentTarget);
            };
          };
        });
      }
      try { await draw(); } catch (e) { q("[data-list]").innerHTML = ""; msg(say(e), true); }
    }

    return {
      draw(folder, s) {
        const run = s.making;
        const working = run && (run.state === "making" || run.state === "assembling");
        const now = JSON.stringify([folder, !!s.video, s.realistic, run?.state, run?.error, run?.shots?.map((x) => [x.state, x.phase]), run?.spent, look, s.quick, s.busy, document.documentElement.lang]);
        if (now === key) return;
        if (key && !JSON.parse(key)[2] && s.realistic) { look = "realistic"; host.look(look); }
        if (!s.realistic && look === "realistic") { look = "render"; host.look(look); }
        key = JSON.stringify([folder, !!s.video, s.realistic, run?.state, run?.error, run?.shots?.map((x) => [x.state, x.phase]), run?.spent, look, s.quick, s.busy, document.documentElement.lang]);
        box.hidden = !s.video;
        if (box.hidden) return;
        // The steps really done, never an invented percentage: the providers do not give one.
        const at = (x) => (x.state === "done" || x.state === "failed" ? x.state : x.state === "waiting" ? "waiting" : ["checking", "lipsync"].includes(x.phase) ? x.phase : "making");
        const step = { waiting: 0, making: 1, checking: 2, lipsync: 2, done: 3, failed: 3 };
        const name = (x) => t("vs.real.scene", { n: x.id.replace(/^s(?=\d+$)/, "") });
        const progress = () => `<progress style="width:100%" max="${run.shots.length * 3 + 1}" value="${run.shots.reduce((n, x) => n + step[at(x)], 0)}" aria-label="${esc(t("vs.real.steps"))}"></progress>
          <div class="hint">${run.shots.length > 12 ? "" : `${run.shots.map((x) => `${esc(name(x))}: ${esc(t(`vs.real.ph.${at(x)}`))}`).join(" · ")}<br>`}<span data-clock></span>${run.usual ? ` · ${esc(t("vs.real.usual", { n: Math.max(1, Math.round(run.usual / 60)) }))}` : ""}${run.spent ? ` · ${esc(t("vs.real.spent", { n: run.spent }))}` : ""}</div>`;
        // Delivered but not right, or never looked at: said, not hidden.
        const told = (how) => (!run || working ? [] : run.shots.filter((x) => x.state === "done" && x.error?.startsWith(how))).map(name).join(", ");
        const unchecked = told("not checked"), kept = told("kept:");
        const done = run?.shots?.filter((x) => x.state === "done").length ?? 0;
        box.innerHTML = `${s.realistic ? `<div class="vv-row" role="group"><button type="button" data-look="render" class="${look === "render" ? "" : "secondary"}" aria-pressed="${look === "render"}" data-tip="vs.tip.real.render">${esc(t("vs.real.render"))}</button><button type="button" data-look="realistic" class="${look === "realistic" ? "" : "secondary"}" aria-pressed="${look === "realistic"}" data-tip="vs.tip.real.real">${esc(t("vs.real.real"))}</button></div>` : ""}
          ${working ? `<div class="vv-row"><span class="spin" aria-hidden="true"></span><span>${esc(run.state === "assembling" ? t("vs.doing.assembling") : t("vs.real.making", { name: run.name, done, n: run.shots.length }))}</span><button type="button" class="secondary" data-stop data-tip="vs.tip.real.stop">${esc(t("vs.stop"))}</button></div>${progress()}` : `<div class="vv-row"><button type="button" class="${s.realistic ? "secondary" : ""}" data-real data-tip="vs.tip.real">${esc(t(s.realistic ? "vs.real.again" : "vs.real"))}</button>${s.realistic ? "" : `<span class="hint">${esc(t("vs.real.hint"))}</span>`}</div>`}
          ${s.quick && !working ? `<div class="vv-row"><button type="button" class="secondary" data-best data-tip="vs.tip.best" ${s.busy ? "disabled" : ""}>${esc(t("vs.best"))}</button><span class="hint">${esc(t("vs.best.hint"))}</span></div>` : ""}
          ${unchecked ? `<p class="hint">${esc(t("vs.real.unchecked", { list: unchecked }))}</p>` : ""}${kept ? `<p class="hint">${esc(t("vs.real.kept", { list: kept }))}</p>` : ""}
          <div class="msg ${run?.state === "failed" ? "error" : ""}" data-msg>${run && !working && run.state !== "done" && run.error && run.error !== "stopped" ? esc(say(run.error)) : ""}</div>`;
        const clock = box.querySelector("[data-clock]");
        if (clock) {
          const show = () => { if (!clock.isConnected) return clearInterval(tick); const n = Math.max(0, Math.floor((Date.now() - Date.parse(run.startedAt)) / 1000)); clock.textContent = t("vs.real.time", { t: `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}` }); };
          const tick = setInterval(show, 1000);
          show();
        }
        box.querySelectorAll("[data-look]").forEach((b) => (b.onclick = () => { look = b.dataset.look; host.look(look); this.draw(folder, s); }));
        // From the quick version to the best one, scene by scene, without building anything again.
        const best = box.querySelector("[data-best]");
        if (best) best.onclick = async () => { best.disabled = true; try { await api("/api/video/render", { folder, engine: "cycles" }); host.refresh(); } catch (e) { best.disabled = false; fail(box.querySelector("[data-msg]"), e); } };
        const real = box.querySelector("[data-real]");
        if (real) real.onclick = () => choose(folder);
        // The sound apart: voices made again, music and effects added (BitPull Studio).
        if (real && !box.querySelector("[data-audio]")) real.insertAdjacentHTML("afterend", ` <button type="button" class="secondary" data-audio data-tip="vs.tip.au">${esc(t("vs.au.btn"))}</button> <button type="button" class="secondary" data-share data-tip="ss.tip.share">${esc(t("ss.share"))}</button>`);
        const share = box.querySelector("[data-share]");
        if (share) share.onclick = async () => { share.disabled = true; share.textContent = t("ss.sharing"); try { const r = await api("/api/video/studio/share", { folder }); share.textContent = t("ss.shared"); if (r.project?.error) fail(box.querySelector("[data-msg]"), new Error(r.project.error)); } catch (e) { share.disabled = false; share.textContent = t("ss.share"); fail(box.querySelector("[data-msg]"), e); } };
        const au = box.querySelector("[data-audio]");
        if (au) au.onclick = () => audio(folder);
        const stop = box.querySelector("[data-stop]");
        if (stop) stop.onclick = async () => { stop.disabled = true; try { await api("/api/video/realistic/stop", { folder }); } catch (e) { fail(box.querySelector("[data-msg]"), e); } };
      },
    };
  }

  /**
   * The chat of a video, in `box`. host: { api, t, lang, explain, fileUrl, toProjects(folder), onVideo() }.
   * Returns { show(folder), stop(), started(): boolean, send(text) }.
   */
  function mount(box, host) {
    const { api, t, explain, fileUrl } = host;
    let folder = null;
    let after = 0;
    let timer = null;
    let alive = 0;
    let started = false;
    let session = null;
    const shown = new Set();
    box.innerHTML = `
      <div class="vv-row" id="vs-ai-row" style="margin:0 0 8px"><label class="hint" for="vs-ai">${esc(t("vs.ai"))}</label><select id="vs-ai" data-tip="vs.tip.ai" style="flex:1 1 200px;width:auto;min-width:0"></select></div>
      <div class="vv-row" style="margin:0 0 8px"><label class="hint" for="vs-eng">${esc(t("vs.engine"))}</label><select id="vs-eng" data-tip="vs.tip.engine" style="flex:1 1 200px;width:auto;min-width:0"><option value="cycles">${esc(t("vs.engine.cycles"))}</option><option value="eevee">${esc(t("vs.engine.eevee"))}</option></select></div>
      <div id="vs-live"></div>
      <div id="vs-intro" hidden><p>${esc(t("vs.intro"))}</p><div class="vv-row"><button type="button" id="vs-go" data-tip="vs.tip.go">${esc(t("vs.go"))}</button><button type="button" class="secondary" id="vs-proj0" data-tip="vs.tip.projects">${esc(t("vs.projects"))}</button></div></div>
      <div id="vs-chat" hidden>
        <div id="vs-done" hidden style="padding:10px 12px;border:1px solid var(--good);border-radius:12px;margin:8px 0"><strong>${esc(t("vs.done"))}</strong>
          <div class="vv-row" style="margin-top:6px"><button type="button" id="vs-dl" data-tip="vs.tip.download">${esc(t("vs.download"))}</button><button type="button" class="secondary" id="vs-share" data-tip="vs.tip.share">${esc(t("vs.share"))}</button><button type="button" class="secondary" id="vs-phone" data-tip="vs.tip.phone">${esc(t("vs.phone"))}</button></div>
          <p class="hint" id="vs-done-hint"></p></div>
        <div id="vs-msgs" style="display:flex;flex-direction:column;gap:8px;max-height:60vh;overflow:auto;padding:4px"></div>
        <div id="vs-q" hidden style="padding:10px;border:1px solid var(--warn);border-radius:10px"><p id="vs-q-text" style="margin:0 0 6px"></p><div class="vv-row"><button type="button" id="vs-yes" data-tip="vs.tip.yes">${esc(t("vs.yes"))}</button><button type="button" class="secondary" id="vs-no" data-tip="vs.tip.no">${esc(t("vs.no"))}</button></div></div>
        <div class="vv-row" style="margin-top:8px"><textarea id="vs-input" rows="2" maxlength="8000" style="flex:1" placeholder="${esc(t("vs.input"))}"></textarea><button type="button" id="vs-send" data-tip="vs.tip.send">${esc(t("vs.send"))}</button></div>
      </div>
      <div class="msg" id="vs-msg"></div>`;
    const $ = (id) => box.querySelector(`#${id}`);
    const fail = (e) => { $("vs-msg").textContent = explain ? explain(e) : String(e.message || e); $("vs-msg").className = "msg bad"; };
    // Eevee (quick) or Cycles (best): counts from the next render.
    async function drawEngine() {
      const f = folder;
      const r = await api("/api/video/info", { folder: f }).catch(() => null);
      if (r && f === folder) $("vs-eng").value = r.film.engine || "cycles";
    }
    $("vs-eng").addEventListener("change", async () => {
      try { await api("/api/video/engine", { folder, engine: $("vs-eng").value }); } catch (e) { fail(e); drawEngine(); }
    });
    // Which AI makes the video: automatic, or the one the person chooses; it counts from the next step.
    async function drawModels() {
      const f = folder;
      const r = await api("/api/video/studio/models", { folder: f }).catch(() => null);
      if (f !== folder) return;
      $("vs-ai-row").hidden = !r || !r.models.length;
      if (!r) return;
      const now = r.now && !r.now.chosen ? r.now.name : r.auto?.name;
      $("vs-ai").innerHTML = `<option value="">${esc(t("ide.model.auto"))}${now ? ` · ${esc(now)}` : ""}</option>${r.models.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join("")}`;
      $("vs-ai").value = r.now?.chosen ? r.now.id : "";
    }
    $("vs-ai").addEventListener("change", async () => {
      if (!started) return; // it is sent with the start
      try { await api("/api/video/studio/model", { folder, model: $("vs-ai").value }); } catch (e) { fail(e); }
      drawModels();
    });
    // The live preview: what is happening, scene by scene, with Stop, Continue, Go ahead and where it is made.
    let board = null;
    const live = async () => (board ||= (await host.live())?.mount($("vs-live"), {
      api, t, file: host.file, phone: host.phone, say: host.say || explain,
      toProjects: () => host.toProjects(folder, session),
      changePlace: async () => {
        const p = await choosePlace(api, t, folder, true);
        if (p) await api("/api/video/studio/place", { folder, placement: p.placement, ...(p.aiPurpose ? { aiPurpose: true } : {}), ...(p.teamId ? { teamId: p.teamId } : {}), remember: !!p.remember });
      },
    }) || null);

    async function bubble(m) {
      if (shown.has(m.n)) return;
      shown.add(m.n);
      // Why it stopped is said by the live preview, with the button to go on.
      if (m.who === "problem") return;
      const el = document.createElement("div");
      const mine = m.who === "me";
      el.style.cssText = `align-self:${mine ? "flex-end" : "flex-start"};max-width:85%;padding:8px 12px;border-radius:12px;background:${mine ? "color-mix(in srgb, var(--accent) 14%, transparent)" : "var(--surface)"};border:1px solid var(--line);white-space:pre-wrap`;
      if (m.text) el.textContent = m.text;
      if (m.image) el.innerHTML = `<img src="${esc(m.image)}" alt="" style="max-width:260px;border-radius:8px">`;
      if (m.picture) {
        const u = await fileUrl(m.picture);
        if (!u) return;
        el.innerHTML = `<img src="${esc(u)}" alt="" style="max-width:min(420px,100%);border-radius:8px;display:block">`;
      }
      $("vs-msgs").append(el);
      $("vs-msgs").scrollTop = $("vs-msgs").scrollHeight;
    }

    async function draw(s) {
      started = !!s.started;
      $("vs-intro").hidden = started;
      $("vs-chat").hidden = !started;
      document.getElementById("vv-detail")?.classList.toggle("vs-on", started && !s.lost);
      if (!started) return;
      session = s.lost ? null : s.session;
      // The conversation is gone (deleted, another computer): what was made stays, and one click starts again from it.
      if (s.lost) { $("vs-intro").hidden = false; $("vs-chat").hidden = true; started = false; return; }
      for (const m of s.messages || []) await bubble(m);
      after = Math.max(after, s.total || 0);
      $("vs-q").hidden = !s.question;
      if (s.question) $("vs-q-text").textContent = s.question.spend ? t("vs.ask.spend", { n: s.question.spend.credits, where: t(s.question.spend.place === "rented" ? "lab.uf.p.rented" : "vs.place.auto") }) : s.question.buy ? (s.question.buy.credits === null ? t("vs.ask.voice", { what: s.question.buy.what }) : t("vs.ask.resource", { what: s.question.buy.what, n: s.question.buy.credits })) : t("vs.question", { what: s.question.text.slice(0, 300) });
      $("vs-done").hidden = !s.video;
      if (s.video) host.onVideo?.(s.video);
      $("vs-send").disabled = s.status === "running";
    }

    async function tick() {
      if (!folder) return;
      const my = ++alive;
      try {
        const s = await api("/api/video/studio/state", { folder, after, wait: 8000 });
        if (my !== alive) return;
        await draw(s);
      } catch (e) { fail(e); }
      if (my === alive && folder) timer = setTimeout(tick, document.hidden ? 5000 : 300);
    }

    async function start() {
      const where = await choosePlace(api, t, folder);
      if (!where) return;
      $("vs-msg").textContent = t("vs.starting");
      $("vs-msg").className = "msg";
      try {
        await api("/api/video/studio/start", { folder, placement: where.placement, ...(where.aiPurpose ? { aiPurpose: true } : {}), teamId: where.teamId, remember: !!where.remember, lang: host.lang, ...($("vs-ai").value ? { model: $("vs-ai").value } : {}) });
        drawModels();
        $("vs-msg").textContent = "";
        tick();
        board?.refresh();
      } catch (e) { fail(e); }
    }

    $("vs-go").onclick = start;
    $("vs-proj0").onclick = () => host.toProjects(folder);
    const send = async () => {
      const text = $("vs-input").value.trim();
      if (!text) return;
      try { await api("/api/video/studio/send", { folder, text }); $("vs-input").value = ""; } catch (e) { fail(e); }
    };
    $("vs-send").onclick = send;
    $("vs-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } });
    const answer = (yes) => async () => { try { await api("/api/video/studio/answer", { folder, id: (await api("/api/video/studio/state", { folder, after })).question?.id, yes }); } catch (e) { fail(e); } };
    $("vs-yes").onclick = answer(true);
    $("vs-no").onclick = answer(false);
    $("vs-dl").onclick = () => host.download?.();
    $("vs-share").onclick = () => host.share?.();
    $("vs-phone").onclick = () => { $("vs-done-hint").textContent = t("vs.phone.how"); };

    return {
      async show(f, o = {}) {
        if (f !== folder) { folder = f; after = 0; shown.clear(); $("vs-msgs").innerHTML = ""; session = null; }
        clearTimeout(timer);
        alive++;
        drawModels();
        drawEngine();
        live().then((b) => { if (folder === f) b?.show(f); }).catch(() => {});
        await tick();
        if (o.startNow && !started) await start();
      },
      stop() { clearTimeout(timer); alive++; folder = null; board?.stop(); },
      started: () => started,
      session: () => session,
      async send(text) { await api("/api/video/studio/send", { folder, text }); },
    };
  }

  window.BitPullVideoStudio = { ideas, describe, mount, choosePlace, agree, realistic };
})();
