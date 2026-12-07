// Skills in the app (owner's request, 2026-11-30): what is installed, BitPull's catalog (big companies, famous
// authors, the community), creating, editing, improving with the AI, publishing, updates.
// Mounted by the dashboard: window.BitPullSkills.mount(box, host).
(() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

  /** A yes/no in the page (the desktop window may not show the browser's own dialogs). */
  function ask(text, t) {
    return new Promise((resolve) => {
      const d = document.createElement("div");
      d.className = "sk-ask";
      d.innerHTML = `<div class="sheet" role="alertdialog" aria-modal="true"><p></p><div class="row"><button class="secondary" data-no></button><button data-yes></button></div></div>`;
      d.querySelector("p").textContent = text;
      d.querySelector("[data-no]").textContent = t("sk.no");
      d.querySelector("[data-yes]").textContent = t("sk.yes");
      const done = (v) => { d.remove(); resolve(v); };
      d.querySelector("[data-no]").onclick = () => done(false);
      d.querySelector("[data-yes]").onclick = () => done(true);
      document.body.append(d);
      d.querySelector("[data-yes]").focus();
    });
  }

  /** A small sheet of its own (stars, a report), closed by Escape or by clicking outside. */
  function sheet(html) {
    const d = document.createElement("div");
    d.className = "sk-ask";
    d.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
    d.addEventListener("click", (e) => { if (e.target === d) d.remove(); });
    d.addEventListener("keydown", (e) => { if (e.key === "Escape") d.remove(); });
    document.body.append(d);
    return d;
  }

  /** An update's differences, line by line: what goes (−) and what comes (+). Resolves true to take it. */
  function reviewUpdate(p, t) {
    const was = new Set(p.current.split("\n")), now = new Set(p.next.split("\n"));
    const gone = p.current.split("\n").filter((l) => !now.has(l) && l.trim());
    const added = p.next.split("\n").filter((l) => !was.has(l) && l.trim());
    const lines = [...gone.map((l) => `− ${l}`), ...added.map((l) => `+ ${l}`)].join("\n") || t("sk.diff.none");
    return new Promise((resolve) => {
      const d = sheet(`<h3>${esc(t("sk.diff.title", { name: p.name, version: p.version }))}</h3>
        <p class="hint">${esc(t(p.official ? "sk.diff.official" : "sk.diff.by", { by: p.by || "" }))}</p>
        ${p.addsCommands ? `<p class="sk-warn">${esc(t("sk.diff.commands"))}</p>` : ""}
        ${p.otherFiles && p.otherFiles.length ? `<p class="hint">${esc(t("sk.diff.files", { list: p.otherFiles.join(", ") }))}</p>` : ""}
        <textarea readonly rows="14"></textarea>
        <div class="row"><button class="secondary" data-no data-tip="sk.tip.diff.keep">${esc(t("sk.keep.mine"))}</button><button data-yes data-tip="sk.tip.diff.take">${esc(t("sk.update"))}</button></div>`);
      d.querySelector("textarea").value = lines;
      const end = (v) => { d.remove(); resolve(v); };
      d.querySelector("[data-yes]").onclick = () => end(true);
      d.querySelector("[data-no]").onclick = () => end(false);
      d.addEventListener("click", (e) => { if (e.target === d) resolve(false); });
    });
  }

  const REASONS = ["malicious", "broken", "copyright", "spam", "other"];

  function mount(box, host) {
    const { api, t, explain } = host;
    host = { ...host, confirm: host.confirm || ((text) => ask(text, t)) };
    let tab = "installed";
    let query = "";
    let kind = "";
    let sort = "";
    let timer = null;
    /** The catalog as last shown, by id, for the detail view. */
    let shown = new Map();
    let installedIds = new Set();
    box.innerHTML = `
      <div class="sk-head"><h2 id="sk-h">${esc(t("sk.title"))}</h2><button id="sk-new" class="secondary">＋ ${esc(t("sk.new"))}</button></div>
      <p class="hint">${esc(t("sk.lead"))}</p>
      <div class="sk-tabs" role="tablist">
        ${["installed", "catalog", "mine"].map((k) => `<button role="tab" data-sk-tab="${k}">${esc(t(`sk.tab.${k}`))}</button>`).join("")}
      </div>
      <div class="sk-share" id="sk-share" hidden><label><input type="checkbox" id="sk-share-on"> <span>${esc(t("sk.share"))}</span></label><p class="hint" id="sk-share-hint"></p></div>
      <div class="sk-search" id="sk-search" hidden><input type="search" id="sk-q" placeholder="${esc(t("sk.search"))}" autocomplete="off">
        <div class="sk-kinds">${["", "official", "author", "community"].map((k) => `<button data-sk-kind="${k}">${esc(t(`sk.kind.${k || "all"}`))}</button>`).join("")}<button data-sk-sort="rating" data-tip="sk.tip.sort.rating">★ ${esc(t("sk.sort.rating"))}</button></div></div>
      <div class="msg" id="sk-msg"></div>
      <div id="sk-list"></div>
      <div id="sk-sheet" hidden></div>`;
    const $ = (id) => box.querySelector(`#${id}`);
    const say = (text, bad) => { $("sk-msg").className = `msg${bad ? " error" : text ? " ok" : ""}`; $("sk-msg").textContent = text || ""; };

    const badge = (s) => {
      const from = s.kind || s.from;
      const label = s.by || (from === "bitpull" ? "BitPull" : from === "own" ? t("sk.from.own") : from === "claude" ? "Claude" : from === "agents" ? t("sk.from.agents") : from === "project" ? t("sk.from.project") : from);
      return `<span class="sk-badge sk-${esc(from)}">${esc(label)}</span>`;
    };
    /** "★ 4.2 (12)", or nothing before the first vote. */
    const stars = (s) => (s.ratings ? `<span class="sk-stars">${esc(t("sk.rating", { avg: Number(s.rating).toFixed(1), n: s.ratings }))}</span>` : "");
    const ratable = (s) => s.id && !String(s.id).startsWith("bitpull:");

    async function load() {
      for (const b of box.querySelectorAll("[data-sk-tab]")) b.classList.toggle("on", b.dataset.skTab === tab);
      for (const b of box.querySelectorAll("[data-sk-kind]")) b.classList.toggle("on", b.dataset.skKind === kind);
      for (const b of box.querySelectorAll("[data-sk-sort]")) b.classList.toggle("on", sort === "rating");
      $("sk-search").hidden = tab !== "catalog";
      const list = $("sk-list");
      list.innerHTML = `<p class="hint">${esc(t("sk.loading"))}</p>`;
      try {
        $("sk-share").hidden = tab !== "installed";
        if (tab === "installed") {
          api("/api/skills/share").then(showShare, () => ($("sk-share").hidden = true));
          const skills = (await api("/api/skills")).skills;
          // The stars the person gave (none when signed out: the Rate buttons still show).
          const mine = skills.some(ratable) ? (await api("/api/skills/ratings").catch(() => ({ ratings: {} }))).ratings : {};
          return renderInstalled(skills, mine);
        }
        if (tab === "catalog") return renderCatalog((await api("/api/skills/catalog", { q: query, kind: kind || undefined, sort: sort || undefined })).skills, (await api("/api/skills")).skills);
        return renderMine((await api("/api/skills/mine")).skills);
      } catch (err) {
        list.innerHTML = `<p class="msg error">${esc(explain(err))}</p>`;
      }
    }

    /** The switch "BitPull's skills also in Claude Code, Codex and the other agents" (on unless turned off). */
    const TOOL_NAMES = { ".claude": "Claude Code", ".codex": "Codex", ".agents": "Agents (~/.agents)" };
    function showShare(r) {
      $("sk-share-on").checked = !!r.on;
      const lines = [];
      if (r.on) lines.push(r.tools.length ? t("sk.share.where", { tools: r.tools.map((x) => TOOL_NAMES[x] || x).join(", ") }) : t("sk.share.none"));
      if (r.notShared && r.notShared.length) lines.push(t("sk.share.commands", { list: r.notShared.join(", ") }));
      $("sk-share-hint").textContent = lines.join(" ");
    }
    function renderInstalled(skills, mine) {
      $("sk-list").innerHTML = skills.length
        ? skills.map((s) => `<div class="sk-card">
            <div class="sk-top"><b>${esc(s.name)}</b>${badge(s)}${s.onlyPerson ? `<span class="sk-badge">${esc(t("sk.only.person"))}</span>` : ""}${s.modified ? `<span class="sk-badge sk-warn">${esc(t("sk.modified"))}</span>` : ""}${s.hasCommands ? `<span class="sk-badge sk-warn">${esc(t("sk.commands"))}</span>` : ""}</div>
            <p>${esc(s.description)}</p>
            <div class="row">
              ${s.update ? `<button data-sk-update="${esc(s.name)}">${esc(t("sk.update"))}</button>` : ""}
              ${ratable(s) ? `<button class="secondary" data-sk-rate="${esc(s.id)}" data-sk-name="${esc(s.name)}" data-sk-mine="${mine[s.id] || ""}" data-tip="sk.tip.rate">${esc(mine[s.id] ? t("sk.rate.mine", { n: mine[s.id] }) : `☆ ${t("sk.rate")}`)}</button>` : ""}
              ${s.editable ? `<button class="secondary" data-sk-edit="${esc(s.name)}">${esc(t("sk.edit"))}</button><button class="secondary" data-sk-del="${esc(s.name)}">${esc(t("sk.remove"))}</button>` : `<span class="hint">${esc(t("sk.elsewhere"))}</span>`}
            </div></div>`).join("")
        : `<p class="hint">${esc(t("sk.none"))}</p>`;
    }

    function renderCatalog(skills, installed) {
      const have = new Map(installed.filter((s) => s.id).map((s) => [s.id, s]));
      shown = new Map(skills.map((s) => [s.id, s]));
      installedIds = new Set(have.keys());
      $("sk-list").innerHTML = skills.length
        ? skills.map((s) => `<div class="sk-card">
            <div class="sk-top"><b>${esc(s.name)}</b>${badge(s)}${s.hasCommands ? `<span class="sk-badge sk-warn">${esc(t("sk.commands"))}</span>` : ""}${stars(s)}</div>
            <p>${esc(s.description)}</p>
            <div class="row"><span class="hint">${esc(t("sk.installs", { n: s.installs }))}${s.license ? ` · ${esc(s.license === "see LICENSE in the skill" ? t("sk.license.file") : s.license)}` : ""}</span>
              <span class="sk-acts"><button class="secondary" data-sk-open="${esc(s.id)}" data-tip="sk.tip.details">${esc(t("sk.details"))}</button>
              ${have.has(s.id) ? `<span class="sk-badge">${esc(t("sk.installed"))}</span>` : `<button data-sk-install="${esc(s.id)}" data-sk-commands="${s.hasCommands ? 1 : ""}">${esc(t("sk.install"))}</button>`}</span></div></div>`).join("")
        : `<p class="hint">${esc(t("sk.catalog.none"))}</p>`;
    }

    function renderMine(skills) {
      $("sk-list").innerHTML = skills.length
        ? skills.map((s) => `<div class="sk-card"><div class="sk-top"><b>${esc(s.name)}</b><span class="sk-badge">v${esc(s.version)}</span>${s.status === "hidden" ? `<span class="sk-badge sk-warn">${esc(t("sk.hidden"))}</span>` : ""}</div>
            <div class="row"><span class="hint">${esc(t("sk.installs", { n: s.installs }))}</span><button class="secondary" data-sk-unpublish="${esc(s.name)}">${esc(t("sk.unpublish"))}</button></div></div>`).join("")
        : `<p class="hint">${esc(t("sk.mine.none"))}</p>`;
    }

    // ---- the editor: SKILL.md, improve with the AI, publish ----
    async function edit(name) {
      let files = { "SKILL.md": `---\nname: \ndescription: \n---\n# \n\n` };
      if (name) files = (await api("/api/skills/read", { name })).files;
      const sheet = $("sk-sheet");
      sheet.hidden = false;
      sheet.innerHTML = `<div class="sheet sk-editor" role="dialog" aria-modal="true" aria-labelledby="sk-e-h">
        <h3 id="sk-e-h">${esc(name ? t("sk.edit.title", { name }) : t("sk.new"))}</h3>
        ${name ? "" : `<label class="field"><span>${esc(t("sk.name"))}</span><input id="sk-e-name" maxlength="64" placeholder="my-skill" pattern="[a-z0-9][a-z0-9_-]*"></label>`}
        <p class="hint">${esc(t("sk.edit.hint"))}</p>
        <textarea id="sk-e-text" spellcheck="false"></textarea>
        <div id="sk-e-ai" hidden></div>
        <div class="msg" id="sk-e-msg"></div>
        <div class="row"><button class="secondary" id="sk-e-improve">✨ ${esc(t("sk.improve"))}</button>${name ? `<button class="secondary" id="sk-e-publish">${esc(t("sk.publish"))}</button>` : ""}<span style="flex:1"></span><button class="secondary" id="sk-e-close">${esc(t("sk.close"))}</button><button id="sk-e-save">${esc(t("sk.save"))}</button></div>
      </div>`;
      const text = sheet.querySelector("#sk-e-text");
      text.value = files["SKILL.md"] || "";
      const msg = (s, bad) => { const m = sheet.querySelector("#sk-e-msg"); m.className = `msg${bad ? " error" : s ? " ok" : ""}`; m.textContent = s || ""; };
      const nameOf = () => name || sheet.querySelector("#sk-e-name").value.trim().toLowerCase();
      sheet.querySelector("#sk-e-close").onclick = () => { sheet.hidden = true; };
      sheet.querySelector("#sk-e-save").onclick = async () => {
        const n = nameOf();
        if (!NAME.test(n)) return msg(t("sk.err.name"), true);
        try {
          await api("/api/skills/save", { name: n, files: { ...files, "SKILL.md": text.value } });
          sheet.hidden = true;
          say(t("sk.saved", { name: n }));
          tab = "installed";
          load();
        } catch (err) { msg(explain(err), true); }
      };
      sheet.querySelector("#sk-e-improve").onclick = async () => {
        const n = nameOf();
        const m = host.model && host.model();
        if (!m) return msg(t("sk.err.model"), true);
        if (!name) return msg(t("sk.err.save.first"), true);
        const b = sheet.querySelector("#sk-e-improve");
        b.disabled = true;
        msg(t("sk.improving", { model: m.name }));
        try {
          // What is in the editor now is what gets improved.
          await api("/api/skills/save", { name: n, files: { ...files, "SKILL.md": text.value } });
          const r = await api("/api/skills/improve", { name: n, model: m.id, paid: !!m.paid, rented: !!m.rented, placement: m.own ? "mine" : "auto" });
          const ai = sheet.querySelector("#sk-e-ai");
          ai.hidden = false;
          ai.innerHTML = `<p><b>${esc(t("sk.proposal"))}</b> ${esc(r.note || "")}</p><textarea readonly></textarea><div class="row"><button class="secondary" data-ai-no>${esc(t("sk.keep.mine"))}</button><button data-ai-yes>${esc(t("sk.use.proposal"))}</button></div>`;
          ai.querySelector("textarea").value = r.proposal;
          ai.querySelector("[data-ai-yes]").onclick = () => { text.value = r.proposal; ai.hidden = true; msg(t("sk.proposal.taken")); };
          ai.querySelector("[data-ai-no]").onclick = () => { ai.hidden = true; msg(""); };
          msg("");
        } catch (err) { msg(explain(err), true); }
        b.disabled = false;
      };
      const pub = sheet.querySelector("#sk-e-publish");
      if (pub) pub.onclick = async () => {
        if (!(await host.confirm(t("sk.publish.confirm", { name })))) return;
        try {
          await api("/api/skills/save", { name, files: { ...files, "SKILL.md": text.value } });
          const r = await api("/api/skills/publish", { name });
          msg(t("sk.published", { version: r.version }));
        } catch (err) { msg(explain(err), true); }
      };
      (sheet.querySelector("#sk-e-name") || text).focus();
    }

    // ---- a catalog skill up close: what it does, its stars, rate it, report it ----
    async function open(id) {
      const s = shown.get(id);
      if (!s) return;
      const item = await api("/api/skills/item", { id }).catch(() => null);
      const have = installedIds.has(id);
      const preview = item && item.content && item.content["SKILL.md"];
      const d = sheet(`<h3 id="sk-d-h"></h3>
        <div class="sk-top">${badge(s)}${s.hasCommands ? `<span class="sk-badge sk-warn">${esc(t("sk.commands"))}</span>` : ""}${stars(item || s) || `<span class="hint">${esc(t("sk.rating.none"))}</span>`}</div>
        <p class="sk-desc"></p>
        <p class="hint">${esc(t("sk.installs", { n: s.installs }))}${s.license ? ` · ${esc(s.license === "see LICENSE in the skill" ? t("sk.license.file") : s.license)}` : ""}</p>
        ${preview ? `<pre class="sk-preview"></pre>` : ""}
        <div class="row"><button class="link" data-d-report data-tip="sk.tip.report">⚑ ${esc(t("sk.report"))}</button><span style="flex:1"></span>
          <button class="secondary" data-d-close>${esc(t("sk.close"))}</button>
          ${have ? `<button data-d-rate data-tip="sk.tip.rate">☆ ${esc(t("sk.rate"))}</button>` : `<button data-d-install>${esc(t("sk.install"))}</button>`}</div>`);
      d.querySelector(".sheet").classList.add("sk-detail");
      d.querySelector(".sheet").setAttribute("aria-labelledby", "sk-d-h");
      d.querySelector("#sk-d-h").textContent = s.name;
      d.querySelector(".sk-desc").textContent = (item && item.description) || s.description;
      if (preview) d.querySelector(".sk-preview").textContent = preview;
      d.querySelector("[data-d-close]").onclick = () => d.remove();
      d.querySelector("[data-d-report]").onclick = () => { d.remove(); report(id, s.name); };
      const rateB = d.querySelector("[data-d-rate]");
      if (rateB) rateB.onclick = () => { d.remove(); rate(id, s.name, 0); };
      const inst = d.querySelector("[data-d-install]");
      if (inst) inst.onclick = async () => {
        if (s.hasCommands && !(await host.confirm(t("sk.commands.confirm")))) return;
        d.remove();
        try {
          const r = await api("/api/skills/install", { id });
          say(t("sk.installed.ok", { name: r.name }));
          load();
        } catch (err) { say(explain(err), true); }
      };
      d.querySelector("[data-d-close]").focus();
    }

    function rate(id, name, current) {
      const d = sheet(`<h3 id="sk-r-h"></h3>
        <div class="sk-rate" role="radiogroup">${[1, 2, 3, 4, 5].map((n) => `<button class="secondary" role="radio" aria-checked="${n === current}" data-n="${n}" aria-label="${esc(t("sk.rate.star", { n }))}" data-tip="sk.tip.rate.star">${n <= current ? "★" : "☆"}</button>`).join("")}</div>
        <div class="msg" data-r-msg></div>
        <div class="row"><span style="flex:1"></span><button class="secondary" data-r-close>${esc(t("sk.close"))}</button></div>`);
      d.querySelector(".sheet").setAttribute("aria-labelledby", "sk-r-h");
      d.querySelector("#sk-r-h").textContent = t("sk.rate.title", { name });
      d.querySelector("[data-r-close]").onclick = () => d.remove();
      for (const b of d.querySelectorAll("[data-n]")) {
        b.onclick = async () => {
          const n = Number(b.dataset.n);
          try {
            await api("/api/skills/rate", { id, stars: n });
            d.remove();
            say(t("sk.rated", { name, n }));
            load();
          } catch (err) {
            const m = d.querySelector("[data-r-msg]");
            m.className = "msg error";
            m.textContent = explain(err);
          }
        };
      }
      (d.querySelector(`[data-n="${current || 5}"]`) || d.querySelector("[data-n]")).focus();
    }

    function report(id, name) {
      const d = sheet(`<h3 id="sk-p-h"></h3>
        <div class="sk-reasons">${REASONS.map((r, i) => `<label><input type="radio" name="sk-reason" value="${r}" ${i === 0 ? "checked" : ""}> ${esc(t(`sk.report.reason.${r}`))}</label>`).join("")}</div>
        <label class="field"><span>${esc(t("sk.report.note"))}</span><textarea maxlength="500" rows="3" data-p-note></textarea></label>
        <div class="msg" data-p-msg></div>
        <div class="row"><span style="flex:1"></span><button class="secondary" data-p-close>${esc(t("sk.close"))}</button><button data-p-send data-tip="sk.tip.report.send">${esc(t("sk.report.send"))}</button></div>`);
      d.querySelector(".sheet").setAttribute("aria-labelledby", "sk-p-h");
      d.querySelector("#sk-p-h").textContent = t("sk.report.title", { name });
      d.querySelector("[data-p-close]").onclick = () => d.remove();
      d.querySelector("[data-p-send]").onclick = async (e) => {
        e.target.disabled = true;
        const reason = d.querySelector("input[name=sk-reason]:checked").value;
        const note = d.querySelector("[data-p-note]").value.trim().slice(0, 500);
        try {
          await api("/api/skills/report", { id, reason, note: note || undefined });
          d.remove();
          say(t("sk.report.sent"));
        } catch (err) {
          e.target.disabled = false;
          const m = d.querySelector("[data-p-msg]");
          m.className = "msg error";
          m.textContent = explain(err);
        }
      };
      d.querySelector("input[name=sk-reason]").focus();
    }

    box.addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b || !box.contains(b)) return;
      if (b.dataset.skTab) { tab = b.dataset.skTab; say(""); return load(); }
      if (b.dataset.skKind !== undefined) { kind = b.dataset.skKind; return load(); }
      if (b.dataset.skSort) { sort = sort ? "" : "rating"; return load(); }
      if (b.dataset.skOpen) return open(b.dataset.skOpen).catch((err) => say(explain(err), true));
      if (b.dataset.skRate) return rate(b.dataset.skRate, b.dataset.skName, Number(b.dataset.skMine) || 0);
      if (b.id === "sk-new") return edit(null);
      if (b.dataset.skEdit) return edit(b.dataset.skEdit).catch((err) => say(explain(err), true));
      try {
        if (b.dataset.skInstall) {
          if (b.dataset.skCommands && !(await host.confirm(t("sk.commands.confirm")))) return;
          b.disabled = true;
          const r = await api("/api/skills/install", { id: b.dataset.skInstall });
          say(t("sk.installed.ok", { name: r.name }));
          return load();
        }
        if (b.dataset.skUpdate) {
          // The person reads what changes first (2026-12-07): lines that go and lines that come, and any new command.
          const p = await api("/api/skills/update-preview", { name: b.dataset.skUpdate });
          if (!(await reviewUpdate(p, t))) return;
          await api("/api/skills/update", { name: b.dataset.skUpdate }); say(t("sk.updated", { name: b.dataset.skUpdate })); return load();
        }
        if (b.dataset.skDel) {
          if (!(await host.confirm(t("sk.remove.confirm", { name: b.dataset.skDel })))) return;
          await api("/api/skills/uninstall", { name: b.dataset.skDel });
          return load();
        }
        if (b.dataset.skUnpublish) {
          if (!(await host.confirm(t("sk.unpublish.confirm", { name: b.dataset.skUnpublish })))) return;
          await api("/api/skills/unpublish", { name: b.dataset.skUnpublish });
          return load();
        }
      } catch (err) {
        b.disabled = false;
        say(explain(err), true);
      }
    });
    box.querySelector("#sk-share-on").addEventListener("change", async (e) => {
      const on = e.target.checked;
      try {
        showShare(await api("/api/skills/share", { on }));
        say(t(on ? "sk.share.on" : "sk.share.off"));
      } catch (err) {
        e.target.checked = !on;
        say(explain(err), true);
      }
    });
    box.querySelector("#sk-q").addEventListener("input", (e) => { query = e.target.value.trim(); clearTimeout(timer); timer = setTimeout(load, 300); });
    return { load };
  }

  window.BitPullSkills = { mount };
})();
