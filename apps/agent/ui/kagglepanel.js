// The panel's Kaggle section (2026-12-15): the accounts, which one is used, whether it works, the free hours and the
// work sent there. The work itself starts where people already are: Chat, Projects, the Models tab's training.
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const busy = (r) => ["preparing", "queued", "running", "saving"].includes(r.state);

  window.BitPullKagglePanel = {
    mount(box, { api, t }) {
      let timer = null;
      let note = "";
      const say = async (err) => { note = await window.BitPullKaggle.say(err); draw(); };
      const open = (another) => window.BitPullKaggle.open(() => draw(), another);
      const button = (id, key, tip, cls = "secondary") => `<button class="${cls}" ${id} data-tip="${tip}">${esc(t(key))}</button>`;

      async function draw() {
        clearTimeout(timer);
        let k;
        try { k = await api("/api/kaggle"); } catch { timer = setTimeout(draw, 15000); return; }
        const why = async (e) => (e ? window.BitPullKaggle.say(e) : "");
        const a = k.account || { state: k.connected ? "untested" : "none" };
        const reasons = await Promise.all(k.runs.slice(0, 20).map((r) => (r.state === "failed" && !(r.test && r.user === k.user && a.error) ? why(r.error) : "")));
        // A step of the person's own is missing: said as such, with the button that takes them there.
        const step = /^kaggle_(no_internet|phone)/.test(a.error || "");
        const state = a.state === "none" ? "" : `<p class="status ${a.state === "works" ? "ok" : a.state === "blocked" ? "missing" : ""}" id="kg-state">${esc(t(`kg.state.${a.state === "blocked" && step ? "step" : a.state === "blocked" && /^kaggle_account_new/.test(a.error || "") ? "wait" : a.state}`))}${a.error ? `<br><span class="hint kg-why">${esc(await why(a.error))}</span>` : ""}</p>`;
        const q = k.quota && k.quota.gpu ? t("lab.kaggle.left", { gpu: k.quota.gpu.left, gputotal: k.quota.gpu.total, tpu: k.quota.tpu ? k.quota.tpu.left : 0, tputotal: k.quota.tpu ? k.quota.tpu.total : 0 }) : "";
        box.innerHTML = `<p class="hint">${esc(t("lab.kaggle.limits"))} <a href="https://www.kaggle.com/terms" target="_blank" rel="noopener">kaggle.com/terms</a></p>` + (k.connected
          ? `${(k.users || []).length > 1
              ? `<label>${esc(t("kg.account"))} <select id="kg-user" data-tip="tip.kg.account" style="width:auto">${k.users.map((u) => `<option value="${esc(u)}"${u === k.user ? " selected" : ""}>${esc(u)}</option>`).join("")}</select></label><p class="hint">${esc(t("kg.one"))}</p>`
              : `<p><b>${esc(t("lab.kaggle.as", { user: k.user }))}</b></p>`}
            ${state}<p class="hint">${esc(q)}</p><p class="hint">${esc(t("kg.use"))}</p>
            <div class="row">${step ? button("data-k-verify", "kg.verify", "tip.kg.verify", "") : ""} ${button("data-k-test", "kg.test", "tip.kg.test")} ${button("data-k-add", "kg.add", "tip.kg.add")} ${button("data-k-off", "lab.kaggle.disconnect", "tip.lab.kaggle.disconnect")}</div>`
          : `<div class="row">${button("data-k-open", "kg.setup", "tip.kg.setup", "")}</div>`)
          + `<div class="msg ${note ? "error" : ""} kg-why">${esc(note)}</div>`
          + (k.runs.length ? `<ul class="list">${k.runs.slice(0, 20).map((r, i) => `<li><span><strong>${esc(t(`lab.kaggle.kind.${r.test ? "test" : r.kind}`))}</strong> ${esc(r.test ? new Date(r.createdAt).toLocaleString(document.documentElement.lang || undefined, { dateStyle: "medium", timeStyle: "short" }) : r.title.slice(0, 80))}<br><span class="hint kg-why">${esc(t(`lab.kaggle.st.${r.state}`))}${(k.users || []).length > 1 ? ` · ${esc(r.user)}` : ""}${reasons[i] ? `: ${esc(reasons[i])}` : ""}${r.state === "done" && r.kind !== "train" && !r.test ? ` · ${esc(t("lab.kaggle.saved", { folder: r.folder }))}` : ""}</span></span>
              ${busy(r) ? `${r.url ? button(`data-k-see="${esc(r.url)}"`, "lab.kaggle.open", "tip.lab.kaggle.open") : ""} ${button(`data-k-stop="${esc(r.id)}"`, "lab.kaggle.stop", "tip.lab.kaggle.stop")}` : button(`data-k-forget="${esc(r.id)}"`, "lab.kaggle.forget", "tip.lab.kaggle.forget")}</li>`).join("")}</ul>` : "");
        const on = (attr, fn) => { for (const b of box.querySelectorAll(`[${attr}]`)) b.addEventListener("click", async () => { b.disabled = true; note = ""; try { await fn(b.getAttribute(attr)); } catch (err) { return say(err); } draw(); }); };
        on("data-k-open", () => open(false));
        on("data-k-verify", () => api("/api/open", { url: "https://www.kaggle.com/settings" }).catch(() => window.open("https://www.kaggle.com/settings", "_blank", "noopener")));
        on("data-k-test", () => open(false));
        on("data-k-add", () => open(true));
        on("data-k-off", () => api("/api/kaggle/disconnect", {}));
        on("data-k-see", (url) => api("/api/open", { url }).catch(() => window.open(url, "_blank", "noopener")));
        on("data-k-stop", (id) => api("/api/kaggle/stop", { id }));
        on("data-k-forget", (id) => api("/api/kaggle/forget", { id }));
        box.querySelector("#kg-user")?.addEventListener("change", async (e) => { note = ""; try { await api("/api/kaggle/use", { user: e.target.value }); } catch (err) { return say(err); } draw(); });
        timer = setTimeout(draw, k.runs.some(busy) ? 5000 : 60000);
      }
      draw();
      return { refresh: draw };
    },
  };
})();
