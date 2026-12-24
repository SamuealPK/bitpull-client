// The live preview of a video (2026-12-23): the scenes as they take shape, picture by picture, and one line that always
// says what is happening, where, how far it is and how long is left. The same board on the Video page and in Projects.
// Loaded when a video opens: window.BitPullVideoLive = { mount }.
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const CSS = `
    .vl { display:flex; flex-direction:column; gap:10px; width:100%; min-width:0; text-align:start; }
    .vl [hidden] { display:none !important; }
    .vl-stage { position:relative; border-radius:12px; overflow:hidden; background:#000; display:flex; align-items:center; justify-content:center; min-height:150px; }
    .vl-stage img { display:block; max-width:100%; max-height:46vh; object-fit:contain; }
    .vl-stage p { color:#cfd3da; padding:24px; margin:0; text-align:center; }
    .vl-cap { position:absolute; inset-inline-start:8px; bottom:8px; max-width:calc(100% - 16px); padding:3px 9px; border-radius:999px; background:rgba(0,0,0,.66); color:#fff; font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .vl-stage button { position:absolute; inset-inline-end:8px; top:8px; }
    .vl-now { display:flex; gap:10px; align-items:center; flex-wrap:wrap; padding:10px 12px; border:1px solid var(--line); border-radius:12px; background:var(--surface); }
    .vl-now > div { flex:1 1 220px; min-width:0; }
    .vl-acts { display:flex; gap:6px; flex-wrap:wrap; flex:0 1 auto !important; min-width:0; }
    .vl-hint { color:var(--muted); font-size:12.5px; }
    .vl-bar { height:6px; border-radius:3px; background:var(--line); overflow:hidden; margin-top:6px; }
    .vl-bar > div { height:100%; width:0; background:var(--accent); transition:width .5s; }
    .vl-dot { width:10px; height:10px; border-radius:50%; background:var(--muted); flex:none; }
    .vl-dot.on { background:var(--good); animation:vl-beat 1.4s ease-in-out infinite; }
    .vl-dot.bad { background:var(--warn); }
    @keyframes vl-beat { 50% { opacity:.35; } }
    .vl-why { border-inline-start:3px solid var(--warn); padding:2px 10px; }
    .vl-scenes { display:grid; grid-template-columns:repeat(auto-fill,minmax(132px,1fr)); gap:8px; max-height:52vh; overflow:auto; }
    .vl-card { display:block; width:100%; margin:0; padding:0; text-align:start; border:1px solid var(--line); border-radius:10px; overflow:hidden; background:var(--surface); color:inherit; font:inherit; cursor:pointer; }
    .vl-card.on { outline:2px solid var(--accent); outline-offset:-1px; }
    .vl-card .pic { display:flex; align-items:center; justify-content:center; height:78px; background:#0b0d12; color:#8b93a1; font-size:20px; }
    .vl-card .pic img { width:100%; height:100%; object-fit:cover; display:block; }
    .vl-card .txt { display:block; padding:6px 8px; font-size:12px; line-height:1.35; overflow-wrap:anywhere; }
    .vl-card .bar { display:block; height:3px; background:var(--line); } .vl-card .bar i { display:block; height:100%; background:var(--accent); }
    @media (prefers-reduced-motion: reduce) { .vl-dot.on { animation:none; } .vl-bar > div { transition:none; } }`;

  /**
   * host: { api, t, say(error), file(path): Promise<Blob|null>, session?(): string, phone?, onState?(live),
   *         toProjects?(), changePlace?(): Promise, start?(): Promise }.
   * Returns { show(folder), stop() }.
   */
  function mount(box, host) {
    const { api, t } = host;
    if (!document.getElementById("vl-css")) document.head.append(Object.assign(document.createElement("style"), { id: "vl-css", textContent: CSS }));
    let folder = null, live = null, timer = null, turn = 0, chosen = null, flip = null, playing = "", misses = 0;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches || host.phone;
    box.innerHTML = `<div class="vl" hidden>
      <div class="vl-stage"><img alt="" hidden><p></p><span class="vl-cap" hidden></span><button type="button" class="secondary small" data-live data-tip="vl.tip.live" hidden>${esc(t("vl.live"))}</button></div>
      <div class="vl-now"><span class="vl-dot" aria-hidden="true"></span><div role="status"><strong data-doing></strong><div class="vl-hint" data-when></div><div class="vl-bar" hidden><div></div></div></div><div class="vl-acts">
        <button type="button" data-go data-tip="vl.tip.go">${esc(t("vl.go"))}</button><button type="button" data-continue data-tip="vl.tip.continue">${esc(t("vl.continue"))}</button>
        <button type="button" class="secondary" data-stop data-tip="vs.tip.stop">${esc(t("vs.stop"))}</button><button type="button" class="secondary" data-place data-tip="vl.tip.place">${esc(t("vl.place"))}</button>
        <button type="button" class="secondary" data-projects data-tip="vs.tip.projects.open">${esc(t("vs.projects.open"))}</button></div></div>
      <div class="vl-why" hidden></div>
      <div class="vl-hint" data-count></div>
      <div class="vl-scenes"></div></div>`;
    const root = box.firstElementChild;
    const q = (x) => root.querySelector(x);
    const time = (sec) => { const m = Math.max(1, Math.round(sec / 60)); return m < 60 ? t("vs.min", { n: m }) : t("vs.hours", { h: Math.floor(m / 60), m: m % 60 }); };

    // Pictures by path and by when their render began: a scene made again is fetched again. The oldest are let go.
    const urls = new Map();
    async function pic(path, v) {
      const key = `${path}|${v}`;
      if (!urls.has(key)) {
        urls.set(key, Promise.resolve(host.file(path)).then((b) => (b ? URL.createObjectURL(b) : ""), () => ""));
        if (urls.size > 90) { const [old, p] = urls.entries().next().value; urls.delete(old); p.then((u) => u && URL.revokeObjectURL(u)); }
      }
      const p = urls.get(key);
      const u = await p;
      if (!u) urls.delete(key);
      return u;
    }

    const number = (id) => live.scenes.findIndex((s) => s.id === id) + 1;
    const nameOf = (s) => t("vl.scene", { n: number(s.id), total: live.scenes.length, title: s.title });

    /** The big picture: the scene the person chose, else the one with the newest picture. A scene with frames plays. */
    async function stage() {
      const wanted = chosen || live.newest?.scene || null;
      const s = live.scenes.find((x) => x.id === wanted);
      const list = s && s.frames.length ? s.frames : s && s.still ? [s.still] : live.newest && !chosen ? [live.newest.path] : [];
      const v = s ? s.version : live.newest?.at || 0;
      q("[data-live]").hidden = !chosen;
      const key = `${s?.id}|${v}|${list.join("|")}`;
      if (key === playing) return;
      playing = key;
      clearInterval(flip);
      const img = q(".vl-stage img"), cap = q(".vl-cap");
      cap.hidden = !s;
      if (s) cap.textContent = `${nameOf(s)} · ${t(`vl.st.${s.state}`)}`;
      q(".vl-stage p").hidden = !!list.length;
      q(".vl-stage p").textContent = t(live.scenes.length ? "vl.nopic" : "vl.empty");
      if (!list.length) { img.hidden = true; return; }
      const last = await pic(list.at(-1), v);
      if (playing !== key) return;
      img.hidden = !last;
      if (last) img.src = last;
      if (calm || list.length < 3) return;
      const all = (await Promise.all(list.map((p) => pic(p, v)))).filter(Boolean);
      if (playing !== key || all.length < 3) return;
      let i = 0;
      flip = setInterval(() => { if (document.hidden) return; img.src = all[i]; i = (i + 1) % all.length; }, 260);
    }

    // Only the cards on screen load their picture: a long film has hundreds of scenes.
    const seen = new IntersectionObserver((list) => { for (const e of list) { e.target.dataset.seen = e.isIntersecting ? "1" : ""; if (e.isIntersecting) paint(e.target); } }, { root: null, rootMargin: "80px" });
    async function paint(card) {
      const { path, v } = card.dataset;
      if (!path || !card.dataset.seen || card.dataset.shown === `${path}|${v}`) return;
      card.dataset.shown = `${path}|${v}`;
      const u = await pic(path, v);
      if (u && card.dataset.path === path) card.querySelector(".pic").innerHTML = `<img src="${esc(u)}" alt="">`;
      else if (!u) card.dataset.shown = "";
    }
    function cards() {
      const grid = q(".vl-scenes");
      const have = new Map([...grid.children].map((c) => [c.dataset.id, c]));
      live.scenes.forEach((s, i) => {
        let c = have.get(s.id);
        have.delete(s.id);
        if (!c) {
          c = Object.assign(document.createElement("button"), { type: "button", className: "vl-card" });
          c.dataset.id = s.id;
          c.setAttribute("data-tip", "vl.tip.scene");
          c.innerHTML = `<span class="pic" aria-hidden="true"></span><span class="bar"><i></i></span><span class="txt"></span>`;
          c.addEventListener("click", () => { chosen = chosen === s.id ? null : s.id; playing = ""; draw(); });
          seen.observe(c);
        }
        if (grid.children[i] !== c) grid.insertBefore(c, grid.children[i] || null);
        c.classList.toggle("on", chosen === s.id);
        c.setAttribute("aria-pressed", String(chosen === s.id));
        const path = s.frames.at(-1) || s.still || "";
        c.dataset.path = path;
        c.dataset.v = String(s.version);
        if (!path) c.querySelector(".pic").textContent = String(i + 1);
        const part = s.total ? Math.min(100, Math.round((100 * s.done) / s.total)) : s.state === "rendered" ? 100 : 0;
        c.querySelector(".bar i").style.width = `${part}%`;
        const on = s.computers.length ? ` · ${s.computers.join(", ")}` : "";
        c.querySelector(".txt").innerHTML = `<strong>${i + 1}. ${esc(s.title)}</strong><br><span class="vl-hint">${esc(t(`vl.st.${s.state}`))}${s.state === "rendering" ? ` ${part}%` : ""}${esc(on)}</span>${s.why ? `<br><span class="vl-hint">${esc(host.say(s.why))}</span>` : ""}`;
        paint(c);
      });
      for (const c of have.values()) { seen.unobserve(c); c.remove(); }
    }

    function draw() {
      const a = live.agent;
      const rendering = live.state === "rendering" || live.state === "assembling";
      const busy = rendering || a?.status === "running";
      root.hidden = false;
      const scene = live.scenes.find((s) => s.id === (rendering ? live.scenes.find((x) => x.state === "rendering")?.id : a?.scene));
      const unfinished = !live.video || live.scenes.some((s) => s.state !== "rendered");
      const halted = !busy && a && !a.asking && unfinished && ["limit", "stopped", "error", "paused"].includes(a.status);
      // The plan is written and the agent waits: one click says yes.
      const plan = !busy && a && !a.asking && a.status === "done" && unfinished && live.scenes.length > 0;
      const doing = a?.asking ? "question" : busy ? (rendering ? (live.state === "assembling" ? "assembling" : "rendering") : a.doing) : halted ? "halted" : live.video ? "ready" : a ? "idle" : "none";
      q("[data-doing]").textContent = `${t({ halted: "vl.halted", ready: "vs.done", none: "vl.none", waiting: "vl.wait.model" }[doing] || `vs.doing.${doing}`)}${scene && busy ? ` ${nameOf(scene)}` : ""}`;
      const dot = q(".vl-dot");
      dot.className = `vl-dot${busy ? " on" : halted || a?.asking ? " bad" : ""}`;
      const part = live.frames.total ? Math.min(100, Math.round((100 * live.frames.done) / live.frames.total)) : 0;
      q(".vl-bar").hidden = !live.frames.done && !rendering;
      q(".vl-bar > div").style.width = `${part}%`;
      const on = [...new Set(live.scenes.flatMap((s) => s.computers))];
      const where = on.length ? on.join(", ") : live.placement ? t({ mine: "vs.on.mine", auto: "vs.on.community", group: "vs.on.group", rented: "vs.on.rented" }[live.placement]) : "";
      q("[data-when]").textContent = [
        live.frames.done ? t("vs.render.percent", { p: part }) : "",
        rendering && live.leftSeconds ? t("vl.left", { time: time(live.leftSeconds) }) : "",
        rendering || !live.video ? where : "",
        a && busy ? t("vs.working.for", { time: time(Math.max(1, a.minutes) * 60) }) : "",
        a?.credits ? t("vs.credits.used", { n: a.credits }) : "",
      ].filter(Boolean).join(" · ");
      const why = q(".vl-why");
      const failed = !busy && live.state === "failed" && live.error ? host.say(live.error) : "";
      const code = a?.error?.code;
      const text = halted ? (a.status === "limit" ? t("vl.why.limit") : a.status === "error" ? t("vl.why.error", { why: /^provider_/.test(code || "") ? t("vl.why.busy") : /insufficient_credits|needs_credits|needs_paid/.test(`${code} ${a.error.text}`) ? t("video.err.studio_needs_credits") : host.say(code === "model_failed" && a.error.text ? a.error.text : code) }) : t("vl.why.stopped")) : failed;
      why.hidden = !text;
      why.textContent = text;
      q("[data-count]").textContent = live.scenes.length ? `${t("vl.done", { done: live.scenes.filter((s) => s.state === "rendered").length, n: live.scenes.length })}${live.frames.total ? ` · ${t("vl.frames", { done: live.frames.done, total: live.frames.total })}` : ""}` : "";
      q("[data-go]").hidden = !plan;
      q("[data-continue]").hidden = !halted;
      q("[data-stop]").hidden = !busy;
      q("[data-place]").hidden = !host.changePlace || (!!live.video && !unfinished);
      q("[data-projects]").hidden = !host.toProjects;
      cards();
      stage();
      host.onState?.(live);
    }

    async function tick() {
      clearTimeout(timer);
      if (!folder) return;
      const my = ++turn;
      try {
        const session = host.session?.();
        const r = await api("/api/video/live", { folder, ...(session ? { session } : {}) });
        if (my !== turn) return;
        live = r;
        misses = 0;
        draw();
      } catch (e) {
        if (my !== turn) return;
        // Said only when it lasts: one missed answer is nothing to worry about.
        if (++misses > 3 && live) { q(".vl-why").hidden = false; q(".vl-why").textContent = host.say(e); }
      }
      const busy = live && (live.state === "rendering" || live.state === "assembling" || live.agent?.status === "running");
      timer = setTimeout(tick, document.hidden ? 15000 : busy ? 2000 : 5000);
    }

    const act = (sel, fn) => q(sel).addEventListener("click", async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await fn(); } catch (err) { q(".vl-why").hidden = false; q(".vl-why").textContent = host.say(err); b.disabled = false; return; }
      b.disabled = false;
      tick();
    });
    const session = () => { const id = host.session?.(); return id ? { session: id } : {}; };
    act("[data-go]", () => api("/api/video/studio/continue", { folder, ...session(), text: t("vl.go.text") }));
    act("[data-continue]", () => api("/api/video/studio/continue", { folder, ...session(), text: t("vl.continue.text") }));
    act("[data-stop]", () => api("/api/video/studio/stop", { folder, ...session() }));
    act("[data-place]", () => host.changePlace(folder));
    act("[data-projects]", () => host.toProjects(folder));
    q("[data-live]").addEventListener("click", () => { chosen = null; playing = ""; draw(); });

    function clean() {
      clearTimeout(timer);
      clearInterval(flip);
      turn++;
      seen.disconnect();
      for (const p of urls.values()) p.then((u) => u && URL.revokeObjectURL(u));
      urls.clear();
      q(".vl-scenes").innerHTML = "";
      live = null; chosen = null; playing = ""; misses = 0;
      root.hidden = true;
    }
    return {
      async show(f) { if (f !== folder) { clean(); folder = f; } await tick(); },
      refresh: () => tick(),
      stop() { clean(); folder = null; },
    };
  }

  window.BitPullVideoLive = { mount };
})();
