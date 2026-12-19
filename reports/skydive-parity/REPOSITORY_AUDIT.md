# Production audit · 19 December 2026

## Checkpoint and machine

Outer repository C:\Users\dhruv\Desktop\Jarvis was clean at b77e2f5. Tag jarvis-pre-orb-20261219 points to that commit. It tracks all 567 files under jarvis/src. The nested jarvis repository has a different HEAD (89b67fe) with 111 modified and 129 untracked status entries before this pass. Neither index was reset. Keep both histories local. Runtime secrets and profiles stay out of the evidence bundle.

Lenovo 83EM, Windows 11 Home Single Language build 26300, i7-13620H (16 logical processors), 16,857,817,088 bytes physical memory, integrated Intel UHD. About 1.3 GiB available at first inspection. Node 24.16, npm 11.12.1, Python 3.14.5, Next 15.5.29. Outer scripts launch services. The nested package owns Next, Electron, tsx and Android. PID 32168 listened on 3000, 3099 and 3311. Its parent was next dev. Production baseline used next build and next start on 127.0.0.1:3046 with separate files, app data, WS and credential allowlist.

## Ingress and failure boundaries before changes

overlay/orb.js → /orb?host=electron → src/app/orb/page.tsx submit. Clear and slash shortcuts exit early. Staged and unstaged file regexes bypass /api/chat and call /api/files/manage. Ingested window text is interpolated into the instruction. Otherwise queueCommand sets one Zustand string consumed by CommandBar.handleSubmit. Staged commands can take processSystemCommand. sendToClaude constructs context, posts proactive notifications, retries the HTTP request, and caches replies by client ID without eviction. Voice interim and interrupt messages have separate routes. Phone commands can enter the client command handlers first or the broker fallback. Telegram webhook is explicitly unsupported and the poller is a separate entry. A working Orb does not certify these entry points.

src/app/api/chat/route.ts POST handles Spotify, journey, time travel and rings before routeWithSynapse, then falls through to detectComputerTask and legacy chat even on exceptions. Deferred memory extraction is a separate model consumer. Synapse routing invokes tryReflex on partial text, then planWithCortex through fastJson, then an offline parser. The planner was credited one call even without keys. The DAG treated returned error text as a successful node, replaced missing references with empty strings and remembered intermediate values globally. It could repeat a repeat. Clarifications counted as verified. runTaskGraph bypassed the action safety, learning and lock machinery of executeActionClosedLoop. An aborted waiter could strand the resource queue.

## Capability inventory at intake

Paths below are relative to jarvis. S denotes src/lib/synapse. Status is restricted to the observed path.

| Capability | Source and runtime dependency | Status and evidence | Recommendation |
|---|---|---|---|
| Orb text | overlay/orb.js, src/app/orb/page.tsx, CommandBar, Electron | Operational with limitations. Nine real form submissions returned replies in before-raw.json. Single pending string, global UI state. | Correlate and bound replies. |
| Local math and memory | S/unifiedRouter, worldModel, orchestrator | Broken. Baseline 1–4 and 7. Fallback parsed normalized math then ran original text. | Validate whole expressions and dependencies. |
| Windows control | src/lib/os/{win32,input,volume}.cjs, S/reflex, computer/desktop, Koffi | Partially integrated. Launch success inferred from dispatch. Calculator objective missed in case 8. | Verify window and controls. |
| Observation | S/perception, privacy, worldModel, winHelper, computer/{uia,ocr}, PowerShell | Operational with limitations. Display 3592 ms, identity missed. Screen code may upload imagery based on key presence. | Inspect local identity first and protect exclusions. |
| Media | S/unifiedRouter, reflex, youtube/search, Spotify route | Broken by inspection. Any Chrome window can match. Global play/pause and browser navigation lack playback evidence. | Read specific sessions and verify state. |
| Browser | src/lib/browser, Playwright, Firecrawl, MCP | Partially integrated. These tools exist outside the semantic planner. No proof of access to current private tabs. | Use owned contexts, public retrieval and semantic locators. |
| AI | S/cortex, modelStream, src/lib/llm/fastJson | Partially integrated. Static provider assumptions bypass live price checks, fallback can spend. | Deny unverified providers and count transport attempts. |
| Streaming | S/streamActions, modelStream | Implemented but unused in the main planned DAG. Streaming text alone does not dispatch work. | Validate entire actions and revisions. |
| Files and code | S/unifiedRouter, computer/code, files/manage | Partially integrated. Arbitrary model paths, non-exclusive writes, shell interpolation, optional generated code execution. | Bind paths and separate generation from approval. |
| Research | S/unifiedRouter | Broken. Model summary allowed when DDG returned no source. | Require inspected primary material. |
| Stop and voice | overlay/orb.js, S/cancellation, voiceSession, /api/synapse | Partially integrated. Acknowledgement observed, no running task in baseline. Acoustic duplex not verified. | Persist cancellation generations and cancel queued actions. |
| Socket | S/wsServer, session, /api/synapse | Broken access check. Missing token accepted for an existing session. Session parameters and reflex ingress need enforcement. | Authenticate loopback and restrict origins. |
| Strategies and demonstrations | S/experience, workflows, computer/rings | Not yet verified through Orb. Strategy scores are heuristic estimates. | Train only on independently checked outcomes. |
| Telegram, ARTEMIS, Handoff, phone | src/lib/telegram, src/lib/os/phoneApi.cjs, continuity.cjs, phone/android | Externally blocked for physical validation. ADB empty and ARTEMIS diagnosis blocked. Telegram external messages excluded. | Verify on authorized hardware. |

## Earlier evidence

Reviewed the five supplied report directories. The real-world suite included component checks, live-orb-challenge showed major bypasses, production-integration described bypass rules, final-production-fix compared differently successful routes, semantic-first included window dispatch and reply-only passes. Browser navigation cannot verify the previous track. A chat number cannot verify Calculator. Their aggregate scores are excluded. The first Enter-key harness lost focus after one submission. Its artifacts are retained separately. The repeatable baseline uses the visible composer and native HTML form submission with renderer observations.

## Reference work

[OpenAI's announcement](https://openai.com/index/meet-skydive/) documents screen interaction, typing and speech, steering and annotations, and names the GPT‑6 family. It does not establish a proprietary learning algorithm, lock design or local latency budget.

Inspected [Freefall source at 67d3757](https://github.com/walidboulanouar/freefall/tree/67d375713405aab12cea4bc5eadab121d822af71). MIT, Freefall contributors. No code imported. The Python brain/loop.py times optional decisions and gates execution, including background restrictions and cancellation of pending assessments. decide/openai_decisions.py and gemini_decisions.py are separate adapters. commands.py uses turn-local element IDs. brain/stream_guard.py buffers incomplete text and stops repetition. capture/gate.py compares thumbnails and keeps heartbeats. live/agent.py uses changed regions and an async event loop. providers/openai_realtime.py, server/__init__.py and mcp/__init__.py cover realtime, WebSocket and tool transport. There are Swift app components and Windows-specific display code, plus Rust clients. These are reference mechanisms, not evidence of parity or permission to use paid models.
