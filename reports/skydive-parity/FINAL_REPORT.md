# Jarvis Orb · Windows engineering checkpoint

## Verdict

Synapse ran in the production Electron Orb. It performed real local work and overlapped independent operations. This is a development checkpoint. Foreground changes, browser autonomy, voice reliability and general planning still fall short of daily unattended use. No parity score is warranted.

## Changes

The audit and implementation notes are in REPOSITORY_AUDIT.md and FINAL_ARCHITECTURE.md. Primary changes cover overlay/orb*, the Windows speech and interaction helpers, Orb page and Island, CommandBar, API chat and Synapse routes, instrumentation, OS audio and window access, the Synapse router, stream adapter, privacy, session, cancellation, orchestrator, diagnostics and browser modules. No new package is required. The old blind media fallback and unverified automatic code execution were removed from this path. Specialist routes remain, but feature compatibility outside the Orb is incomplete. The previous local history and pre-work tag are retained. A repository commit appeared during testing. Its history was preserved.

## Actual results

Run IDs refer to per-request raw JSON. Each is a separate build or phase. Results must not be pooled into one product success rate.

- before versus after. The nine-request local baseline improved from 2 to 9 on the measured path. A separate UIA inspection of ApplicationFrameHost confirmed Calculator read 4,410. The earlier CalculatorApp handle probe returned null. Stop measured acknowledgement with no active workers, not emergency-stop reliability.
- complex, retest and final. The initial five cases had two incomplete runs. The final five met the defined outcomes, including a real 404 and no dependent file. The first case launched or focused Notepad, retrieved two registry records, categorized five fixture files, detected a duplicate and saved a combined report in 1,168 ms. Registry comparison here means side-by-side metadata only. The fixture does not exercise arbitrary documents.
- fresh. Thirty held-out cases against the intermediate build with model credentials withheld. 10 passed, 2 partial, 11 failed, 4 unverified and 3 clarifications. No inference availability was assumed. All 30 are in the denominator. There is no proof these are statistically independent of the full project history. Median 124.5 ms, nearest-rank P95 4,787 ms and maximum 4,894 ms across all responses, including fast refusals. This does not describe successful-task latency. Six Electron processes were sampled at 727–787 MiB over approximately 39 seconds, excluding the server and helpers. No one-hour soak.
- parallel2. Three form submissions with separate IDs. Two independent registry intervals overlapped and ended after both other responses. Volume plus resolution arrived 25 ms after submission and a calculation arrived in 24 ms. The registry report arrived in 1,029 ms. These are response record times. Pixel latency, TTS, lost input during sustained typing and safe mid-operation cancellation remain unmeasured. An earlier parallel run dropped the volume objective during a routing regression.
- nav2 through navVerify. Separate live observations showed the panel at 95 and back at 100. A standalone UIA check identified the Display slider. The observer process sometimes timed out, so later claims without readback are unverified. The missing tool test left selection unchanged. Fast successful menu tests and slow focus failures both occurred. In one repeat Windows exposed a tiny Pop-upHost as another Paint window. The matcher now excludes transient hosts. This does not solve contention for a busy foreground.
- cross. Confirmed multiple UIA state changes, package data and report files. A separate Calculator inspection read 1,924. The two-window case ended with Line selected and View expanded. Review raw outputs for cold and warm variation. The time to the first physical change was not measured.
- challenge, real and examples. The first run of the four supplied prompts failed. Later Windows samples independently matched the ranked RAM groups. Visible-window heuristics gave suggestions but did not establish project-level understanding. The managed YouTube session failed. No playback, subtitles, intro skip or same-channel timestamp acceptance.
- followup. Existing file protection worked. A code draft timed out. No independent test of a generated project fix passed. Live microphone validation was skipped at user request. Android and voice remain manual.

## Pill, microphone and drawing

The compact and expanded pill use grid tracks. The expanded controls replace the readout instead of covering its text. Electron screenshots and DOM measurements are in layout-rest.png, layout-hover.png and layout-raw.json. The three sampled arrangements returned no rectangle overlaps. These checks are not all DPI or transition combinations. Windows recognition is opt-in. The mic remained off during the acceptance session.

The initial sketch request was blocked by two 429 responses. Other free-model responses were incomplete or invalid. The adapter now normalizes flat and paired coordinates, with bounded numeric validation. Sketching requires Paint in front and clear white space in an untitled document. The helper samples expected stroke positions and checks foreground identity. This verifies motion, not whether the subject is recognizable. The boat, star and diamond requests all failed visual inspection even when the helper verified the generated lines. The test strokes remain unsaved on the Paint canvas. The later retry switched to larger eligible free models for geometry and code. No subject templates or hidden execution plans were supplied.

## Performance and provider evidence

The largest actionable resource issue was 34 simultaneous PowerShell audio-meter children of the existing Next development process. After the authorized restart and worker cleanup, 12 audio requests used one child. About 6.5 GiB became available at that sample, which also reflects changing build load. Development Next later used over 2 GiB again. A production test server sampled around 300–390 MiB. Working sets overlap. This is not total private memory, battery or GPU evidence.

The isolated server fetch log recorded 32 inference attempts, also counted individually in model-performance.csv. Of these, 18 completed streams, 10 returned HTTP 429, one returned HTTP 400, and three were incomplete. The provider count includes unsuccessful or unhelpful responses. Separately, two tightly capped zero-price provider diagnostics identified a mandatory-reasoning setting (400) and confirmed an eligible alternative (200, 22 reported tokens). Metadata probes were separate from inference. The live desktop regression prompts were handled locally except for public registry reads.

The free adapter checked OpenRouter live catalog prices and restricted requests to free variants. See model-performance.csv for actual attempts, including failed requests. The accepted route used NVIDIA Nemotron Lightning through OpenRouter. Gemma returned 429. Several streams timed out. A successful HTTP stream does not validate its plan. The replaced Google credential returned 403 CONSUMER_SUSPENDED. Fix the project first and rotate the disclosed credential locally. Direct NVIDIA and Groq model listings do not establish free inference eligibility. The acceptance environment allowed no paid inference route and enabled no billing. No account ledger was inspected. Global enforcement across all standalone legacy services is unproven.

## Comparison with [OpenAI's public description](https://openai.com/index/meet-skydive/)

| Area | Evidence and judgement |
|---|---|
| Perception and context | Partial. Foreground, UIA and process evidence with limited follow-ups. No general live visual reasoning. |
| Voice and interruption | Not yet comparable. Local push-to-talk and stop controls exist. No physical microphone, acoustic or hung-backend acceptance. |
| Computer control and recovery | Partial. Real native actions and readback, but focus and unseen tasks fail. |
| Streaming and autonomy | Not yet comparable. SSE transport buffers a plan before execution. No universal application agent. |
| Multitasking | Partial. Measured overlap for a small set. Selective cancellation under load remains unverified. |
| Visual guidance | Not yet comparable. Existing overlays and coordinates do not establish tracked guidance. |
| Latency, resource usage and models | Not directly measurable against proprietary implementation. No assumptions about its training or internals. |

Remaining work includes validated browser playback and recovery, more general read-only exploration, approval-bound consequential operations, full-duplex audio, device tests, generalized coding, end-to-end interruption and extended process-tree measurement. Wrong-action and intervention rates lack complete observation coverage. No catastrophic or consequential wrong-target event was identified in these recorded tests, which cannot establish zero risk.

## Live release verification

The final Next 15 production build was copied without build cache into the ignored .next-orb-1220 directory after checking source equality. It replaced the development server bound to 127.0.0.1 on port 3000. The separate test service on 3046 was stopped. The HTML pages, JavaScript asset, voice privacy and system audio returned HTTP 200. The phone broker and Synapse socket listened on 3311 and 3099. Existing missing-table errors predated this work. A SQLite backup outside the repo passed quick_check before applying the two pending additive repository migrations for desktop storage and the receipt channel. The DesktopTimer query now succeeds. The standard Electron entry loaded the local production page and registered Ctrl+Shift+O and Ctrl+Shift+X.

- A sample of the development worker before switching was 3,253,338,112 bytes working set. The production worker measured 331,317,248 bytes near launch and about 460 MiB in a later active sample. These are different stages of use. Do not treat them as apples-to-apples peak memory tests. Pauses between observed runs did not count as a monitored soak.
- desktopLive and liveLookup include browser UIA timeouts. Restricting native browser traversal to the UI outside the document and caching properties fixed the sampled lookups. toolbar found Back at (25,80), New Tab at (663,26) in Chrome and (355,27) in Comet. Independent read-only enumeration found (25,80), (662,26) and (354,27). The missing Home button was correctly reported. Warm lookups took 207–450 ms. The cold request took 3,550 ms. These timings are not a promise for arbitrary controls. The result was position lookup only.
- daily completed five tasks in 856 ms. Its volume evidence was too far apart in time for independent confirmation. A harness-only attempt to observe Core Audio inside Electron crashed the observer before submission. The observer now uses an independent Node process. verifyLive repeated a different five-objective task in 1,570 ms including two live npm package records, saved file, fresh display dimensions, volume independently read at 19 percent before and after, and all five fixture files with the duplicate pair preserved. The package name biome resolved to the literal npm package, not a disambiguated project. RAM ranking took 491 ms and matched the independent top three. No app was closed by the assistant.
- The vector sailboat retry with an eligible multimodal model took 10,055 ms. The two strokes resembled a sail and triangular base. This is a partial drawing result rather than reliable semantic verification. See vector-1-canvas.png. Lines from previous failed tests remain on the unsaved test canvas. No existing document was saved or discarded.

## Start

The installed release is already running. To restart this exact build from PowerShell in the nested jarvis folder, set $env:JARVIS_DIST_DIR='.next-orb-1220' before npm run start. Run npm run orb in another terminal. A clean checkout needs a build first.


From the nested jarvis folder, use npm run build and npm run start on a free loopback port, then npm run orb in another shell. The standard port is 3000. Do not rebuild into an active development server's .next directory. The isolated test copy used port 3046. The reproduction guide describes isolation and remaining manual validation.

## Final component checks

Production build and TypeScript checks succeeded. The isolated Synapse suites reported 15, 15 and 16 passing checks respectively with zero failures. These checks are separate from live acceptance results.
