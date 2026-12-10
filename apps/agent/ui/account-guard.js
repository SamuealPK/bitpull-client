// The account behind the app (2026-12-09): without a confirmed account nothing on the page can be used, but nothing
// is closed either. The page stays as it is under a cover: projects, chats, terminals and renders keep running in the
// app, and after a new login (approved on the website) the person carries on where they were.
// Used by index.html and ide.html: bitpullAccountGuard({ api, t }).
(function () {
  window.bitpullAccountGuard = function ({ api, t }) {
    if (window.__bpGuard) return;
    window.__bpGuard = true;
    const css = document.createElement("style");
    css.textContent = `#bp-guard{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:rgba(15,23,42,.72);backdrop-filter:blur(3px)}
#bp-guard[hidden]{display:none}#bp-guard .box{background:#fff;color:#0f172a;max-width:440px;margin:16px;padding:24px;border-radius:14px;box-shadow:0 20px 50px rgba(0,0,0,.3);font:15px/1.5 system-ui,sans-serif}
#bp-guard h2{margin:0 0 8px;font-size:19px}#bp-guard p{margin:0 0 12px}#bp-guard .row{display:flex;gap:8px;flex-wrap:wrap}
#bp-guard button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid #0e7490;background:#0e7490;color:#fff;cursor:pointer}
#bp-guard button.secondary{background:#fff;color:#0e7490}#bp-guard code{font-size:20px;letter-spacing:2px}`;
    document.head.appendChild(css);
    const box = document.createElement("div");
    box.id = "bp-guard";
    box.hidden = true;
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.innerHTML = `<div class="box"><h2 id="bp-guard-title"></h2><p id="bp-guard-text"></p><p id="bp-guard-code" hidden></p><div class="row"><button id="bp-guard-go"></button><button class="secondary" id="bp-guard-retry"></button></div></div>`;
    document.body.appendChild(box);
    const $ = (id) => document.getElementById(id);
    let misses = 0;
    let timer = null;
    const show = (kind, info) => {
      box.hidden = false;
      $("bp-guard-title").textContent = t(`acct.${kind}.title`);
      $("bp-guard-text").textContent = t(`acct.${kind}.text`);
      const go = $("bp-guard-go");
      const retry = $("bp-guard-retry");
      go.hidden = kind === "unreachable";
      go.textContent = t("acct.login");
      go.dataset.tip = t("acct.login.tip");
      go.title = t("acct.login.tip");
      retry.textContent = t("acct.retry");
      retry.dataset.tip = t("acct.retry.tip");
      retry.title = t("acct.retry.tip");
      const code = $("bp-guard-code");
      if (info && info.relogin && info.relogin.state === "waiting") {
        code.hidden = false;
        code.innerHTML = "";
        const p = document.createElement("span");
        p.textContent = t("acct.code") + " ";
        const c = document.createElement("code");
        c.textContent = info.relogin.code || "";
        code.append(p, c);
      } else if (info && info.relogin && info.relogin.state === "failed") {
        code.hidden = false;
        code.textContent = info.relogin.error || "";
      } else code.hidden = true;
    };
    const check = async () => {
      let a;
      try {
        a = await api("/api/account");
      } catch {
        return schedule(15000);
      }
      if (a.account === "ok") {
        misses = 0;
        box.hidden = true;
        return schedule(30000);
      }
      if (a.account === "unreachable") {
        // Twice in a row before covering the page: a single slow answer is not an outage.
        misses++;
        if (misses >= 2) show("unreachable", a);
        return schedule(15000);
      }
      misses = 0;
      show(a.account === "ended" ? "ended" : "none", a);
      schedule(a.relogin && a.relogin.state === "waiting" ? 3000 : 15000);
    };
    const schedule = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(check, ms);
    };
    $("bp-guard-go").addEventListener("click", async () => {
      try {
        const r = await api("/api/relogin", {});
        show("ended", { relogin: { state: "waiting", code: r.code } });
      } catch (e) {
        show("ended", { relogin: { state: "failed", error: String((e && e.message) || e) } });
      }
      schedule(3000);
    });
    $("bp-guard-retry").addEventListener("click", () => {
      misses = 1;
      check();
    });
    check();
  };
})();
