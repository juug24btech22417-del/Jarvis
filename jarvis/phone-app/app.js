/* J.A.R.V.I.S. remote — phone client.
   Talks to the broker on the laptop: /api/pc/* for laptop work,
   /api/ping + /api/beacon for find-my-phone and presence. */
(function () {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const JN = window.JarvisNative;
  let continuity;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function revealHome() {
    voice.greet();
    if (reducedMotion.matches) return;
    const timing = { duration: 850, easing: "cubic-bezier(.2,.78,.17,1)", fill: "backwards" };
    $("#mic").animate([
      { opacity: 0, transform: "scale(.46) rotate(-32deg)" },
      { opacity: 1, transform: "scale(1.04) rotate(2deg)", offset: .68 },
      { transform: "none" }
    ], timing);
    $$("#voice-hint,#voice-title,#ribbon,.shortcuts button,.composer").forEach((el, i) => {
      el.animate([{opacity: 0, transform: "translateY(22px)"}, {opacity: 1, transform: "none"}],
        { ...timing, duration: 610, delay: 70 + 42 * i });
    });
  }
  function enter(element, dx = 0, dy = 12) {
    if (reducedMotion.matches || !element.animate) return;
    element.getAnimations().forEach(animation => animation.cancel());
    element.animate([
      { opacity: 0, transform: "translate3d(" + dx + "px," + dy + "px,0) scale(.984)" },
      { opacity: 1, transform: "translate3d(0,0,0) scale(1)" },
    ], { duration: 410, easing: "cubic-bezier(.2,.85,.24,1)" });
  }

  // WebView can pan the page under the keyboard without resizing innerHeight.
  function fitKeyboard() {
    const height = window.visualViewport?.height || innerHeight;
    const raised = innerHeight - height > 120;
    document.body.classList.toggle("keyboard", raised);
    document.body.style.setProperty("--viewport-height", height + "px");
    if (raised) {
      window.scrollTo(0, 0);
      document.activeElement?.scrollIntoView({ block: "nearest" });
    }
  }
  window.visualViewport?.addEventListener("resize", fitKeyboard);

  const S = {
    tab: "talk",
    fps: 15,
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
  const notice = $("#toast");
  let toastTimer;
  function dismiss() { notice.className = "toast"; }
  $("#toast button").onclick = dismiss;
  function toast(msg, err) {
    $("#toast span").textContent = msg;
    notice.className = "toast on" + (err ? " err" : "");
    clearTimeout(toastTimer);
    if (!err) toastTimer = setTimeout(dismiss, 2700);
  }

  const api = JN.createApi(connectionError);

  const failed = err => toast(err.message, true);

  const esc = (s) => String(s == null ? "" : s);

  /* ── gate / unlock ───────────────────────────────────────── */
  const gate = $("#gate");
  const gateMsg = $("#gate-msg");
  const gateHint = $("#gate-hint");
  const gatePin = $("#gate-pin");
  const gateSetup = $("#gate-setup");

  function showGate(pinNeeded, hint) {
    pointer.enable(false);
    continuity?.lock();
    if (JN.hasPlugin) window.Capacitor.Plugins.JarvisNative.session({ unlocked: false });
    gate.classList.add("on");
    document.body.classList.add("locked");
    gatePin.hidden = !pinNeeded;
    gateHint.textContent = hint || (pinNeeded ? "Enter your PIN" : "Tap to unlock");
    gateMsg.textContent = "";
    if (pinNeeded && !JN.hasPlugin) setTimeout(() => $("#pin").focus(), 80);
  }

  function openApp() {
    if (JN.hasPlugin) window.Capacitor.Plugins.JarvisNative.session({ unlocked: true });
    gate.classList.remove("on");
    document.body.classList.remove("locked");
    gatePin.hidden = true;
    continuity?.unlock();
    if (S.tab === "talk" && !document.body.classList.contains("chat")) revealHome();
    else enter($("#views"), 0, 22);
    boot();
    runShortcut();
  }

  async function tryUnlock() {
    gateMsg.textContent = "";
    const r = await JN.unlock();
    if (r.ok) return openApp();
    showGate(JN.hasPin() || !JN.hasPlugin, JN.hasPin() ? "Enter your PIN" : JN.hasPlugin ? "Tap to unlock" : "Set a PIN");
    if (r.error) gateMsg.textContent = "Unlock cancelled. Tap the lock to retry or use your PIN.";
  }

  $("#gate-btn").addEventListener("click", () => {
    if (JN.hasPin() || JN.hasPlugin) return tryUnlock();
    showGate(true, "Set a PIN");
  });

  gatePin.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = $("#pin").value.trim();
    if (v.length < 4) {
      gateMsg.textContent = "Enter at least four digits.";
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
      gateMsg.textContent = "Incorrect PIN. Please try again.";
      $("#pin").value = "";
    }
  });

  $("#btn-lock").addEventListener("click", () => {
    $("#details").hidden = true;
    if (!S.sec) return toast("Enable Require unlock under More first.");
    voice.cancel();
    live.pause(true);
    releaseDrag();
    clearInterval(S.sysTimer);
    dismiss();
    showGate(JN.hasPin(), JN.hasPlugin ? "Tap to unlock" : JN.hasPin() ? "Enter your PIN" : "Tap to set a PIN");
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
      if (!m) return (gateMsg.textContent = "Paste the complete pairing link, including http or https.");
      base = m[1];
      link = rawHost.split("#")[0];
    } else {
      let h = rawHost.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
      if (!h) return (gateMsg.textContent = "Enter the IP address shown in Phone Remote.");
      if (!/:\d+$/.test(h)) h += ":3311";
      if (!/^\d{6}$/.test(code)) return (gateMsg.textContent = "Enter the six digits from Phone Remote.");
      base = (/^https:\/\//i.test(rawHost) ? "https://" : "http://") + h;
      link = base + "/pair/" + code;
    }

    gateMsg.textContent = "Connecting to your laptop…";
    $("#gate-setup button").disabled = true;
    try {
      const r = await fetch(link, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
      if (r.status === 403) throw new Error("code");
      const d = await r.json();
      if (!d || !d.token) throw new Error("no token");
      JN.base = base;
      localStorage.removeItem("jarvis.alt");
      localStorage.removeItem("jarvis.wake");
      JN.token = d.token;
      localStorage.setItem("jarvis.lastHost", base);
      gateSetup.hidden = true;
      $("#gate-btn").style.display = "";
      $("#paircode").value = "";
      openApp();
    } catch (err) {
      gateMsg.textContent = err.message === "code"
        ? "That code is invalid, expired or already used. Open Phone Remote on the laptop for a new code."
        : "Can’t reach this address. Check the laptop IP, start Jarvis and connect both devices to the same Wi-Fi.";
    } finally {
      $("#gate-setup button").disabled = false;
    }
  });

  /* ── nav ─────────────────────────────────────────────────── */
  const tabs = $$("#nav button");
  function showControls(open) {
    document.body.classList.toggle("controls", open);
    $("#menu").setAttribute("aria-expanded", open);
    if (open) enter($("#nav"));
  }
  $("#menu").onclick = $("#more-actions").onclick = () => {
    if (S.tab !== "talk") return tabs[0].click();
    sayEl.blur();
    showControls(!document.body.classList.contains("controls"));
  };
  $("#connection").onclick = () => {
    const details = $("#details");
    details.hidden = !details.hidden;
    if (!details.hidden) enter(details, 0, -8);
  };
  document.addEventListener("pointerdown", event => {
    if (!event.target.closest("#connection,#details")) $("#details").hidden = true;
  });
  $("#compose").onclick = () => {
    voice.cancel();
    voice.clear();
    const fromChat = document.body.classList.contains("chat");
    const onVoice = S.tab === "talk";
    tabs[0].click();
    document.body.classList.remove("chat");
    if(fromChat || onVoice) voice.greet("compose");
    enter($("#welcome"));
    sayEl.focus();
  };
  tabs.forEach((b, index) =>
    b.addEventListener("click", () => {
      const previous = tabs.findIndex(tab => tab.dataset.tab === S.tab);
      if (S.tab !== b.dataset.tab) {
        dismiss();
        voice.cancel();
        releaseDrag();
        document.activeElement?.blur();
      }
      if (b.dataset.tab === "view" && S.tab !== "view") S.streamWant = true;
      S.tab = b.dataset.tab;
      document.body.classList.toggle("remote", S.tab !== "talk");
      $("#menu").setAttribute("aria-label", S.tab === "talk" ? "Laptop controls" : "Back to Jarvis");
      showControls(false);
      $("#selection").style.transform = "translateX(" + index * 100 + "%)";
      tabs.forEach(x => {
        x.classList.toggle("on", x === b);
        x.setAttribute("aria-current", x === b ? "page" : "false");
      });
      $$(".view").forEach((v) => v.classList.toggle("on", v.dataset.view === S.tab));
      if (index !== previous) {
        if (S.tab === "talk") voice.greet(tabs[previous]?.dataset.tab);
        enter($(".view.on"), Math.sign(index - previous) * 32, 0);
        if (!reducedMotion.matches) {
          $$(".view.on .metric,.view.on .sec-h,.view.on .live-options,.view.on .keys").forEach((item, i) => {
            item.animate([{opacity: 0, transform: "translateY(18px) scale(.96)"}, {opacity: 1, transform: "none"}],
              {duration: 490, delay: i * 38, fill: "backwards", easing: "cubic-bezier(.22,1,.32,1)"});
          });
        }
      }
      JN.vibrate(8);
      onTab();
    })
  );
  let swipe;
  $("#views").addEventListener("touchstart", event => {
    swipe = event.touches.length === 1 && !event.target.closest("input,button,#pad,.stream,.log")
      ? event.touches[0] : null;
  }, { passive: true });
  $("#views").addEventListener("touchend", event => {
    if (!swipe) return;
    const dx = event.changedTouches[0].clientX - swipe.clientX;
    const dy = event.changedTouches[0].clientY - swipe.clientY;
    swipe = null;
    if (Math.abs(dx) > Math.max(70, Math.abs(dy) * 2)) {
      const index = tabs.findIndex(tab => tab.dataset.tab === S.tab);
      tabs[index - Math.sign(dx)]?.click();
    }
  }, { passive: true });

  function onTab() {
    pointer.enable(S.tab === "touch" || S.tab === "view");
    clearInterval(S.sysTimer);
    S.sysTimer = null;
    if (S.tab === "sys") {
      loadSys();
      S.sysTimer = setInterval(loadSys, 2500);
    }
    if (S.tab === "deck") loadDeck();
    if (S.tab === "talk") scrollLog();
    if (S.tab === "view") {
      $("#live-controls").append(pad, $(".pad-row"));
      // Coming back from another tab must show the screen again, not a blank box.
      if (S.streamWant && !S.streamOn) live.start();
    } else {
      if (S.streamOn) live.pause();
      if (S.tab === "touch") $("#pad-home").after(pad, $(".pad-row"));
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
    enter(el);
    scrollLog();
    return { el: el, body: body };
  }

  function scrollLog() {
    requestAnimationFrame(() => (logEl.scrollTop = logEl.scrollHeight));
  }

  const target = $("#orb-target");
  const useOrb = () => localStorage.getItem("jarvis.phone.target") !== "remote";
  function displayTarget() {
    const orb = useOrb();
    target.setAttribute("aria-pressed", String(orb));
    target.querySelector("span").textContent = orb ? "Desktop Orb" : "Phone remote";
    target.setAttribute("aria-label", orb ? "Desktop Orb active. Switch to phone remote" : "Phone remote active. Switch to desktop Orb");
    sayEl.placeholder = orb ? "Ask the desktop Orb…" : "Ask Jarvis…";
  }
  displayTarget();
  let pendingCommands = 0;
  async function send(text, spoken = false, orb = useOrb()) {
    const msg = String(text || "").trim();
    if (!msg) return;
    voice.cancel();
    voice.clear();
    if (!spoken) sayEl.value = "";
    sayEl.blur();
    if (spoken) document.body.classList.add("chat");
    else voice.transition(() => document.body.classList.add("chat"));
    showControls(false);
    pendingCommands++;
    voice.state("thinking");
    addMsg("u", msg);
    const placeholder = addMsg("j", orb ? "Waiting for the desktop Orb…" : "Waiting for the laptop…", true);
    try {
      const d = await api("/api/pc/command", { text: msg, target: orb ? "orb" : "remote" });
        if (d.handoff) continuity?.refresh();
        if (d.view === "continuity") continuity?.open();
        if (d.view === "files") continuity?.files(d.parts, d.query,d.kind);
        if (d.view === "plan") continuity?.plan(d.plan);
      if (!gate.classList.contains("on") && d.view === "view") $('[data-tab="view"]').click();
      if (!gate.classList.contains("on") && ["lock","sleep","shutdown","restart"].includes(d.power)) confirmPower(d.power);
      placeholder.el.classList.remove("typing");
      placeholder.body.textContent = !d.reply || d.reply === "(no reply)" ? "No answer received. Check Jarvis chat on the laptop and try again." : d.reply;
      placeholder.el.classList.toggle("sys", !!d.problem || !d.reply || d.reply === "(no reply)");
    } catch (e) {
      placeholder.el.classList.remove("typing");
      placeholder.body.textContent = e.message;
      placeholder.el.classList.add("sys");
    }
    pendingCommands--;
    if (!document.body.classList.contains("recording")) {
      voice.state(pendingCommands ? "thinking" : placeholder.el.classList.contains("sys") ? "error" : "done");
    }
    scrollLog();
  }

  $("#send").addEventListener("click", () => send(sayEl.value));
  sayEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") send(sayEl.value);
  });
  $$("#chips button").forEach(b => b.onclick = () => {
    if (b === target) {
      if (document.body.classList.contains("recording")) return;
      localStorage.setItem("jarvis.phone.target",useOrb() ? "remote" : "orb");
      displayTarget();
      toast(useOrb() ? "Voice and text go to the desktop Orb" : "Using phone controls and handoff");
      return;
    }
    if (b.dataset.go === "continuity") return continuity.open();
    if (b.dataset.say) return send(b.dataset.say, false, false);
    $('#nav [data-tab="' + b.dataset.go + '"]').click();
    if (b.dataset.go === "view" && !S.streamOn) live.start();
  });
  const voice = window.setupVoice({ $, JN, sayEl, onCommand: text => send(text, true), busy: () => pendingCommands > 0 });
  const pointer = window.createPointerChannel({
    JN,api,
    wanted:()=>!document.hidden && !gate.classList.contains("on") && !$("#alert").classList.contains("on"),
    reset:resetPad,
    status:online=>{
      $("#pad .pad-hint b").textContent=online?"Slide to move · Tap to click":"Connecting trackpad…";
      for(const button of $$(".pad-row button"))button.disabled=!online;
    },
  });
  const live = window.setupLive({ $, $$, JN, S, api, toast, connectionError, pointer, releaseDrag });

  /* ── TOUCH ───────────────────────────────────────────────── */
  const pad = $("#pad");
  const SENS = 1.7;
  let pts = new Map();
  let mode = "none";
  let pendX = 0;
  let pendY = 0;
  let scrollAcc = 0;
  let downAt = 0;
  let moved = 0;
  let longTimer = null;
  let dragging = false;
  function resetPad() {
    clearTimeout(longTimer);
    pendX=pendY=scrollAcc=moved=0;
    pts.clear();
    mode = "none";
    pad.classList.remove("touched");
    dragging = false;
    $("#drag").classList.remove("on");
  }
  function releaseDrag() {
    if (dragging) pointer.send("up");
    resetPad();
  }
  function canMove(event) {
    return (!event || performance.now()-event.timeStamp<150) && pointer.ready() &&
      (S.tab==="touch" || (S.tab==="view" && live.fresh()));
  }

  pad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (!canMove(e)) return releaseDrag();
    pad.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pad.classList.add("touched");
    if (pts.size === 1) {
      downAt = performance.now();
      moved = 0;
      longTimer = setTimeout(() => {
        if (!dragging && moved < 12 && pts.size === 1) {
          if (!canMove() || !pointer.send("down"))return resetPad();
          dragging = true;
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
    if (!canMove(e)) return releaseDrag();
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    if (mode === "scroll") {
      if (pts.size < 2) return;
      scrollAcc += dy * 0.011;
      const n=Math.trunc(scrollAcc);
      if(n){scrollAcc-=n;pointer.send("scroll",{dy:-n})}
      return;
    }
    pendX += dx * SENS;
    pendY += dy * SENS;
    const mx=Math.round(pendX),my=Math.round(pendY);
    pendX-=mx;pendY-=my;
    if(mx||my)pointer.send("move",{dx:mx,dy:my});
  });

  function endPad(e) {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    clearTimeout(longTimer);
    if (dragging || e.type === "pointercancel" || !canMove(e)) return releaseDrag();
    if (pts.size === 0) {
      const dt = performance.now() - downAt;
      pad.classList.remove("touched");
      if (mode !== "scroll" && dt < 220 && moved < 12) {
        if(pointer.send("click"))JN.vibrate(10);
      }
      resetPad();

    }
  }
  pad.addEventListener("pointerup", endPad);
  pad.addEventListener("pointercancel", endPad);
  pad.addEventListener("lostpointercapture", e=>{if(pts.has(e.pointerId))releaseDrag()});

  function padClick(button) {
    if(canMove())pointer.send("click",{button});
  }
  $("#m1").addEventListener("click", () => padClick("left"));
  $("#m2").addEventListener("click", () => padClick("right"));
  $("#drag").addEventListener("click", () => {
    if (dragging) {
      releaseDrag();
      toast("DROPPED");
    } else {
      if(!canMove()||!pointer.send("down"))return;
      dragging = true;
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
      .catch(failed);
  });
  $("#typebox").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("#typesend").click();
  });

  // ── Voice typing & cross-device clipboard → laptop cursor ───────────────
  // Speak (or copy something on the phone) and the text lands exactly at the
  // laptop cursor in the app that has focus, through /api/pc/insert.
  async function hearOnce() {
    const plugin = window.Capacitor?.Plugins?.JarvisVoice;
    if (JN.isNative && plugin) {
      const r = await plugin.listen();
      return String(r?.text || "").trim();
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) throw new Error("Use the Jarvis Android app or Chrome to speak.");
    return await new Promise((resolve, reject) => {
      const rec = new SR();
      rec.lang = "en-IN";
      rec.interimResults = false;
      let settled = false;
      rec.onstart = () => {};
      rec.onresult = (e) => {
        settled = true;
        try { resolve(String(e.results[0][0].transcript || "").trim()); }
        catch { reject(new Error(JN.speechErrors.silent)); }
      };
      rec.onerror = (e) => {
        settled = true;
        reject(new Error(JN.speechErrors[e.error] || JN.speechErrors.service));
      };
      rec.onend = () => { if (!settled) reject(new Error(JN.speechErrors.silent)); };
      try { rec.start(); } catch (err) { reject(err); }
    });
  }
  async function insertAtLaptopCursor(text, label) {
    const msg = String(text || "").trim();
    if (!msg) return;
    toast(label || "Typing on the laptop…");
    await api("/api/pc/insert", { text: msg.slice(0, 2000) });
    toast("Typed at the laptop cursor.");
    JN.vibrate(10);
  }
  // Live partial speech results from the native recognizer, so words appear
  // on the laptop while you are still speaking.
  function onVoiceProgress(cb) {
    const p = window.Capacitor?.Plugins?.JarvisVoice;
    if (!JN.isNative || !p?.addListener) return () => {};
    let handle = null, gone = false;
    try {
      Promise.resolve(p.addListener("progress", (e) => {
        if (e?.state === "speaking" && e.text) cb(String(e.text));
      })).then((h) => { handle = h; if (gone) h?.remove?.(); }).catch(() => {});
    } catch {}
    return () => { gone = true; try { handle?.remove?.(); } catch {} };
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  $("#typemic").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (btn.dataset.busy) return;
    btn.dataset.busy = "1";
    btn.classList.add("on");
    // Partial results are streamed as deltas: only new characters are typed,
    // or a few backspaces when the recognizer revises an earlier word.
    let wanted = "", sent = "", busy = false, stopped = false, lastError = null;
    const send = (text, backspaces) =>
      api("/api/pc/insert", { text: String(text || "").slice(0, 2000), backspaces });
    const flush = async () => {
      if (busy) return;
      const next = wanted;
      if (!next || next === sent) return;
      busy = true;
      try {
        const prev = sent;
        let common = 0;
        while (common < prev.length && common < next.length && prev[common] === next[common]) common++;
        const back = prev.length - common;
        const delta = next.slice(common);
        if (back || delta) {
          await send(delta, back);
          sent = next;
          lastError = null;
        }
      } catch (err) {
        lastError = err;
      } finally {
        busy = false;
        if (!stopped && wanted !== sent) void flush();
      }
    };
    const off = onVoiceProgress((text) => {
      const next = text.trim();
      if (!next || next === wanted) return;
      wanted = next;
      if (!busy) void flush();
    });
    try {
      toast("Listening…");
      let finalText = "";
      try {
        finalText = String((await hearOnce()) || "").trim();
      } catch (err) {
        while (busy) await sleep(30);
        if (sent) {
          toast("Typed at the laptop cursor.");
          JN.vibrate(10);
          return;
        }
        throw err;
      }
      stopped = true;
      off();
      while (busy) await sleep(30);
      if (!finalText) {
        if (sent) {
          toast("Typed at the laptop cursor.");
          JN.vibrate(10);
          return;
        }
        throw new Error(JN.speechErrors.silent);
      }
      if (finalText !== sent) {
        let common = 0;
        while (common < sent.length && common < finalText.length && sent[common] === finalText[common]) common++;
        const back = sent.length - common;
        const delta = finalText.slice(common);
        if (back || delta) await send(delta, back);
      }
      toast("Typed at the laptop cursor.");
      JN.vibrate(10);
    } catch (err) {
      toast(err?.message || lastError?.message || "Voice typing failed.", true);
    } finally {
      off();
      delete btn.dataset.busy;
      btn.classList.remove("on");
    }
  });
  $("#clipinsert").addEventListener("click", async () => {
    let text = "";
    try {
      const plugin = window.Capacitor?.Plugins?.Continuity;
      if (JN.isNative && plugin?.clipboard) text = (await plugin.clipboard()).text || "";
      else text = await navigator.clipboard.readText();
    } catch (err) {
      const msg = String(err?.message || "");
      if (/copy some text|keep jarvis in front/i.test(msg)) toast(msg, true);
      else toast("Clipboard unavailable. Copy some text and allow clipboard access, then retry.", true);
      return;
    }
    if (!String(text || "").trim()) return toast("Copy some text on your phone first.", true);
    try {
      await insertAtLaptopCursor(text);
    } catch (err) {
      toast(err?.message || "Could not type at the laptop cursor.", true);
    }
  });
  $$(".keys button").forEach((b) =>
    b.addEventListener("click", () => {
      api("/api/key", { keys: b.dataset.k }).catch(failed);
      JN.vibrate(10);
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

  let reading = false;
  async function loadSys() {
    if (reading) return;
    reading = true;
    try {
      const d = await api("/api/pc/system");
      $("#stats-status").textContent = "Last minute · Updated " + new Date().toLocaleTimeString();
      $("#m-cpu").textContent = Math.round(d.cpu || 0) + "%";
      $("#m-ram").textContent = gb(d.memUsed) + " / " + gb(d.memTotal) + " GB";
      window.plotSystem(d);
      $("#m-disk").textContent = (d.diskUsedPct || 0).toFixed(0) + "%";
      bar("b-disk", d.diskUsedPct || 0);
      $("#m-temp").textContent = d.cpuTemp ? d.cpuTemp.toFixed(0) + " °C" : "Unavailable";
      bar("b-temp", d.cpuTemp || 0);
      const rate = n => n > 1048576 ? (n / 1048576).toFixed(1) + " MB/s" : (n / 1024).toFixed(1) + " KB/s";
      $("#m-net").textContent = "↓ " + rate(d.rxSec) + "   ·   ↑ " + rate(d.txSec);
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
    } catch (e) {
      $("#stats-status").textContent = e.message + " Retrying…";
    } finally { reading = false; }
  }

  function setVol(level) {
    api("/api/volume", { level: Math.max(0, Math.min(100, level)) })
      .then((d) => {
        if (d && d.after != null) $("#vol").value = d.after;
        toast("Volume set to " + Math.round(d.after ?? level) + "%");
      })
      .catch(failed);
  }
  $("#vol").addEventListener("change", (e) => setVol(Number(e.target.value)));
  $("#volup").addEventListener("click", () => setVol(Number($("#vol").value) + 10));
  $("#voldown").addEventListener("click", () => setVol(Number($("#vol").value) - 10));
  $$("#views .row .btn[data-a]").forEach((b) =>
    b.addEventListener("click", () => {
      api("/api/media", { action: b.dataset.a })
        .then(() => JN.vibrate(10))
        .catch(failed);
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
        b.textContent = a.label;
        b.addEventListener("click", () => {
          b.classList.add("on");
          setTimeout(() => b.classList.remove("on"), 700);
          api("/api/apps", { id: a.id }).then(() => toast(a.label + " launched")).catch(failed);
        });
        box.appendChild(b);
      });
      appsLoaded = true;
    } catch (e) {
      $("#apps").textContent = e.message;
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
            .catch(failed);
        });
        box.appendChild(row);
      });
    } catch (e) {
      $("#tasks").textContent = e.message;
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
      .catch(failed);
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
        row.addEventListener("click", () => continuity.file([f.folder, f.name]));
        box.appendChild(row);
      });
    } catch (e) {
      box.textContent = e.message;
    }
  }

  $("#pdf").addEventListener("click", () => continuity.latest());
  $("#browse-files").addEventListener("click", () => continuity.files());

  $("#audio-live").addEventListener("click", async () => {
    if (S.audio) {
      S.audio.pause();
      S.audio = null;
      $("#audio-live").textContent = "LAPTOP AUDIO";
      $("#audio-live").classList.remove("on");
      return;
    }
    try { await JN.checkLink(); } catch (e) { return connectionError(e); }
    const token = JN.token ? "&token=" + encodeURIComponent(JN.token) : "";
    const a = new Audio(JN.url("/api/pc/audio/stream?t=" + Date.now() + token));
    a.onerror = () => {
      S.audio = null;
      $("#audio-live").textContent = "Laptop audio";
      $("#audio-live").classList.remove("on");
      toast("Couldn’t play laptop audio. Enable Stereo Mix in Windows Sound → Recording and check Wi-Fi.", true);
    };
    a.play()
      .then(() => {
        S.audio = a;
        $("#audio-live").textContent = "STOP AUDIO";
        $("#audio-live").classList.add("on");
      })
      .catch(() => toast("No laptop audio. Enable Stereo Mix in Windows Sound → Recording, then retry.", true));
  });

  function confirmPower(action) {
    const label = action.toUpperCase();
    if (action === "shutdown" || action === "restart") {
      if (!window.confirm(label + " the laptop in 20 seconds?")) return;
    }
    if (["lock", "sleep"].includes(action) && !window.confirm(label + " the laptop?")) return;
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
    if (JN.hasPlugin) window.Capacitor.Plugins.Continuity?.link({ enabled:false });
    if (JN.hasPlugin) window.Capacitor.Plugins.JarvisNative.session({ unlocked: false });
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
      ? "Use your phone’s biometrics or device lock."
      : "Use a PIN in this browser.";
    $("#beacon").setAttribute("aria-pressed", S.beacon);
    $("#secswitch").setAttribute("aria-pressed", S.sec);
  }

  async function toggleBeacon() {
    S.beacon = !S.beacon;
    paintSettings();
    clearInterval(S.beaconTimer);
    if (!S.beacon) {
      api("/api/beacon", undefined, { method: "DELETE" }).catch(failed);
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
      }).catch(failed);
    post();
    S.beaconTimer = setInterval(post, 6000);
  }

  async function loadDeck() {
    $("#tasks").textContent = "Loading tasks…";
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
    if (ack) api("/api/ping/ack", {}).catch(failed);
  }
  $("#ping-stop").addEventListener("click", () => stopRing(true));

  async function pollPing() {
    if (polling) return;
    try {
      polling = true;
      const d = await api("/api/ping");
      if ($("#alert").classList.contains("on")) await boot();
      if (d && d.ringing && !$("#ping").classList.contains("on")) startRing();
      if (d && !d.ringing && $("#ping").classList.contains("on")) stopRing(false);
    } catch (e) {
      connectionError(e);
    } finally { polling = false; }
  }

  let polling = false;
  let checking = false;
  let retryTimer;
  function connectionError(err) {
    pointer.enable(false);
    const rejected = err.status === 401 || err.status === 403;
    $("#dot").classList.add("bad");
    const searching = JN.isNative && JN.token && !rejected;
    $("#link").textContent = rejected ? "Pair again" : searching ? "Reconnecting…" : "Offline";
    $("#alert-title").textContent = rejected ? "Pairing expired" : searching ? "Looking for your laptop" : "Laptop disconnected";
    $("#alert-detail").textContent = rejected
      ? "Open Phone Remote on your laptop for a new code, then pair again."
      : searching ? "Leave Jarvis running on the laptop. Join its Wi-Fi or connect Tailscale on both devices. Retrying automatically. Pair again only if you removed this phone."
      : "No reply from " + (JN.base || location.host) + ". Start Jarvis and check Wi-Fi.";
    $("#alert").classList.add("on");
    if (!retryTimer && !gate.classList.contains("on")) {
      retryTimer = setInterval(boot, 6000);
      if (searching && !err.discovery) setTimeout(() => boot(true), 250);
    }
  }
  $("#alert-retry").onclick = () => boot(true);
  window.addEventListener("online", () => boot(true));
  window.addEventListener("jarvis:reconnected", () => {
    $("#address").textContent = JN.base;
    if (!checking) setTimeout(boot, 0);
  });
  $("#alert-pair").onclick = () => {
    if (!JN.isNative) return toast("Open Phone Remote on your laptop and scan its new QR code.", true);
    $("#repair").click();
  };

  async function boot(force = false) {
    if (checking || gate.classList.contains("on")) return;
    checking = true;
    $("#alert-retry").disabled = true;
    $("#alert-retry").textContent = "Checking…";
    try {
      if (force) await JN.checkLink(true);
      const d = await api("/api/info");
      if (d.app !== "jarvis-remote") throw new Error("Unexpected server");
      $("#device").textContent = d.host || "Laptop";
      $("#address").textContent = JN.base || location.host;
      $("#foot").textContent = (d.host || "Laptop") + " · " + (d.ip || "?");
      $("#link").textContent = /^http:\/\/100\./.test(JN.base) ? "Connected · VPN" : "Connected";
      $("#dot").classList.remove("bad");
      $("#alert").classList.remove("on");
      clearInterval(retryTimer);
      retryTimer = null;
      clearInterval(S.pingTimer);
      S.pingTimer = setInterval(pollPing, 2200);
      onTab();
    } catch (e) {
      connectionError(e);
    } finally {
      checking = false;
      $("#alert-retry").disabled = false;
      $("#alert-retry").textContent = "Retry";
    }
  }
  let shortcut;
  function runShortcut() {
    if (!shortcut || document.hidden || gate.classList.contains("on")) return;
    const target = shortcut;
    shortcut = null;
    if (target === "continuity") return continuity.open();
    if (target.startsWith("inbox:")) return continuity.inbox(target.slice(6));
    if (target.startsWith("plan:")) return continuity.plan(target.slice(5));
    if (target.startsWith("files:")) {
      const { parts, query, kind } = JSON.parse(target.slice(6));
      return continuity.files(parts, query,kind);
    }
    if (target === "voice") {
      tabs[0].click();
      if (!document.body.classList.contains("recording")) $("#mic").click();
    } else if (["touch", "view", "sys"].includes(target)) {
      $('[data-tab="' + target + '"]').click();
      if (target === "view" && !S.streamOn) live.start();
    }
  }
  let awayAt;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      awayAt = Date.now();
      voice.cancel();
      releaseDrag();
      pointer.enable(false);
      if (S.streamOn) live.pause();
      clearInterval(S.sysTimer);
    } else if (!gate.classList.contains("on")) {
      if (awayAt && document.activeElement!==sayEl) voice.greet(Date.now()-awayAt < 120000 ? "back" : "");
      awayAt = 0;
      onTab();
      runShortcut();
      if (JN.isNative || $("#alert").classList.contains("on")) boot(true);
    }
  });

  let ready = false;
  continuity = window.mountContinuity({
    phone:true,
    onClose:()=>voice.greet("handoff"),
    unlocked: () => ready && !gate.classList.contains("on"),
    conversation: () => $$("#log .msg:not(.sys):not(.typing)").slice(-16).map(el => ({
      role: el.classList.contains("u") ? "user" : "assistant",
      content: el.querySelector(".body").textContent,
    })),
    restore: async item => {
      if (pendingCommands) throw Error("Wait for Jarvis to finish the current request.");
      const data=await api("/api/pc/history",{id:item.id});
      logEl.replaceChildren();
      for (const m of data.messages) addMsg(m.role==="user"?"u":"j",m.content);
      tabs[0].click();
      document.body.classList.add("chat");
      scrollLog();
    },
  });
  $("#continuity").onclick=continuity.open;
  ready=true;

  // ── Automatic clipboard sync with the laptop ───────────────────────────
  // While Jarvis is open on the phone and sync is On, a new copy on either
  // device (text or image) is written to the other device's normal clipboard,
  // so Paste works directly. Off keeps both clipboards completely separate.
  const CLIP_SYNC_KEY = "jarvis.clipSync";
  let clipSyncOn = localStorage.getItem(CLIP_SYNC_KEY) !== "off";
  let clipSyncBusy = false;
  let clipSyncReset = true;
  const clipSyncBtn = $("#clipsync");
  function renderClipSync() {
    if (!clipSyncBtn) return;
    clipSyncBtn.textContent = "Auto clipboard sync: " + (clipSyncOn ? "On" : "Off");
    clipSyncBtn.setAttribute("aria-pressed", String(clipSyncOn));
    clipSyncBtn.classList.toggle("accent", clipSyncOn);
  }
  async function syncClipboard() {
    if (!clipSyncOn || clipSyncBusy || document.hidden || gate.classList.contains("on") || !JN.isNative || !JN.token || !JN.base) return;
    const plugin = window.Capacitor?.Plugins?.Continuity;
    if (!plugin?.clipboard) return;
    clipSyncBusy = true;
    const reset = clipSyncReset;
    try {
      let clip = { kind: "none", data: "", mime: "" };
      try {
        const r = await plugin.clipboard();
        if (typeof r?.image === "string" && r.image) {
          clip = { kind: "image", data: r.image, mime: String(r.mime || "image/png") };
        } else {
          const text = String(r?.text ?? r?.value ?? "");
          if (text) clip = { kind: "text", data: text, mime: "" };
        }
      } catch { return; }
      const result = await api("/api/pc/clipboard-sync", {
        kind: clip.kind, data: clip.data, mime: clip.mime, reset,
      }).catch(() => null);
      if (!result) return;
      if (reset) clipSyncReset = false;
      if (result.set && result.kind === "image" && result.data) {
        try { await plugin.clipboard({ image: result.data, mime: result.mime || "image/png" }); } catch {}
      } else if (result.set && result.kind === "text" && result.data) {
        try { await plugin.clipboard({ text: result.data }); } catch {}
      }
    } finally {
      clipSyncBusy = false;
    }
  }
  function setClipSync(on, quiet) {
    clipSyncOn = !!on;
    localStorage.setItem(CLIP_SYNC_KEY, clipSyncOn ? "on" : "off");
    clipSyncReset = true;
    renderClipSync();
    if (!quiet) toast(clipSyncOn ? "Clipboard sync on. New copies share to the other device." : "Clipboard sync off. Copy and paste stay on this device.");
    if (clipSyncOn) setTimeout(syncClipboard, 0);
  }
  clipSyncBtn?.addEventListener("click", () => setClipSync(!clipSyncOn));
  renderClipSync();
  setInterval(syncClipboard, 250);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !gate.classList.contains("on")) setTimeout(syncClipboard, 150);
  });
  window.addEventListener("focus", () => {
    if (!gate.classList.contains("on")) setTimeout(syncClipboard, 150);
  });

  (function init() {
    if (JN.isNative && !JN.base) {
      gate.classList.add("on");
      document.body.classList.add("locked");
      gateSetup.hidden = false;
      $("#gate-btn").style.display = "none";
      gateHint.textContent = "Pair your laptop";
      $("#pairhost").value = (localStorage.getItem("jarvis.lastHost") || "").replace(/^https?:\/\//, "");
      return;
    }
    if (S.sec) return showGate(JN.hasPin(), JN.hasPlugin ? "Tap to unlock" : JN.hasPin() ? "Enter your PIN" : "Tap to set a PIN");
    openApp();
  })();
  if (JN.hasPlugin) {
    const native = window.Capacitor.Plugins.JarvisNative;
    native.addListener("shortcut", event => {
      shortcut = event.target;
      if (!gateSetup.hidden) {
        shortcut = null;
        return;
      }
      if (gate.classList.contains("on")) gateHint.textContent = "Unlock to " + (shortcut === "voice" ? "speak" : "open controls");
      runShortcut();
    });
    $("#widgets").hidden = false;
    $$("#widgets button").forEach(b => b.onclick = async () => {
      const result = await native.pinWidget({ type: b.dataset.widget }).catch(() => null);
      if (!result?.ok) toast("Long-press your home screen, choose Widgets and search for Jarvis.", true);
    });
  }
})();
