# Jarvis Continuity

Use trusted Wi-Fi. Start Jarvis on Windows, pair the Android app in Phone Remote and unlock Jarvis on the phone. The phone connects to the laptop using the existing paired HTTP connection. Traffic is unencrypted. Avoid public Wi-Fi and do not expose the broker to the internet.

Open **Handoff** on the phone or **More → Browse files**. On Windows open [Continuity](http://127.0.0.1:3000/continuity) or press **Alt+Shift+J** in the dashboard. If several devices are paired, choose the destination under **Devices**.

## Find something on the laptop

- “Jarvis, get the latest downloaded PDF and open it on my phone.”
- “Open the latest PDF in Documents on page 3.”
- “Find my Unit 4 PDF.”
- “Show my laptop files.”

These requests use local phrase matching. An exact single result opens directly. Multiple name matches open the search results. For latest requests the default folder is Downloads, sorted by the later of creation and modification time. Latest requests check the named folder itself. A regular search includes subfolders up to six levels deep. If the search reaches its limit, narrow it to a specific folder.

The explorer is read-only. It shares Downloads, Documents, Desktop, Pictures, Music and Videos where available in your Windows home directory. It skips shortcuts, symbolic links, dotfiles and some sensitive or unfinished files. Keep private documents outside these libraries. Revoke unused pairings in Phone Remote.

## Continue on another device

- **Get laptop tab** transfers a supported visible browser address. “Continue this on my phone” asks the phone to open it. YouTube playback offsets depend on Windows exposing the position. You may need to sign in again or press Play.
- **Android Share → Jarvis** accepts one link, text selection or file. Confirm the destination in Jarvis. Use **Jarvis Drop** in either direction to choose a file. The per-file limit is 256 MB. Files over 64 MB require a download for PDF reading.
- Use **Send this page** in the PDF reader, then select the received file on the other device. **Save PDF** or **Save to Downloads** keeps a local copy.
- **Send clipboard** is a manual text transfer. Open the received item and tap **Copy on this device**. **Send conversation** shares up to 16 messages. **Shared** shows tasks, missions, notes and memories.
- **Playing** controls laptop media. For Spotify playback transfer, open Spotify on each device, connect an eligible account in Jarvis and select the destination in Spotify Connect.
- **Devices → Keep connected** enables an optional Android foreground connection. Grant notification permission to receive transfer notices. Choose **Add widget** for a home-screen Handoff shortcut. Configure Jarvis alerts and arrival or departure actions separately. The laptop treats a 90-second loss of contact as departure, including outages. The rules and alert preference last for the current laptop server session.

## Where received items go

Jarvis saves phone-to-laptop transfers in **Desktop → Jarvis files**. Use **Open Jarvis files** on the Windows Handoff screen. Files retain their original contents. If a name is taken, the new copy gets a number such as `Report (1).pdf`. Sending a PDF page back saves the whole PDF and preserves the page number in Handoff history.

Explicitly shared notes, links, clipboard text, conversations and task summaries are saved as plain text files. Send only content you want to keep. Jarvis does not monitor the clipboard in the background. Other devices with access to your shared Desktop can browse these copies.

Both screens play the transfer animation while the phone app is unlocked in the foreground. Otherwise the animation waits until it returns. Transfer history expires after an hour or a server restart, with at most 35 recent items per pair and 512 MB total temporary file space. Clearing history leaves the saved copies in place. Remove them in Windows File Explorer when you no longer need them.

## Troubleshooting

If no phone appears, open Jarvis on the phone and check that both devices use the same network. Check the Windows network address in Phone Remote and pair again if it changed. If a PDF is password-protected, use **Save to Downloads** and a compatible reader. If an app cannot expose a playback position, use **Link or note** to enter the video time in seconds or the PDF page manually.

[Preview both animation directions](../phone/handoff-preview.html) in a browser without connecting a device.

## Verification

From the jarvis directory, run `npm run phone:e2e` and `node scripts/e2e-continuity.mjs`. The first suite uses live laptop readings and screen capture. Set `JARVIS_PHONE_SHOTS` to a private temporary directory before running it. The second creates temporary test libraries and a separate pairing store. Browser tests exercise simulated recognition and the web interface. Check real speech, haptics, Android sharing, notifications and widgets on an authorized device.
