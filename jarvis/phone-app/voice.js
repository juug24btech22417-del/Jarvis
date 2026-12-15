window.setupVoice = function ({ $, JN, sayEl, onCommand, busy }) {
  const plugin = window.Capacitor?.Plugins?.JarvisVoice;
  const mic = $("#mic");
  const feedback = $("#voice-feedback");
  const canvas = $("#orb");
  window.createJarvisOrb($(".gate-art"), "done");
  const orb = window.createJarvisOrb(canvas);
  const beam = window.createVoiceBeam?.($("#voice-beam"));
  let spokenPending = 0;
  if (!orb) canvas.hidden = true;
  const hint = $("#voice-hint");
  const title = $("#voice-title");
  const greeting = window.createGreetings(title, $("#greeting-name"));
  function greet(context) {
    if(session || document.body.matches(".chat,.remote,.recording"))return;
    greeting.next(context);
    if(context && !matchMedia("(prefers-reduced-motion: reduce)").matches){
      title.animate([{opacity:0,transform:"translateY(7px)"},{opacity:1,transform:"none"}],
        {duration:390,easing:"cubic-bezier(.2,.85,.22,1)"});
    }
  }
  let settle;
  function state(mode) {
    clearTimeout(settle);
    document.body.dataset.orb = mode;
    beam?.state(mode === "listening" ? mode : spokenPending ? "thinking" : "idle");
    orb?.wake();
    hint.textContent = ({ thinking: "Thinking…", done: "Done", error: "Needs attention" })[mode] || "Jarvis";
    greeting.paint();
    if (mode === "done" || mode === "error") settle = setTimeout(() => state("idle"), 2400);
  }
  // Keep the same orb moving between the welcome and conversation layouts.
  function transition(change) {
    const before = mic.getBoundingClientRect();
    change();
    if (!before.width || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const after = mic.getBoundingClientRect();
    if (!after.width) return;
    const y = before.top + before.height / 2 - after.top - after.height / 2;
    mic.animate([
      { transform: "translateY(" + y + "px) scale(" + before.width / after.width + ")" },
      { transform: "none" },
    ], { duration: 540, easing: "cubic-bezier(.22,1,.32,1)" });
  }
  state("idle");
  const errors = JN.speechErrors;
  let session, browser;
  function message(text, error = false) {
    feedback.hidden = !text;
    feedback.classList.toggle("error", error);
    feedback.textContent = text;
  }
  function progress({ state, text }) {
    if (!session) return;
    const label = { starting: "Starting mic…", listening: "Listening…", speaking: "Listening…", processing: "Transcribing…" }[state];
    title.removeAttribute("data-greeting");
    title.style.removeProperty("font-size");
    title.textContent = label;
    if (state === "processing") beam?.state("thinking");
    hint.textContent = text || "Tap again to finish";
    if (document.body.classList.contains("chat")) hint.textContent = text || label;
  }
  plugin?.addListener("progress", progress);
  plugin?.addListener("level", ({ level }) => {
    if (!session) return;
    orb?.level(level);
    beam?.level(level);
  });
  function webListen() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR || !window.isSecureContext) throw new Error("web");
    return new Promise((resolve, reject) => {
      const rec = browser = new SR();
      rec.lang = "en-IN";
      rec.onstart = () => progress({ state: "listening" });
      rec.onresult = e => resolve({ text: e.results[0][0].transcript });
      rec.onerror = e => reject(new Error(({ "not-allowed": "webPermission", "no-speech": "silent", "audio-capture": "audio" })[e.error] || e.error));
      rec.onend = () => reject(new Error("silent"));
      rec.start();
    });
  }
  function reset() {
    session = browser = null;
    $("#voice-cancel").hidden = true;
    document.body.classList.remove("recording");
    mic.setAttribute("aria-pressed", "false");
    state(busy() ? "thinking" : "idle");
  }
  function cancel() {
    if (!session) return;
    if (JN.isNative) plugin?.stop({ cancel: true });
    else browser?.abort();
    transition(reset);
    message("");
  }
  async function listen() {
    if (session) {
      if (JN.isNative) await plugin?.stop({ cancel: false });
      else browser?.stop();
      return;
    }
    sayEl.blur();
    const current = session = {};
    state("listening");
    transition(() => {
      $("#voice-cancel").hidden = false;
      message("");
      document.body.classList.add("recording");
      mic.setAttribute("aria-pressed", "true");
      progress({ state: "starting" });
    });
    try {
      if (JN.isNative && !plugin) throw new Error("unavailable");
      const result = await (JN.isNative ? plugin.listen() : webListen());
      if (session !== current) return;
      if (!result?.text?.trim()) throw new Error("silent");
      spokenPending++;
      transition(() => {
        reset();
        onCommand(result.text.trim()).finally(() => {
          spokenPending--;
          if (!session && !spokenPending) beam?.state("idle");
        });
      });
      JN.vibrate(15);
    } catch (err) {
      if (current !== session || err.message === "cancel") return;
      message(err.message === "web" ? "Use the Android app or open this page in Chrome over HTTPS for voice commands."
        : err.message === "webPermission" ? "Allow microphone access in your browser’s site settings, then retry."
        : errors[err.message] || errors.service, true);
    } finally {
      if (current === session) reset();
    }
  }
  $("#voice-cancel").onclick = cancel;
  mic.onclick = $("#voice-small").onclick = listen;
  sayEl.oninput = () => { cancel(); message(""); };
  return { cancel, state, transition, greet, clear: () => message("") };
};
