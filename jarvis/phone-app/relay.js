/* JARVIS Relay — Real-time bidirectional AI calling client.
   Integrates natively into the existing Jarvis Android companion app.
   Uses /ws/relay (single-use ticket auth), /api/relay/turn (NDJSON streaming),
   /api/relay/tts (Edge-TTS British male with automatic offline Android TTS fallback),
   and JarvisRelay native plugin (CallStyle notifications, Bluetooth/speaker routing, audio focus). */
(function () {
  const JN = window.JarvisNative;
  const RelayPlugin = window.Capacitor?.Plugins?.JarvisRelay || null;
  const VoicePlugin = window.Capacitor?.Plugins?.JarvisVoice || null;

  const state = {
    phase: "idle", // 14-state machine
    call: null,
    ws: null,
    wsSeq: 0,
    reconnectTimer: null,
    timerInterval: null,
    startedAt: 0,
    muted: false,
    route: "earpiece", // earpiece | speaker | bluetooth
    minimized: false,
    captionsOn: true,
    speaking: false,
    ttsQueue: [],
    ttsPlaying: false,
    ttsDoneResolver: null,
    audioEl: null,
    turnAbort: null,
    listenActive: false,
    autoListen: true,
    silentRetries: 0,
    level: 0,
    prefs: {
      voice: "en-GB-RyanNeural",
      nativeVoice: "",
      speakingRate: 1.0,
      pitch: 0.96,
      ttsMode: "auto",
      keepTranscripts: true,
      quietHoursEnabled: true,
      quietStart: "23:00",
      quietEnd: "07:00",
      batterySaver: false,
      reducedMotion: false,
      vadBargeIn: true,
    },
    lastMetrics: null,
    activeMetrics: null,
    transcript: [],
    orb: null,
    waveRaf: 0,
  };

  const PHASE_LABEL = {
    idle: "Ready",
    incoming: "Incoming call",
    connecting: "Connecting…",
    understanding: "Understanding…",
    listening: "Listening…",
    thinking: "Thinking…",
    speaking: "Speaking",
    executing: "Executing task…",
    multitasking: "Multitasking…",
    approval: "Approval needed",
    interrupted: "Listening…",
    reconnecting: "Reconnecting…",
    error: "Connection issue",
    ended: "Call ended",
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of [].concat(children)) {
      if (c != null) node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
    }
    return node;
  }

  function formatDuration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(s / 60);
    return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }

  async function relayFetch(path, opts = {}) {
    await JN.checkLink?.();
    const res = await fetch(JN.url(path), {
      method: opts.method || (opts.body ? "POST" : "GET"),
      credentials: JN.isNative ? "omit" : "include",
      headers: {
        "Content-Type": "application/json",
        ...JN.headers(),
        ...(opts.headers || {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal || AbortSignal.timeout(opts.timeout || 15000),
    });
    return res;
  }

  // ── Inject DOM once ──────────────────────────────────────────────────────
  const overlay = el("div", { id: "relay-overlay", hidden: "", "data-phase": "idle" });
  const pill = el("button", { id: "relay-pill", hidden: "", type: "button", onclick: () => setMinimized(false) }, [
    el("i"),
    el("span", { id: "relay-pill-label", text: "Jarvis Relay · 00:00" }),
  ]);
  const drawer = el("div", { id: "relay-drawer", hidden: "" });

  overlay.innerHTML = `
    <div class="relay-top">
      <button class="icon-btn" id="relay-min" aria-label="Minimize call">
        <svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <div class="relay-badge" id="relay-badge"><i></i><span id="relay-badge-txt">Relay</span></div>
      <button class="icon-btn" id="relay-hist-btn" aria-label="Call history">
        <svg viewBox="0 0 24 24"><path d="M12 8v4l3 2m6-2a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/></svg>
      </button>
    </div>

    <div class="relay-center">
      <div class="relay-orb-wrap">
        <div class="relay-ring r1"></div>
        <div class="relay-ring r2"></div>
        <div class="relay-ring r3"></div>
        <canvas id="relay-orb" width="320" height="320"></canvas>
      </div>
      <div class="relay-name">J.A.R.V.I.S.</div>
      <div class="relay-state" id="relay-state-txt">Ready</div>
      <div class="relay-reason" id="relay-reason">Always connected. Never tied to a screen.</div>
      <div class="relay-timer" id="relay-timer" hidden>00:00</div>
      <canvas class="relay-wave" id="relay-wave" width="320" height="48"></canvas>
      <div class="relay-task-strip" id="relay-task-strip" hidden></div>
      <div class="relay-approval-card" id="relay-approval-card" hidden>
        <strong id="relay-appr-title">Approval required</strong>
        <small id="relay-appr-detail"></small>
        <div class="relay-approval-actions">
          <button type="button" class="deny" id="relay-appr-deny">Deny</button>
          <button type="button" class="approve" id="relay-appr-ok">Approve</button>
        </div>
      </div>
      <div class="relay-captions" id="relay-captions" hidden></div>
    </div>

    <div id="relay-incoming-ui" class="relay-incoming-actions" hidden>
      <div class="relay-act-col">
        <button class="relay-btn end" id="relay-decline" aria-label="Decline call">
          <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>
        </button>
        <span>Decline</span>
      </div>
      <div class="relay-act-col">
        <button class="relay-btn accept" id="relay-accept" aria-label="Accept call">
          <svg viewBox="0 0 24 24"><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3 5.2 2 2 0 0 1 5 3h3a2 2 0 0 1 2 1.7l.7 2.8a2 2 0 0 1-.5 2L8.9 10.8a16 16 0 0 0 6.3 6.3l1.3-1.3a2 2 0 0 1 2-.5l2.8.7A2 2 0 0 1 22 16.9z"/></svg>
        </button>
        <span>Answer</span>
      </div>
    </div>

    <div id="relay-active-ui">
      <div class="relay-controls">
        <button class="relay-btn" id="relay-mute" aria-label="Mute microphone">
          <svg viewBox="0 0 24 24"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3"/></svg>
        </button>
        <button class="relay-btn" id="relay-route" aria-label="Switch audio output">
          <svg viewBox="0 0 24 24"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>
        </button>
        <button class="relay-btn" id="relay-talk" aria-label="Speak or interrupt">
          <svg viewBox="0 0 24 24"><path d="M3 11v2m4.5-6v10M12 3v18M16.5 6v12M21 10v4"/></svg>
        </button>
        <button class="relay-btn end" id="relay-end" aria-label="End call">
          <svg viewBox="0 0 24 24"><path d="M10.7 13.3a15 15 0 0 0 6.6 3.5l1.6-1.6a2 2 0 0 1 2-.5l2.1.7a2 2 0 0 1 1.3 2v2.4a2 2 0 0 1-2.2 2A19.5 19.5 0 0 1 2.2 4.1 2 2 0 0 1 4.2 2h2.4a2 2 0 0 1 2 1.3l.7 2.1a2 2 0 0 1-.5 2L7.2 9a15 15 0 0 0 3.5 4.3z" transform="rotate(135 12 12)"/></svg>
        </button>
      </div>
      <form class="relay-quick-row" id="relay-form">
        <input id="relay-input" type="text" placeholder="Type or interrupt Jarvis…" autocomplete="off">
        <button type="submit">Send</button>
      </form>
    </div>
  `;

  document.body.appendChild(overlay);
  document.body.appendChild(pill);
  document.body.appendChild(drawer);

  const $ = (s) => overlay.querySelector(s);

  function setPhase(phase, reasonOverride) {
    state.phase = phase;
    overlay.setAttribute("data-phase", phase);
    $("#relay-state-txt").textContent = PHASE_LABEL[phase] || phase;
    if (reasonOverride !== undefined) $("#relay-reason").textContent = reasonOverride;
    const isIncoming = phase === "incoming";
    $("#relay-incoming-ui").hidden = !isIncoming;
    $("#relay-active-ui").hidden = isIncoming;
    $("#relay-badge").classList.toggle("urgent", phase === "approval" || phase === "error" || state.call?.priority === "critical");
    $("#relay-badge-txt").textContent =
      state.call?.priority === "critical" ? "Urgent" :
      state.call?.priority === "approval_required" ? "Approval" :
      "Relay";
    state.orb?.setMode(phase);
    if (phase === "ended") {
      setTimeout(() => {
        if (state.phase === "ended") closeOverlay();
      }, 1100);
    }
  }

  function renderCaptions() {
    const box = $("#relay-captions");
    if (!state.captionsOn || !state.transcript.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.innerHTML = "";
    for (const t of state.transcript.slice(-6)) {
      box.appendChild(el("div", { class: `turn ${t.role === "user" ? "u" : "j"}` }, [
        el("b", { text: t.role === "user" ? "You" : "Jarvis" }),
        t.text,
      ]));
    }
    box.scrollTop = box.scrollHeight;
  }

  function drawWave() {
    const canvas = $("#relay-wave");
    if (!canvas || overlay.hidden || state.minimized) {
      state.waveRaf = 0;
      return;
    }
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const t = performance.now() / 180;
    const active = state.phase === "listening" || state.phase === "speaking" || state.phase === "interrupted";
    const amp = active ? Math.max(0.18, state.level) : 0.04;
    ctx.strokeStyle = state.phase === "approval" ? "rgba(255,181,170,0.75)" : "rgba(238,240,245,0.68)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 4) {
      const u = x / w;
      const env = Math.sin(Math.PI * u);
      const y = h / 2 + Math.sin(u * 16 - t * 2) * env * amp * (h * 0.42);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    state.level *= 0.92;
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches && !state.prefs.batterySaver) {
      state.waveRaf = requestAnimationFrame(drawWave);
    } else {
      state.waveRaf = 0;
    }
  }

  function startTimer() {
    clearInterval(state.timerInterval);
    state.startedAt = state.call?.answeredAt || Date.now();
    $("#relay-timer").hidden = false;
    state.timerInterval = setInterval(() => {
      const dur = formatDuration(Date.now() - state.startedAt);
      $("#relay-timer").textContent = dur;
      document.getElementById("relay-pill-label").textContent = `Jarvis Relay · ${dur}`;
    }, 500);
  }

  function stopTimer() {
    clearInterval(state.timerInterval);
    state.timerInterval = null;
    $("#relay-timer").hidden = true;
  }

  function openOverlay() {
    overlay.hidden = false;
    overlay.classList.remove("minimized");
    pill.hidden = true;
    state.minimized = false;
    if (!state.orb && window.createJarvisOrb) {
      state.orb = window.createJarvisOrb($("#relay-orb"));
    }
    state.orb?.wake();
    if (!state.waveRaf) state.waveRaf = requestAnimationFrame(drawWave);
  }

  function closeOverlay() {
    clearTimeout(autoListenTimer);
    stopVad();
    stopTimer();
    stopSpeechNow();
    overlay.hidden = true;
    pill.hidden = true;
    state.minimized = false;
    state.call = null;
    state.transcript = [];
    if (state.waveRaf) {
      cancelAnimationFrame(state.waveRaf);
      state.waveRaf = 0;
    }
  }

  function setMinimized(min) {
    state.minimized = min;
    overlay.classList.toggle("minimized", min);
    pill.hidden = !min || !state.call;
    if (!min && !state.waveRaf) state.waveRaf = requestAnimationFrame(drawWave);
  }

  // ── Immediate Barge-In / TTS Cancellation (<200ms) ───────────────────────
  function stopSpeechNow() {
    ttsGen += 1;
    state.ttsQueue.length = 0;
    state.ttsPlaying = false;
    state.speaking = false;
    if (state.ttsDoneResolver) {
      const r = state.ttsDoneResolver;
      state.ttsDoneResolver = null;
      r();
    }
    if (state.turnAbort) {
      try { state.turnAbort.abort(); } catch {}
      state.turnAbort = null;
    }
    if (state.audioEl) {
      try { state.audioEl.pause(); state.audioEl.src = ""; } catch {}
      state.audioEl = null;
    }
    RelayPlugin?.stopSpeaking?.().catch(() => {});
  }

  async function bargeIn() {
    stopSpeechNow();
    setPhase("interrupted");
    JN.vibrate?.(12);
    relayFetch("/api/relay/call/interrupt", { body: {} }).catch(() => {});
    // Immediately reopen listening so the user's interrupting sentence is captured.
    scheduleAutoListen(120);
  }

  // ── Parallel Prefetch Phrase-Level TTS (Zero-Gap Smooth Transitions) ───────
  let ttsGen = 0;

  function prefetchAudio(text, gen) {
    if (state.prefs.ttsMode === "native") return null;
    const ttsStart = performance.now();
    return relayFetch("/api/relay/tts", {
      body: { text, voice: state.prefs.voice, rate: state.prefs.speakingRate },
      timeout: 9000,
    })
      .then(async (res) => {
        if (gen !== ttsGen) return null;
        if (res.status === 200 && res.headers.get("content-type")?.includes("audio/")) {
          const blob = await res.blob();
          if (gen !== ttsGen) return null;
          return {
            blob,
            genMs: Math.round(performance.now() - ttsStart),
            engine: res.headers.get("x-relay-tts-engine") || "edge-tts-warm",
          };
        }
        return null;
      })
      .catch(() => null);
  }

  function enqueueSpeak(speakText, opts = {}) {
    if (!speakText || !speakText.trim()) return;
    const clean = speakText.trim();
    const isFirst = !state.ttsPlaying && state.ttsQueue.length === 0;
    const instant = opts.instant || (state.prefs.ttsMode === "auto" && isFirst && clean.length <= 140);
    // In Auto mode, start short/first utterances instantaneously on-device (~120ms)
    // instead of blocking 1.5–3s on remote synthesis. Longer follow-up chunks
    // still prefetch edge-tts-warm in parallel while chunk 1 is playing.
    const entry = {
      text: clean,
      gen: ttsGen,
      instant,
      audioPromise: instant ? null : prefetchAudio(clean, ttsGen),
    };
    state.ttsQueue.push(entry);
    if (!state.ttsPlaying) pumpTts();
  }

  async function pumpTts() {
    if (state.ttsPlaying) return;
    const entry = state.ttsQueue.shift();
    if (!entry) {
      state.speaking = false;
      stopVad();
      if (state.call && ["speaking", "understanding", "thinking"].includes(state.phase)) {
        if (state.autoListen && !state.muted && !state.listenActive) {
          setTimeout(() => {
            if (state.call && !state.speaking && !state.ttsPlaying && !state.listenActive && !state.muted) {
              startListening(true);
            }
          }, 180);
        } else {
          setPhase("idle", state.muted ? "Microphone muted." : "Tap the waveform to speak.");
        }
      }
      return;
    }
    state.ttsPlaying = true;
    state.speaking = true;
    setPhase("speaking");
    state.level = 0.72;
    // Only run WebView energy VAD while Jarvis is actively speaking so it can barge in
    // without competing with SpeechRecognizer for the microphone.
    if (state.prefs.vadBargeIn && !state.muted && !state.listenActive) {
      startVadIfAllowed();
    }

    try {
      let prefetched = null;
      if (entry.audioPromise) {
        if (state.prefs.ttsMode === "edge") {
          prefetched = await entry.audioPromise;
        } else {
          // Never stall > 650ms waiting for remote audio in Auto mode.
          prefetched = await Promise.race([
            entry.audioPromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 650)),
          ]);
        }
      }
      if (!state.ttsPlaying || entry.gen !== ttsGen) return; // cancelled by barge-in
      if (prefetched && prefetched.blob) {
        if (state.activeMetrics && state.activeMetrics.firstAudioMs == null) {
          state.activeMetrics.firstAudioMs = Math.round(performance.now() - state.activeMetrics.t0);
          state.activeMetrics.ttsGenMs = prefetched.genMs;
          state.activeMetrics.ttsEngine = prefetched.engine;
        }
        const url = URL.createObjectURL(prefetched.blob);
        await new Promise((resolve) => {
          const a = new Audio(url);
          state.audioEl = a;
          a.onplay = () => {
            if (state.activeMetrics && state.activeMetrics.firstPlayMs == null) {
              state.activeMetrics.firstPlayMs = Math.round(performance.now() - state.activeMetrics.t0);
            }
          };
          a.onended = () => { URL.revokeObjectURL(url); resolve(); };
          a.onerror = () => { URL.revokeObjectURL(url); resolve(); };
          a.play().catch(() => resolve());
        });
        state.audioEl = null;
        state.ttsPlaying = false;
        return pumpTts();
      }
    } catch {
      // Fall through cleanly to offline on-device TTS.
    }

    // Automatic zero-cost offline fallback: Android TextToSpeech (Google en-GB)
    if (RelayPlugin?.speak) {
      try {
        await new Promise((resolve) => {
          const guard = setTimeout(() => {
            if (state.ttsDoneResolver === done) state.ttsDoneResolver = null;
            resolve();
          }, Math.max(4000, entry.text.length * 110));
          const done = () => { clearTimeout(guard); resolve(); };
          state.ttsDoneResolver = done;
          if (state.activeMetrics && state.activeMetrics.firstPlayMs == null) {
            state.activeMetrics.firstPlayMs = Math.round(performance.now() - state.activeMetrics.t0);
            state.activeMetrics.ttsEngine = state.activeMetrics.ttsEngine || "android-native";
          }
          RelayPlugin.speak({ text: entry.text, rate: state.prefs.speakingRate, pitch: state.prefs.pitch, flush: false })
            .then((r) => { if (!r?.ok) { state.ttsDoneResolver = null; done(); } })
            .catch(() => { state.ttsDoneResolver = null; done(); });
        });
      } catch {}
    } else if ("speechSynthesis" in window) {
      await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(entry.text);
        u.lang = "en-GB";
        u.rate = state.prefs.speakingRate || 1.0;
        u.onend = resolve;
        u.onerror = resolve;
        speechSynthesis.speak(u);
      });
    }
    state.ttsPlaying = false;
    pumpTts();
  }

  RelayPlugin?.addListener?.("tts", (ev) => {
    if (ev.state === "start") {
      state.speaking = true;
      state.level = 0.7;
    } else if (ev.state === "done" || ev.state === "error") {
      state.speaking = false;
      if (state.ttsDoneResolver) {
        const r = state.ttsDoneResolver;
        state.ttsDoneResolver = null;
        r();
      }
    }
  });

  // ── Conversational Turn (NDJSON Streaming) ───────────────────────────────
  async function sendTurn(text) {
    const clean = String(text || "").trim();
    if (!clean) return;
    stopSpeechNow();
    state.transcript.push({ role: "user", text: clean });
    renderCaptions();
    setPhase("thinking", clean);
    state.activeMetrics = { t0: performance.now(), firstChunkMs: null, firstAudioMs: null, firstPlayMs: null, totalMs: null, ttsEngine: null };

    const ctrl = new AbortController();
    state.turnAbort = ctrl;

    try {
      const res = await relayFetch("/api/relay/turn", {
        body: { text: clean, target: "command" },
        signal: ctrl.signal,
        timeout: 90000,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let full = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line.trim()) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.type === "meta" && msg.handoff) playEarcon("transfer");
          if (msg.type === "chunk") {
            if (state.activeMetrics && state.activeMetrics.firstChunkMs == null) {
              state.activeMetrics.firstChunkMs = Math.round(performance.now() - state.activeMetrics.t0);
            }
            full += (full ? " " : "") + msg.text;
            enqueueSpeak(msg.speakText || msg.text);
          } else if (msg.type === "done") {
            if (state.activeMetrics) {
              state.activeMetrics.totalMs = Math.round(performance.now() - state.activeMetrics.t0);
              state.activeMetrics.serverFirstTokenMs = msg.firstTokenMs ?? null;
              state.activeMetrics.serverFirstSentenceMs = msg.firstSentenceMs ?? null;
              state.lastMetrics = { ...state.activeMetrics };
              window.JarvisRelay.lastMetrics = state.lastMetrics;
            }
            if (msg.fullText) {
              state.transcript.push({ role: "jarvis", text: msg.fullText });
              renderCaptions();
              $("#relay-reason").textContent = msg.fullText.slice(0, 120);
            }
            if (msg.action === "mute") toggleMute(true);
            if (msg.action === "unmute") toggleMute(false);
            if (msg.action === "end_call") setPhase("ended", "Call ended.");
          } else if (msg.type === "cancelled") {
            return;
          }
        }
      }
    } catch (e) {
      if (ctrl.signal.aborted) return;
      setPhase("error", "Couldn't reach Jarvis on your laptop.");
    } finally {
      if (state.turnAbort === ctrl) state.turnAbort = null;
    }
  }

  // ── Voice Input: Hands-Free Natural Conversation (Tap Waveform Optional) ───
  let autoListenTimer = null;
  function scheduleAutoListen(delayMs = 350) {
    clearTimeout(autoListenTimer);
    if (!state.autoListen || !state.call || state.muted || state.listenActive || state.speaking || state.ttsPlaying) return;
    autoListenTimer = setTimeout(() => {
      if (state.autoListen && state.call && !state.muted && !state.listenActive && !state.speaking && !state.ttsPlaying) {
        startListening(true);
      }
    }, delayMs);
  }

  async function startListening(auto = false) {
    if (!state.call || state.muted || state.listenActive || state.speaking || state.ttsPlaying) return;
    // CRITICAL: release WebView getUserMedia stream before Android SpeechRecognizer opens,
    // otherwise Samsung One UI feeds silence to SpeechRecognizer and gets stuck on "Listening...".
    const hadVad = !!vadCtx;
    if (hadVad) {
      stopVad();
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!state.call || state.muted || state.speaking || state.ttsPlaying) return;
    state.listenActive = true;
    setPhase("listening", "Listening…");
    playEarcon("listen");
    try {
      let text = "";
      if (VoicePlugin) {
        const r = await VoicePlugin.listen();
        text = r?.text || "";
      } else {
        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) throw new Error("unavailable");
        text = await new Promise((resolve, reject) => {
          const rec = new SR();
          rec.lang = "en-IN";
          rec.onresult = (e) => resolve(e.results[0][0].transcript);
          rec.onerror = (e) => reject(new Error(e?.error || "service"));
          rec.start();
        });
      }
      state.listenActive = false;
      if (text.trim()) {
        state.silentRetries = 0;
        await sendTurn(text.trim());
      } else if (state.autoListen && state.call) {
        state.silentRetries += 1;
        setPhase("idle", "I'm listening — go ahead.");
        scheduleAutoListen(Math.min(1200, 350 + state.silentRetries * 200));
      } else {
        if (state.call) setPhase("idle", "Tap the waveform to speak.");
      }
    } catch (err) {
      state.listenActive = false;
      const code = String(err?.message || err || "").toLowerCase();
      if (code.includes("cancel")) return;
      if (code.includes("permission")) {
        state.autoListen = false;
        setPhase("error", "Allow Microphone permission in Android Settings to speak.");
        return;
      }
      if (code.includes("silent") || code.includes("timeout")) {
        state.silentRetries += 1;
        if (state.autoListen && state.call && !state.muted) {
          setPhase("idle", "I'm here whenever you're ready.");
          scheduleAutoListen(Math.min(1500, 400 + state.silentRetries * 250));
        } else if (state.call) {
          setPhase("idle", "Tap the waveform to speak.");
        }
        return;
      }
      if (code.includes("busy") || code.includes("audio")) {
        if (state.autoListen && state.call) {
          scheduleAutoListen(900);
        } else if (state.call) {
          setPhase("idle", "Mic busy. Tap the waveform to speak.");
        }
        return;
      }
      if (state.call) setPhase("idle", "Speech service unavailable. Type below or tap to retry.");
    }
  }

  async function talkTap() {
    state.silentRetries = 0;
    if (state.speaking || state.ttsPlaying || state.turnAbort) {
      await bargeIn();
    }
    if (state.listenActive) {
      VoicePlugin?.stop?.({ cancel: false }).catch(() => {});
      return;
    }
    await startListening(false);
  }

  VoicePlugin?.addListener?.("level", ({ level }) => {
    if (!overlay.hidden && !state.minimized) {
      state.level = Math.max(state.level, level || 0);
      state.orb?.level(level || 0);
    }
  });

  // ── Call Lifecycle Actions ───────────────────────────────────────────────
  async function startOutgoingCall(reason = "Voice call with Jarvis") {
    openOverlay();
    setPhase("connecting", "Connecting to laptop…");
    try {
      setPhase("connecting", "Securing connection…");
      const res = await relayFetch("/api/relay/call/start", { body: { reason } });
      const data = await res.json();
      if (!data.success) throw new Error("Could not start call");
      state.call = data.call;
      state.transcript = data.call?.transcript || [];
      renderCaptions();
      RelayPlugin?.setActive?.({ callId: data.call.id, reason }).catch(() => {});
      startTimer();
      connectWs();
      state.silentRetries = 0;
      state.autoListen = true;
      JN.vibrate?.(20);
      if (data.call.openingLine) {
        enqueueSpeak(data.call.openingLine);
      } else {
        setPhase("idle", "Connected. Starting microphone…");
        setTimeout(() => startListening(true), 350);
      }
    } catch {
      setPhase("error", "Can't reach laptop. Check Wi-Fi or Tailscale.");
    }
  }

  async function acceptIncomingCall() {
    if (!state.call) return;
    try {
      const res = await relayFetch("/api/relay/call/accept", { body: {} });
      const data = await res.json();
      state.call = data.call || state.call;
      RelayPlugin?.setActive?.({ callId: state.call.id, reason: state.call.reason }).catch(() => {});
      startTimer();
      state.silentRetries = 0;
      state.autoListen = true;
      if (state.call.openingLine) {
        state.transcript.push({ role: "jarvis", text: state.call.openingLine });
        renderCaptions();
        enqueueSpeak(state.call.openingLine);
      } else {
        setTimeout(() => startListening(true), 350);
      }
      JN.vibrate?.(18);
    } catch {
      setPhase("error", "Failed to answer call.");
    }
  }

  async function declineIncomingCall() {
    stopSpeechNow();
    RelayPlugin?.endCall?.({ missed: false }).catch(() => {});
    await relayFetch("/api/relay/call/decline", { body: {} }).catch(() => {});
    setPhase("ended", "Call declined.");
  }

  async function endActiveCall() {
    stopSpeechNow();
    RelayPlugin?.endCall?.({ missed: false }).catch(() => {});
    await relayFetch("/api/relay/call/end", { body: { reason: "Ended on phone" } }).catch(() => {});
    setPhase("ended", "Call ended. Background tasks continue.");
  }

  function toggleMute(force) {
    state.muted = typeof force === "boolean" ? force : !state.muted;
    $("#relay-mute").classList.toggle("on", state.muted);
    RelayPlugin?.setMute?.({ muted: state.muted }).catch(() => {});
  }

  async function cycleAudioRoute() {
    const order = ["earpiece", "speaker", "bluetooth"];
    const next = order[(order.indexOf(state.route) + 1) % order.length];
    state.route = next;
    $("#relay-route").classList.toggle("on", next !== "earpiece");
    $("#relay-route").setAttribute("title", `Audio: ${next}`);
    await RelayPlugin?.setAudioRoute?.({ route: next }).catch(() => {});
  }

  // ── Subtle Web Audio Earcons & Tactile Haptics ───────────────────────────
  let earconCtx = null;
  function playEarcon(kind) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      earconCtx = earconCtx || new Ctx();
      if (earconCtx.state === "suspended") earconCtx.resume().catch(() => {});
      const now = earconCtx.currentTime;
      const osc = earconCtx.createOscillator();
      const gain = earconCtx.createGain();
      osc.type = "sine";
      const patterns = {
        connected: [[523, 0.0], [659, 0.08]],
        listen: [[587, 0.0]],
        transfer: [[659, 0.0], [784, 0.07]],
        approval: [[440, 0.0], [523, 0.11], [440, 0.22]],
      };
      const notes = patterns[kind] || [[523, 0.0]];
      osc.frequency.setValueAtTime(notes[0][0], now);
      for (const [f, off] of notes.slice(1)) osc.frequency.setValueAtTime(f, now + off);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.015);
      const end = now + (notes[notes.length - 1][1] + 0.11);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain).connect(earconCtx.destination);
      osc.start(now);
      osc.stop(end + 0.02);
    } catch {}
    if (navigator.vibrate) {
      if (kind === "connected") navigator.vibrate(18);
      else if (kind === "transfer") navigator.vibrate([12, 40, 12]);
      else if (kind === "approval") navigator.vibrate([35, 60, 35]);
      else if (kind === "listen") navigator.vibrate(8);
    }
  }

  // ── WebSocket Signaling (Single-Use Ticket Auth + sinceSeq Replay) ───────
  let lastEventSeq = 0;
  async function connectWs() {
    if (!JN.token || (state.ws && state.ws.readyState <= 1)) return;
    try {
      const tr = await relayFetch("/api/relay/ticket", { body: {} });
      if (!tr.ok) return;
      const { ticket, path } = await tr.json();
      const wsBase = JN.url(path || "/ws/relay").replace(/^http/i, "ws");
      const ws = new WebSocket(wsBase);
      state.ws = ws;
      ws.onopen = () => {
        ws.send(JSON.stringify({ ticket, sinceSeq: lastEventSeq }));
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (Number.isSafeInteger(msg.seq) && msg.seq > lastEventSeq) lastEventSeq = msg.seq;
        if (msg.type === "relay.ready") {
          if (msg.prefs) Object.assign(state.prefs, msg.prefs);
          if (Array.isArray(msg.tasks)) renderTaskStrip(msg.tasks);
          if (Array.isArray(msg.pendingApprovals) && msg.pendingApprovals.length) {
            showApprovalCard(msg.pendingApprovals[0]);
          }
          if (state.call && state.phase === "reconnecting") {
            setPhase("listening", "Reconnected.");
            playEarcon("connected");
          }
          if (msg.call && msg.call.state === "incoming") showIncoming(msg.call);
        } else if (msg.type === "call.incoming" && msg.call) {
          showIncoming(msg.call);
        } else if (msg.type === "call.interrupted") {
          stopSpeechNow();
          setPhase("interrupted");
        } else if (msg.type === "call.ended") {
          stopSpeechNow();
          RelayPlugin?.endCall?.({ missed: msg.status === "missed", reason: msg.call?.reason || "" }).catch(() => {});
          if (!overlay.hidden) setPhase("ended", msg.reason || "Call ended.");
        } else if (msg.type === "call.state" && msg.state && !overlay.hidden) {
          setPhase(msg.state);
        } else if (msg.type === "prefs.updated" && msg.prefs) {
          Object.assign(state.prefs, msg.prefs);
        } else if (msg.type === "approval.required" && msg.approval) {
          showApprovalCard(msg.approval);
          playEarcon("approval");
        } else if (msg.type === "approval.resolved" && msg.approval) {
          if (activeApprovalId === msg.approval.id) hideApprovalCard();
        } else if (msg.type === "tasks.updated" && Array.isArray(msg.tasks)) {
          renderTaskStrip(msg.tasks);
        }
      };
      ws.onclose = () => {
        state.ws = null;
        if (state.call && !overlay.hidden && state.phase !== "ended") {
          setPhase("reconnecting", "Reconnecting…");
        }
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(connectWs, state.call ? 1800 : 5000);
      };
      ws.onerror = () => {};
    } catch {}
  }

  function showIncoming(call) {
    state.call = call;
    state.transcript = [];
    openOverlay();
    setPhase("incoming", call.reason || "Jarvis wants to talk");
    RelayPlugin?.startIncoming?.({
      callId: call.id,
      reason: call.reason,
      priority: call.priority,
    }).catch(() => {});
    JN.vibrate?.(40);
  }

  // Native notification & Bluetooth event callbacks
  RelayPlugin?.addListener?.("callEvent", (ev) => {
    if (ev.event === "accept") acceptIncomingCall();
    else if (ev.event === "decline") declineIncomingCall();
    else if (ev.event === "ended" && state.call) endActiveCall();
    else if (ev.event === "bt_connected") {
      state.route = "bluetooth";
      $("#relay-route").classList.add("on");
      $("#relay-route").setAttribute("title", "Audio: bluetooth");
      playEarcon("connected");
    } else if (ev.event === "bt_disconnected" && state.route === "bluetooth") {
      state.route = "speaker";
      $("#relay-route").setAttribute("title", "Audio: speaker");
    }
  });

  // ── Call History & Voice Settings Drawer ─────────────────────────────────
  async function savePrefs(patch) {
    Object.assign(state.prefs, patch);
    try {
      await RelayPlugin?.setVoiceConfig?.({
        rate: state.prefs.speakingRate,
        pitch: state.prefs.pitch,
        voice: state.prefs.nativeVoice || "",
      });
    } catch {}
    relayFetch("/api/relay/prefs", { body: patch }).catch(() => {});
  }

  async function previewVoice() {
    stopSpeechNow();
    const sample = "Hello Dhruv. I'm speaking with your updated voice settings. Everything is clear and ready.";
    state.activeMetrics = { t0: performance.now(), firstChunkMs: 0, firstAudioMs: null, firstPlayMs: null, totalMs: null, ttsEngine: null };
    enqueueSpeak(sample);
  }

  async function openHistoryDrawer(initialTab = "history") {
    drawer.hidden = false;
    drawer.innerHTML = `
      <div class="relay-top"><h2>Relay</h2><button class="icon-btn" id="relay-drawer-close" aria-label="Close">×</button></div>
      <div class="relay-tabs">
        <button id="rtab-history" class="${initialTab === "history" ? "on" : ""}">History</button>
        <button id="rtab-voice" class="${initialTab === "voice" ? "on" : ""}">Voice</button>
        <button id="rtab-rules" class="${initialTab === "rules" ? "on" : ""}">Rules</button>
      </div>
      <div id="relay-drawer-body" class="note">Loading…</div>
    `;
    drawer.querySelector("#relay-drawer-close").onclick = () => { drawer.hidden = true; };
    drawer.querySelector("#rtab-history").onclick = () => openHistoryDrawer("history");
    drawer.querySelector("#rtab-voice").onclick = () => openHistoryDrawer("voice");
    drawer.querySelector("#rtab-rules").onclick = () => openHistoryDrawer("rules");
    const body = drawer.querySelector("#relay-drawer-body");

    if (initialTab === "rules") {
      try {
        const pr = await relayFetch("/api/relay/prefs");
        const pd = await pr.json();
        if (pd?.prefs) Object.assign(state.prefs, pd.prefs);
      } catch {}
      body.innerHTML = `
        <div class="relay-field">
          <label>Quiet Hours</label>
          <select id="rr-quiet">
            <option value="on" ${state.prefs.quietHoursEnabled ? "selected" : ""}>Enabled</option>
            <option value="off" ${!state.prefs.quietHoursEnabled ? "selected" : ""}>Disabled</option>
          </select>
        </div>
        <div class="relay-field">
          <label>Quiet Start / End</label>
          <div style="display:flex;gap:8px">
            <input id="rr-qstart" type="time" value="${state.prefs.quietStart || "23:00"}" style="flex:1;background:#151518;border:1px solid var(--line);border-radius:12px;padding:10px;color:var(--highlight)">
            <input id="rr-qend" type="time" value="${state.prefs.quietEnd || "07:00"}" style="flex:1;background:#151518;border:1px solid var(--line);border-radius:12px;padding:10px;color:var(--highlight)">
          </div>
        </div>
        <div class="relay-field">
          <label>Call Cooldown <span id="rr-cd-val">${state.prefs.cooldownSeconds || 180}s</span></label>
          <input id="rr-cd" type="range" min="15" max="600" step="15" value="${state.prefs.cooldownSeconds || 180}">
        </div>
        <div class="relay-field">
          <label>Suppress Non-Urgent When Active on Laptop</label>
          <select id="rr-active">
            <option value="on" ${state.prefs.suppressWhenActive ? "selected" : ""}>On — Quiet alert while typing</option>
            <option value="off" ${!state.prefs.suppressWhenActive ? "selected" : ""}>Off — Always call</option>
          </select>
        </div>
        <div class="relay-field">
          <label>Battery Saver (Reduced Waveform)</label>
          <select id="rr-batt">
            <option value="off" ${!state.prefs.batterySaver ? "selected" : ""}>Off</option>
            <option value="on" ${state.prefs.batterySaver ? "selected" : ""}>On</option>
          </select>
        </div>
      `;
      body.querySelector("#rr-quiet").onchange = (e) => savePrefs({ quietHoursEnabled: e.target.value === "on" });
      body.querySelector("#rr-qstart").onchange = (e) => savePrefs({ quietStart: e.target.value });
      body.querySelector("#rr-qend").onchange = (e) => savePrefs({ quietEnd: e.target.value });
      body.querySelector("#rr-cd").oninput = (e) => {
        const v = Number(e.target.value);
        body.querySelector("#rr-cd-val").textContent = `${v}s`;
        savePrefs({ cooldownSeconds: v });
      };
      body.querySelector("#rr-active").onchange = (e) => savePrefs({ suppressWhenActive: e.target.value === "on" });
      body.querySelector("#rr-batt").onchange = (e) => savePrefs({ batterySaver: e.target.value === "on" });
      return;
    }

    if (initialTab === "voice") {
      let nativeInfo = { engine: "unavailable", selected: "", voices: [] };
      try {
        if (RelayPlugin?.listVoices) nativeInfo = await RelayPlugin.listVoices();
      } catch {}
      const m = state.lastMetrics;
      body.innerHTML = `
        <div class="relay-field">
          <label>Hands-Free Conversation</label>
          <select id="rv-handsfree">
            <option value="on" ${state.autoListen ? "selected" : ""}>On — Speak naturally (tap optional)</option>
            <option value="off" ${!state.autoListen ? "selected" : ""}>Off — Tap waveform to speak</option>
          </select>
        </div>
        <div class="relay-field">
          <label>TTS Engine Mode</label>
          <select id="rv-mode">
            <option value="auto" ${state.prefs.ttsMode === "auto" ? "selected" : ""}>Auto (Neural + Offline Fallback)</option>
            <option value="edge" ${state.prefs.ttsMode === "edge" ? "selected" : ""}>Neural Only (British/Online)</option>
            <option value="native" ${state.prefs.ttsMode === "native" ? "selected" : ""}>On-Device Offline Only</option>
          </select>
        </div>
        <div class="relay-field">
          <label>Neural Voice (Laptop Stream)</label>
          <select id="rv-neural">
            <option value="en-GB-RyanNeural" ${state.prefs.voice === "en-GB-RyanNeural" ? "selected" : ""}>Ryan — British Male (Recommended)</option>
            <option value="en-GB-ThomasNeural" ${state.prefs.voice === "en-GB-ThomasNeural" ? "selected" : ""}>Thomas — British Male (Calm)</option>
            <option value="en-IN-PrabhatNeural" ${state.prefs.voice === "en-IN-PrabhatNeural" ? "selected" : ""}>Prabhat — Indian Male</option>
            <option value="en-US-GuyNeural" ${state.prefs.voice === "en-US-GuyNeural" ? "selected" : ""}>Guy — US Male</option>
          </select>
        </div>
        <div class="relay-field">
          <label>On-Device Voice (${nativeInfo.engine || "system"})</label>
          <select id="rv-native">
            <option value="">Auto-select best British male</option>
            ${(nativeInfo.voices || []).slice(0, 40).map((v) =>
              `<option value="${v.name}" ${state.prefs.nativeVoice === v.name ? "selected" : ""}>${v.name} · ${v.locale}${v.offline ? " (offline)" : ""}</option>`
            ).join("")}
          </select>
        </div>
        <div class="relay-field">
          <label>Speed <span id="rv-rate-val">${Number(state.prefs.speakingRate || 1).toFixed(2)}×</span></label>
          <input id="rv-rate" type="range" min="0.75" max="1.30" step="0.05" value="${state.prefs.speakingRate || 1}">
        </div>
        <div class="relay-field">
          <label>Pitch (Offline TTS) <span id="rv-pitch-val">${Number(state.prefs.pitch || 0.96).toFixed(2)}</span></label>
          <input id="rv-pitch" type="range" min="0.80" max="1.15" step="0.02" value="${state.prefs.pitch || 0.96}">
        </div>
        <button class="relay-preview-btn" id="rv-preview" type="button">Preview Voice</button>
        <div class="relay-metrics">
          ${m
            ? `Last turn · Engine: <strong>${m.ttsEngine || "—"}</strong><br>First chunk: ${m.firstChunkMs ?? "—"} ms · First audio: ${m.firstAudioMs ?? "—"} ms · First play: ${m.firstPlayMs ?? "—"} ms · Total: ${m.totalMs ?? "—"} ms`
            : `No turn metrics yet. Tap Preview Voice or say something in a call.`}
        </div>
      `;
      body.querySelector("#rv-handsfree").onchange = (e) => {
        state.autoListen = e.target.value === "on";
        if (state.autoListen && state.call) scheduleAutoListen(200);
        else clearTimeout(autoListenTimer);
      };
      body.querySelector("#rv-mode").onchange = (e) => savePrefs({ ttsMode: e.target.value });
      body.querySelector("#rv-neural").onchange = (e) => savePrefs({ voice: e.target.value });
      body.querySelector("#rv-native").onchange = (e) => savePrefs({ nativeVoice: e.target.value });
      body.querySelector("#rv-rate").oninput = (e) => {
        const v = Number(e.target.value);
        body.querySelector("#rv-rate-val").textContent = `${v.toFixed(2)}×`;
        savePrefs({ speakingRate: v });
      };
      body.querySelector("#rv-pitch").oninput = (e) => {
        const v = Number(e.target.value);
        body.querySelector("#rv-pitch-val").textContent = v.toFixed(2);
        savePrefs({ pitch: v });
      };
      body.querySelector("#rv-preview").onclick = previewVoice;
      return;
    }

    try {
      const r = await relayFetch("/api/relay/history");
      const data = await r.json();
      body.innerHTML = "";
      if (!data.history?.length) {
        body.textContent = "No Relay calls yet. Tap Call Jarvis to start one.";
        return;
      }
      for (const h of data.history) {
        const dt = new Date(h.startedAt).toLocaleString();
        body.appendChild(el("div", { class: "relay-hist-item" }, [
          el("div", {}, [
            el("strong", { text: h.reason || "Jarvis Call" }),
            el("small", { text: `${h.direction} · ${formatDuration(h.durationMs || 0)} · ${dt}` }),
            h.summary ? el("small", { text: h.summary }) : null,
          ]),
          el("span", { class: `relay-hist-tag ${h.status}`, text: h.status }),
        ]));
      }
    } catch {
      body.textContent = "Couldn't load call history.";
    }
  }

  // ── In-Call Approval Card & Live Task Strip ──────────────────────────────
  let activeApprovalId = null;

  function showApprovalCard(approval) {
    if (!approval?.id) return;
    activeApprovalId = approval.id;
    const card = $("#relay-approval-card");
    if (!card) return;
    $("#relay-appr-title").textContent = approval.title || "Approval required";
    $("#relay-appr-detail").textContent = approval.detail || "Confirm this action before Jarvis proceeds.";
    card.hidden = false;
    setPhase("approval", approval.title || "Approval required");
    JN.vibrate?.(30);
  }

  function hideApprovalCard() {
    activeApprovalId = null;
    const card = $("#relay-approval-card");
    if (card) card.hidden = true;
    if (state.call && state.phase === "approval") setPhase("listening", "Ready when you are.");
  }

  async function respondApproval(approved) {
    const id = activeApprovalId;
    if (!id) return;
    hideApprovalCard();
    try {
      await relayFetch(`/api/relay/approval/${encodeURIComponent(id)}/respond`, { body: { approved } });
    } catch {}
  }

  function renderTaskStrip(tasks) {
    const strip = $("#relay-task-strip");
    if (!strip) return;
    const watching = (tasks || []).filter((t) => t.status === "watching");
    if (!watching.length) {
      strip.hidden = true;
      return;
    }
    strip.hidden = false;
    strip.innerHTML = `Watching <b>${watching.length}</b> task${watching.length === 1 ? "" : "s"}: ${watching.slice(0, 2).map((t) => t.label).join(" · ")}`;
  }

  // ── Migrate pairing token into hardware-backed Android Keystore ──────────
  async function syncSecureToken() {
    if (!RelayPlugin?.saveSecureToken || !JN?.token) return;
    try {
      const existing = await RelayPlugin.getSecureToken();
      if (!existing?.token) await RelayPlugin.saveSecureToken({ token: JN.token });
    } catch {}
  }

  // ── Lightweight Energy VAD Barge-In (hands-free interruption) ────────────
  let vadCtx = null, vadStream = null, vadRaf = 0, vadAboveSince = 0;
  function stopVad() {
    if (vadRaf) { cancelAnimationFrame(vadRaf); vadRaf = 0; }
    if (vadStream) { try { vadStream.getTracks().forEach((t) => t.stop()); } catch {} vadStream = null; }
    if (vadCtx) { try { vadCtx.close(); } catch {} vadCtx = null; }
    vadAboveSince = 0;
  }

  async function startVadIfAllowed() {
    if (vadCtx || state.muted || !navigator.mediaDevices?.getUserMedia || !state.prefs.vadBargeIn) return;
    try {
      vadStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      vadCtx = new (window.AudioContext || window.webkitAudioContext)();
      const src = vadCtx.createMediaStreamSource(vadStream);
      const analyser = vadCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!state.call || state.muted || !state.prefs.vadBargeIn) return stopVad();
        analyser.getByteTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = Math.abs(buf[i] - 128) / 128;
          if (v > peak) peak = v;
        }
        if ((state.speaking || state.ttsPlaying) && peak > 0.22) {
          if (!vadAboveSince) vadAboveSince = performance.now();
          else if (performance.now() - vadAboveSince > 140) {
            vadAboveSince = 0;
            bargeIn();
          }
        } else {
          vadAboveSince = 0;
        }
        vadRaf = requestAnimationFrame(tick);
      };
      vadRaf = requestAnimationFrame(tick);
    } catch {
      stopVad();
    }
  }

  // ── Wire UI buttons ──────────────────────────────────────────────────────
  $("#relay-min").onclick = () => setMinimized(true);
  $("#relay-hist-btn").onclick = openHistoryDrawer;
  $("#relay-accept").onclick = acceptIncomingCall;
  $("#relay-decline").onclick = declineIncomingCall;
  $("#relay-end").onclick = endActiveCall;
  $("#relay-mute").onclick = () => toggleMute();
  $("#relay-route").onclick = cycleAudioRoute;
  $("#relay-talk").onclick = talkTap;
  $("#relay-appr-ok").onclick = () => respondApproval(true);
  $("#relay-appr-deny").onclick = () => respondApproval(false);
  $("#relay-form").onsubmit = (e) => {
    e.preventDefault();
    const input = $("#relay-input");
    const v = input.value.trim();
    input.value = "";
    if (v) sendTurn(v);
  };

  // Add clean "Call Jarvis" and "Portal" pills into the existing shortcuts bar without breaking layout.
  const shortcuts = document.querySelector(".shortcuts");
  if (shortcuts && !document.getElementById("relay-launch-btn")) {
    const btn = el("button", { id: "relay-launch-btn", type: "button", onclick: () => startOutgoingCall() });
    btn.innerHTML = `<svg viewBox="0 0 24 24"><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3 5.2 2 2 0 0 1 5 3h3a2 2 0 0 1 2 1.7l.7 2.8a2 2 0 0 1-.5 2L8.9 10.8a16 16 0 0 0 6.3 6.3l1.3-1.3a2 2 0 0 1 2-.5l2.8.7A2 2 0 0 1 22 16.9z"/></svg><span>Call Jarvis</span>`;
    shortcuts.prepend(btn);
  }
  if (shortcuts && !document.getElementById("portal-launch-btn")) {
    const pbtn = el("button", {
      id: "portal-launch-btn",
      type: "button",
      onclick: async () => {
        try {
          const st = await relayFetch("/api/portal/status").then((r) => r.json());
          if (st?.running) {
            await relayFetch("/api/portal/stop", { body: {} });
            pbtn.querySelector("span").textContent = "Portal";
            pbtn.removeAttribute("aria-pressed");
          } else {
            const startRes = await relayFetch("/api/portal/start", { body: { borderless: false, alwaysOnTop: true, audio: true } }).then((r) => r.json());
            if (startRes?.success) {
              pbtn.querySelector("span").textContent = "Portal On";
              pbtn.setAttribute("aria-pressed", "true");
            }
          }
        } catch {}
      },
    });
    pbtn.innerHTML = `<svg viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/></svg><span>Portal</span>`;
    const callBtn = document.getElementById("relay-launch-btn");
    if (callBtn?.nextSibling) shortcuts.insertBefore(pbtn, callBtn.nextSibling);
    else shortcuts.prepend(pbtn);
  }

  window.addEventListener("jarvis:reconnected", connectWs);
  setTimeout(() => { connectWs(); syncSecureToken(); }, 2500);

  window.JarvisRelay = {
    call: startOutgoingCall,
    openHistory: openHistoryDrawer,
    bargeIn,
    end: endActiveCall,
    connect: connectWs,
    enableVad: (on) => { state.prefs.vadBargeIn = Boolean(on); if (on) startVadIfAllowed(); else stopVad(); },
  };
})();
