# JARVIS Relay — Real-Time Proactive AI Calling Agent

**Always connected. Never tied to a screen.**

JARVIS Relay adds bidirectional internet-based calling as a native communication channel inside the existing Jarvis desktop broker and Capacitor Android companion app (`com.starkindustries.jarvis`).

---

## 1. Architecture Overview

No separate Android app, no duplicate AI assistant, no paid telephony APIs.

- **Desktop signaling & lifecycle**: `jarvis/src/lib/os/relayService.cjs`, mounted inside the existing authenticated broker (`jarvis/src/lib/os/remoteBroker.cjs` on port `3311`).
  - Single-use short-lived WebSocket tickets (`POST /api/relay/ticket` -> `WS /ws/relay`).
  - Replay protection via monotonic WebSocket sequence numbers and optional `X-Relay-Nonce` HTTP headers.
  - Per-device rate limiting and security audit log (`GET /api/relay/audit`).
  - Persists call history (`.jarvis-relay-history.json`, capped at 200 entries) and user preferences (`.jarvis-relay-prefs.json`). **Raw call audio is never recorded by default.**
- **Intelligence & routing**:
  - **Tier 0 (Local Reflex)**: Zero-LLM deterministic commands inside `relayService.cjs` (`end call`, `stop speaking`, `mute`, `unmute`, `repeat`, `task status`).
  - **Tier 1 / Tier 2**: Forwards conversational turns to the existing `/api/remote/command` route, reusing Jarvis's existing Synapse router, approval system, and strict `freePolicy.ts` zero-cost OpenRouter enforcement.
  - **Streaming NDJSON**: `POST /api/relay/turn` streams state updates and sentence-boundary speech chunks with `AbortController` cancellation on barge-in.
- **Desktop Next.js Bridge**:
  - `jarvis/src/lib/relay/index.ts` — `triggerRelayCall()`, `getRelayStatus()`, `notifyRelayTaskEvent()`.
  - `jarvis/src/app/api/relay/[op]/route.ts` — same-origin proxy matching `/api/continuity/[op]`.
- **Android Native Layer** (`jarvis/phone/android/app/src/main/java/com/starkindustries/jarvis/`):
  - `RelayCallService.java` — Foreground service (`phoneCall|mediaPlayback`) with `NotificationCompat.CallStyle` incoming/ongoing notifications, full-screen lock-screen intent (where permitted), ringtone + vibration, audio focus (`AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE`), speaker/earpiece/Bluetooth routing, and missed-call notifications with Call Back action.
  - `RelayPlugin.java` — Capacitor plugin exposing call actions, audio routing, cellular call conflict detection, and **offline British English `TextToSpeech`** with instant `stop()` for <200 ms barge-in.
  - `BackgroundInbox.java` — Extends the existing 5-second `ContinuityService` poll to check `/api/relay/incoming-poll` so incoming calls ring over Wi-Fi or Tailscale even when the WebView is closed or the phone is locked (no Firebase required).
- **Android UI & 14-State Orb** (`jarvis/phone-app/`):
  - `relay.css` — Inherits existing obsidian dark tokens (`#0b0b0c`, `--panel`, `--line`, `--green`, `--warn`, `--spring`).
  - `relay.js` — Incoming call screen, outgoing call screen, active call screen, live waveform, optional captions, minimized floating pill, call history drawer, and "Call Jarvis" shortcut pill.
  - `jarvis/scripts/phone-orb.mjs` -> `jarvis/phone-app/orb.js` — Upgrades existing `ThinkingOrb` canvas with all 14 states: `idle`, `incoming`, `connecting`, `listening`, `understanding`, `thinking`, `speaking`, `executing`, `multitasking`, `approval`, `interrupted`, `reconnecting`, `error`, `ended`.

---

## 2. Zero-Cost Dependency Audit

| Layer | Technology | Cost | Notes |
|---|---|---|---|
| Signaling | Existing Express + `ws` on port `3311` | ₹0 | Already in `package.json` |
| Cross-network transport | Tailscale private mesh VPN | ₹0 | Already installed (`100.99.142.44` laptop, `100.87.247.71` S24 Ultra) |
| STT (Phone) | Existing Android `SpeechRecognizer` (`en-IN`) | ₹0 | Works offline when `en-IN` pack is downloaded |
| TTS (Primary / Online) | Optional `edge-tts` (`en-GB-RyanNeural`) | ₹0 | Optional; no credit card, falls back silently if unavailable |
| TTS (Fallback / Offline) | Android `TextToSpeech` (`en-GB`) | ₹0 | Built-in, zero laptop RAM/CPU |
| LLM | Existing `freePolicy.ts` / OpenRouter `:free` SKUs | ₹0 | Paid keys stripped from `process.env` by `installZeroCost()` |
| Push wake (Optional) | Firebase Cloud Messaging | ₹0 | Optional; see Section 3 |

No Twilio, no Vapi, no ElevenLabs, no paid STT/TTS, no credit card required.

---

## 3. Optional Free Everywhere Calling (Outside Home Wi-Fi Without Tailscale)

With **Tailscale ON**, calling already works across different Wi-Fi networks and mobile data with zero public exposure.

If you ever want calls when **Tailscale is OFF** on mobile data, add two free layers:

1. **Free Firebase Cloud Messaging (FCM)** — wakes your phone from Doze:
   - Create a free Firebase project at https://console.firebase.google.com (Spark plan — no credit card).
   - Add an Android app with package name `com.starkindustries.jarvis`.
   - Download `google-services.json` and place it at `jarvis/phone/android/app/google-services.json` (gitignored; `build.gradle` enables it automatically when present).
   - **Never embed Firebase Admin / server credentials inside the APK.** Store server credentials only in local environment variables on the Windows laptop.
   - Register the phone's device token via `POST /api/relay/fcm/register` (behind existing bearer auth).
2. **Free Cloudflare Tunnel** (HTTPS + WSS outbound tunnel, no open router ports):
   - Install `cloudflared`: `winget install Cloudflare.cloudflared`.
   - **Persistent Named Tunnel (recommended):**
     1. Copy [cloudflare-tunnel.example.yml](file:///c:/Users/dhruv/Desktop/Jarvis/jarvis/docs/cloudflare-tunnel.example.yml) to `%USERPROFILE%\.cloudflared\config.yml` and fill in your tunnel UUID and hostname.
     2. Set `$env:JARVIS_CLOUDFLARE_TUNNEL = "jarvis-relay"` and `$env:JARVIS_RELAY_PUBLIC_HOST = "relay.yourdomain.com"`.
     3. Run `.\scripts\relay-tunnel.ps1` (auto-reconnects if dropped).
   - **Temporary Quick Tunnel (testing only):**
     - Run `.\scripts\relay-tunnel.ps1 -Quick` to get a temporary `*.trycloudflare.com` URL. Quick Tunnels rotate URLs on every restart and have no SLA; use a Named Tunnel for daily calling.
   - **Security:** Every HTTP route stays protected behind paired bearer tokens and `/ws/relay` requires single-use short-lived tickets. Never expose an unauthenticated broker.

### Safe Application Closing
`closeDesktopApp()` uses exact process-name matching, sends `CloseMainWindow()`, waits up to `2.2 s` for graceful exit, **never calls `Stop-Process` or `-Force`**, detects likely unsaved-work prompts, and reports honestly when an app stays open.

### Android 14+ Foreground Microphone Notes
- `AndroidManifest.xml` declares `phoneCall|microphone|mediaPlayback` on `RelayCallService`.
- At runtime on API 34+, `RelayCallService` requests `FOREGROUND_SERVICE_TYPE_MICROPHONE` **only during an active call when `RECORD_AUDIO` is granted** (incoming ring uses `phoneCall|mediaPlayback` only so background starts don't trigger `SecurityException`).
- Samsung One UI may still throttle background apps unless Battery is set to **Unrestricted** under *Settings → Apps → Jarvis → Battery*.

---

## 4. Android Permissions & Samsung S24 Ultra Notes

Added to `AndroidManifest.xml`:
- `FOREGROUND_SERVICE_PHONE_CALL`
- `USE_FULL_SCREEN_INTENT`
- `BLUETOOTH_CONNECT`
- `MODIFY_AUDIO_SETTINGS`
- `MANAGE_OWN_CALLS`

On Samsung One UI (S24 Ultra):
- **Battery**: Set Jarvis to **Unrestricted** under *Settings → Apps → Jarvis → Battery* to reduce Doze delays.
- **Full-screen incoming calls**: Ensure *Appear on top* / *Full screen notifications* is allowed on Android 14+.
- **Honest limitations**: If the user explicitly **force-stops** the app in Android Settings, Android blocks all background services and broadcasts until the app is manually reopened. Calls also cannot ring when the phone has zero internet connectivity or the laptop is powered off/asleep without Wake-on-LAN.

---

## 5. Verification & Commands

From `jarvis/`:
```bash
npm run phone:orb              # Rebuild 14-state Orb bundle
npx tsx tests/relayService.test.ts   # Run Relay service & WS integration tests (12/12 PASS)
npx tsc --noEmit               # Verify TypeScript across repo
```

To rebuild the Android APK:
```bash
cd jarvis/phone
npm run sync                   # Syncs phone-app assets to Android project
cd android
gradlew.bat assembleDebug
```
