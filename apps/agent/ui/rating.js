// "How are you finding BitPull?" (owner's decision, 2026-12-18): stars from 1 to 5, asked at most once a day and only
// after 3 hours of active use since the question last appeared. Active use: the window in front and a key, a click or
// a scroll in the last 2 minutes. With the stars go where the person was and the seconds spent in each part of the app
// since their last rating (the parts' names only, never what was done in them); the agent turns them into names and
// minutes (src/rating.js) for the Super Admin. Counters stay in this computer's browser storage until then.
(function () {
  "use strict";
  const STORE = "bitpull.rating";
  const TICK = 15;
  const ACTIVE_FOR = 120_000;
  const NEED = 3 * 3600;
  const DAY = 86_400_000;
  let lastInput = Date.now();
  let opts = null;
  let shown = false;

  const read = () => {
    try { return Object.assign({ active: 0, usage: {}, asked: 0, never: false }, JSON.parse(localStorage.getItem(STORE) || "{}")); } catch { return { active: 0, usage: {}, asked: 0, never: false }; }
  };
  const write = (s) => { try { localStorage.setItem(STORE, JSON.stringify(s)); } catch {} };

  /** Pure: what a tick does to the counters, and whether to ask now. Exported for the tests. */
  function tick(s, o) {
    if (!o.active || s.never) return { s, ask: false };
    const usage = Object.assign({}, s.usage);
    usage[o.feature] = (usage[o.feature] || 0) + o.seconds;
    const next = Object.assign({}, s, { active: s.active + o.seconds, usage });
    const ask = !!o.canAsk && next.active >= NEED && o.now - (s.asked || 0) >= DAY && o.now - o.lastInput > 4000;
    return { s: next, ask };
  }

  for (const ev of ["keydown", "pointerdown", "wheel", "touchstart"]) addEventListener(ev, () => (lastInput = Date.now()), { capture: true, passive: true });

  async function onTick() {
    if (!opts || shown) return;
    const active = document.visibilityState === "visible" && document.hasFocus() && Date.now() - lastInput < ACTIVE_FOR;
    let feature = "panel";
    try { feature = opts.feature() || "panel"; } catch {}
    const s = read();
    const r = tick(s, { active, seconds: TICK, feature, now: Date.now(), lastInput, canAsk: true });
    write(r.s);
    if (!r.ask) return;
    // Only people signed in: the rating belongs to an account.
    const can = await opts.api("/api/rating").then((x) => x.canAsk, () => false);
    if (!can) return;
    ask(feature);
  }

  function ask(feature) {
    shown = true;
    const t = opts.t;
    const s = read();
    s.asked = Date.now();
    s.active = 0;
    write(s);
    const box = document.createElement("div");
    box.id = "bp-rating";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "false");
    box.setAttribute("aria-labelledby", "bp-rating-q");
    box.style.cssText = "position:fixed;inset-inline-end:20px;bottom:20px;z-index:2147483000;width:min(360px,calc(100vw - 40px));background:var(--card,var(--bg,#fff));color:var(--fg,var(--text,#111));border:1px solid var(--line,#ccc);border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.25);padding:16px;font:14px/1.4 system-ui,sans-serif";
    let score = 0;
    const star = (n) => `<button type="button" data-star="${n}" aria-label="${esc(t("rate.star", { n }))}" data-tip="rate.tip.star" title="${esc(t("rate.star", { n }))}" style="font-size:26px;line-height:1;background:none;border:0;cursor:pointer;padding:2px 4px;color:#f5b301">☆</button>`;
    box.innerHTML = `<strong id="bp-rating-q" style="display:block;margin-bottom:8px">${esc(t("rate.q"))}</strong>
      <div role="radiogroup" aria-label="${esc(t("rate.q"))}" style="display:flex;gap:2px;margin-bottom:8px">${[1, 2, 3, 4, 5].map(star).join("")}</div>
      <textarea id="bp-rating-c" rows="2" maxlength="1000" placeholder="${esc(t("rate.comment"))}" style="width:100%;box-sizing:border-box;margin-bottom:6px;font:inherit;padding:6px;border-radius:8px;border:1px solid var(--line,#ccc);background:transparent;color:inherit"></textarea>
      <p style="margin:0 0 10px;font-size:12px;opacity:.75">${esc(t("rate.note"))}</p>
      <div id="bp-rating-msg" style="font-size:12px;margin-bottom:6px"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        <button type="button" data-act="never" data-tip="rate.tip.never" title="${esc(t("rate.never"))}" style="background:none;border:0;cursor:pointer;color:inherit;opacity:.7;font:inherit;margin-inline-end:auto">${esc(t("rate.never"))}</button>
        <button type="button" data-act="later" data-tip="rate.tip.later" title="${esc(t("rate.later"))}" class="secondary">${esc(t("rate.later"))}</button>
        <button type="button" data-act="send" data-tip="rate.tip.send" title="${esc(t("rate.send"))}" disabled>${esc(t("rate.send"))}</button>
      </div>`;
    document.body.append(box);
    const paint = () => box.querySelectorAll("[data-star]").forEach((b) => { const on = Number(b.dataset.star) <= score; b.textContent = on ? "★" : "☆"; b.setAttribute("aria-checked", String(Number(b.dataset.star) === score)); b.setAttribute("role", "radio"); });
    paint();
    const close = () => { box.remove(); shown = false; };
    box.addEventListener("click", async (e) => {
      const st = e.target.closest("[data-star]");
      if (st) { score = Number(st.dataset.star); paint(); box.querySelector('[data-act="send"]').disabled = false; return; }
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act === "later") return close();
      if (act === "never") { const x = read(); x.never = true; write(x); return close(); }
      if (act === "send" && score) {
        const x = read();
        const body = { score, comment: box.querySelector("#bp-rating-c").value.trim() || undefined, feature, usage: x.usage };
        try {
          await opts.api("/api/rating", body);
          const y = read();
          y.usage = {};
          write(y);
          box.innerHTML = `<strong>${esc(t("rate.thanks"))}</strong>`;
          setTimeout(close, 2500);
        } catch (err) {
          // Already rated in the last hours (the server keeps one each 12 hours), or offline: said, and nothing lost.
          box.querySelector("#bp-rating-msg").textContent = /rating_too_soon/.test(String(err && err.message)) ? t("rate.soon") : t("rate.failed");
        }
      }
    });
    box.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  }

  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }

  window.BitPullRating = {
    /** opts: { api(path, body?), t(key, vars?), feature(): the translation key of the part in front ("view.chat", "panel:cu.title", "ide:ide.git") } */
    start(o) {
      if (opts) return;
      opts = o;
      setInterval(onTick, TICK * 1000);
    },
    tick,
    NEED,
    DAY,
  };
})();
