# Upgrade verification

This checklist follows the requested upgrades. A passing build covers compilation. A feature row names the behavior exercised and the remaining acceptance checks.

## First Windows milestone

| Area | Exercised | Remaining |
|---|---|---|
| Setup and Connected Apps | Ran the Windows installer in a fresh local clone with the pending changes. It installed both dependency sets, set up SQLite and provided Chromium. | Repeat after publication using the public URL and a second Windows laptop. Verify every connector using a newly connected account. |
| Vault | Saved an encrypted note, killed and restarted Jarvis, rejected the old session and wrong password, then recovered the note. | Full Windows reboot and recovery with independently backed-up data. |
| Timers and Time Capsule | An overdue timer fired once after restart. A saved capsule could be exported. The timer UI includes the due time for alarms delayed by at least a minute. | Sleep and wake a physical laptop and verify the alert is visible. |
| Delivery records | Gmail accepted one real SMTP message. A local SMTP server exercised retries after an ambiguous acknowledgement. WhatsApp has draft keys, account and destination receipts, and ambiguous-contact handling. | Live WhatsApp link and delivery, recipient inbox confirmation, and common receipts for the remaining agent and messaging paths. |
| Telegram | Webhook mode explicitly reports unavailable and directs users to polling. | Verify polling with a dedicated Telegram account. |

## Feature groups

| Feature group | Current coverage and outstanding work |
|---|---|
| Command Bar, App Deck and panels | App Deck and panel-window browser checks exist. Availability-aware searchable commands and full arrangement recovery remain open. |
| Voice and transcription | Manual dictation can be edited before submission. Chromium exercised a corrected command using a simulated transcript. Physical capture, playback and per-stage diagnostics remain open. |
| Circle to Search and screenshots | Crop reinterpretation and mixed-DPI hardware verification remain open. |
| Circle to Act and translation | Extracted-field review and editable terminology remain open. |
| Clipboard | Foreground-window guards and application exclusions are implemented. Selection drift and native paste verification remain open. |
| Overlay modes | Independent capture and visibility indicators and a context preview remain open. |
| Orb and Ghost Worker | Durable dropped-item history and cancellation verification remain open. |
| Gaze and gestures | Per-device calibration, practice targets, pause and confidence feedback remain open. |
| HUD and widgets | Reduced-motion support is partial. A shared low-power preset and focus verification remain open. |
| Missions and schedules | Killed and restarted a mission between a saved packing note and a user checkpoint. Resuming completed it with one copy of the note. Unconfirmed in-flight actions require review. Scheduled jobs and Second Me need their own recovery checks. |
| Browser and autofill | Submission review and same-tab login continuation need verification. |
| Macros and Skill Trainer | Previewed a recorded local navigation before running it in Chromium. Sample inputs, expected outcomes and individual step repair remain open. |
| Proxy and sessions | Profile routing, retention and deletion controls need verification. |
| Files and OS controls | Batch move previews, collision and undo behavior, and observed hardware outcomes need verification. |
| Code and DevTools | Repository and branch context, generated diffs, verification state and selected-tab diagnostics remain open. |
| MCP and automation connectors | Local provider checks exist. Capability summaries, last success and sample-event previews remain open. |
| DuckDB, documents, Zotero and CAD | Provider checks include a Zotero stand-in. Real library selection, query provenance, page references and CAD scale verification remain open. |
| Communications and contacts | WhatsApp identifies ambiguous contacts and preserves group identifiers. Cross-channel contact selection and live reconnect checks remain open. |
| Meetings and summaries | Account, caption and recording preflight, timestamped decisions and speaker corrections remain open. |
| Calls and CRM | Destination and caller preview, duplicate detection and association correction remain open. |
| Calendar, tasks and briefings | Stable cross-service links, timezone display and rescheduling checks remain open. |
| Memory, notes and companion | Second Brain includes a keyboard-accessible list, recorded dates, recall cues and linked source records. Source coverage for historical facts and correction propagation remain open. |
| Proactive suggestions | Per-suggestion feedback, explanations and quiet hours remain open. |
| Research and reports | Claim-level sources, snippet identification and change-aware exports remain open. |
| Models, images and video | Provider and data-use visibility, render-stage evidence and independent retries remain open. |
| Media playback | Spotify checks for available devices. Track and video post-action verification remain open. |
| Shopping and maps | Variant, seller, currency, shipping and editable route origins remain open. |
| Feeds | Weather returned a live three-day London forecast. Weather and news have fallback caches. Other feeds and age indicators need coverage. |
| Phones and transfers | Tested single-use pairing and individual revocation with two browser clients. Physical phone sleep, firewall, camera and interrupted transfers remain open. |
| OCR and scanned documents | Side-by-side source and editable text, with uncertain values highlighted, remain open. |
| Presence and security alerts | Rehearsal and false-positive review remain open. |
| Calculator, jokes and Dungeon | Dungeon has local save and resume. Gameplay continuity, interpreted expressions and units need verification. No joke upgrade was requested. |
