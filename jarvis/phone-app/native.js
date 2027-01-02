/* Native bridge.
   Inside the APK this talks to the JarvisNative Capacitor plugin.
   In a browser it degrades to Web APIs and a PIN. Nothing here pretends:
   each function reports which mode it used. */
(function () {
  const cap = window.Capacitor;
  const isNative = !!(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
  const plugin = cap && cap.Plugins ? cap.Plugins.JarvisNative || null : null;

  function hash(s) {
    // Small non-crypto hash. The PIN is a gate on a paired device, not a secret store.
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return h.toString(16);
  }

  const JN = {
    isNative,
    hasPlugin: !!plugin,
    mode: plugin ? "native" : "web",

    get base() {
      return isNative ? localStorage.getItem("jarvis.base") || "" : "";
    },
    set base(v) {
      localStorage.setItem("jarvis.base", String(v || "").replace(/\/+$/, ""));
    },
    get token() {
      return localStorage.getItem("jarvis.token") || "";
    },
    set token(v) {
      localStorage.setItem("jarvis.token", String(v || ""));
    },

    url(path) {
      return this.base + path;
    },

    headers() {
      const h = {};
      if (this.token) h["Authorization"] = "Bearer " + this.token;
      return h;
    },

    /* ── Unlock ──────────────────────────────────────────────── */
    hasPin() {
      return !!localStorage.getItem("jarvis.pin");
    },
    setPin(pin) {
      localStorage.setItem("jarvis.pin", hash(pin));
    },
    checkPin(pin) {
      return hash(pin) === localStorage.getItem("jarvis.pin");
    },

    async unlock() {
      if (plugin && plugin.authenticate) {
        try {
          const r = await plugin.authenticate({ title: "Unlock J.A.R.V.I.S." });
          return { ok: !!(r && r.ok), mode: "biometric" };
        } catch (e) {
          return { ok: false, mode: "biometric", error: String(e && e.message ? e.message : e) };
        }
      }
      // Browser: WebAuthn needs a secure context (https or localhost).
      if (window.isSecureContext && navigator.credentials && this.hasPin()) {
        try {
          const available =
            window.PublicKeyCredential &&
            (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
          if (available) {
            const id = localStorage.getItem("jarvis.cred");
            if (id) {
              const raw = Uint8Array.from(atob(id), (c) => c.charCodeAt(0));
              const ok = await navigator.credentials.get({
                publicKey: {
                  challenge: crypto.getRandomValues(new Uint8Array(32)),
                  allowCredentials: [{ id: raw, type: "public-key" }],
                  userVerification: "required",
                  timeout: 30000,
                },
              });
              if (ok) return { ok: true, mode: "biometric" };
            }
          }
        } catch (e) {
          /* fall through to PIN */
        }
      }
      return { ok: false, mode: "pin" };
    },

    async enrollBiometric(name) {
      if (plugin && plugin.enroll) return plugin.enroll({ name: String(name || "Boss") });
      if (!(window.isSecureContext && navigator.credentials)) return { ok: false };
      try {
        const cred = await navigator.credentials.create({
          publicKey: {
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            rp: { name: "J.A.R.V.I.S.", id: location.hostname },
            user: {
              id: crypto.getRandomValues(new Uint8Array(16)),
              name: String(name || "boss"),
              displayName: String(name || "Boss"),
            },
            pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
            authenticatorSelection: {
              authenticatorAttachment: "platform",
              userVerification: "required",
              residentKey: "preferred",
            },
            timeout: 60000,
          },
        });
        if (!cred || !cred.rawId) return { ok: false };
        const bytes = new Uint8Array(cred.rawId);
        localStorage.setItem("jarvis.cred", btoa(String.fromCharCode(...bytes)));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) };
      }
    },

    /* ── Ring (find my phone) ────────────────────────────────── */
    ringStart() {
      if (plugin && plugin.ringStart) plugin.ringStart().catch(() => {});
      this._webRing(true);
      if (navigator.vibrate) {
        navigator.vibrate([600, 350, 600, 350, 600]);
        this._vib = setInterval(() => navigator.vibrate([600, 350, 600, 350, 600]), 2600);
      }
      if (navigator.wakeLock && !this._lock) {
        navigator.wakeLock.request("screen").then((l) => (this._lock = l)).catch(() => {});
      }
    },

    ringStop() {
      if (plugin && plugin.ringStop) plugin.ringStop().catch(() => {});
      this._webRing(false);
      if (navigator.vibrate) navigator.vibrate(0);
      clearInterval(this._vib);
      if (this._lock) { try { this._lock.release(); } catch (e) {} this._lock = null; }
    },

    _webRing(on) {
      if (!on) {
        clearInterval(this._ringTimer);
        if (this._ac) { try { this._ac.close(); } catch (e) {} this._ac = null; }
        return;
      }
      if (this._ac) return;
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        const ac = new Ctx();
        this._ac = ac;
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = "sine";
        osc.frequency.value = 1046;
        gain.gain.value = 0.0001;
        osc.connect(gain).connect(ac.destination);
        osc.start();
        const beep = () => {
          const t = ac.currentTime;
          gain.gain.cancelScheduledValues(t);
          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(0.16, t + 0.03);
          gain.gain.setValueAtTime(0.16, t + 0.32);
          gain.gain.linearRampToValueAtTime(0.0001, t + 0.4);
        };
        beep();
        this._ringTimer = setInterval(beep, 760);
      } catch (e) {
        /* audio blocked until the user touches the page */
      }
    },

    vibrate(ms) {
      if (navigator.vibrate) navigator.vibrate(ms || 18);
    },
  };

  JN.speechErrors = {
    permission: "Microphone permission is off. Open Settings → Apps → Jarvis → Permissions → Microphone and allow access while using the app.",
    silent: "I didn’t hear a command. Check that mic access is on, then tap the mic and speak after it says Listening.",
    audio: "Microphone unavailable. Turn on mic access in Quick Settings and close any call or recorder using it.",
    network: "Speech recognition couldn’t connect. Check your internet connection or install offline speech for English (India).",
    busy: "Speech recognition is busy. Close other voice apps and tap the mic again.",
    language: "English (India) is unavailable. Download it in Android speech settings and retry.",
    timeout: "Speech recognition timed out. Check your connection and try a shorter command.",
    unavailable: "No speech service found. Enable Speech Recognition & Synthesis in Android settings or type a command.",
    service: "Speech recognition stopped. Check the Android speech service, then tap the mic to retry or type a command.",
  };

  function guidance(path, status, reason) {
    if (status === 401 || status === 403) return "Pairing expired. Open Phone Remote on the laptop and pair again.";
    if (!status) return "No response from the laptop. Check Wi-Fi and make sure Jarvis is running. Check the laptop before repeating an action.";
    if (status === 404) return "This item is unavailable. Refresh the list or update Jarvis on the laptop.";
    if (path.includes("command")) {
      if (reason === "launch failed") return "Couldn’t launch the app. Check that it opens from the Windows Start menu, then try again.";
      if (reason === "stats unavailable") return "Laptop statistics are unavailable. Try System again in a few seconds.";
      return "Jarvis couldn’t answer. Check the chat service and internet connection on your laptop, then retry.";
    }
    if (path.includes("tasks")) return "Tasks couldn’t sync. Open Tasks on the laptop and check that Jarvis can access its database.";
    if (path.includes("files")) return "Files couldn’t load. Check access to Downloads, Desktop and Documents on the laptop.";
    if (path.includes("apps")) return "App launcher unavailable. Make sure the app is installed and opens on the laptop.";
    if (path.includes("power")) return "Windows declined the power request. Check your account permissions on the laptop.";
    if (path.includes("system")) return "Readings unavailable. Wait a few seconds or restart Jarvis on the laptop.";
    if (path.includes("insert")) return reason || "Nothing was typed. Focus a text field on the laptop where the text should go, then try again.";
    if (/media|volume/.test(path)) return "Audio control failed. Select an output device in Windows Sound settings and retry.";
    if (path.includes("beacon")) return "Presence didn’t update. Check Wi-Fi and toggle the beacon again.";
    if (path.includes("ping")) return "Couldn’t dismiss the alert on the laptop. Check Wi-Fi and tap Stop again.";
    return "Input failed. Unlock the laptop, focus the target window and retry. Restart Jarvis if it persists.";
  }

  // Share a single lookup across the heartbeat, Handoff and remote controls.
  // The plugin verifies the saved address first, then tries Wi-Fi discovery.
  let locating, verifiedBase, verifiedToken, until = 0;
  JN.checkLink = (force = false) => {
    if (!isNative || !plugin || !JN.token) return;
    const base = JN.base, token = JN.token;
    if (locating) return locating;
    if (!force && verifiedBase === base && verifiedToken === token && performance.now() < until) return;
    locating = plugin.locateLaptop({ base, token, force }).then(result => {
      if (!result?.base || token !== JN.token || base !== JN.base) throw Error("Pairing changed");
      if (base !== result.base) {
        JN.base = result.base;
        localStorage.setItem("jarvis.lastHost", result.base);
        window.dispatchEvent(new Event("jarvis:reconnected"));
      }
      verifiedBase = result.base;
      verifiedToken = token;
      until = performance.now() + 1200;
    }).catch(() => {
      until = 0;
      throw Object.assign(new Error("Looking for your laptop. Start Jarvis and check Wi-Fi or Tailscale on both devices."), { discovery: true });
    }).finally(() => { locating = null; });
    return locating;
  };
  if (isNative) {
    const invalidate = () => { until = 0; };
    document.addEventListener("visibilitychange", invalidate);
    window.addEventListener("online", invalidate);
    window.addEventListener("offline", invalidate);
    navigator.connection?.addEventListener("change", invalidate);
  }

  JN.createApi = (connectionError = () => {}) => async function api(path, body, opts = {}) {
    let status, reason;
    try {
      await JN.checkLink();
      const r = await fetch(JN.url(path), {
        method: opts.method || (body === undefined ? "GET" : "POST"),
        redirect: "error",
        credentials: JN.isNative ? "omit" : "include",
        headers: { "Content-Type": "application/json", ...JN.headers() },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(path.endsWith("command") ? 190000 : path.endsWith("ping") || path.endsWith("info") ? 5000 : 18000),
      });
      status = r.status;
      const data = await r.json();
      if (r.ok && data?.success !== false) return data;
      reason = data?.error;
    } catch (e) {
      if (e?.discovery) { connectionError(e); throw e; }
    }
    const err = Object.assign(new Error(guidance(path, status, reason)), { status });
    if (!status || status === 403 || status === 401) connectionError(err);
    throw err;
  };

  window.JarvisNative = JN;
})();
