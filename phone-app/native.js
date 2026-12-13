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

  window.JarvisNative = JN;
})();
