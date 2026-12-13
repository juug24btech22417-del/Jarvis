/* J.A.R.V.I.S. remote — phone client.
   Talks to the broker on the laptop: /api/pc/* for laptop work,
   /api/ping + /api/beacon for find-my-phone and presence. */
(function () {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const JN = window.JarvisNative;

  const S = {
    tab: "talk",
    fps: 8,
    tapMode: false,
    streamOn: false,
    streamWant: false, // the user started it and did not press STOP
    sec: localStorage.getItem("jarvis.sec") !== "0",
    beacon: false,
    beaconTimer: null,
    sysTimer: null,
    pingTimer: null,
    audio: null,
  };

  /* ── helpers ─────────────────────────────────────────────── */
  let toastTimer = null;
  function toast(msg, err) {
    const t = $("#toast");
    t.textContent = msg;
    t.className = "toast on" + (err ? " err" : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = "toast"), 2600);
  }

  async function api(path, body, opts) {
    const o = opts || {};
    const init = {
      method: body === undefined ? "GET" : "POST",
      // The APK is cross-origin and uses a bearer token, not a cookie.
      credentials: JN.isNative ? "omit" : "include",
      headers: Object.assign({ "Content-Type": "application/json" }, JN.headers()),
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    if (o.method) init.method = o.method;
    const r = await fetch(JN.url(path), init);
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      const err = new Error(text ? text.slice(0, 140) : "HTTP " + r.status);
      err.status = r.status;
      throw err;
    }
    const ct = r.headers.get("content-type") || "";
    return ct.includes("json") ? r.json() : r.text();
  }

  const esc = (s) => String(s == null ? "" : s);

  /* ── gate / unlock ───────────────────────────────────────── */
  const gate = $("#gate");
  const gateMsg = $("#gate-msg");
  const gateHint = $("#gate-hint");
  const gatePin = $("#gate-pin");
  const gateSetup = $("#gate-setup");

  function showGate(pinNeeded, hint) {
    gate.classList.add("on");
    gatePin.hidden = !pinNeeded;
    gateHint.textContent = hint || (pinNeeded ? "ENTER PIN" : "TAP TO AUTHENTICATE");
    gateMsg.textContent = "";
    if (pinNeeded) setTimeout(() => $("#pin").focus(), 80);
  }

  function openApp() {
    gate.classList.remove("on");
    gatePin.hidden = true;
    boot();
  }

  async function tryUnlock() {
    gateMsg.textContent = "";
    const r = await JN.unlock();
    if (r.ok) return openApp();
    if (!JN.hasPin()) {
      gateHint.textContent = "SET A PIN";
      return showGate(true);
    }
    if (r.error) gateMsg.textContent = String(r.error).slice(0, 70).toUpperCase();
    return showGate(true);
  }

  $("#gate-btn").addEventListener("click", () => {
    if (JN.hasPin() || JN.hasPlugin) return tryUnlock();
    showGate(true, "SET A PIN");
  });

  gatePin.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("#pin").value.trim();
    if (v.length < 4) {
      gateMsg.textContent = "PIN TOO SHORT";
      return;
    }
    if (!JN.hasPin()) {
      JN.setPin(v);
      localStorage.setItem("jarvis.sec", "1");
      S.sec = true;
      $("#pin").value = "";
      openApp();
      return;
    }
    if (JN.checkPin(v)) {
      $("#pin").value = "";
      openApp();
    } else {
      gateMsg.textContent = "WRONG PIN";
      $("#pin").value = "";
    }
  });

  $("#btn-lock").addEventListener("click", () => {
    if (!S.sec) return toast("Unlock is off in DECK");
    gate.classList.remove("on");
    showGate(JN.hasPin(), JN.hasPlugin ? "TAP TO AUTHENTICATE" : "ENTER PIN");
  });

  /* ── pairing (native app only) ───────────────────────────── */
  gateSetup.addEventListener("submit", async (e) => {
    e.preventDefault();
    const rawHost = ($("#pairhost").value || "").trim();
    const code = ($("#paircode").value || "").trim();

    let base = "";
    let link = "";
    if (/\/pair\//.test(rawHost)) {
      // A full link still works: someone may paste one.
      const m = rawHost.match(/^(https?:\/\/[^/]+)/);
      if (!m) return (gateMsg.textContent = "BAD LINK");
      base = m[1];
      link = rawHost.split("#")[0];
    } else {
      let h = rawHost.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
      if (!h) return (gateMsg.textContent = "ENTER THE LAPTOP IP");
      if (!/:\d+$/.test(h)) h += ":3311";
      if (!/^\d{1,6}$/.test(code)) return (gateMsg.textContent = "ENTER THE 6-DIGIT CODE");
      base = "http://" + h;
      link = base + "/pair/" + code;
    }

    gateMsg.textContent = "PAIRING…";
    try {
      const r = await fetch(link, { headers: { Accept: "application/json" } });
      const d = await r.json();
      if (!d || !d.token) throw new Error("no token");
      JN.base = base;
      JN.token = d.token;
      localStorage.setItem("jarvis.lastHost", base);
      gateSetup.hidden = true;
      openApp();
    } catch (err) {
      gateMsg.textContent = "PAIRING FAILED — CHECK IP AND CODE";
    }
  });

  /* ── nav ─────────────────────────────────────────────────── */
  $$("#nav button").forEach((b) =>
    b.addEventListener("click", () => {
      S.tab = b.dataset.tab;
      $$("#nav button").forEach((x) => x.classList.toggle("on", x === b));
      $$(".view").forEach((v) => v.classList.toggle("on", v.dataset.view === S.tab));
      JN.vibrate(8);
      onTab();
    })
  );

  function onTab() {
    clearInterval(S.sysTimer);
    S.sysTimer = null;
    if (S.tab === "sys") {
      loadSys();
      S.sysTimer = setInterval(loadSys, 2500);
    }
    if (S.tab === "deck") loadDeck();
    if (S.tab === "talk") scrollLog();
    if (S.tab === "view") {
      // Coming back from another tab must show the screen again, not a blank box.
      if (S.streamWant) refreshStream();
    } else if (S.streamOn) {
      pauseStream();
    }
  }

  /* ── TALK ────────────────────────────────────────────────── */
  const logEl = $("#log");
  const sayEl = $("#say");

  function addMsg(kind, text, typing) {
    const el = document.createElement("div");
    el.className = "msg " + kind + (typing ? " typing" : "");
    const who = document.createElement("div");
    who.className = "who";
    who.textContent = kind === "u" ? "YOU" : kind === "j" ? "J.A.R.V.I.S." : "SYSTEM";
    const body = document.createElement("div");
    body.className = "body";
    body.textContent = esc(text);
    el.appendChild(who);
    el.appendChild(body);
    logEl.appendChild(el);
    scrollLog();
    return { el: el, body: body };
  }

  function scrollLog() {
    requestAnimationFrame(() => (logEl.scrollTop = logEl.scrollHeight));
  }

  async function send(text) {
    const msg = String(text || "").trim();
    if (!msg) return;
    sayEl.value = "";
    addMsg("u", msg);
    const placeholder = addMsg("j", "…", true);
    try {
      const d = await api("/api/pc/command", { text: msg });
      placeholder.el.classList.remove("typing");
      placeholder.body.textContent = d.reply || "(no reply)";
    } catch (e) {
      placeholder.el.classList.remove("typing");
      placeholder.body.textContent = "No answer. " + (e.message || "connection lost");
      placeholder.el.classList.add("sys");
    }
    scrollLog();
  }

  $("#send").addEventListener("click", () => send(sayEl.value));
  sayEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") send(sayEl.value);
  });
  $$("#chips button").forEach((b) => b.addEventListener("click", () => send(b.dataset.say)));

  /* Voice: phone mic → text → same command lane. */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recog = null;
  $("#mic").addEventListener("click", () => {
    if (!SR) return toast("Voice input needs Chrome on Android", true);
    if (recog) {
      recog.stop();
      return;
    }
    recog = new SR();
    recog.lang = "en-IN";
    recog.interimResults = false;
    recog.maxAlternatives = 1;
    $("#mic").classList.add("rec");
    recog.onresult = (ev) => {
      const t = ev.results[0][0].transcript;
      send(t);
    };
    recog.onerror = () => toast("Mic error", true);
    recog.onend = () => {
      $("#mic").classList.remove("rec");
      recog = null;
    };
    try {
      recog.start();
      JN.vibrate(12);
    } catch (e) {
      $("#mic").classList.remove("rec");
      recog = null;
    }
  });

  /* ── TOUCH ───────────────────────────────────────────────── */
  const pad = $("#pad");
  const SENS = 1.7;
  let pts = new Map();
  let mode = "none";
  let pendX = 0;
  let pendY = 0;
  let scrollAcc = 0;
  let scrollTimer = null;
  let rafId = null;
  let downAt = 0;
  let moved = 0;
  let longTimer = null;
  let dragging = false;

  function flushMove() {
    rafId = null;
    if (Math.abs(pendX) + Math.abs(pendY) < 1) return;
    api("/api/mouse/move", { dx: Math.round(pendX), dy: Math.round(pendY) }).catch(() => {});
    pendX = 0;
    pendY = 0;
  }
  function queueMove() {
    if (!rafId) rafId = requestAnimationFrame(flushMove);
  }
  function flushScroll() {
    scrollTimer = null;
    const n = Math.trunc(scrollAcc);
    if (Math.abs(n) >= 1) {
      scrollAcc -= n;
      api("/api/mouse/scroll", { dy: -n }).catch(() => {});
    }
  }

  pad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pad.classList.add("touched");
    if (pts.size === 1) {
      downAt = performance.now();
      moved = 0;
      longTimer = setTimeout(() => {
        if (moved < 12 && pts.size === 1) {
          dragging = true;
          api("/api/mouse/down", {}).catch(() => {});
          JN.vibrate(25);
          toast("DRAG");
        }
      }, 520);
    } else {
      clearTimeout(longTimer);
      mode = "scroll";
    }
  });

  pad.addEventListener("pointermove", (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    if (mode === "scroll" && pts.size >= 2) {
      scrollAcc += dy * 0.011;
      if (!scrollTimer) scrollTimer = setTimeout(flushScroll, 55);
      return;
    }
    pendX += dx * SENS;
    pendY += dy * SENS;
    queueMove();
  });

  function endPad(e) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    clearTimeout(longTimer);
    if (dragging) {
      dragging = false;
      api("/api/mouse/up", {}).catch(() => {});
      return;
    }
    if (pts.size === 0) {
      const dt = performance.now() - downAt;
      if (dt < 220 && moved < 12) {
        api("/api/mouse/click", {}).catch(() => {});
        JN.vibrate(10);
      }
      mode = "none";
    } else if (pts.size === 1 && mode === "scroll") {
      mode = "move";
    }
  }
  pad.addEventListener("pointerup", endPad);
  pad.addEventListener("pointercancel", endPad);

  function padClick(button) {
    api("/api/mouse/click", { button: button }).catch(() => toast("LINK LOST", true));
  }
  $("#m1").addEventListener("click", () => padClick("left"));
  $("#m2").addEventListener("click", () => padClick("right"));
  $("#drag").addEventListener("click", () => {
    if (dragging) {
      dragging = false;
      api("/api/mouse/up", {}).catch(() => {});
      $("#drag").classList.remove("on");
      toast("DROPPED");
    } else {
      dragging = true;
      api("/api/mouse/down", {}).catch(() => {});
      $("#drag").classList.add("on");
      toast("HOLDING");
    }
  });

  $("#typesend").addEventListener("click", () => {
    const t = $("#typebox").value;
    if (!t) return;
    api("/api/type", { text: t })
      .then(() => {
        $("#typebox").value = "";
        JN.vibrate(10);
      })
      .catch(() => toast("LINK LOST", true));
  });
  $("#typebox").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#typesend").click();
  });
  $$(".keys button").forEach((b) =>
    b.addEventListener("click", () => {
      api("/api/key", { keys: b.dataset.k }).catch(() => toast("LINK LOST", true));
      JN.vibrate(10);
    })
  );

  /* ── VIEW ────────────────────────────────────────────────── */
  const img = $("#stream");
  const wrap = $("#stream-wrap");

  // Chrome and the Android WebView do not render multipart/x-mixed-replace
  // images, so the MJPEG stream shows as a black box. Pull single JPEG frames
  // instead: it works in every browser and keeps the same frame rate.
  let streamTimer = null;

  function frameUrl() {
    const token = JN.token ? "&token=" + encodeURIComponent(JN.token) : "";
    return JN.url("/api/pc/frame?t=" + Date.now() + token);
  }

  function refreshStream() {
    clearInterval(streamTimer);
    streamTimer = null;
    if (!S.streamWant) {
      $("#stream-tag").textContent = "IDLE";
      $("#stream-tag").classList.remove("live");
      return;
    }
    S.streamOn = true;
    $("#stream-tag").textContent = "LIVE";
    $("#stream-tag").classList.add("live");
    pump();
  }

  // Ask for the next frame only when the current one has arrived. A fixed
  // timer would cancel each request before it finishes and leave a black box.
  //
  // The frame is fetched and shown through a blob URL: an <img> pointed straight
  // at the laptop stayed pending forever in the Android WebView (a fetch of the
  // very same URL answered 200 with the JPEG), and the panel stayed black.
  async function pump() {
    if (!S.streamOn) return;
    const started = Date.now();
    const ctrl = new AbortController();
    const kill = setTimeout(() => ctrl.abort(), 6000);
    try {
      const r = await fetch(frameUrl(), { signal: ctrl.signal, cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      await new Promise((done) => {
        img.onload = img.onerror = done;
        img.src = url;
      });
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch {
      /* keep the last frame on screen and try again */
    } finally {
      clearTimeout(kill);
    }
    if (!S.streamOn) return;
    const gap = Math.max(0, Math.round(1000 / S.fps) - (Date.now() - started));
    streamTimer = setTimeout(pump, gap);
  }

  function stopStream() {
    S.streamOn = false;
    S.streamWant = false;
    clearInterval(streamTimer);
    streamTimer = null;
    img.removeAttribute("src");
    $("#stream-tag").textContent = "IDLE";
    $("#stream-tag").classList.remove("live");
    $("#stream-toggle").textContent = "START";
  }

  // Leaving the tab: stop asking for frames, keep the last one on screen.
  function pauseStream() {
    clearInterval(streamTimer);
    streamTimer = null;
    S.streamOn = false;
    $("#stream-tag").textContent = "PAUSED";
    $("#stream-tag").classList.remove("live");
  }

  $("#stream-toggle").addEventListener("click", () => {
    if (S.streamWant) {
      stopStream();
    } else {
      S.streamWant = true;
      S.streamOn = true;
      $("#stream-toggle").textContent = "STOP";
      refreshStream();
    }
  });

  $("#shot").addEventListener("click", () => {
    window.open(frameUrl(), "_blank");
  });

  $("#tapmode").addEventListener("click", () => {
    S.tapMode = !S.tapMode;
    $("#tapmode").textContent = "TAP: " + (S.tapMode ? "ON" : "OFF");
    $("#tapmode").classList.toggle("on", S.tapMode);
  });

  wrap.addEventListener("click", (e) => {
    if (!S.tapMode) return;
    const r = img.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width;
    const ny = (e.clientY - r.top) / r.height;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
    api("/api/pc/tap", { nx: nx, ny: ny })
      .then(() => JN.vibrate(12))
      .catch(() => toast("TAP FAILED", true));
  });

  $$("#fps-seg button").forEach((b) =>
    b.addEventListener("click", () => {
      S.fps = Number(b.dataset.fps);
      $$("#fps-seg button").forEach((x) => x.classList.toggle("on", x === b));
      if (S.streamOn) refreshStream();
    })
  );

  /* ── SYS ─────────────────────────────────────────────────── */
  function bar(id, pct) {
    const el = $("#" + id);
    if (el) el.style.width = Math.max(0, Math.min(100, pct)) + "%";
  }
  function gb(n) {
    return (n / 1024 ** 3).toFixed(1);
  }

  async function loadSys() {
    try {
      const t0 = performance.now();
      const d = await api("/api/pc/system");
      const rtt = Math.max(1, Math.round(performance.now() - t0));
      $("#m-cpu").textContent = Math.round(d.cpu || 0) + "%";
      bar("b-cpu", d.cpu || 0);
      $("#m-ram").textContent = gb(d.memUsed) + " / " + gb(d.memTotal) + "G";
      bar("b-ram", (d.memUsed / d.memTotal) * 100);
      $("#m-disk").textContent = (d.diskUsedPct || 0).toFixed(0) + "%";
      bar("b-disk", d.diskUsedPct || 0);
      $("#m-temp").textContent = d.cpuTemp ? d.cpuTemp.toFixed(0) + "°" : "—";
      bar("b-temp", d.cpuTemp || 0);
      $("#m-net").textContent =
        (d.rxSec / 1024).toFixed(0) + " KB/S  ·  " + (d.txSec / 1024).toFixed(0) + " KB/S";
      const h = Math.floor(d.uptimeSec / 3600);
      $("#m-up").textContent = h >= 24 ? Math.floor(h / 24) + "D " + (h % 24) + "H" : h + "H";
      $("#m-batt").textContent = d.batteryPct == null ? "—" : d.batteryPct + "%";
      const procs = $("#procs");
      procs.textContent = "";
      (d.procs || []).slice(0, 6).forEach((p) => {
        const row = document.createElement("div");
        row.className = "proc";
        const nm = document.createElement("span");
        nm.className = "nm";
        nm.textContent = p.name;
        const vl = document.createElement("span");
        vl.className = "vl";
        vl.textContent = p.cpu.toFixed(1) + "%  " + Math.round(p.memRss / 1024) + "MB";
        row.appendChild(nm);
        row.appendChild(vl);
        procs.appendChild(row);
      });
      if (d.volume != null && document.activeElement !== $("#vol")) $("#vol").value = d.volume;
      $("#stream-res").textContent = d.screen ? d.screen : "—";
      $("#link").textContent = "LINK " + rtt + "MS";
      $("#dot").classList.remove("bad");
    } catch (e) {
      $("#dot").classList.add("bad");
      $("#link").textContent = "LINK LOST";
      // The laptop may have come back on a different address — look for it.
      if (JN.base && Date.now() - lastSweep > 20000) {
        clearInterval(S.pingTimer);
        S.pingTimer = null;
        boot();
      }
    }
  }

  function setVol(level) {
    api("/api/volume", { level: Math.max(0, Math.min(100, level)) })
      .then((d) => {
        if (d && d.after != null) $("#vol").value = d.after;
        toast("VOLUME " + Math.round(level));
      })
      .catch(() => toast("VOLUME FAILED", true));
  }
  $("#vol").addEventListener("change", (e) => setVol(Number(e.target.value)));
  $("#volup").addEventListener("click", () => setVol(Number($("#vol").value) + 10));
  $("#voldown").addEventListener("click", () => setVol(Number($("#vol").value) - 10));
  $$("#views .row .btn[data-a]").forEach((b) =>
    b.addEventListener("click", () => {
      api("/api/media", { action: b.dataset.a })
        .then(() => JN.vibrate(10))
        .catch(() => toast("MEDIA FAILED", true));
    })
  );

  /* ── DECK ────────────────────────────────────────────────── */
  let appsLoaded = false;
  async function loadApps() {
    if (appsLoaded) return;
    try {
      const d = await api("/api/apps");
      const box = $("#apps");
      box.textContent = "";
      (d.apps || []).forEach((a) => {
        const b = document.createElement("button");
        b.textContent = a.label.toUpperCase();
        b.addEventListener("click", () => {
          b.classList.add("on");
          setTimeout(() => b.classList.remove("on"), 700);
          api("/api/apps", { id: a.id }).catch(() => toast("LAUNCH FAILED", true));
        });
        box.appendChild(b);
      });
      appsLoaded = true;
    } catch (e) {
      /* leave empty */
    }
  }

  async function loadTasks() {
    try {
      const list = await api("/api/pc/tasks");
      const box = $("#tasks");
      box.textContent = "";
      if (!list.length) {
        const e = document.createElement("div");
        e.className = "empty";
        e.textContent = "NO OPEN TASKS";
        box.appendChild(e);
        return;
      }
      list.slice(0, 8).forEach((t) => {
        const row = document.createElement("div");
        row.className = "task" + (t.completed ? " done" : "");
        const box2 = document.createElement("div");
        box2.className = "box";
        box2.textContent = t.completed ? "✓" : "";
        const label = document.createElement("div");
        label.className = "t";
        label.textContent = t.title;
        row.appendChild(box2);
        row.appendChild(label);
        row.addEventListener("click", () => {
          api("/api/pc/tasks", { id: t.id, _method: "PATCH" })
            .then(loadTasks)
            .catch(() => toast("TASK UPDATE FAILED", true));
        });
        box.appendChild(row);
      });
    } catch (e) {
      $("#tasks").textContent = "";
    }
  }

  $("#taskadd").addEventListener("click", () => {
    const t = $("#taskbox").value.trim();
    if (!t) return;
    api("/api/pc/tasks", { title: t })
      .then(() => {
        $("#taskbox").value = "";
        loadTasks();
      })
      .catch(() => toast("TASK FAILED", true));
  });
  $("#taskbox").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#taskadd").click();
  });

  async function loadFiles(ext) {
    const box = $("#files");
    box.textContent = "";
    try {
      const d = await api("/api/pc/files?ext=" + encodeURIComponent(ext));
      if (!d.files || !d.files.length) {
        const e = document.createElement("div");
        e.className = "empty";
        e.textContent = "NO FILES FOUND";
        box.appendChild(e);
        return;
      }
      d.files.slice(0, 5).forEach((f) => {
        const row = document.createElement("div");
        row.className = "file";
        const nm = document.createElement("div");
        nm.className = "t";
        nm.textContent = f.name;
        const sz = document.createElement("div");
        sz.className = "sz";
        sz.textContent = (f.size / 1024 / 1024).toFixed(1) + "MB";
        row.appendChild(nm);
        row.appendChild(sz);
        row.addEventListener("click", () => {
          const token = JN.token ? "&token=" + encodeURIComponent(JN.token) : "";
          window.open(JN.url("/api/pc/file?name=" + encodeURIComponent(f.name) + token), "_blank");
        });
        box.appendChild(row);
      });
    } catch (e) {
      box.textContent = "";
    }
  }

  $("#pdf").addEventListener("click", () => loadFiles("pdf"));

  $("#audio-live").addEventListener("click", () => {
    if (S.audio) {
      S.audio.pause();
      S.audio = null;
      $("#audio-live").textContent = "LAPTOP AUDIO";
      $("#audio-live").classList.remove("on");
      return;
    }
    const token = JN.token ? "&token=" + encodeURIComponent(JN.token) : "";
    const a = new Audio(JN.url("/api/pc/audio/stream?t=" + Date.now() + token));
    a.play()
      .then(() => {
        S.audio = a;
        $("#audio-live").textContent = "STOP AUDIO";
        $("#audio-live").classList.add("on");
      })
      .catch(() => toast("LAPTOP AUDIO UNAVAILABLE", true));
  });

  function confirmPower(action) {
    const label = action.toUpperCase();
    if (action === "shutdown" || action === "restart") {
      if (!window.confirm(label + " the laptop in 20 seconds?")) return;
    }
    api("/api/pc/power", { action: action })
      .then((d) => toast(d.message || label + " SENT"))
      .catch((e) => toast(e.message || "POWER FAILED", true));
  }
  $("#p-lock").addEventListener("click", () => confirmPower("lock"));
  $("#p-sleep").addEventListener("click", () => confirmPower("sleep"));
  $("#p-restart").addEventListener("click", () => confirmPower("restart"));
  $("#p-shutdown").addEventListener("click", () => confirmPower("shutdown"));

  $("#beacon").addEventListener("click", () => toggleBeacon());
  $("#secswitch").addEventListener("click", () => {
    S.sec = !S.sec;
    localStorage.setItem("jarvis.sec", S.sec ? "1" : "0");
    paintSettings();
    toast(S.sec ? "UNLOCK ON" : "UNLOCK OFF");
  });
  $("#repair").addEventListener("click", () => {
    if (!window.confirm("Forget this laptop and pair again?")) return;
    localStorage.removeItem("jarvis.base");
    localStorage.removeItem("jarvis.token");
    location.reload();
  });

  $("#testring").addEventListener("click", () => {
    startRing();
    setTimeout(() => {
      if ($("#ping").classList.contains("on")) stopRing(true);
    }, 9000);
  });

  function paintSettings() {
    $("#beacon").classList.toggle("on", S.beacon);
    $("#beacon").innerHTML = S.beacon ? "<i></i>" : "<i></i>";
    $("#secswitch").classList.toggle("on", S.sec);
    $("#sec-sub").textContent = JN.hasPlugin
      ? "Biometric unlock is active on this build."
      : "Biometric needs the APK. The browser uses a PIN.";
  }

  async function toggleBeacon() {
    S.beacon = !S.beacon;
    paintSettings();
    clearInterval(S.beaconTimer);
    if (!S.beacon) {
      api("/api/beacon", undefined, { method: "DELETE" }).catch(() => {});
      return;
    }
    const myId = () => {
      let id = localStorage.getItem("jarvis.id");
      if (!id) {
        id = Math.random().toString(36).slice(2);
        localStorage.setItem("jarvis.id", id);
      }
      return id;
    };
    const post = () =>
      api("/api/beacon", {
        beaconId: myId(),
        model: navigator.userAgent.includes("Android") ? "Android" : "Phone",
        platform: navigator.platform || "mobile",
        connection: navigator.connection ? navigator.connection.effectiveType : null,
        downlinkMbps: navigator.connection ? navigator.connection.downlink : null,
        rttMs: navigator.connection ? navigator.connection.rtt : null,
      }).catch(() => {});
    post();
    S.beaconTimer = setInterval(post, 6000);
  }

  async function loadDeck() {
    loadApps();
    loadTasks();
    loadFiles("");
    paintSettings();
    try {
      const d = await api("/api/info");
      $("#foot").textContent = (d.host || "laptop") + " · " + (d.ip || "?") + ":3311 · " + JN.mode;
    } catch (e) {
      $("#foot").textContent = "no link";
    }
  }

  /* ── find my phone ───────────────────────────────────────── */
  function startRing() {
    $("#ping").classList.add("on");
    JN.ringStart();
  }
  function stopRing(ack) {
    $("#ping").classList.remove("on");
    JN.ringStop();
    if (ack) api("/api/ping/ack", {}).catch(() => {});
  }
  $("#ping-stop").addEventListener("click", () => stopRing(true));

  async function pollPing() {
    try {
      const d = await api("/api/ping");
      if (d && d.ringing && !$("#ping").classList.contains("on")) startRing();
      if (d && !d.ringing && $("#ping").classList.contains("on")) stopRing(false);
    } catch (e) {
      /* offline */
    }
  }

  /* ── boot ────────────────────────────────────────────────── */
  let greeted = false;
  let retryTimer = null;
  let lastSweep = 0;

  // The router gives the laptop a new address when it reconnects, and a saved
  // link then points at nothing. Sweep the same /24 for a JARVIS broker and
  // move the link to the one that answers.
  async function findLaptop() {
    const cur = JN.base;
    const m = cur.match(/^http:\/\/(\d+\.\d+\.\d+)\.\d+(:\d+)?$/);
    if (!m) return false;
    lastSweep = Date.now();
    const prefix = m[1];
    const port = m[2] || ":3311";
    const token = encodeURIComponent(JN.token || "");
    let found = "";
    const probe = async (n) => {
      if (found) return;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1500);
      try {
        const r = await fetch(`http://${prefix}.${n}${port}/api/info?token=${token}`, {
          signal: ctrl.signal,
          cache: "no-store",
        });
        if (r.ok) found = `http://${prefix}.${n}${port}`;
      } catch {
        /* no broker on that address */
      } finally {
        clearTimeout(t);
      }
    };
    // Batches of 24: the WebView drops requests when 250 sockets open at once.
    for (let start = 1; start < 255 && !found; start += 24) {
      const batch = [];
      for (let n = start; n < Math.min(start + 24, 255); n++) batch.push(probe(n));
      await Promise.all(batch);
    }
    console.log("[link] sweep", prefix, found || "nothing");
    if (found && found !== cur) {
      JN.base = found;
      return true;
    }
    return false;
  }

  async function boot() {
    try {
      const d = await api("/api/info");
      $("#foot").textContent = (d.host || "laptop") + " · " + (d.ip || "?");
      $("#link").textContent = "LINK OK";
      $("#dot").classList.remove("bad");
    } catch (e) {
      $("#link").textContent = "NO LINK";
      $("#dot").classList.add("bad");
      // Look for the laptop at a new address, at most every 20s.
      if (JN.base && Date.now() - lastSweep > 20000) {
        const moved = await findLaptop();
        if (moved) {
          toast("LAPTOP MOVED — LINK UPDATED");
          return boot();
        }
      }
      if (!retryTimer) {
        toast("CANNOT REACH THE LAPTOP — RETRYING", true);
        // The laptop may still be booting, or the IP may have changed.
        retryTimer = setInterval(async () => {
          try {
            await api("/api/info");
            clearInterval(retryTimer);
            retryTimer = null;
            boot();
          } catch (err) {
            /* keep trying */
          }
        }, 5000);
      }
      return;
    }
    clearInterval(S.pingTimer);
    S.pingTimer = setInterval(pollPing, 1500);
    pollPing();
    if (!greeted) {
      greeted = true;
      addMsg("j", "Remote online. Talk, or use the tabs below.");
    }
    onTab();
  }

  (function init() {
    if (JN.isNative && !JN.base) {
      gate.classList.add("on");
      gateSetup.hidden = false;
      $("#gate-btn").style.display = "none";
      gateHint.textContent = "PAIR THIS PHONE";
      $("#pairhost").value = (localStorage.getItem("jarvis.lastHost") || "").replace(/^https?:\/\//, "");
      return;
    }
    if (S.sec) return showGate(JN.hasPin(), JN.hasPlugin ? "TAP TO AUTHENTICATE" : "ENTER PIN");
    openApp();
  })();
})();
