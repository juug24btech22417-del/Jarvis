# Synapse integration checks · 21 December 2026

## Failure analysis

The old planner asked for several inconsistent output formats. The validator handled a narrow set of actions and reused one catch-all error for an unsupported operation, an ungrounded label, an invalid filter or a safety restriction. A valid JSON response could reach this error without any attempt at repair. In an initial 11-turn Electron run, the exact catch-all appeared twice. Clock was missing on the first turn, so the next lookup targeted Windows Terminal. Two questions about screen dimensions failed. The first calculation succeeded, but the planner had no usable reference for either follow-up. See [initial prompts](openworld-first.json).

In subsequent production-mode runs, two free models returned 429. Another returned 400 repeatedly. These are distinct from a tool validation failure. The router now cools down rejected formats, checks live zero pricing, and requests structured response mode only when advertised. No quota rotation, billed SKU or billing change was used.

## Scope of the changes

- The model gets one action schema covering the existing folder, media, drawing and application operations plus local diagnostics, arithmetic dependencies and UI discovery. Invalid proposals can be corrected once before actions run. Independent intent coverage is still imperfect.
- A local registry looks up exact registered Microsoft package display names, never a model-supplied executable. Windows process and hosted child paths are checked against the package identity, including nested application folders. Classic third-party launches remain limited.
- Windows UI Automation re-reads visible controls in a specific window, checks privacy, role, focus and ambiguity, and verifies navigation state. Named menu expansion and tab selection are supported. An arbitrary button cannot be invoked merely because its label was returned. This is limited navigation, not general permission to interact with any interface.
- The optional offline planner uses local Llama 3 weights in the user's existing model cache and llama-cpp-python 0.3.18 in Jarvis's private Python environment. It has no listening port. Qwen 0.6B was rejected after inaccurate tool choices. The offline grammar allows read operations, calculations and opening explicitly requested apps. Unsupported outputs cannot supply arbitrary tools. It starts on demand with at least 6.25 GiB free, has one active request, a 27-second timeout and a 90-second idle shutdown. There is no automatic model download. The in-memory model is large and CPU latency varies considerably.
- The small speech engine stays local and trims padding, keeps pre-roll and uses installed app names as transcription hints. The physical AirPods test failed before the hint change. Six clean synthetic phrases were recognized, but a quieter synthetic run with noise misheard two. The larger speech engine was slower and misheard one clean phrase. It was left out of the active path. Windows subsequently reported no recording endpoint.
- [The redesigned menu](orbit-final-spatial.png) separates the mic, media and voice settings. Both top controls opened their named Continuity pages in Electron. Spatial Drop showed Left and Universal Keyboard waited for a phone. No successful physical transfer or typing is inferred.

## Reproduction

Use the production Electron Orb with the paired service. The harness in [orb-run.cjs](orb-run.cjs) uses the real command input, records replies by request ID, and for chain-world runs samples foreground process identity and a separate Windows accessibility read for selected test windows. Keep the phone, clipboard and window contents private. The automated suite and short recognition fixtures are component evidence only.
