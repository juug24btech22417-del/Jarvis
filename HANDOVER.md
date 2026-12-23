# JARVIS Handover — Active Continuation Document

Last updated: 23 December 2026
Base checkpoint: `35c4098` (outer repo), nested `jarvis/` has pre-existing uncommitted changes that were preserved.

## Current build status

- TypeScript check: `npx tsc --noEmit` in `jarvis/` passes.
- Synapse suites: `synapseGoal` new, `synapseInteractionMatch` 34/34, `synapseGeneralization` 22/22, `synapseRecovery` 25/25; earlier suites remain passing.
- Live recovery: `scripts/checkpoint-live-test.ts` passes 8/8; deterministic focus-pulse recovery succeeded on the first attempt (`Recovered interaction after environment change in 449 ms`).
- Learned strategy switching: `scripts/strategy-switch-live.ts` passed live (UIA locate baseline `Personalization · ListItem` -> seeded experience -> `Personalization · OCR text centered`; original experience store restored).
- Production build: isolated `next build` succeeded into `jarvis/.next-orb-goal` (`EXIT:0`); running service on port 3000 was not touched.
- Production Electron Orb evaluation (`goal30d`): **35/38 passed (92.1%)** across 38 fresh goal-level objectives with independent verification; 2 free-model calls for coding only, 0 paid inference. Evidence: `reports/skydive-parity/goal30d-raw.json`, cases in `reports/skydive-parity/goal30-cases.json`, runner `jarvis/scripts/orb-goal30.cjs`.
- Not deployed to port 3000; deployment requires user approval.

## Completed work (checkpoint 5 — goal-driven autonomy; 23 December 2026)

Goal: accept goal-level outcomes (not only control-level instructions), choose apps/controls/actions and verify outcomes through existing Synapse architecture, without task-specific regex handlers or hardcoded app workflows.

### Implemented (existing components extended; no per-app workflow rules)

- `jarvis/src/lib/synapse/goal.ts`: generic verb/role grammar (`interpretGoal`) and semantic control scorer/planner (`planGoalAction`), validation (`validateGoalSpec`), token/stem/synonym matching tightened so short words like time/timer do not collide.
- `jarvis/src/lib/synapse/interaction.ts`: new `goal` operation loop with bounded replanning (visited controls), verified set/select/expand/click/type actions, safe disclosure exploration, scroll, browser DOM and OCR fallback, cold-start re-observation, and learning via `learnUi`.
- `jarvis/src/lib/synapse/domGoal.ts`: CDP DOM grounding provider for already-debuggable Chromium (`JARVIS_CHROME_DEBUG_PORT`, default 9222); uses the same planner and verifies DOM/title/value changes.
- `jarvis/src/lib/synapse/unifiedRouter.ts`: `ui_goal` router tool, goal branch ordering, clause splitter that joins `and` only before action verbs (keeps labels like "Privacy and security"), sequential dependency ordering for desktop actions, last-app context; folder false-positive guard.
- `jarvis/src/lib/synapse/contextPlan.ts` and `recovery.ts`: `solveUiGoal` model binding; `ui_goal` is never auto-retried, classified and mapped to UIA strategy.
- `jarvis/scripts/win-helper.ps1`: cached UIA state fields when `states:true` (`toggle`, `selected`, `expand`, `value`, `rangeValue`); capture by target `hwnd`; `scripts/synapse-controls.ps1`: CheckBox/RadioButton and desired On/Off state verification; safety blocklist.
- Tests: `jarvis/tests/synapseGoal.test.ts`; `scripts/strategy-switch-live.ts`; `scripts/orb-goal30.cjs` + `reports/skydive-parity/goal30-cases.json`; deterministic focus-pulse fix in `scripts/checkpoint-live-test.ts`.
- Fixture: `jarvis/scripts/fixtures/goal-demo.html`.

### Live evidence (23 December 2026)

- **Electron Orb production evaluation** (`reports/skydive-parity/goal30d-raw.json`, `goal30d-orb.log`; isolated next build, server port 3077, isolated SQLite copy): 35/38 passed, 0 user-intervention tasks, 0 paid inference; coding made 2 free-model calls (`modelCalls: 2`). Categories passed: native Settings 6/6, Clock 4/4, Calculator 5/5, Paint 4/4, file management 6/6 (largest/newest/analyze/organize + Downloads/Documents), research 3/3 (npm/pypi live registry checks), third-party VS Code 1/1, coding 2/2 (written scripts independently executed, output 42), browser navigation 2/2, browser DOM 2/2 (Dark preview toggle + search verified by window title), multitasking 0/2 strict.
- Latency (35 successful tasks): min 66 ms, median 1,095 ms, mean 1,142 ms, max 5,086 ms. Electron working set max 737 MiB; sampled Node/Electron total working set 1,367 MiB -> 1,554 MiB (17 processes). Recovery in the 38-task run: 0. `goal30d` 3 failures: (1) OCR fixture through Electron Orb returned success reply but independent window title did not show `CONFIRMED`; (2) multitask Settings+Calculator failed Settings cold-start before Accounts opened (goal loop's bounded cold retry was 2x320 ms in that build); (3) multitask Paint+Clock: product replied Paint Magnifier On and Clock World clock opened; independent verifier incorrectly looked for a selected ListItem in Clock (Clock navigation entries are Buttons/page content, not SelectionItem), so strict record counts it failed; Paint toggle independently confirmed On.
- **Standalone OCR/DOM probes** (direct `routeWithSynapse`): OCR fallback clicked Beta Report and changed Edge title to `Goal Fixture - CONFIRMED`; DOM toggle/search changed titles to `Goal Fixture - Dark On` and `Goal Fixture - Search alpha`; a later direct retry hit the known background focus race (`goal-browser-live.log`). In the Electron Orb run, DOM tasks passed; OCR fixture did not independently confirm.
- **Recovery live** (`reports/skydive-parity/live-checkpoint-raw.json`): 8/8 passed, including focus-change recovery on first attempt in 449 ms; deterministic pulse via ready/trigger files fixed the previous harness race.
- **Learned strategy switching live** (`reports/skydive-parity/strategy-switch-live-raw.json`): baseline UIA locate 1,565 ms; after seeding verified OCR experience, same request returned `Personalization · OCR text centered at 134, 404` in 902 ms, with fresh `ui_locate vision_mouse ok` entry; experience file restored byte-for-byte.
- Earlier harness runs `goal30-raw.json` (29/38) and `goal30b/c-raw.json` exposed a test-harness limitation (leaving prior UWP apps open blocked background focus changes from the Node server). Runner now closes test apps between categories; that is a desktop foreground-lock limitation, not a change to safety or inference policy.
- Deployment: not deployed. `.next` and port 3000 untouched.

### Limitations / not verified

- OCR fallback through the actual Electron Orb was not independently confirmed in the final run (OCR works in direct probes; reply claimed success but title stayed unchanged). Vision tier is local OCR + screenshot-change verification, not a paid vision model.
- Clock navigation controls are Button/page-content based, so selected-state UIA probing is not a valid independent check; page content (`Laps and Splits`, `Add an alarm`, `Local time`, `Reset`) was used.
- Background Node cannot always steal foreground from an already-open immersive UWP app on Windows; harness closes apps between categories. Fresh launches work.
- Multitask Settings+Calculator failed on cold Settings UI readiness in the final run; increasing cold re-observation budget is the recommended next fix.
- Earlier unverified areas remain: YouTube playback, physical microphone, Android/continuity, long-duration stability. No paid inference added.

## Completed work (checkpoint 4 — grounded interaction primitives, recovery unblocking, bounded learning; 22 December 2026)

Goal: safely ground `click`, `type`, `select`, `expand`, `scroll`, `list` and `locate` across unfamiliar apps; explore hidden controls; verify outcomes; replan/unblock after recovery; feed verified outcomes into strategy selection; keep offline reasoning deterministic and paid-inference-free.

### Implemented (existing components extended; no new planner)

- `jarvis/src/lib/synapse/interaction.ts`: new `click`, `type`, `scroll` operations; `select` accepts `ListItem` as well as `TabItem`; disclosure exploration is limited to navigation/menu-style controls with ranking. Every action works from a fresh accessibility tree, checks the target identity before acting, blocks consequential names, and verifies an actual outcome (tree change, focus change, pixel change, ValuePattern readback, or UIA scroll position change). `click`/`type` are mutation-sensitive and are never auto-retried by router recovery. OCR grounding (`ocrGround`) is available as a read-only/fallback locator. Experience ranking now controls grounding strategy order (`selectStrategyBandit`, alpha 10), including an OCR-first path when learned history ranks it first.
- `jarvis/scripts/synapse-controls.ps1` + `win-helper.ps1`: Edit ValuePattern typing with empty-field guard and readback; ListItem SelectionItemPattern; UIA scroll provider with position verification (wheel fallback requires pixel change); control fingerprint helper; DPI-aware coordinate handling added in `jarvis/src/lib/os/input.cjs` so UIA rectangles match injected mouse events at 125% scaling.
- `jarvis/src/lib/synapse/experience.ts`: exported pure `rankStrategyCandidates` plus `selectStrategyBandit` wrapper; serialized write queue; existing 500-entry cap kept. `unifiedRouter.ts` records verified `ui_<operation>` outcomes and uses the ranking for future grounding selection.
- `jarvis/src/lib/synapse/recovery.ts` + `unifiedRouter.ts`: recovery can unblock dependent objectives after a prerequisite succeeds, re-running the dependents through the same node runner so safety gates, locks, guards and timeouts stay intact; objective coverage check (`uncoveredObjectives`) replaces weaker model/lookup coverage; local compound parsing inherits the active app across clauses and validates against the full request; offline schema/grammar (`contextPlan.ts`, `offlinePlanner.ts`, `scripts/orb-planner.py`) includes the new primitives.
- Unit tests: `tests/synapseInteractionMatch.test.ts` (34/34), new `tests/synapseGeneralization.test.ts` (22/22), existing `synapseRecovery` 25/25, `synapseSuite` 15/15, `synapseFull` 16/16, `synapsePhase1` 15/15, `npx tsc --noEmit` clean.

### Live evidence (real Windows desktop, zero paid inference)

- `reports/skydive-parity/primitives-live-raw.json`: 11/11 passed — Clock open, Stopwatch auto-discovery without explicit expand, ListItem select verified via page text, Paint list controls, Settings ValuePattern type verified independently, Settings scroll verified with independent scrollpercent/screenshot, Calculator click Eight verified by independent UIA display, prerequisite recovery unblocking a compound dependent (`Clear` + `Seven`).
- `reports/skydive-parity/e2e-30-raw.json`: **32/32 passed across 5 apps** (Settings 9, Calculator 8, Clock 4, Paint 7, Notepad 4 read-only). Every task ran through `routeWithSynapse` (same production router path as `/api/chat`) and was checked independently by `scripts/e2e-verify.ps1` (UIA exists/value/selected/toggle/scrollpercent/screenshot thumb/focused) or desktop foreground state. Tasks included fresh locate targets, search-box typing, UIA scrolling both directions (independent scroll position + thumbnail), ListItem navigation in Settings, arithmetic button clicks with independent display/expression checks, disclosure toggle navigation, tool selection toggles/focus in Paint, and read-only menu/control locates in Notepad.
- Regression: `scripts/expand-nav-live-test.ts` 3/3 passed; `scripts/recovery-live-test.ts` 3/3 passed. `scripts/checkpoint-live-test.ts` passed 7/8 in the final run: the focus-change recovery case failed because the test pulse finished before the focus-restore attempts and subsequent attempts were skipped by the Windows foreground lock (`recovery-live-test.ts` exercises the same recovery path and passed).
- `jarvis/.jarvis/synapse-experience.json` was reverted after tests (`git checkout -- jarvis/.jarvis/synapse-experience.json`); scratch probe files were not kept as deliverables; test app windows were closed and existing Notepad was left untouched.

### Limitations / not verified

- OCR grounding was probed live read-only against Settings (OCR returned 51 recognized labels) but UIA matched every task in the 32-task suite, so OCR fallback and OCR click were not the winning path in the final evaluation; OCR-click remains live-unverified. Strategy ranking and OCR-first switching are covered by unit checks, not by a separate seeded live flip.
- `checkpoint-live-test.ts` has a focus-thief timing flake in this environment (7/8); see above.
- Production `next build` + Electron Orb were last verified in checkpoint 3 (`chk1222-a-raw.json`, 4/4) and were NOT re-run after checkpoint 4 edits. Live checks here called `routeWithSynapse` directly; the running service on port 3000 still runs the older build.
- Task Manager (limited custom UIA tree) and an existing File Explorer window (background/focus safety) were excluded from the 32-task suite. No destructive, save, purchase, or document-editing actions were attempted.
- Free-model provider unavailability remains (`No free provider currently available` / 429 / 400); deterministic local parsing and offline planner are the fallback. No paid inference or quota bypass was added.
- Still unverified from earlier handover: YouTube playback, physical microphone, Android/continuity, visual guidance latency, long-duration stability. Dynamic replanning here is step/strategy-level recovery plus dependent unblocking, not a full model re-plan.

## Production build and Electron Orb check (22 December 2026)

- Isolated production build succeeded with `JARVIS_DIST_DIR=.next-orb-chk1222` (next 15.5.29, no error). The running service on port 3000 was not touched.
- Started the build on loopback port 3056 with an isolated SQLite database and separate remote/WS ports, then ran the real Electron Orb through `orb-run.cjs` (form input path). Evidence: `reports/skydive-parity/chk1222-a-raw.json`, cases in `chk-checkpoint.json`.
- All 4 Orb prompts passed (0 model calls, route `reflex`):
  1. `Please switch to Windows Clock` (Clock was closed) -> `clock is ready.`, tool `focus`, verified true, 2,204 ms.
  2. `Expand the navigation menu in Clock` -> `Toggle navigation activated.`, tool `interaction`, verified true, 1,424 ms.
  3. `Find the Timer tab in Clock` -> `Timer · ListItem centered at 234, 167 in ApplicationFrameHost.`, verified true, 226 ms.
  4. `Find the Gooseberry button in Clock` -> `interaction [incorrect target]: No exact accessible match ...`, verified false, 1,701 ms.
- The test server was stopped and temporary files removed. The staged build remains in `jarvis/.next-orb-chk1222` (ignored). To run it: set `$env:JARVIS_DIST_DIR='.next-orb-chk1222'` in PowerShell from `jarvis/`, then `npm run start` when port 3000 is free.
- Not covered in this Orb run: bounded recovery focus-steal scenario through Electron (verified via `routeWithSynapse` live test), YouTube, voice, phone, Android.

## Live test evidence (22 December 2026)

Raw files: `reports/skydive-parity/live-checkpoint-raw.json` and `reports/skydive-parity/recovery-live-raw.json`.

Passed on the real desktop (all with 0 model calls):

- `Please switch to Windows Settings` while Settings was closed opened Settings and focused it in 1,116 ms (`focus` completed).
- `Expand the Edit menu in Notepad` opened Edit. `Find the Select all menu item in Notepad` then replied `Select all · MenuItem centered at 413, 862 in Notepad.` (role-word matching fixed).
- `Find the Gooseberry button in Notepad` replied with category `[incorrect target]` and the visible alternatives.
- `WorldModel.getLastSemanticTask()` recorded the verified locate request; `synapse-experience.json` received the interaction outcome.
- Bounded recovery: a real focus steal during `Find the Clear button in Calculator` caused `environmental change`; attempt 1 recorded a failed retry evidence line, attempt 2 recovered in 273 ms with evidence `Recovered interaction after environment change in 273 ms` and the correct result.

Not covered live: Electron Orb input, HTTP `/api/chat` transport, production build, YouTube, voice, phone.

## Completed work (checkpoint 3 — collapsed navigation expansion)

Live evidence: `reports/skydive-parity/expand-nav-live-raw.json`.

- Root cause: Windows 11 packaged apps such as Clock start with the navigation pane collapsed. The accessibility tree does contain the app content, but Timer/Stopwatch/Alarm are hidden until `Toggle navigation` is activated. The old `expand` operation accepted only MenuItem controls, and the helper only supported buttons with TogglePattern.
- `interaction.ts`: added `isDisclosureLabel` (navigation/menu/sidebar/options style names only). `expand` can now match a named disclosure button, or a disclosure button whose name contains the requested disclosure word (for example `navigation menu` -> `Toggle navigation`). Arbitrary buttons such as Delete, Close or Clear are rejected. Normal menu expansion is unchanged.
- `unifiedRouter.ts`: local parsing of `Expand the navigation menu in <app>` (and similar disclosure phrases) creates a bounded `interaction` expand step. The model path gains the same capability through the existing `expandMenu` binding and safety checks.
- `scripts/synapse-controls.ps1`: button activation now tries TogglePattern, then ExpandCollapsePattern, then InvokePattern. InvokePattern success requires a visible accessibility-tree change, so a click alone is not treated as success.
- Live result: `Find the Timer tab in Clock` failed before. `Expand the navigation menu in Clock` replied `Toggle navigation activated.` Then `Find the Timer tab in Clock` replied `Timer · ListItem centered at 234, 167 in ApplicationFrameHost.` All 3 live checks passed.
- Unit checks: `synapseInteractionMatch` 17/17, `synapseRecovery` 25/25, `synapseSuite` 15/15, `synapseFull` 16/16, `synapsePhase1` 15/15, TypeScript clean.

## Completed work (checkpoint 2 — control matching and switch-to-open)

Evidence: latest raw runs in `reports/skydive-parity/`.

- Root cause 1: `interaction.ts` only stripped single-word role suffixes (`button`, `menu`, `tab`, ...). A label like `Select all menu item` kept `menu item` in the name, so `No exact accessible match` was returned even though `Select all` was visible.
  Fix: exported `parseControlLabel` and `matchControlLabel`. They strip role phrases (`menu item`, `menu entry`, `tool button`, `check box`, ...), map them to UIA control types, ignore generic role words in token fallback, and still return every exact match so ambiguity is reported. Used by the live `interact` lookup.
- Root cause 2: `switch to Windows Settings` was parsed as `focus`. When Settings was not running, `openApp(..., focusOnly=true)` failed with `No open settings window.`
  Fix: in `unifiedRouter.ts`, a `focus` step that fails with `No open <app> window.` now opens the app instead. Other focus errors still fail unchanged. Opened apps are still recorded on the action tape.
- New test `jarvis/tests/synapseInteractionMatch.test.ts` (11 checks) covers role suffix parsing, locate/select/expand matching, disabled controls, missing controls and ambiguity.

## Completed work (this checkpoint)

Goal: start closing the adaptive-recovery and learning-loop gaps in the production Synapse router.

### New: `jarvis/src/lib/synapse/recovery.ts`

- `classifyFailure(message)` maps real router error strings to nine bounded categories:
  `environmental_change`, `permission_restriction`, `provider_failure`, `ambiguous_objective`,
  `missing_application`, `incorrect_target`, `invalid_plan`, `verification_failure`,
  `unsupported_operation`. Each returns a short user-facing reason and a `recoverable` flag.
- `shouldRetryWithFreshObservation(tool, info)` allows at most one retry, and only for
  read/observation/navigation tools (`interaction`, `screen_inspect`, `file_query`,
  `folder_open`, `app_open`, `focus`, `explorer_action`) when the failure is an
  environment change. Writes, drawing, media, and clarifications are never retried.
- `strategyForTool(tool)` maps router capabilities to the existing experience strategy
  names (`filesystem`, `uia`, `playwright`, `native_api`).

### Changed: `jarvis/src/lib/synapse/unifiedRouter.ts`

- After `runTaskGraph`, failed nodes are classified. A failed read/navigation node whose
  error is an environment change gets ONE bounded recovery attempt: refresh the observed
  desktop (`observed()`) and re-run only that node. Completed results are preserved.
  If the process is aborted, recovery stops and existing cancellation behavior is kept.
- Failed reply lines now include the classified category, e.g. `interaction [incorrect target]: ...`.
- `RoutingTrace` has a new optional `failures` array with `{tool, category}`.
- Verified/failed router outcomes are now recorded into existing stores:
  `WorldModel.recordSemanticTask(...)` (previously unused by the router) and
  `recordExperience(...)` per step, written sequentially to avoid lost updates.

### Changed: `jarvis/src/lib/synapse/index.ts`

- Barrel export for `./recovery`.

### New test: `jarvis/tests/synapseRecovery.test.ts`

Covers classification from actual router error strings, the retry policy, strategy mapping,
and graph behavior when one node fails while independent work continues.

## Important architectural decisions

- The authoritative path remains `overlay/orb.js -> /orb -> CommandBar -> POST /api/chat -> routeWithSynapse -> runTaskGraph`.
- No new planner or intelligence engine was created. Recovery and learning extend existing router, WorldModel and experience components.
- Safety is unchanged: retries go through the same safety gate, resource locks, cancellation guard and timeouts inside each node.
- No paid inference, no credential use, no new dependency.

## Known regressions

None observed in the local suites. Live desktop behavior of the single retry has not been exercised.

## Test commands (from `jarvis/`)

```bash
npx tsc --noEmit
npx tsx tests/synapseRecovery.test.ts
npx tsx tests/synapseInteractionMatch.test.ts
npx tsx scripts/expand-nav-live-test.ts
npx tsx tests/synapseSuite.test.ts
npx tsx tests/synapseFull.test.ts
npx tsx tests/synapsePhase1.test.ts
```

Production flow (per `reports/skydive-parity/benchmark-reproduction.md`; do not rebuild into an active dev server's `.next`):

```bash
npm run build
# set JARVIS_DIST_DIR to an isolated output directory if needed
npm run start
npm run orb   # separate shell
```

## Pending / recommended next steps

1. Run the production Electron Orb with an isolated build and verify in raw traces that a focus-change failure gets one recovery attempt and that `failures` category appears in the reply.
2. Validate that `recordExperience` entries from the router reflect independently verified outcomes and do not grow unbounded on disk.
3. Live test result: control matching, switch-to-open, classification, learning record and bounded recovery now pass (see evidence above).
4. Collapsed navigation expansion is implemented and verified live (see checkpoint 3). After expanding Clock navigation, a tab is located as `ListItem`; `select` still only accepts `TabItem`, so selecting a ListItem tab is a possible next live case if evidence shows it is needed.
5. Free-model availability still dominates many failures (`No free provider currently available`). Deterministic local coverage or a better offline planner remains the main fallback path; do not add example-specific regex handlers.
6. Continue wider generalization: general click/type primitives with grounding, objective-coverage verification for model plans, streamed validated action dispatch through the production path.
7. Isolated production build and Electron Orb path are now verified for checkpoints 1-3 (see evidence above). The live service on port 3000 still runs the older build; deploy the staged `.next-orb-chk1222` only with user approval.
8. Still unverified from earlier handover: YouTube playback, physical microphone, Android/continuity, visual guidance latency, long-duration stability. Do not treat as passing.

## Relevant file locations

- Router: `jarvis/src/lib/synapse/unifiedRouter.ts`
- Recovery policy: `jarvis/src/lib/synapse/recovery.ts`
- Orchestrator/DAG: `jarvis/src/lib/synapse/orchestrator.ts`
- World model / working memory: `jarvis/src/lib/synapse/worldModel.ts`
- Experience store: `jarvis/src/lib/synapse/experience.ts`
- Reports and raw evidence: `reports/skydive-parity/`
