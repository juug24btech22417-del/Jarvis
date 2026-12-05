# Upgrade verification

This checklist follows the requested upgrades. A passing build covers compilation. A feature row names the behavior exercised and the remaining acceptance checks.

## First Windows milestone

| Area | Exercised | Remaining |
|---|---|---|
| Setup and Connected Apps | Cloned the published commit 436e05f from GitHub, ran the Windows installer and all 39 automated suites, and built the production app. Onboarding saved a new profile. | Repeat with a second Windows laptop. Verify every connector using a newly connected account. |
| Vault | Saved an encrypted note, killed and restarted Jarvis, rejected the old session and wrong password, then recovered the note. | Full Windows reboot and recovery with independently backed-up data. |
| Timers and Time Capsule | An overdue timer fired once after restart. A saved capsule could be exported. The timer UI includes the due time for alarms delayed by at least a minute. | Sleep and wake a physical laptop and verify the alert is visible. |
| Delivery records | Gmail accepted one real SMTP message. A local SMTP server exercised retries after an ambiguous acknowledgement. A loopback WhatsApp bridge confirmed a single send after a dropped acknowledgement, persisted receipts and rejected ambiguous contact selection. | Live WhatsApp link and delivery, recipient inbox confirmation, and common receipts for the remaining agent and messaging paths. |
| Telegram | Webhook mode explicitly reports unavailable and directs users to polling. | Verify polling with a dedicated Telegram account. |

## Feature groups

| Feature group | Current coverage and outstanding work |
|---|---|
| Command Bar, App Deck and panels | Ctrl/Cmd+Shift+K opens App Deck search. Tested an empty result and launching Connected Apps via Enter. Per-command availability and full arrangement recovery remain open. |
| Voice and transcription | Manual dictation can be edited before submission. Chromium exercised a corrected command using a simulated transcript. The audio check handles microphone permission, signal detection and speaker confirmation. Tested these with a synthetic input. Windows reported no capture device and one output device in the test session; physical audio and transcription-provider checks remain open. |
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
| Proxy and sessions | Removed developer-machine paths for proxy credentials and memories. Profile routing, retention and deletion controls need verification. |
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
| OCR and scanned documents | Compared the original frame with a supplied transcript, edited a number, saved through the UI and read it back from Notes. The live Gemini account returned HTTP 401 with ACCOUNT_STATE_INVALID. Live recognition quality and confidence flags need a working project. |
| Presence and security alerts | Rehearsal and false-positive review remain open. |
| Calculator, jokes and Dungeon | Created Mira, rolled a d20, reloaded the page and resumed the same adventure with the same story. Interpreted calculator expressions and units need verification. No joke upgrade was requested. |

The published checkout reported 12 high and 5 moderate advisories in the root production dependency tree. The app installer separately reported 16 high and 4 moderate advisories, including development dependencies. These counts can overlap. Previously exposed account credentials also require rotation.
