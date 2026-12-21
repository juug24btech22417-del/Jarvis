// One foreground utterance. No persistent microphone or background service.
(() => {
  const $ = s => document.querySelector(s);
  const JN = window.JarvisNative;
  const { JarvisNative: native, JarvisVoice: mic } = window.Capacitor.Plugins;
  const api = JN.createApi();
  const orb = window.createJarvisOrb($("#orb-button canvas"));
  const beam = window.createVoiceBeam?.($("#voice-beam"));
  const form = $("form");
  let closed = false, listening = false, timer;
  function show(mode, heading, text, action, run) {
    document.body.dataset.orb = mode;
    beam?.state(mode === "listening" || mode === "thinking" ? mode : "idle");
    orb?.wake();
    $("strong").textContent = heading;
    $("p").textContent = text;
    $("footer").hidden = !action;
    $("#action").textContent = action || "";
    $("#action").onclick = run || null;
  }
  function close(live = false, shortcut = "view") {
    if (closed) return;
    closed = true;
    beam?.state("idle");
    clearTimeout(timer);
    if (listening) mic.stop({ cancel: true });
    native.dismissWidget({ live, shortcut });
  }
  $("#close").onclick = () => close();
  document.body.onclick = e => { if (e.target === document.body) close(); };
  $("#orb-button").onclick = () => { if (listening) mic.stop({ cancel: false }); };

  function done(text) {
    show("done", "Jarvis", text);
    timer = setTimeout(() => close(), Math.min(18000, Math.max(3600, text.length * 65)));
  }
  async function submit(text, power) {
    if (closed) return;
    show("thinking", "Thinking…", text);
    try {
      const d = power ? await api("/api/pc/power", { action: power })
        : await api("/api/pc/command", { text, target: localStorage.getItem("jarvis.phone.target") === "remote" ? "remote" : "orb" });
      if (closed) return;
      if (d.view === "view") return close(true);
      if (d.view === "plan") return close(true,"plan:"+d.plan);
      if (d.view === "files") return close(true, "files:" + JSON.stringify({parts:d.parts,query:d.query,kind:d.kind}));
      if (d.handoff || d.view === "continuity") return close(true,"continuity");
      if (["lock", "sleep", "shutdown", "restart"].includes(d.power)) {
        const label = { lock: "Lock", sleep: "Sleep", shutdown: "Shut down", restart: "Restart" }[d.power];
        show("idle", "Confirm on this phone", label + " the laptop?", label, () => submit(label, d.power));
        return;
      }
      const reply = d.reply || d.message;
      if (d.problem) return show("error","Check your laptop",reply || "Check the desktop Orb before retrying.");
      if (reply && reply !== "(no reply)") done(reply);
      else show("error", "Check your laptop", "No response received. Check Jarvis before repeating this command.");
    } catch (e) {
      show("error", "Couldn’t complete command", e.message);
    }
  }

  mic.addListener("level", e => {
    if (!listening || closed) return;
    orb?.level(e.level);
    beam?.level(e.level);
  });
  mic.addListener("progress", e => {
    if (!listening || closed) return;
    const processing = e.state === "processing";
    show(processing ? "thinking" : "listening", processing ? "Transcribing…" : "Listening…",
      e.text || (processing ? "One moment" : "Speak now"));
  });
  async function listen() {
    if (closed || listening) return;
    form.hidden = true;
    listening = true;
    show("connecting", "Jarvis", "Starting mic…");
    try {
      const { text } = await mic.listen();
      if (!text?.trim()) throw new Error("silent");
      if (closed || document.hidden) return;
      listening = false;
      JN.vibrate(15);
      await submit(text.trim());
    } catch (e) {
      if (closed || e.message === "cancel") return close();
      show("error", "Microphone", JN.speechErrors[e.message] || JN.speechErrors.service, "Try again", listen);
    } finally { listening = false; }
  }

  async function unlock() {
    if (!JN.base || !JN.token) return show("error", "Pair your laptop", "Open Jarvis and enter the code from Phone Remote.");
    if (localStorage.getItem("jarvis.sec") === "0" || (await native.session()).ok) return listen();
    show("idle", "Jarvis is locked", "Unlock to speak");
    if ((await JN.unlock()).ok) return authorize();
    form.hidden = !JN.hasPin();
    show("idle", "Jarvis is locked", form.hidden ? "Unlock to speak" : "Enter your Jarvis PIN", "Use fingerprint", unlock);
  }
  async function authorize() {
    if (closed) return;
    await native.session({ unlocked: true });
    listen();
  }
  form.onsubmit = e => {
    e.preventDefault();
    const ok = JN.checkPin($("input").value.trim());
    $("input").value = "";
    if (ok) authorize();
    else $("p").textContent = "Incorrect PIN. Please try again.";
  };
  unlock();
})();
