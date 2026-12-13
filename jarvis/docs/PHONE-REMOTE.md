# J.A.R.V.I.S. Phone Remote

Control the laptop from the phone. Same command lane as Telegram, plus a
trackpad, the live screen, the system readout, power, files and find-my-phone.

## Two ways to run it

**1. Browser (no install)**

1. Start JARVIS on the laptop: `npm run dev`.
2. Open the Phone Remote panel and show the pairing QR.
3. Scan it with the phone. The app opens at `http://<laptop-ip>:3311/remote`.
4. In Chrome, menu → **Add to Home screen**. It then opens like an app.

**2. APK (biometric unlock, ring in silent mode)**

```bash
cd phone
npm install
npm run apk          # sync web app + build debug APK
```

The build needs JDK 17 or newer and the Android SDK:

```bash
export JAVA_HOME="/c/Program Files/Java/jdk-23"
export ANDROID_HOME='C:\\android-sdk'
printf 'sdk.dir=C:/android-sdk\n' > phone/android/local.properties
```

The APK lands in `phone/jarvis-remote.apk` (and in
`phone/android/app/build/outputs/apk/debug/app-debug.apk`).
Copy it to the phone and install it (allow "install unknown apps").

On first open the APK asks for two things:

1. **Laptop IP** — shown in the Phone Remote panel, for example `172.16.0.80`.
2. **Code** — the six digits under the QR in the same panel. It is valid for
   five minutes and works once.

Press **PAIR**. The app stores the token, and every call after that is
authorised by it. A full `.../pair/...` link still works if you paste one.

No Wi-Fi? Connect the phone by USB and run:

```bash
adb reverse tcp:3311 tcp:3311
```

Then use `127.0.0.1` as the laptop IP.

## What works where

| Feature | Browser | APK |
| --- | --- | --- |
| Text commands, tasks, files, power | yes | yes |
| Trackpad, keyboard, app launch | yes | yes |
| Live screen (8 fps MJPEG) | yes | yes |
| System readout | yes | yes |
| Voice command (mic → text) | Chrome on Android | Chrome on Android |
| Unlock | PIN | fingerprint / face, PIN fallback |
| Ring in silent mode | plays in the page, needs the tab awake | alarm stream at full volume, foreground service, wakes the phone |
| Run off your Wi-Fi | no | no |

## Find my phone

Type "find my phone" in the laptop CommandBar. The broker sets a ping, the
phone polls it every 1.5 s, and rings until you press **STOP ALERT** or two
minutes pass. On the APK the ring uses the alarm stream and a foreground
service, so a locked or sleeping phone still rings. Android can block a ring
during *total silence* (Do Not Disturb) until you allow "Do Not Disturb
access" for the app.

## Limits, stated plainly

- **Laptop audio** needs a loopback device. Enable **Stereo Mix** in Windows
  sound settings. Without one, the button says so instead of pretending.
- **Restart and shutdown** need JARVIS to run as administrator. Windows
  refuses otherwise, and the app shows the refusal.
- **Live screen** pulls single JPEG frames (about 90 KB each), because Chrome
  and the Android WebView cannot render a multipart MJPEG stream. It is a
  view, not a game stream.
- **Voice commands** use the phone browser's speech service, so the phone must
  be online.
- **Off your Wi-Fi** nothing works. Use Tailscale on both devices when you
  want the phone to reach the laptop from outside.
- The APK is a debug build. It is not signed for the Play Store.

## Pairing survives restarts

A paired phone is written to `.jarvis-remote-devices.json` in the project
root. Restart `npm run dev` as often as you like: the phone stays paired and
the lock screen is all you see. Use **DECK → Re-pair** to forget the laptop.

## Tests

```bash
npm run phone:device   # the real phone over USB, through Chrome DevTools
npm run phone:e2e      # headless browser on port 3398
```

`phone:device` keeps the phone awake, pairs it if needed, sets the PIN, then
checks talk, trackpad, live frame, system numbers, deck lists and console
errors. Screenshots go to `docs/phone/`.

Starts a broker on port 3398, pairs a Pixel 7 profile, and checks pairing, the
PIN gate, talk, trackpad endpoint, live frame, system panel, deck, files and
the ping ring. Screenshots go to `docs/phone/`.
