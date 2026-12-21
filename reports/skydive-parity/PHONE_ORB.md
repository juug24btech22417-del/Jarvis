# Phone to desktop Orb · 21 December 2026

## Using the update

Open Jarvis on Android. On the Talk screen, **Desktop Orb** selects the laptop Orb for speech and typed messages. Tap the large orb or white waveform, speak once and pause. Android supplies the final transcript. The phone sends that text through its existing paired connection and displays the correlated reply. No laptop microphone is required. Android speech recognition may use the network. This is tap-to-talk on the phone.

Tap **Desktop Orb** to switch to **Phone remote** for the original remote commands and continuity. The voice widget follows the saved mode. The shortcut buttons retain their original actions. In a conversation, use New message to see the mode selector again.

The laptop needs the updated server and a running Electron Orb. From the jarvis directory run `npm run orb` once the production server is listening on port 3000. A missing Orb or interrupted reply should prompt a check on the laptop. Avoid repeating an uncertain action. Commands that match the voice review policy require desktop review. An existing desktop draft is preserved. The review filter is conservative and cannot guarantee classification of every paraphrase.

## Evidence

| Check | Result | Observation |
| --- | --- | --- |
| Android upgrade | PASS | Samsung SM-S928B upgraded in place from 3.2.0 to 3.3.0 (28). Android reported microphone permission granted. The installed base APK and local debug APK had identical SHA-256 digests. |
| Paired phone → running production Orb → Windows → phone | PASS for typed input | With no Notepad process present, entered “Open Notepad” through the installed app. A new Windows Notepad process appeared and the phone displayed “Notepad is ready.” No re-pairing needed. |
| Spoken input on the physical Samsung | UNVERIFIED | The same send function accepts final transcripts. No spoken result independently verified yet. |
| Android widget in Orb mode | NOT TESTED | Shares the selected mode and broker endpoint. |
| Desktop wake mode | PASS for synthetic audio only | “Hey Jarvis, open Paint” via a WAV fixture in Electron on the isolated production build. mspaint foreground observed. 14.207 seconds harness time including mode selection and capture. No inference calls recorded for this case. See [trace](audio-wake-mobile-raw.json). |
| Physical AirPods | FAIL on first attempt | Default input opened but early silence ended recognition. The capture window was subsequently revised. Live accuracy remains unknown. |
| Drawing and colour context | PARTIAL | Paint selected Pencil and changed pixels. Colour follow-up filled five regions. The dog was poorly recognizable. See [context report](CONTEXT_ACTIONS.md). |
| Desktop regressions | PASS for component checks | 15 phase 1, 15 suite, 16 full and 34 undo checks. Production Next build passed type checks with lint skipped. Earlier targeted lint reported five warnings. A dynamic dependency warning remains. |

APK SHA-256 `C698A7D5460DA8F1611F71EF402F72C6C84468CBC417E07F7114F509FB6A12B8`. Android build used JBR 21 and Gradle offline. Desktop build ID `9Fu3xaOV_Ov8WedlxlWEE` served from `.next-orb-voicePremium`. The phone APK is a debug build for this paired installation.

## Implementation and limits

The broker requires a paired remote identity for this mode. A separate long poll in the existing command bridge assigns each request to one Electron Orb. The Orb sends the turn with the desktop session and an individual request ID to the normal chat and Synapse pipeline. The response comes from that request's completion callback. No automatic retry to a second execution path. The desktop app can still receive older phone commands through the pre-existing remote listener. Long tasks may outlive the broker timeout. Existing network transport and pairing remain unchanged. Use trusted networks or the configured private tunnel.

Desktop voice options are Tap, Hey Jarvis and Open mic. The optional local Windows engine can be provisioned with `scripts/install-orb-voice.ps1`. The existing installation passed file verification. The phone does not stream raw audio to this engine. Desktop wake mode uses repeated speech turns and has no demonstrated full-duplex echo cancellation.

The new held-out tasks, monitored hour, broad application generalization, all legacy provider billing paths, live barge-in, emergency-stop races and full cross-network/device regression remain outstanding. No parity claim. See [earlier acceptance results](REALTIME_REPORT.md) for previous failures.
