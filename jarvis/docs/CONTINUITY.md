# Jarvis Continuity

Start Jarvis on Windows. For the first pairing, connect both devices to the same trusted Wi-Fi and type **Pair my phone** in the laptop dashboard. Enter the laptop IP and the six-digit code shown under the QR code in **Phone Remote**. The single-use code expires after five minutes. Jarvis remembers the pairing after that.

## Desktop orb

With the laptop service running, launch `npm run orb` in the project folder. **Ctrl + Shift + O** toggles the orb. Drag it to reposition it, click to open the command input, or hover to reveal the phone, keyboard and media buttons. The island expands for voice activity, background work, music, file transfers and keyboard sessions. When media controls are visible, the stacked layers button brings back device controls.

## Spatial Drop

1. Open **Alt + Shift + J → Spatial Drop** on Windows or **Handoff → Spatial Drop** on Android. Choose which side of the laptop the phone is on. Right is the default. **Off** disables the edge.
2. Drag files or folders from Explorer to that edge of the primary display. Wait for the phone name to appear and release over it. Keep exactly one paired phone online. If no name appears, check the connection under **Devices** or use **Add files** to select a destination manually.
3. On Android, select **Choose folder** or **Choose files** in Spatial Drop, or use **Share → Jarvis → Spatial Drop** from another app. Slide the stack toward the laptop and release when the edge lights up. **Send now** works without a drag. Windows saves the files in **Desktop → Jarvis files**.

The gesture copies up to 35 files in one group. Each file can be up to 256 MB, with a combined limit of 512 MB including the group header. Both devices show the animation when Jarvis is open on Android. Background receiving uses a notification instead.

## Universal Keyboard

1. On the phone open **Handoff → Universal Keyboard → Settings**. Enable **Jarvis Keyboard**, then use **Pick keyboard** to select it. If you have already enabled it, use the Android keyboard picker directly.
2. Tap the field you want to edit in an Android app. Press **Connect** in the Jarvis keyboard.
3. On Windows hover over the orb and select its keyboard button, or press **Alt + Shift + J → Universal Keyboard**. Click the typing box. Text, pasted text, Backspace, Delete and horizontal arrow keys go to the phone. Enter adds a line in multiline fields. Submit single-line forms on the phone.
4. Press **Disconnect** on Android when done. **Switch keyboard** returns you to the Android keyboard picker. You can leave Jarvis enabled and use Samsung Keyboard by default.

The laptop only forwards input inside the focused typing box. The phone rejects password fields identified by Android. Changing fields, dismissing the keyboard or staying idle for two minutes ends the channel. Reconnect for the next field. A slow or interrupted session discards stale input. Check the phone before typing it again.

## Stay connected

- Jarvis checks the saved address and uses authenticated Wi-Fi discovery when the laptop's address changes. Give it a few seconds. If your router blocks device discovery, try the private VPN connection. Use **Pair again** if you intentionally removed the pairing or lost the saved credentials.
- For mobile data or a different Wi-Fi network, connect both devices to the same private Tailscale network. First open Jarvis on trusted Wi-Fi with both Tailscale apps connected so the phone learns the laptop's private address. Leave Tailscale running. Jarvis prefers the local connection and automatically falls back to the private address. Look for **Connected · VPN**. The laptop must be awake with Jarvis running. Wake-on-LAN still needs local network support.
- The local broker uses HTTP on port 3311. Discovery verifies the pairing but does not encrypt local HTTP traffic. Use a trusted local network. Remote traffic through Tailscale uses its encrypted tunnel. Never forward the control port to the public internet.

## Receive with the Android app closed

1. Open **Handoff → Devices → Keep connected** once and allow notifications. The ongoing Jarvis notification means the receiver is running. To stop receiving, use **Disconnect**.
2. Swipe Jarvis out of Recents and send a small file from the laptop. On Android 10 or later, check **My Files → Downloads → Jarvis** or tap the arrival notification to choose a viewer. Mobile transfers use your data plan. Large files can take longer.
3. For a link or note, tap its notification and unlock Jarvis. The receiver keeps an encrypted local copy of the item for up to one hour. Downloaded files remain in Downloads until you delete them.

Android can delay background work when power saving is active. If you used **Force stop**, disabled notifications, or the ongoing notification disappears after an update, reopen Jarvis and check **Handoff → Devices**. On Samsung, check that Jarvis is outside the deep sleeping apps list. Keep the laptop app running until it confirms delivery. Files waiting on the laptop expire after one hour or when the server restarts.

Open **Handoff** on the phone or **More → Browse files**. On Windows open [Continuity](http://127.0.0.1:3000/continuity) or press **Alt+Shift+J** while the Jarvis server is running. The shortcut brings the same Continuity window forward from other apps. If another app owns the shortcut, use the dashboard or the link above. If several devices are paired, choose the destination under **Devices**.

## Try a transfer

1. On Windows, drag a small PDF onto **Drop files here** in Continuity. You can also click the target to browse. Keep the phone awake with Jarvis open. The PDF should appear on the phone as the animation lands.
2. Change pages in the phone reader and tap **Send this page**. Look in **Desktop → Jarvis files** on Windows. The whole PDF should arrive near the end of the animation. Jarvis remembers the page in Handoff history. External readers may open on their own default page.
3. To send a new file from the phone, use **Handoff → Jarvis Drop** or **Share → Jarvis**. Windows opens supported files in their default apps. Executables and scripts stay closed. Large files and some document types need a download or a compatible Android app.
4. Select one file in Windows File Explorer, leave that window in front and say “Send that to my phone” in Jarvis on the phone. You can also tap **Get current item**. If Jarvis cannot identify the item or the file is outside the shared folders, use the drop target.

Timing follows the animation on each device. A slow download or an external viewer can delay opening. If an item does not open, check **Handoff** history before sending it again.

## Send a folder

- On Windows, press **Alt + Shift + J** and drop the folder on the panel or use **Add folder → Send now**. Drop several folders together to send them under a common **Jarvis Drop** folder.
- On Android, use **Handoff → Add folder**, open the source directory in Files and tap **Use this folder → Allow**. Review the selection and tap **Send now**. Android may prevent selecting the entire Downloads directory. Select a subfolder instead.
- To pull a folder from Windows, open **Laptop files**, browse into a folder in a shared library, clear any filters and tap **Get this folder**. This copies all contents. If a hidden or restricted file or shortcut blocks the transfer, choose a smaller folder or select the files individually.
- Windows saves a new folder in **Desktop → Jarvis files**. Android asks once for a writable destination such as **Downloads → Jarvis**. After granting access, future folders can also arrive through background receiving. Existing names get a numbered copy in Windows and Android's local Files provider.
- A folder travels as one transfer with up to 4,096 files and directories including the root, 40 levels, 256 MB per file and 512 MB including paths and other pending transfers. The app and Explorer drops preserve empty directories. Browsers without a directory picker may omit empty directories when selecting files. Drop the folder instead. Web receivers can download a ZIP.

## Send several items

Select multiple files in Windows Explorer and drop them together. On Android, long-press the first file in **Jarvis Drop** and select more, or select multiple items in My Files and choose **Share → Jarvis**. To send several links, paste one web address per line under **Link or note** and select **Send link**.

Select up to 35 files for one transfer, one arrival animation and one history entry. Keep the sender open until it finishes. The receiver stages all the files before publishing the group. Windows opens **Desktop → Jarvis files** once. Android saves the group to **Downloads → Jarvis**. Each file can be up to 256 MB and all devices share 512 MB of temporary storage on the laptop. If the connection drops, check the receiving folder before pressing **Retry group**. Multiple links still send individually.

## Air Handoff

1. Open [Continuity](http://127.0.0.1:3000/continuity) on the laptop and **Handoff** on the paired phone. Select **Air Handoff** on both and keep both panels visible.
2. Pick a sending option and choose your files, type a note or paste a link. Leave the other device on **Receive**. For **Send current laptop item**, keep the selected file or browser window in front alongside Continuity.
3. Press **Turn on** on both devices and allow camera access. Each device runs hand tracking locally. Face the camera with your whole hand visible in good light.
4. Show the sender your open palm, wait for the prompt, then close your fist. When the item name appears on the receiving device, show it your fist, wait for the prompt and open your hand. You have ten seconds after the grab.

The files stay on the sender until release. Press **Turn off** to cancel before releasing. Cameras stop after the handoff, when you leave the panel, or after two minutes. If you miss the window, turn both sides on again.

### If the camera or connection stalls

- Use **Retry** after checking the message under the camera. For a permission error, allow Camera for localhost in your browser, or in Android Settings → Apps → Jarvis → Permissions.
- Check that both devices are connected over Wi-Fi or Tailscale, then check the selected phone in Devices. A temporary connection failure can retry while waiting for a gesture. A release is never retried automatically.
- If camera discovery also hangs in Windows, close calls and camera apps. Run **Repair Jarvis Camera.cmd** in the Jarvis project folder. It asks for approval and restarts the Windows camera services. If Windows cannot stop a service, save your work and restart Windows before trying again.
- Air Handoff favors the integrated laptop camera when available. You can restore the phone as a Windows webcam in Settings → Bluetooth & devices → Mobile devices → your phone → Use as a connected camera.

## Start a YouTube video at a specific second

Open **Link or note**, paste the YouTube URL, enter `123` under **Video seconds** for 2 minutes 3 seconds and choose **Send link**. Check the position in the receiving player. For automatic pickup, play the video on the laptop and say “Continue this on my phone.” Jarvis needs access to the browser address and the Windows media position. If either is missing, use the manual steps. The receiving service controls seeking, sign-in and autoplay.

## Find something on the laptop

- “Jarvis, get the latest downloaded PDF and open it on my phone.”
- “Open the latest PDF in Documents on page 3.”
- “Find my Unit 4 PDF.”
- “Show my laptop files.”

These requests use local phrase matching. An exact single result opens directly. Multiple name matches open the search results. For latest requests the default folder is Downloads, sorted by the later of creation and modification time. Latest requests check the named folder itself. A regular search includes subfolders up to six levels deep. If the search reaches its limit, narrow it to a specific folder.

The explorer is read-only. It shares Downloads, Documents, Desktop, Pictures, Music and Videos where available in your Windows home directory. It skips shortcuts, symbolic links, dotfiles and some sensitive or unfinished files. Keep private documents outside these libraries. Revoke unused pairings in Phone Remote.

Under **Laptop files**, use **Inside PDF & text** to search for words in documents. The search has a time limit, skips files above 18 MB and checks up to 25 pages per PDF. Scanned pages without a text layer need text recognition. Try “Show files larger than 2 GB” or use the sort menu to find recent or large files.

## Try the other controls

- In **Handoff → Computer Agent**, enter “Open Calculator then open Notepad” and tap **Build plan**. Check both steps before **Approve and run**. **Cancel** discards the pending plan. More complex requests depend on your configured Jarvis planner.
- In **Live View**, wait for the picture and the **Slide to move** hint. If the connection drops while you are moving, lift your finger and start a new swipe once the picture returns. The trackpad drops stale movement and releases a held drag if the connection stops responding. Try fullscreen, the keyboard controls, audio and the display selector. WebRTC audio depends on Windows capture support. The display selector needs more than one screen.
- In **Handoff → Camera**, try **Scan PDF** with a test page. For live video, open **Phone camera** on Windows and **Share live with laptop** on Android. Keep both panels open. This shows the camera inside Jarvis. **Extract text** and **Ask Jarvis** can send a frame to your configured vision provider.
- **Notifications** requires Android notification access. Choose one app and keep the panel open. For supported notifications, draft a reply on Windows and review it on the phone before sending.
- **Devices → Network & Wake-on-LAN** lets you save a laptop adapter while the computer is awake. Wake requires compatible hardware and network settings. For remote access, configure a private network such as Tailscale on both devices. Never forward port 3311 to the public internet.

## Continue on another device

- **Get laptop tab** transfers a supported visible browser address. “Continue this on my phone” asks the phone to open it. YouTube playback offsets depend on Windows exposing the position. You may need to sign in again or press Play.
- **Android Share → Jarvis** accepts text, links and multiple files. Confirm the selection in Jarvis. Use **Jarvis Drop** in either direction to choose files. Files over 64 MB require a download for PDF reading.
- Use **Send this page** in the PDF reader, then select the received file on the other device. **Save PDF** or **Save to Downloads** keeps a local copy.
- **Send clipboard** is a manual text transfer. Open the received item and tap **Copy on this device**. **Send conversation** shares up to 16 messages. **Shared** shows tasks, missions, notes and memories.
- **Playing** controls laptop media. For Spotify playback transfer, open Spotify on each device, connect an eligible account in Jarvis and select the destination in Spotify Connect.
- **Devices → Keep connected** enables an optional Android foreground connection. Grant notification permission to receive transfer notices. Choose **Add widget** for a home-screen Handoff shortcut. Configure Jarvis alerts and arrival or departure actions separately. The laptop treats a 90-second loss of contact as departure, including outages. The rules and alert preference last for the current laptop server session.

## Where received items go

Jarvis saves phone-to-laptop transfers in **Desktop → Jarvis files**. Use **Open Jarvis files** on the Windows Handoff screen. Files retain their original contents. If a name is taken, the new copy gets a number such as `Report (1).pdf`. Sending a PDF page back saves the whole PDF and preserves the page number in Handoff history.

Explicitly shared notes, links, clipboard text, conversations and task summaries are saved as plain text files. Send only content you want to keep. Jarvis does not monitor the clipboard in the background. Other devices with access to your shared Desktop can browse these copies.

Both screens play the transfer animation while the phone app is unlocked in the foreground. With background receiving enabled, the laptop plays its animation and Android posts a notification after saving the item. Without the receiver, delivery waits until Jarvis opens. Transfer history expires after an hour or a server restart, with at most 35 recent items per pair and 512 MB total temporary file space. Clearing history leaves the saved copies in place.

## Troubleshooting

If no phone appears, open Jarvis on the phone and check Wi-Fi or Tailscale on both devices. Choose **Retry** to check the connection immediately. If a PDF is password-protected, use **Save to Downloads** and a compatible reader. If an app cannot expose a playback position, use **Link or note** to enter the video time in seconds or the PDF page manually.

[Preview both animation directions](../phone/handoff-preview.html) in a browser without connecting a device.

## Verification

Run `node scripts/e2e-pointer.mjs` for the cursor tests. They use synthetic laptop input to check stale movement, reconnects and drag release.

Run `node scripts/e2e-discovery.mjs` for the signed discovery and revocation checks. To verify automatic switching on a phone, turn off Wi-Fi briefly with Tailscale and mobile data enabled. Wait for **Connected · VPN**, check **System**, then restore Wi-Fi.

From the jarvis directory, run `npm run phone:e2e`, `node scripts/e2e-continuity.mjs` and `node scripts/e2e-ecosystem.mjs`. The first suite uses live laptop readings and screen capture. Set `JARVIS_PHONE_SHOTS` to a private temporary directory before running it. The second creates temporary test libraries and a separate pairing store. The third uses simulated inputs for camera, notifications and agent execution. Check real speech, haptics, Android sharing, notifications and widgets on an authorized device.
