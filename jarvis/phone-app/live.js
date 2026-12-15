// Decode the broker's multipart JPEG stream ourselves. Android WebView can
// fetch it, but doesn't reliably animate a multipart <img>.
window.setupLive = function ({ $, $$, JN, S, api, toast, connectionError, pointer, releaseDrag }) {
  const img = $("#stream");
  const wrap = $("#stream-wrap");
  const status = $("#stream-tag");
  const issue = $("#stream-error");
  const toggle = $("#stream-toggle");
  const res = $("#stream-res");
  let active, url, lastFrame = 0, frames = 0, measuredAt = 0, speed = "";
  function fresh(){
    return S.streamOn && lastFrame>0 && performance.now()-lastFrame<1200 && desk.connected();
  }
  const desk=window.jarvisDesktop({$,JN,api,toast,wrap,img,start,pause,S,badge,res,issue,pointer,fresh,releaseDrag,
    mark:()=>{lastFrame=performance.now()}});

  function badge(text, live = false) {
    status.textContent = text;
    status.classList.toggle("live", live);
    $("#screen-prompt").textContent = text === "Connecting" ? "Waiting for the first frame…" : "See your laptop screen here";
  }

  function clearPicture() {
    releaseDrag();
    img.removeAttribute("src");
    wrap.classList.remove("ready", "expanded");
    if (url) URL.revokeObjectURL(url);
    url = null;
    res.textContent = "";
  }

  function pause(clear = false) {
    releaseDrag();
    desk.stop();
    active?.abort();
    active = null;
    S.streamOn = false;
    lastFrame = 0;
    wrap.classList.remove("expanded");
    badge("Paused");
    if (clear) {
      S.streamWant = false;
      toggle.textContent = "Start live view";
      issue.hidden = true;
      clearPicture();
      badge("Idle");
    }
  }

  async function display(blob, ctrl, mode) {
    if (ctrl.signal.aborted) return;
    const next = URL.createObjectURL(blob);
    const frame = new Image();
    frame.src = next;
    try {
      await frame.decode();
      if (ctrl.signal.aborted) return;
      img.src = next;
      if (url) URL.revokeObjectURL(url);
      url = next;
      wrap.classList.add("ready");
      lastFrame = performance.now();
      frames++;
      if (lastFrame - measuredAt >= 1000) {
        speed = " · " + Math.round(frames * 1000 / (lastFrame - measuredAt)) + " FPS";
        frames = 0;
        measuredAt = lastFrame;
      }
      badge(mode, mode !== "Snapshot");
      res.textContent = frame.naturalWidth + " × " + frame.naturalHeight +
        (mode === "Low speed" ? " · Reconnecting" : mode === "Snapshot" ? " · Frozen" : speed);
      issue.hidden = true;
    } finally {
      if (next !== url) URL.revokeObjectURL(next);
    }
  }

  async function request(path, ctrl) {
    await JN.checkLink?.();
    const response = await fetch(JN.url("/api/pc/" + path), {
      signal: ctrl.signal, headers: JN.headers(), cache: "no-store",
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw Object.assign(new Error(body.error || "capture failed"), { status: response.status });
    }
    return response;
  }

  async function play(ctrl) {
    const r = await request("stream?w=1280&fps=" + S.fps, ctrl);
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    // The broker sends a Content-Length with each frame. Respect it even
    // when the WebView splits headers or combines several frames in a chunk.
    const bytes = new Uint8Array(4 * 1024 * 1024);
    let used = 0, length = 0, start = 0;
    while (!ctrl.signal.aborted) {
      const { done, value } = await reader.read();
      if (done) throw new Error("ended");
      bytes.set(value, used);
      used += value.length;
      let latest;
      while (used) {
        if (!length) {
          const header = decoder.decode(bytes.subarray(0, Math.min(used, 512)));
          const end = header.indexOf("\r\n\r\n");
          if (end < 0 && used < 512) break;
          length = Number(/Content-Length: *(\d+)/i.exec(header.slice(0, end))?.[1]);
          start = end + 4;
          if (end < 0 || !length || start + length > bytes.length) throw new Error("invalid");
        }
        if (used < start + length) break;
        latest = new Blob([bytes.subarray(start, start + length)], { type: "image/jpeg" });
        bytes.copyWithin(0, start + length, used);
        used -= start + length;
        start = length = 0;
      }
      if (latest) await display(latest, ctrl, "Live");
    }
  }

  function explain(err) {
    if (err.status === 403 || err.status === 401) {
      connectionError(err);
      return "Access expired. Pair this phone again in Phone Remote.";
    }
    if (/ffmpeg missing/i.test(err.message)) return "FFmpeg is missing. Install FFmpeg on the laptop, add it to PATH and restart Jarvis.";
    if (err.status >= 500) return "Windows couldn’t capture the screen. Unlock the laptop, close any Windows permission prompt and retry.";
    if (err.name === "EncodingError") return "The picture couldn’t be decoded. Try a snapshot or switch to 4 FPS.";
    return "No picture received. Check Wi-Fi or Tailscale on both devices, then retry Live View.";
  }

  async function start(snapshot = false, fallback = false,compat=false) {
    pause();
    S.streamWant = !snapshot;
    S.streamOn = true;
    const ctrl = active = new AbortController();
    toggle.textContent = "Stop";
    issue.hidden = true;
    badge("Connecting");
    if (!fallback) clearPicture();
    res.textContent = fallback ? "Stream interrupted. Trying single frames…" : "";
    const started = performance.now();
    measuredAt = started;
    frames = 0;
    speed = "";
    if(!snapshot && !fallback && !compat && desk.enabled()){
      try { return await desk.play(ctrl,()=>{if(active===ctrl)start(false,false,true)}); }
      catch { if(active!==ctrl||ctrl.signal.aborted)return; return start(false,false,true); }
    }
    if(compat) {
      issue.hidden=false;
      issue.textContent="WebRTC unavailable. Streaming in compatibility mode. Select Auto to retry.";
      $("#quality").value="jpeg";
    }
    desk.compat();
    // Abort stalled reads as well as connections that never return headers.
    let stalled = false;
    const watchdog = setInterval(() => {
      const delay = performance.now() - (lastFrame || started);
      if (lastFrame && delay > 1400) {
        badge("Reconnecting");
        clearPicture();
        res.textContent = "Waiting for fresh video…";
      }
      if (delay > (lastFrame ? 2500 : 6500)) {
        stalled = true;
        ctrl.abort();
      }
    }, 500);
    try {
      if (!snapshot && !fallback) return await play(ctrl);
      do {
        const r = await request("frame", ctrl);
        await display(await r.blob(), ctrl, snapshot ? "Snapshot" : "Low speed");
        if (ctrl.signal.aborted) return;
        if (snapshot) {
          S.streamOn = false;
          toggle.textContent = "Start live view";
          return;
        }
        if (performance.now() - started > 5000) return start();
        await new Promise(resolve => setTimeout(resolve, 1000 / S.fps));
      } while (!ctrl.signal.aborted);
    } catch (err) {
      if (active !== ctrl || (ctrl.signal.aborted && !stalled)) return;
      ctrl.abort();
      if (!fallback && !snapshot && ![401, 403].includes(err.status)) return start(false, true);
      pause(true);
      badge("No signal");
      toggle.textContent = "Retry live view";
      issue.textContent = explain(err);
      issue.hidden = false;
    } finally {
      clearInterval(watchdog);
    }
  }

  toggle.onclick = () => S.streamOn ? pause(true) : start();
  $("#shot").onclick = () => start(true);
  $("#expand").onclick = () => {
    const expanded = wrap.classList.toggle("expanded");
    desk.expand(expanded);
    $("#expand").setAttribute("aria-label", expanded ? "Exit full screen" : "Expand live view");
  };
  $("#tapmode").onclick = e => {
    S.tapMode = !S.tapMode;
    e.currentTarget.classList.toggle("on", S.tapMode);
    e.currentTarget.setAttribute("aria-pressed", S.tapMode);
  };

  let tapGeneration;
  wrap.addEventListener("pointerdown",()=>{
    tapGeneration=fresh()&&pointer.ready()?pointer.generation():null;
  },true);
  wrap.addEventListener("pointercancel",()=>{tapGeneration=null},true);
  img.onclick = $("#rtc-screen").onclick = e => {
    if(desk.suppressClick())return;
    if (!S.tapMode) return;
    if (!fresh() || tapGeneration!==pointer.generation() || !pointer.ready()) {
      return toast("Start live view and wait for a fresh picture before clicking.", true);
    }
    const el=e.currentTarget,r = el.getBoundingClientRect();
    const width=el.videoWidth||el.naturalWidth,height=el.videoHeight||el.naturalHeight;
    const scale = Math.min(r.width / width, r.height / height);
    const nx = (e.clientX - r.left - r.width / 2) / (width * scale) + 0.5;
    const ny = (e.clientY - r.top - r.height / 2) / (height * scale) + 0.5;
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
    if(pointer.send("tap",{nx,ny,session:desk.session()}))JN.vibrate(12);
  };
  $$("#fps-seg button").forEach(b => b.onclick = () => {
    S.fps = Number(b.dataset.fps);
    $$("#fps-seg button").forEach(x => x.classList.toggle("on", x === b));
    if (S.streamWant) start();
  });
  return { start, pause, fresh };
};
