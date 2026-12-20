# Freefall and Jarvis on Windows

Compared the clean outer Jarvis checkpoint 582c7f7 with [Freefall 67d3757](https://github.com/walidboulanouar/freefall/tree/67d375713405aab12cea4bc5eadab121d822af71). I read the MIT-licensed source from a shallow checkout. No Freefall code or binaries were imported. This is a source comparison. No Freefall accuracy or speed benchmark was performed.

| Area | Freefall evidence in that checkout | Jarvis and change in this pass |
| --- | --- | --- |
| Perception | clients/windows/src/win/capture.rs uses Windows Graphics Capture and isolates bound windows in private mode. src/freefall/brain/loop.py waits for frame changes after dispatch. | interaction.ts uses Windows UI Automation on demand. Added bounded fresh observations when controls appear late, with foreground, process, handle and exclusion checks before and after each tree read. No continuous visual reasoning. |
| Target and interruption | clients/windows/src/background.rs distinguishes UIA and target-bound background messages. hooks.rs describes user takeover. Brain.interrupt clears pending focus. | Native foreground locks and stop tokens remain. A focus change during control lookup now stops it. Lookups still bring windows forward. No global input takeover monitor added. |
| Planning | src/freefall/brain/stream_guard.py tracks positioned chunks and checks overlap on retries. decide/openai_decisions.py and gemini_decisions.py use external decision services. | Jarvis buffers complete JSON for the guarded model path. Added bounded multi-control lookup plans and composable local clauses. Each model target must be present in the request. Existence of a control does not establish that every goal was interpreted. |
| Voice | src/freefall/live/agent.py sends audio and frames to a live backend with function calls and delegation. | Local Windows dictation remains separate. No new cloud capture or inference service was enabled. No microphone test. |
| Playback | Generic action and observation mechanisms do not establish perfect website support. | Jarvis videoSession.ts uses public result metadata where available. Follow-ups use the session's player, verify ID and channel, reject ads, and observe playback state. The router coordinates browser access across discovery and controls. Explicit music stays on Windows media controls. |

No claim about proprietary Skydive implementation follows from this project. Freefall's available backends do not establish free eligibility for Jarvis. The existing zero-spend requirement rules out assuming those endpoints are usable.
