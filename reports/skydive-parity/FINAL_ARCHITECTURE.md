# Orb engineering checkpoint

The tested path is overlay/orb.js → /orb → CommandBar → POST /api/chat → routeWithSynapse → runTaskGraph. The Electron renderer uses HTTP for answers and a session-token WebSocket for status. The microphone button asks the local privacy endpoint, starts one bounded Windows speech recognizer via main-frame IPC, and exposes live levels and interim text. A final high-confidence command goes into the normal command queue. Certain sensitive verbs and uncertain speech go to review. The partial transcript does not authorize execution. Voice is push-to-talk, with no custom wake word or acoustic duplex guarantee.

## Decisions and evidence

The local parser admits whole supported clauses. The dispatcher uses the existing action safety evaluation, task token, stop epoch, resource locks, timeouts and dependency graph. Independent reads can overlap launches and directory work. The graph still has a wave barrier. A note waits on all preceding results. Failed nodes throw, blocking downstream work. Cancellation never rolls back prior writes. In-process maps scope prior values to a session and the latest turn. Traces bound history and keep tool names and intervals. This route does not train a policy or feed a new demonstration learner.

| Operation | Input and resource | Check and recovery |
|---|---|---|
| App and focus | Known app alias, foreground lock | Process and foreground handle match, bounded focus retry |
| Screen | Foreground, optional UIA | Check identity again after UIA, retry on change. Excluded apps and empty text can block. Behind the Orb, window ordering is a heuristic |
| Display and volume | Windows display capabilities and Core Audio | Physical pixel count, endpoint level and mute readback |
| Media | Windows media session under device lock | Pause/play status or changed track title. Refuse ambiguous targets or video without tab evidence |
| Folder | Explicit local user subfolder, filesystem lock | Limit file count and size, reject linked destination, create exclusive hard link, verify identity and bytes before unlink. Interruption can leave partial moves or duplicate names |
| Registry | npm or PyPI package names | Retrieve versions, descriptions and source URLs. Metadata only, no broader research synthesis |
| Note | Explicit new .txt or .md under user subfolder | Exclusive create, read back and compare. Errors leave existing files intact |
| Arithmetic | Numeric expression or typed prior numeric output | Bounded grammar without eval, refuse invalid dependency. Calculator mode uses UI Automation on a specific foreground window and requires display readback |

## Live inspection and interaction

Diagnostics read grouped Windows working sets through the STA helper, without sending process details to the model. Workspace hints are derived from visible window identities and therefore cannot establish what a document says. SystemAudioMeterService now shares capture state through globalThis, uses on-demand restart, and releases the child after idle. Twelve consecutive requests produced one active child after restart.

The interaction adapter can match an already open unlisted process, resolve visible named controls through UI Automation and report positions. The menu and tab adapters require live role matches and use the corresponding accessibility patterns. Paint tool selection is scoped to toggle controls. Display uses the Windows page URI, UIA range pattern and independent WMI level readback. Model-generated drawing coordinates are relative to the live blank canvas. The helper rejects occupied drawing areas and checks focus and emergency state while moving the pointer. A stopped drawing may be partial and unsaved. The test harness does not supply the drawing.

The YouTube adapter searches in a clean Playwright context. It uses a 30-day recency window and a 12-minute default for a short video. It looks for player identity, a matching creator, captions and an actual intro boundary. Continuity is in memory for that managed session. Its real playback tests have not passed. Private browser sessions remain outside its scope.

The free adapter can also return a named interaction whose label and app must appear in the prompt, or draft a new source file under an explicit user path. Saved code is untested until separately validated. There is no universally capable agent loop. Known aliases, request grammars and platform adapters are still necessary on this branch.

## Boundaries

Startup removes listed inference credentials from the server environment after capturing the dedicated OpenRouter adapter. Its catalog check requires zero rates and a free suffix. The transport applies zero prompt and completion price caps, a timeout and limited fallback. Model responses are buffered through the final SSE sentinel before parsing a restricted read plan or conversational answer. No partial argument execution. No screenshot or environment data is supplied by this planner. Redaction is heuristic. Model prose is unverified and must not be used as an action receipt.

The current implementation is a limited integration. Legacy specialist handoffs still exist. The previous unified router's general code generation, blind media commands and broad fallback are no longer executed there. Dedicated older app, browser, coding and device modules remain on disk. Free-only restrictions can disable older provider-specific features. No claim of full compatibility, untrusted-content isolation across legacy tools, or shared execution across Telegram and mobile. More work is needed on general semantic plans, authorizations, browser identity, source-grounded coding, learning, response streaming, and universal cancellation.
