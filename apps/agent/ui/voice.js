// The chat's voice: the microphone dictates into the box, the waveform starts a spoken conversation.
//
// Speech becomes text, in this order:
//   1. Whisper installed on this computer (free; the voice never leaves the computer),
//   2. the system's own recognizer, where the browser has one (never inside the desktop app, where it
//      is missing or does not work),
//   3. a speech model on the network, paid in credits like any other job.
// Answers are read aloud with the system's voices: free, and nothing more is sent anywhere.
"use strict";
(() => {
  const RATE = 16000;
  const SystemRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const tauri = "__TAURI_INTERNALS__" in window || "__TAURI__" in window;

  /** 16-bit mono WAV, what the speech models read. */
  function wav(samples) {
    const out = new Uint8Array(44 + samples.length * 2), v = new DataView(out.buffer);
    const text = (at, s) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
    text(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE"); text(12, "fmt ");
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true);
    v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
    let s = "";
    for (let i = 0; i < out.length; i += 32768) s += String.fromCharCode.apply(null, out.subarray(i, i + 32768));
    return btoa(s);
  }

  /** What was recorded, at 16 kHz: the speech models want no more. */
  function resample(chunks, rate) {
    const total = chunks.reduce((n, c) => n + c.length, 0);
    const all = new Float32Array(total);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.length; }
    if (rate === RATE) return all;
    const ratio = rate / RATE;
    const out = new Float32Array(Math.floor(total / ratio));
    for (let i = 0; i < out.length; i++) {
      // The average of the samples each new one stands for: a simple low-pass, enough for speech.
      const from = Math.floor(i * ratio), to = Math.min(total, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = from; j < to; j++) sum += all[j];
      out[i] = to > from ? sum / (to - from) : all[from] || 0;
    }
    return out;
  }

  /**
   * The microphone, open: its level for the animation, and what it hears while recording.
   * Asking for it is what makes the system show its own "microphone in use" sign as well.
   */
  async function openMic() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("voice.err.unsupported");
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (err) {
      throw new Error(err && (err.name === "NotAllowedError" || err.name === "SecurityError") ? "voice.err.denied" : err && err.name === "NotFoundError" ? "voice.err.nomic" : "voice.err.unsupported");
    }
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === "suspended") await ac.resume().catch(() => {});
    const src = ac.createMediaStreamSource(stream);
    const an = ac.createAnalyser();
    an.fftSize = 1024;
    an.smoothingTimeConstant = 0.6;
    src.connect(an);
    // ScriptProcessor is old, but every engine has it (WKWebView, WebView2, WebKitGTK, Chrome, Firefox).
    const proc = ac.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let recording = false;
    proc.onaudioprocess = (e) => { if (recording) chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
    src.connect(proc);
    const mute = ac.createGain();
    mute.gain.value = 0;
    proc.connect(mute);
    mute.connect(ac.destination);
    const td = new Float32Array(an.fftSize);
    const fd = new Uint8Array(an.frequencyBinCount);
    return {
      /** Loudness now, 0…1 (speech is about 0.02–0.3). */
      level() { an.getFloatTimeDomainData(td); let s = 0; for (const x of td) s += x * x; return Math.sqrt(s / td.length); },
      /** n bands of the voice's range, 0…1, for bars. */
      bands(n) {
        an.getByteFrequencyData(fd);
        const lo = 2, hi = Math.floor(fd.length * 0.4), out = [];
        for (let i = 0; i < n; i++) {
          const a = lo + Math.floor(((hi - lo) * i) / n), b = lo + Math.floor(((hi - lo) * (i + 1)) / n);
          let m = 0;
          for (let j = a; j < Math.max(b, a + 1); j++) m = Math.max(m, fd[j]);
          out.push(m / 255);
        }
        return out;
      },
      start() { chunks.length = 0; recording = true; },
      seconds() { return chunks.reduce((n, c) => n + c.length, 0) / ac.sampleRate; },
      /** What was recorded so far, still recording: for the text shown live while one speaks. */
      peek() { return resample(chunks.slice(), ac.sampleRate); },
      recording() { return recording; },
      stop() { recording = false; return resample(chunks.splice(0), ac.sampleRate); },
      close() {
        recording = false;
        try { proc.disconnect(); src.disconnect(); mute.disconnect(); } catch {}
        for (const tr of stream.getTracks()) tr.stop();
        ac.close().catch(() => {});
      },
    };
  }

  /**
   * Waits for someone to speak and then to stop: the end of a sentence is a short silence.
   * The silence is measured against the room's own noise, learned in the first moments.
   */
  function listenTurn(mic, { onLevel, maxSeconds = 45, silenceMs = 1100, waitSpeechMs = 12000, signal, already = false, floorOut }) {
    return new Promise((resolve) => {
      let floor = 0.006, spoke = already, lastLoud = already ? performance.now() : 0, started = performance.now(), frames = already ? 15 : 0;
      // Already recording: the person began to speak over the answer, and what they said so far is kept.
      if (!already) mic.start();
      const tick = () => {
        if (signal?.aborted) return resolve(null);
        const l = mic.level();
        frames++;
        if (frames < 15) { floor = Math.max(floor, l * 1.2); if (floorOut) floorOut.floor = floor; } // the first quarter of a second: the room
        const loud = l > Math.max(0.012, floor * 2.2);
        const now = performance.now();
        if (loud) { lastLoud = now; if (!spoke && frames > 6) spoke = true; }
        onLevel?.(l, spoke);
        if (spoke && now - lastLoud > silenceMs) return resolve(mic.stop());
        if (!spoke && now - started > waitSpeechMs) { mic.stop(); return resolve(new Float32Array(0)); }
        if (mic.seconds() > maxSeconds) return resolve(mic.stop());
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }

  function create(host) {
    const { t, api, $, lang } = host;

    /**
     * The microphone, asked again when it was refused (owner's report, 2026-11-29: a "Don't allow" by mistake
     * meant system settings and a restart). In the app, BitPull first clears the refusal it got (macOS: the
     * system forgets the answer, so it asks again) and tries once more; if it is still refused, a notice offers
     * "Ask again" (the page reloads and asks) and "Open settings".
     */
    async function micOrAsk(again) {
      try { return await openMic(); } catch (err) {
        if (err.message !== "voice.err.denied") throw err;
        if (!host.onPhone) {
          const r = await api("/api/voice/mic-reset", {}).catch(() => null);
          if (r && r.reset) { try { return await openMic(); } catch { /* still refused */ } }
        }
        micNotice(again);
        return null;
      }
    }
    function micNotice(again) {
      document.getElementById("mic-notice")?.remove();
      const n = document.createElement("div");
      n.id = "mic-notice";
      n.setAttribute("role", "alert");
      const p = document.createElement("p");
      p.textContent = t(host.onPhone ? "voice.denied.phone" : "voice.denied.app");
      const row = document.createElement("div");
      row.className = "row";
      const ask = document.createElement("button");
      ask.textContent = t("voice.denied.ask");
      ask.addEventListener("click", () => {
        // The page forgets the refusal when it loads again: it asks, then does what was asked.
        try { sessionStorage.setItem("bp-mic-again", again); } catch {}
        location.reload();
      });
      row.append(ask);
      if (!host.onPhone) {
        const open = document.createElement("button");
        open.className = "secondary";
        open.textContent = t("voice.denied.settings");
        open.addEventListener("click", () => api("/api/voice/mic-settings", {}).catch(() => {}));
        row.append(open);
      }
      const close = document.createElement("button");
      close.className = "secondary";
      close.textContent = "✕";
      close.setAttribute("aria-label", t("voice.denied.close"));
      close.addEventListener("click", () => n.remove());
      row.append(close);
      n.append(p, row);
      ($("chat-box") || document.body).prepend(n);
    }
    let route = null;
    const loadRoute = async () => (route = await api("/api/voice").catch(() => ({ local: null, network: null })));

    /** Text from what was recorded, the free way first. */
    async function toText(samples) {
      if (!samples || samples.length < RATE * 0.3) return "";
      const r = await api("/api/voice/transcribe", { audio: wav(samples), language: lang().slice(0, 2) });
      return r.text || "";
    }

    /**
     * Will the system's recognizer be used? Only when this computer has no Whisper of its own, and never
     * in the desktop app's window (a phone showing the app is a phone's browser, where it works).
     */
    const useSystem = () => !!SystemRec && !(route && route.local) && (host.onPhone || (!tauri && !(route && route.inApp)));

    // ---- dictation: the microphone writes into the box ----------------------------------------------
    let dict = null;
    const bar = $("voice-bar"), mic = $("chat-mic");
    // Where dictation writes: the chat's box, or another one that asked (2026-12-18: using the computer's request),
    // which then shows the state itself and its own errors.
    const CHAT_BOX = { id: "chat-input" };
    let into = CHAT_BOX;
    const sayErr = (text, warn) => (into.error ? into.error(text) : host.say(text, warn));

    function paintBars(levels) {
      const bars = bar.querySelectorAll(".vb-bars i");
      bars.forEach((b, i) => { b.style.transform = `scaleY(${Math.max(0.12, Math.min(1, levels[i] ?? 0))})`; });
    }

    function showBar(state, text) {
      if (into.state) return into.state(state, text);
      bar.hidden = !state;
      bar.dataset.state = state || "";
      mic.classList.toggle("listening", state === "listening");
      mic.classList.toggle("working", state === "working");
      mic.setAttribute("aria-pressed", state === "listening" ? "true" : "false");
      mic.dataset.tip = state === "listening" ? "tip.chat.mic.stop" : "tip.chat.mic";
      mic.title = t(mic.dataset.tip);
      bar.querySelector(".vb-text").textContent = text || "";
    }

    function insert(text) {
      if (!text) return;
      const box = $(into.id);
      box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? " " : ""}${text}`;
      box.dispatchEvent(new Event("input"));
      box.focus();
    }

    async function dictate(target) {
      if (dict) return dict.finish();
      into = target || CHAT_BOX;
      await loadRoute();
      if (useSystem()) return dictateSystem();
      if (!route.local && !route.network) return sayErr(t("voice.err.nomodel", host.whereModels()), true);
      let m;
      try { m = await micOrAsk("dictate"); } catch (err) { return sayErr(t(err.message), true); }
      if (!m) return;
      const started = Date.now();
      const ctrl = new AbortController();
      let spokeOnce = false;
      // Live: what was said so far is written in the box while one speaks (owner's request, 2026-11-29). Only
      // with this computer's Whisper (free); with the network's each try would cost credits.
      const box = $(into.id);
      const before = box.value;
      const write = (text) => {
        box.value = `${before}${before && text && !/\s$/.test(before) ? " " : ""}${text}`;
        box.dispatchEvent(new Event("input"));
      };
      let live = null, liveBusy = false, finished = false;
      if (route.local) {
        live = setInterval(async () => {
          if (liveBusy || finished || !spokeOnce || m.seconds() > 90) return;
          liveBusy = true;
          try { const text = await toText(m.peek()); if (!finished && text) { write(text); box.classList.add("live"); } } catch { /* the final text comes anyway */ }
          liveBusy = false;
        }, 1400);
      }
      dict = {
        finish: () => ctrl.abort(),
        cancel: () => { dict.cancelled = true; ctrl.abort(); },
      };
      showBar("listening", t("voice.listening"));
      const timer = setInterval(() => {
        const s = Math.floor((Date.now() - started) / 1000);
        bar.querySelector(".vb-time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      }, 250);
      // Dictation ends with the person: a longer pause than in a conversation, or a tap.
      const samples = await new Promise((resolve) => {
        m.start();
        let lastLoud = performance.now(), floor = 0.006, frames = 0;
        const tick = () => {
          const l = m.level();
          if (++frames < 15) floor = Math.max(floor, l * 1.2);
          if (l > Math.max(0.012, floor * 2.2)) { lastLoud = performance.now(); spokeOnce = true; }
          paintBars(m.bands(5).map((x) => x * 1.4));
          if (ctrl.signal.aborted || (spokeOnce && performance.now() - lastLoud > 3500) || m.seconds() > 230) return resolve(m.stop());
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      clearInterval(timer);
      clearInterval(live);
      m.close();
      const cancelled = dict.cancelled;
      dict = null;
      const done = () => { finished = true; box.classList.remove("live"); };
      if (cancelled || !spokeOnce) { done(); if (cancelled) write(""); return showBar(null); }
      showBar("working", t(route.local ? "voice.transcribing.local" : "voice.transcribing.network"));
      try {
        const text = await toText(samples);
        done();
        write(text);
        box.focus();
        showBar(null);
      } catch (err) {
        done();
        showBar(null);
        sayErr(host.explain(err), true);
      }
    }

    function dictateSystem() {
      const rec = new SystemRec();
      rec.lang = lang();
      rec.interimResults = true;
      rec.continuous = true;
      const before = $(into.id).value;
      let finalText = "";
      dict = { finish: () => rec.stop(), cancel: () => { dict && (dict.cancelled = true); rec.abort(); } };
      let level = null;
      // The bars move with the voice: the microphone is opened a second time, only to measure it.
      openMic().then((m) => {
        if (!dict) return m.close();
        level = m;
        const tick = () => { if (!dict || level !== m) return; paintBars(m.bands(5).map((x) => x * 1.4)); requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      }, () => {});
      const started = Date.now();
      const timer = setInterval(() => {
        const s = Math.floor((Date.now() - started) / 1000);
        bar.querySelector(".vb-time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      }, 250);
      rec.onresult = (e) => {
        let interim = "";
        finalText = "";
        for (const r of e.results) (r.isFinal ? (finalText += r[0].transcript) : (interim += r[0].transcript));
        const box = $(into.id);
        const joined = `${finalText}${interim}`.trim();
        box.value = `${before}${before && joined && !/\s$/.test(before) ? " " : ""}${joined}`;
        box.dispatchEvent(new Event("input"));
      };
      rec.onerror = (e) => {
        // The system's recognizer is not there after all: the next tap uses Whisper.
        if (e.error === "not-allowed" || e.error === "service-not-allowed") sayErr(t("voice.err.denied"), true);
        else if (e.error === "network" || e.error === "audio-capture") sayErr(t("voice.err.system", host.whereModels()), true);
      };
      rec.onend = () => {
        clearInterval(timer);
        level?.close();
        level = null;
        if (dict?.cancelled) $(into.id).value = before;
        dict = null;
        showBar(null);
        $(into.id).focus();
      };
      showBar("listening", t("voice.listening"));
      try { rec.start(); } catch { rec.onend(); }
    }

    mic.hidden = false;
    mic.addEventListener("click", () => void dictate());
    /** Dictation into another box: { id, state(state, text), error(text) }. A second call ends it. */
    const dictateInto = (target) => dictate(target);
    const dictating = () => !!dict;
    bar.querySelector(".vb-cancel").addEventListener("click", () => (dict ? dict.cancel() : showBar(null)));
    bar.querySelector(".vb-done").addEventListener("click", () => dict?.finish());

    // ---- conversation: speak, the model answers aloud, and so on ------------------------------------
    const pane = $("voice-chat");
    let talk = null;

    /** Text fit for reading aloud: no code, no Markdown signs, no links. */
    function spoken(text) {
      return String(text || "")
        .replace(/```[\s\S]*?```/g, ` ${t("voice.code")} `)
        .replace(/`([^`]*)`/g, "$1")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/https?:\/\/\S+/g, "")
        .replace(/^[#>*\-\s]+/gm, "")
        .replace(/[*_~|]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 4000);
    }

    // ---- which voice reads the answers (owner's request, 2026-11-29) ------------------------------------
    // Natural voices (Kokoro, on this computer, free) where the language has them; the system's otherwise.
    // The choice is kept per language.
    const VOICE_KEY = "bitpull.voice";
    const lang2 = () => lang().slice(0, 2).toLowerCase();
    function voiceChoice() { try { return JSON.parse(localStorage.getItem(VOICE_KEY) || "{}")[lang2()] || null; } catch { return null; } }
    function setVoiceChoice(v) {
      try { const all = JSON.parse(localStorage.getItem(VOICE_KEY) || "{}"); all[lang2()] = v; localStorage.setItem(VOICE_KEY, JSON.stringify(all)); } catch {}
    }
    let natural = null;
    async function loadNatural() { natural = await api("/api/voice/natural", { language: lang2() }).catch(() => null); return natural; }
    /** The voice to use now: the one chosen, else a natural one when installed, else the system's best. */
    function engine() {
      const c = voiceChoice();
      const nat = natural && natural.installed && natural.voices.length ? natural.voices : null;
      if (c && c.startsWith("kokoro:") && nat && nat.some((v) => v.id === c.slice(7))) return { kind: "kokoro", id: c.slice(7) };
      if (!c && nat) return { kind: "kokoro", id: nat[0].id };
      return { kind: "system", uri: c && c.startsWith("system:") ? c.slice(7) : null };
    }
    function systemVoices() {
      const all = window.speechSynthesis?.getVoices() || [];
      const good = (v) => (/premium|enhanced|natural|neural|siri/i.test(v.name) ? 0 : v.localService ? 1 : 2);
      return all.filter((v) => v.lang.toLowerCase().startsWith(lang2())).sort((a, b) => good(a) - good(b) || a.name.localeCompare(b.name));
    }
    function pickVoice(uri) {
      const same = systemVoices();
      return (uri && same.find((v) => v.voiceURI === uri)) || same[0] || null;
    }
    // Natural voices play through the page's own audio (started with the person's tap, so it may play).
    let outCtx = null, playing = null;
    function outAudio() {
      if (!outCtx) outCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (outCtx.state === "suspended") outCtx.resume().catch(() => {});
      return outCtx;
    }
    async function playB64(b64) {
      const ac = outAudio();
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const buf = await ac.decodeAudioData(bytes.buffer);
      return new Promise((resolve) => {
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(ac.destination);
        src.onended = () => { if (playing === src) playing = null; resolve(); };
        playing = src;
        src.start();
      });
    }
    /** Stops whatever voice is reading. */
    function stopVoice() {
      window.speechSynthesis?.cancel();
      try { playing?.stop(); } catch {}
      playing = null;
    }
    /** Sentences, a few at a time (about 240 characters): the next piece is made while this one plays. */
    function pieces(said) {
      const out = [];
      for (const s of said.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [said]) {
        if (out.length && (out[out.length - 1] + s).length <= 240) out[out.length - 1] += s;
        else out.push(s);
      }
      return out.map((x) => x.trim()).filter(Boolean);
    }
    /** Reads with a natural voice; false when it could not start (the system's voice reads instead). */
    async function speakNatural(said, id, onBoundary, stopped) {
      const parts = pieces(said);
      if (!parts.length) return true;
      const ask = (x) => api("/api/voice/speak", { text: x.slice(0, 2000), voice: id });
      let next = ask(parts[0]);
      for (let i = 0; i < parts.length; i++) {
        if (stopped()) return true;
        let r;
        try { r = await next; } catch { return i > 0; }
        next = i + 1 < parts.length ? ask(parts[i + 1]) : null;
        next?.catch(() => {});
        if (stopped()) return true;
        const beat = setInterval(() => onBoundary?.(), 260);
        try { await playB64(r.audio); } catch { clearInterval(beat); return i > 0; }
        clearInterval(beat);
      }
      return true;
    }

    async function speak(text, onBoundary) {
      const said = spoken(text);
      if (!said) return;
      const e = engine();
      if (e.kind === "kokoro" && (await speakNatural(said, e.id, onBoundary, () => !talk || talk.stopSpeaking))) return;
      return speakSystem(said, onBoundary, e.uri);
    }

    function speakSystem(said, onBoundary, uri) {
      return new Promise((resolve) => {
        const synth = window.speechSynthesis;
        if (!synth || !said) return resolve();
        synth.cancel();
        // Long answers are read a sentence at a time: some engines stop by themselves after ~15 seconds.
        const parts = said.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [said];
        const voice = pickVoice(uri);
        let i = 0;
        const next = () => {
          if (!talk || talk.stopSpeaking || i >= parts.length) return resolve();
          const u = new SpeechSynthesisUtterance(parts[i++]);
          u.lang = lang();
          if (voice) u.voice = voice;
          u.onboundary = () => onBoundary?.();
          u.onend = next;
          u.onerror = next;
          synth.speak(u);
        };
        next();
      });
    }

    function setState(state, label) {
      pane.dataset.state = state;
      $("vc-state").textContent = label;
      // "Stop": while the AI thinks or speaks.
      $("vc-stop").hidden = !(state === "speaking" || state === "thinking");
    }

    /** The circle in the middle: it follows the voice, breathes while the model thinks, pulses while it speaks. */
    function animate() {
      const orb = $("vc-orb");
      let pulse = 0;
      const frame = () => {
        if (!talk) return;
        const st = pane.dataset.state;
        let scale = 1;
        if (st === "listening" && talk.mic) {
          const l = talk.muted ? 0 : talk.mic.level();
          talk.smooth = talk.smooth * 0.7 + Math.min(1, l * 9) * 0.3;
          scale = 1 + talk.smooth * 0.45;
        } else if (st === "speaking") {
          pulse = Math.max(0, pulse * 0.92);
          scale = 1.04 + Math.sin(performance.now() / 160) * 0.05 + pulse * 0.12;
        } else if (st === "thinking") {
          scale = 0.92 + Math.sin(performance.now() / 500) * 0.04;
        }
        orb.style.transform = `scale(${scale.toFixed(3)})`;
        talk.raf = requestAnimationFrame(frame);
      };
      talk.bump = () => { pulse = 1; };
      talk.raf = requestAnimationFrame(frame);
    }

    /** "Wait", "stop"…: the person interrupting, not a question for the AI. */
    function onlyStop(text) {
      const words = `${t("voice.stopwords")},stop,wait,hold on`.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
      const said = String(text).toLowerCase().replace(/[.!?¡¿,;:。！？…"“”«»]/g, " ").replace(/\s+/g, " ").trim();
      return !!said && words.includes(said);
    }

    /**
     * While the AI speaks, the microphone keeps listening: speaking over it (a quarter of a second, louder than
     * the room and than its own voice coming back) stops it, and what the person says is kept as their turn.
     */
    function bargeWatch() {
      const floor = Math.max(0.006, talk.floor || 0.006);
      let loudFrames = 0, raf = 0, stopped = false;
      const tick = () => {
        if (stopped || !talk || talk.ended) return;
        if (!talk.muted && pane.dataset.state === "speaking") {
          const l = talk.mic.level();
          loudFrames = l > Math.max(0.045, floor * 4) ? loudFrames + 1 : Math.max(0, loudFrames - 1);
          if (loudFrames > 14) {
            stopped = true;
            talk.barged = true;
            talk.mic.start();
            talk.stopSpeaking = true;
            stopVoice();
            return;
          }
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      return () => { stopped = true; cancelAnimationFrame(raf); };
    }

    async function heard(samples) {
      if (useSystem()) return samples; // already text
      return toText(samples);
    }

    /** One sentence with the system's recognizer, when it is the way chosen. */
    function systemSentence(signal) {
      return new Promise((resolve) => {
        const rec = new SystemRec();
        rec.lang = lang();
        rec.interimResults = true;
        rec.continuous = false;
        let text = "";
        rec.onresult = (e) => { text = [...e.results].map((r) => r[0].transcript).join(""); $("vc-heard").textContent = text; };
        rec.onerror = () => {};
        rec.onend = () => resolve(text.trim());
        signal.addEventListener("abort", () => rec.abort(), { once: true });
        try { rec.start(); } catch { resolve(""); }
      });
    }

    async function loop() {
      while (talk && !talk.ended) {
        if (talk.muted) { setState("muted", t("voice.muted")); await new Promise((r) => (talk.unmute = r)); continue; }
        setState("listening", t("voice.talk.listening"));
        $("vc-heard").textContent = "";
        talk.turn = new AbortController();
        let text;
        if (useSystem()) {
          text = await systemSentence(talk.turn.signal);
        } else {
          const already = !!talk.barged;
          talk.barged = false;
          const samples = await listenTurn(talk.mic, { signal: talk.turn.signal, already, floorOut: talk });
          if (!talk || talk.ended) return;
          if (!samples || samples.length < RATE * 0.3) continue;
          setState("thinking", t(route.local ? "voice.transcribing.local" : "voice.transcribing.network"));
          try { text = await heard(samples); } catch (err) { $("vc-heard").textContent = host.explain(err); await new Promise((r) => setTimeout(r, 2500)); continue; }
        }
        if (!talk || talk.ended) return;
        if (!text) continue;
        $("vc-heard").textContent = text;
        // "Wait" or "stop" alone: the AI was interrupted, it listens again.
        if (onlyStop(text)) { $("vc-said").textContent = t("voice.stopped"); continue; }
        setState("thinking", t("voice.thinking"));
        let answer;
        try { answer = await host.ask(text); } catch (err) { answer = { error: host.explain(err) }; }
        if (!talk || talk.ended) return;
        // Stopped by the person while it thought: not an error, it just listens again.
        if (talk.cut) { talk.cut = false; $("vc-said").textContent = t("voice.stopped"); continue; }
        if (answer.error) { $("vc-said").textContent = answer.error; await new Promise((r) => setTimeout(r, 2500)); continue; }
        $("vc-said").textContent = spoken(answer.content).slice(0, 280);
        setState("speaking", t("voice.speaking"));
        talk.stopSpeaking = false;
        const unwatch = bargeWatch();
        await speak(answer.content, () => talk?.bump?.());
        unwatch();
      }
    }

    async function startTalk() {
      into = CHAT_BOX;
      if (talk) return;
      if (!host.canTalk()) return host.say(t("voice.err.nochat"), true);
      await loadRoute();
      if (!useSystem() && !route.local && !route.network) return host.say(t("voice.err.nomodel", host.whereModels()), true);
      let m;
      try { m = await micOrAsk("talk"); } catch (err) { return host.say(t(err.message), true); }
      if (!m) return;
      talk = { mic: m, smooth: 0, muted: false, ended: false };
      // The page's audio starts with this tap: natural voices can play later.
      outAudio();
      await loadNatural();
      pane.hidden = false;
      $("vc-where").textContent = t(useSystem() ? "voice.where.system" : route.local ? "voice.where.local" : "voice.where.network");
      $("vc-heard").textContent = "";
      $("vc-said").textContent = "";
      // Voices load late on some systems: asked now, they are there for the first answer.
      window.speechSynthesis?.getVoices();
      animate();
      loop();
    }

    function endTalk() {
      if (!talk) return;
      const k = talk;
      talk = null;
      k.ended = true;
      k.turn?.abort();
      k.unmute?.();
      cancelAnimationFrame(k.raf);
      stopVoice();
      k.mic.close();
      pane.hidden = true;
      host.stopAnswer?.();
    }

    $("chat-talk").hidden = false;
    $("chat-talk").addEventListener("click", () => void startTalk());
    $("vc-end").addEventListener("click", endTalk);
    $("vc-mute").addEventListener("click", () => {
      if (!talk) return;
      talk.muted = !talk.muted;
      $("vc-mute").classList.toggle("on", talk.muted);
      $("vc-mute").setAttribute("aria-pressed", String(talk.muted));
      $("vc-mute").dataset.tip = talk.muted ? "tip.voice.unmute" : "tip.voice.mute";
      $("vc-mute").title = t($("vc-mute").dataset.tip);
      if (talk.muted) talk.turn?.abort();
      else talk.unmute?.();
    });
    // A tap on the circle, or "Stop", while the model speaks or thinks: it stops, and listens.
    const interrupt = () => {
      if (!talk) return;
      if (pane.dataset.state === "speaking") { talk.stopSpeaking = true; stopVoice(); }
      else if (pane.dataset.state === "thinking") { talk.cut = true; host.stopAnswer?.(); }
    };
    $("vc-orb").addEventListener("click", interrupt);
    $("vc-stop").addEventListener("click", interrupt);
    // ---- the voice menu: natural voices (installed with one tap) and the system's, each one to hear first ----
    const menu = $("vc-voices");
    const sampleText = () => t("voice.sample");
    async function preview(choice) {
      stopVoice();
      outAudio();
      if (choice.startsWith("kokoro:")) {
        let done = false;
        const ok = await speakNatural(sampleText(), choice.slice(7), null, () => done);
        done = true;
        if (ok) return;
      }
      const prev = talk;
      // speakSystem checks the conversation: a preview reads even with none running.
      if (!prev) talk = { stopSpeaking: false };
      await speakSystem(sampleText(), null, choice.startsWith("system:") ? choice.slice(7) : null);
      if (!prev) talk = null;
    }
    function row(choice, label, hint) {
      const on = (voiceChoice() || "") === choice || (!voiceChoice() && engineKey() === choice);
      const r = document.createElement("div");
      r.className = `vc-voice${on ? " on" : ""}`;
      const pick = document.createElement("button");
      pick.className = "vc-pick";
      pick.innerHTML = `<span class="tick">${on ? "✓" : ""}</span><span class="nm"></span><span class="hint"></span>`;
      pick.querySelector(".nm").textContent = label;
      pick.querySelector(".hint").textContent = hint || "";
      pick.addEventListener("click", () => { setVoiceChoice(choice); renderMenu(); preview(choice); });
      const play = document.createElement("button");
      play.className = "vc-play";
      play.textContent = "▶";
      play.title = t("voice.preview");
      play.setAttribute("aria-label", `${t("voice.preview")}: ${label}`);
      play.addEventListener("click", () => preview(choice));
      r.append(pick, play);
      return r;
    }
    const engineKey = () => { const e = engine(); return e.kind === "kokoro" ? `kokoro:${e.id}` : `system:${(pickVoice(e.uri) || {}).voiceURI || ""}`; };
    let polling = null;
    function renderMenu() {
      menu.replaceChildren();
      const h = (key) => { const x = document.createElement("h4"); x.textContent = t(key); return x; };
      const note = (text) => { const x = document.createElement("p"); x.textContent = text; return x; };
      menu.append(h("voice.natural.title"));
      const n = natural;
      if (!n || !(n.voices || []).length) menu.append(note(t("voice.natural.none")));
      else if (n.installed) for (const v of n.voices) menu.append(row(`kokoro:${v.id}`, v.name, t(`voice.${v.kind}`)));
      else if (n.installing) menu.append(note(t("voice.natural.installing", { p: Math.round(n.installing.progress || 0) })));
      else if (!n.supported) menu.append(note(t("voice.natural.unsupported")));
      else {
        if (n.failed) menu.append(note(t("voice.natural.failed")));
        const b = document.createElement("button");
        b.className = "vc-install";
        b.textContent = t("voice.natural.install");
        b.addEventListener("click", async () => {
          b.disabled = true;
          await api("/api/voice/natural/install", {}).catch(() => {});
          await loadNatural();
          renderMenu();
          clearInterval(polling);
          polling = setInterval(async () => {
            await loadNatural();
            if (!natural || !natural.installing) { clearInterval(polling); polling = null; }
            if (!menu.hidden) renderMenu();
          }, 1500);
        });
        menu.append(b);
      }
      menu.append(h("voice.system.title"));
      const sys = systemVoices();
      if (!sys.length) menu.append(note(t("voice.system.none")));
      for (const v of sys.slice(0, 12)) menu.append(row(`system:${v.voiceURI}`, v.name, /premium|enhanced|siri/i.test(v.name) ? "★" : ""));
      if (/Mac/i.test(navigator.platform || navigator.userAgent)) menu.append(note(t("voice.system.hint.mac")));
    }
    $("vc-voice").addEventListener("click", async () => {
      menu.hidden = !menu.hidden;
      if (menu.hidden) return;
      window.speechSynthesis?.getVoices();
      if (!natural) await loadNatural();
      renderMenu();
    });
    document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target) && !e.target.closest("#vc-voice")) menu.hidden = true; }, true);

    // Asked again after a refused microphone: the page loaded again, and goes on with what was asked.
    let again = null;
    try { again = sessionStorage.getItem("bp-mic-again"); sessionStorage.removeItem("bp-mic-again"); } catch {}
    if (again === "dictate") setTimeout(() => void dictate(), 600);
    else if (again === "talk") setTimeout(() => void startTalk(), 1200);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && talk) endTalk(); });
    // ---- reading a text aloud outside the conversation (2026-12-18: what BitPull did on the computer) ----------
    // The same voices as the answers: a natural one when installed, else the system's. Stopped by stopReading.
    let reading = 0;
    async function readAloud(text) {
      const said = spoken(text);
      if (!said) return;
      const mine = ++reading;
      if (natural === null) await loadNatural();
      if (mine !== reading) return;
      const e = engine();
      const stopped = () => mine !== reading;
      if (e.kind === "kokoro" && (await speakNatural(said, e.id, null, stopped))) return;
      const synth = window.speechSynthesis;
      if (!synth || stopped()) return;
      const voice = pickVoice(e.uri);
      for (const part of said.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [said]) {
        if (stopped()) return;
        await new Promise((resolve) => {
          const u = new SpeechSynthesisUtterance(part);
          u.lang = lang();
          if (voice) u.voice = voice;
          u.onend = resolve;
          u.onerror = resolve;
          synth.speak(u);
        });
      }
    }
    function stopReading() { reading++; stopVoice(); }
    /** Whether anything can read aloud here: a natural voice installed, or the system's voices. */
    async function canRead() {
      if (natural === null) await loadNatural();
      return !!((natural && natural.installed && natural.voices.length) || (window.speechSynthesis && systemVoices().length));
    }
    /** Starts the page's audio from the person's click, so a voice may play later. */
    function prime() { try { outAudio(); } catch {} }

    return { dictate, dictateInto, dictating, startTalk, endTalk, readAloud, stopReading, canRead, prime, get talking() { return !!talk; } };
  }

  window.BitPullVoice = { create, wav, resample };
})();
