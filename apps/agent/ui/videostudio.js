// Videos for everyone (owner's decision, 2026-12-10): ideas to start from, help to describe, the choice between
// staying here (a plain chat with pictures) and Projects, where the video is made, and the chat itself with what is
// happening, how long it may take, and the finished video with Download and Share. No code, no files, no jargon.
// Loaded by the Video page: window.BitPullVideoStudio = { ideas, describe, afterCreate, mount }.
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

  /** After "Create": stay here (simple) or go to Projects (more control). Resolves "here" or "projects". */
  function afterCreate(t) {
    return new Promise((resolve) => {
      const d = sheet(`<h3>${esc(t("vs.where.title"))}</h3>
        <button data-here style="text-align:left;padding:12px" data-tip="vs.tip.here"><strong>${esc(t("vs.here"))}</strong><br><span class="hint">${esc(t("vs.here.hint"))}</span></button>
        <button class="secondary" data-proj style="text-align:left;padding:12px" data-tip="vs.tip.projects"><strong>${esc(t("vs.projects"))}</strong><br><span class="hint">${esc(t("vs.projects.hint"))}</span></button>`);
      d.querySelector("[data-here]").onclick = () => { d.remove(); resolve("here"); };
      d.querySelector("[data-proj]").onclick = () => { d.remove(); resolve("projects"); };
    });
  }

  /** Where the video is made, with how long it may take; skipped when the person chose it before and asked to remember. */
  async function choosePlace(api, t, folder) {
    const prefs = await api("/api/video/studio/prefs").catch(() => ({}));
    if (prefs.placement) return { placement: prefs.placement };
    const e = await api("/api/video/studio/estimate", { folder }).catch(() => null);
    const mine = e && e.minutes ? t("vs.place.mine.time", { lo: e.minutes.lo, hi: e.minutes.hi, n: e.computers }) : t("vs.place.mine.none");
    return new Promise((resolve) => {
      const d = sheet(`<h3>${esc(t("vs.place.title"))}</h3>
        <button data-p="mine" style="text-align:left;padding:12px" data-tip="vs.tip.place.mine"><strong>${esc(t("vs.place.mine"))}</strong> · ${esc(t("vs.free"))}<br><span class="hint">${esc(mine)}</span></button>
        <button class="secondary" data-p="auto" style="text-align:left;padding:12px" data-tip="vs.tip.place.auto"><strong>${esc(t("vs.place.auto"))}</strong> · ${esc(t("vs.paid"))}<br><span class="hint">${esc(t("vs.place.auto.time"))}</span></button>
        <label class="hint"><input type="checkbox" data-remember> ${esc(t("vs.place.remember"))}</label>
        <p class="hint">${esc(t("vs.ai.note"))}</p>
        <div class="row"><button class="secondary" data-no data-tip="vs.tip.cancel">${esc(t("vs.cancel"))}</button></div>`);
      d.querySelector("[data-no]").onclick = () => { d.remove(); resolve(null); };
      d.querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => { const remember = d.querySelector("[data-remember]").checked; d.remove(); resolve({ placement: b.dataset.p, remember }); }));
    });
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
    let since = 0;
    const shown = new Set();
    box.innerHTML = `
      <div id="vs-intro" hidden><p>${esc(t("vs.intro"))}</p><div class="vv-row"><button type="button" id="vs-go" data-tip="vs.tip.go">${esc(t("vs.go"))}</button><button type="button" class="secondary" id="vs-proj0" data-tip="vs.tip.projects">${esc(t("vs.projects"))}</button></div></div>
      <div id="vs-chat" hidden>
        <div id="vs-status" style="display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--surface);margin:8px 0"><span id="vs-spin" class="spin" aria-hidden="true"></span><div style="flex:1"><strong id="vs-doing"></strong><div class="hint" id="vs-when"></div><div id="vs-bar" style="height:6px;border-radius:3px;background:var(--line);margin-top:6px;overflow:hidden" hidden><div id="vs-bar-in" style="height:100%;width:0;background:var(--accent)"></div></div></div><button type="button" class="secondary" id="vs-stop" data-tip="vs.tip.stop">${esc(t("vs.stop"))}</button><button type="button" class="secondary" id="vs-proj" data-tip="vs.tip.projects.open">${esc(t("vs.projects.open"))}</button></div>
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
    const clock = (min) => (min < 60 ? t("vs.min", { n: min }) : t("vs.hours", { h: Math.floor(min / 60), m: min % 60 }));

    async function bubble(m) {
      if (shown.has(m.n)) return;
      shown.add(m.n);
      const el = document.createElement("div");
      const mine = m.who === "me";
      el.style.cssText = `align-self:${mine ? "flex-end" : "flex-start"};max-width:85%;padding:8px 12px;border-radius:12px;background:${mine ? "color-mix(in srgb, var(--accent) 14%, transparent)" : m.who === "problem" ? "color-mix(in srgb, var(--warn) 14%, transparent)" : "var(--surface)"};border:1px solid var(--line);white-space:pre-wrap`;
      if (m.text) el.textContent = m.who === "problem" ? t("vs.problem") : m.text;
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
      if (s.lost) { $("vs-doing").textContent = t("vs.lost"); $("vs-spin").style.visibility = "hidden"; $("vs-stop").hidden = true; return; }
      for (const m of s.messages || []) await bubble(m);
      after = Math.max(after, s.total || 0);
      const busy = s.status === "running" || (s.render && (s.render.state === "rendering" || s.render.state === "assembling"));
      if (busy && !since) since = Date.now();
      if (!busy) since = 0;
      $("vs-spin").style.visibility = busy ? "visible" : "hidden";
      $("vs-stop").hidden = !busy;
      const doing = s.question ? "question" : s.status === "error" ? "error" : s.doing || "idle";
      $("vs-doing").textContent = t(`vs.doing.${doing}`);
      const r = s.render;
      $("vs-bar").hidden = !(r && r.state === "rendering");
      if (r && r.state === "rendering") $("vs-bar-in").style.width = `${r.percent}%`;
      const parts = [];
      if (busy) parts.push(t("vs.working.for", { time: clock(s.minutes || 0) }));
      if (r && r.state === "rendering") parts.push(t("vs.render.percent", { p: r.percent }));
      if (busy && s.placement) parts.push(t(s.placement === "mine" ? "vs.on.mine" : "vs.on.community"));
      if (s.credits) parts.push(t("vs.credits.used", { n: s.credits }));
      $("vs-when").textContent = parts.join(" · ");
      $("vs-q").hidden = !s.question;
      if (s.question) $("vs-q-text").textContent = t("vs.question", { what: s.question.text.slice(0, 300) });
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
        await api("/api/video/studio/start", { folder, placement: where.placement, remember: !!where.remember, lang: host.lang });
        $("vs-msg").textContent = "";
        tick();
      } catch (e) { fail(e); }
    }

    $("vs-go").onclick = start;
    $("vs-proj0").onclick = () => host.toProjects(folder);
    $("vs-proj").onclick = () => host.toProjects(folder);
    $("vs-stop").onclick = async () => { try { await api("/api/video/studio/stop", { folder }); } catch (e) { fail(e); } };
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
        if (f !== folder) { folder = f; after = 0; shown.clear(); $("vs-msgs").innerHTML = ""; since = 0; }
        clearTimeout(timer);
        alive++;
        await tick();
        if (o.startNow && !started) await start();
      },
      stop() { clearTimeout(timer); alive++; folder = null; },
      started: () => started,
      async send(text) { await api("/api/video/studio/send", { folder, text }); },
    };
  }

  window.BitPullVideoStudio = { ideas, describe, afterCreate, mount };
})();
