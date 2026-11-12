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
  function listenTurn(mic, { onLevel, maxSeconds = 45, silenceMs = 1100, waitSpeechMs = 12000, signal }) {
    return new Promise((resolve) => {
      let floor = 0.006, spoke = false, lastLoud = 0, started = performance.now(), frames = 0;
      mic.start();
      const tick = () => {
        if (signal?.aborted) return resolve(null);
        const l = mic.level();
        frames++;
        if (frames < 15) floor = Math.max(floor, l * 1.2); // the first quarter of a second: the room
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

    function paintBars(levels) {
      const bars = bar.querySelectorAll(".vb-bars i");
      bars.forEach((b, i) => { b.style.transform = `scaleY(${Math.max(0.12, Math.min(1, levels[i] ?? 0))})`; });
    }

    function showBar(state, text) {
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
      const box = $("chat-input");
      box.value = `${box.value}${box.value && !/\s$/.test(box.value) ? " " : ""}${text}`;
      box.dispatchEvent(new Event("input"));
      box.focus();
    }

    async function dictate() {
      if (dict) return dict.finish();
      await loadRoute();
      if (useSystem()) return dictateSystem();
      if (!route.local && !route.network) return host.say(t("voice.err.nomodel", host.whereModels()), true);
      let m;
      try { m = await openMic(); } catch (err) { return host.say(t(err.message), true); }
      const started = Date.now();
      const ctrl = new AbortController();
      let spokeOnce = false;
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
      m.close();
      const cancelled = dict.cancelled;
      dict = null;
      if (cancelled || !spokeOnce) return showBar(null);
      showBar("working", t(route.local ? "voice.transcribing.local" : "voice.transcribing.network"));
      try {
        insert(await toText(samples));
        showBar(null);
      } catch (err) {
        showBar(null);
        host.say(host.explain(err), true);
      }
    }

    function dictateSystem() {
      const rec = new SystemRec();
      rec.lang = lang();
      rec.interimResults = true;
      rec.continuous = true;
      const before = $("chat-input").value;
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
        const box = $("chat-input");
        const joined = `${finalText}${interim}`.trim();
        box.value = `${before}${before && joined && !/\s$/.test(before) ? " " : ""}${joined}`;
        box.dispatchEvent(new Event("input"));
      };
      rec.onerror = (e) => {
        // The system's recognizer is not there after all: the next tap uses Whisper.
        if (e.error === "not-allowed" || e.error === "service-not-allowed") host.say(t("voice.err.denied"), true);
        else if (e.error === "network" || e.error === "audio-capture") host.say(t("voice.err.system", host.whereModels()), true);
      };
      rec.onend = () => {
        clearInterval(timer);
        level?.close();
        level = null;
        if (dict?.cancelled) $("chat-input").value = before;
        dict = null;
        showBar(null);
        $("chat-input").focus();
      };
      showBar("listening", t("voice.listening"));
      try { rec.start(); } catch { rec.onend(); }
    }

    mic.hidden = false;
    mic.addEventListener("click", () => void dictate());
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

    function pickVoice() {
      const all = window.speechSynthesis?.getVoices() || [];
      const want = lang().toLowerCase();
      const same = all.filter((v) => v.lang.toLowerCase().startsWith(want.slice(0, 2)));
      return same.find((v) => /premium|enhanced|natural|neural|google/i.test(v.name)) || same.find((v) => v.localService) || same[0] || null;
    }

    function speak(text, onBoundary) {
      return new Promise((resolve) => {
        const synth = window.speechSynthesis;
        const said = spoken(text);
        if (!synth || !said) return resolve();
        synth.cancel();
        // Long answers are read a sentence at a time: some engines stop by themselves after ~15 seconds.
        const parts = said.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [said];
        const voice = pickVoice();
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
          const samples = await listenTurn(talk.mic, { signal: talk.turn.signal });
          if (!talk || talk.ended) return;
          if (!samples || samples.length < RATE * 0.3) continue;
          setState("thinking", t(route.local ? "voice.transcribing.local" : "voice.transcribing.network"));
          try { text = await heard(samples); } catch (err) { $("vc-heard").textContent = host.explain(err); await new Promise((r) => setTimeout(r, 2500)); continue; }
        }
        if (!talk || talk.ended) return;
        if (!text) continue;
        $("vc-heard").textContent = text;
        setState("thinking", t("voice.thinking"));
        let answer;
        try { answer = await host.ask(text); } catch (err) { answer = { error: host.explain(err) }; }
        if (!talk || talk.ended) return;
        if (answer.error) { $("vc-said").textContent = answer.error; await new Promise((r) => setTimeout(r, 2500)); continue; }
        $("vc-said").textContent = spoken(answer.content).slice(0, 280);
        setState("speaking", t("voice.speaking"));
        talk.stopSpeaking = false;
        await speak(answer.content, () => talk?.bump?.());
      }
    }

    async function startTalk() {
      if (talk) return;
      if (!host.canTalk()) return host.say(t("voice.err.nochat"), true);
      await loadRoute();
      if (!useSystem() && !route.local && !route.network) return host.say(t("voice.err.nomodel", host.whereModels()), true);
      let m;
      try { m = await openMic(); } catch (err) { return host.say(t(err.message), true); }
      talk = { mic: m, smooth: 0, muted: false, ended: false };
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
      window.speechSynthesis?.cancel();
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
    // A tap on the circle while the model speaks: it stops, and listens.
    $("vc-orb").addEventListener("click", () => {
      if (!talk) return;
      if (pane.dataset.state === "speaking") { talk.stopSpeaking = true; window.speechSynthesis?.cancel(); }
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && talk) endTalk(); });
    return { dictate, startTalk, endTalk, get talking() { return !!talk; } };
  }

  window.BitPullVoice = { create, wav, resample };
})();
