// The extension's small window: join this browser to the BitPull app with a code, or see that it is joined.
const m = (k, ...subs) => chrome.i18n.getMessage(k, subs) || k;
const ask = (msg) => chrome.runtime.sendMessage(msg);
const view = document.getElementById("view");
for (const el of document.querySelectorAll("[data-m]")) el.textContent = m(el.dataset.m);

function show(html) {
  view.innerHTML = html;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function draw() {
  const s = await ask({ type: "state" });
  document.getElementById("port").value = s.port;
  if (s.linked) {
    show(`<p class="ok">${esc(s.connected ? m("connected") : m("linkedOffline"))}</p><p>${esc(m("howItWorks"))}</p><button class="ghost" id="unlink">${esc(m("unlink"))}</button>`);
    document.getElementById("unlink").onclick = async () => {
      await ask({ type: "unlink" });
      draw();
    };
    return;
  }
  show(`<p>${esc(m("intro"))}</p><button id="pair">${esc(m("link"))}</button><p class="err" id="err"></p>`);
  document.getElementById("pair").onclick = pair;
}

async function pair() {
  let r;
  try {
    r = await ask({ type: "pair" });
  } catch {
    r = null;
  }
  if (!r || !r.code) {
    document.getElementById("err").textContent = m("noApp");
    return;
  }
  show(`<p>${esc(m("confirmInApp"))}</p><div class="code">${esc(r.code)}</div><p>${esc(m("waiting"))}</p>`);
  const started = Date.now();
  const poll = async () => {
    const st = await ask({ type: "pairStatus", pair: r.pair }).catch(() => null);
    if (st && st.state === "approved") return draw();
    if (st && (st.state === "denied" || st.state === "gone")) return show(`<p class="err">${esc(m(st.state === "denied" ? "denied" : "expired"))}</p><button id="again">${esc(m("link"))}</button>`), (document.getElementById("again").onclick = pair);
    if (Date.now() - started < 5 * 60_000) setTimeout(poll, 1500);
  };
  poll();
}

document.getElementById("port").onchange = async (e) => {
  await ask({ type: "port", port: e.target.value });
  draw();
};
draw();
