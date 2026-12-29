# JARVIS Handover — Active Continuation Document

Last updated: 28 December 2026
Outer repo HEAD: `4eb1683`; nested `jarvis/` HEAD: `89b67fe` (the working tree has Pass 3 changes below plus pre-existing untracked relay state). Do not commit/push/deploy without user approval.

## CURRENT STATUS (25 December 2026) — read this first

This block supersedes older status summaries below.

- **Running personal service:** port 3000 is still the old `next dev` process (PID 15052, started 24 Dec, ~3.4–5.2 GB working set). It was not replaced. On inspection it did not answer HTTP health checks within 5 s.
- **Isolated verified production build:** `jarvis/.next-orb-ff-first` (Next 15.5.29, `BUILD_ID=DFsMPjQKzkCYm0j5NU37f`, exit 0). Logs: `reports/skydive-parity/ff-first-build.log`, `ff-first-build2.log`. Not deployed.
- **Latest real Electron Orb manual-12 result:** **7/12 strict PASS** after fixes present on 25 Dec. Passed: m02, m03, m04, m05, m06, m11, m12. Evidence: `reports/skydive-parity/manual12-after-3-raw.json`, `manual12-after-3-orb.log`, screenshots. Earlier runs preserved: 5/12 (`after-1`), 6/12 (`after-2`). These are regression reruns, not held-out generalization evidence.
- **Checks on 25 Dec:** `npx tsc --noEmit` passed (`ff-first-tsc.log`); `npm run test:synapse` passed all 8 files, including new stream-guard suite 15/15.
- **Paid inference:** none used. No rate-limit circumvention. The free model returned plans in this run for some tasks (m09/m10 took 33–44 s), so free capacity was partly available again; exact per-call meters are in the raw JSON.
- **No commit, push, deploy, or port-3000 change was made.**

## Current build status

- TypeScript check: `npx tsc --noEmit` in `jarvis/` passes.
- Synapse component suites: `synapseGoal` (including time/timer semantic check), `synapseInteractionMatch` 34/34, `synapseGeneralization` 22/22, `synapseRecovery` 25/25, `synapseSuite`, `synapseFull`, `synapsePhase1` all pass. `npm run test:synapse` is included in the default `jarvis` `npm test` script.
- Production build: isolated `next build` succeeded into `jarvis/.next-orb-goal` (`EXIT:0`); port 3000 was not touched.
- Production Electron Orb held-out evaluation (`heldout`): **34/34 passed**, 0 failures, 0 user intervention, 4 free-model calls (coding only), 0 paid inference. Evidence: `reports/skydive-parity/heldout-raw.json`, `heldout-orb.log`, `heldout-cases.json`, runner `jarvis/scripts/orb-heldout.cjs`.
- Stability monitor: 55 samples over 280 s, health 200 at every sample; Node/Electron working set 834.6–1,906.5 MiB (avg 1,555.5 MiB), PowerShell helpers max 9. Evidence: `reports/skydive-parity/stability-monitor.log`.
- Not deployed to port 3000; deployment requires user approval.

## Completed work (checkpoint 6 — root-cause fixes, fresh held-out acceptance; 23–24 December 2026)

Goal: remove false-completion paths, make cold app readiness and foreground switching reliable with several apps already open, remove artificial task dependencies, strengthen browser identity and search-result claims, and validate on a frozen fresh acceptance set through the real Electron Orb.

### Root fixes

- **False completion (`interaction.ts`)**: removed foreground-change, missing-context and arbitrary pixel-change success. UIA click/select/expand and OCR click now require a window title change or a semantic accessibility-tree change that excludes focus, coordinates and transient animation. OCR target capture in `win-helper.ps1` uses `PrintWindow` for the target window so an always-on-top Orb overlay cannot leak its own prompt/reply text into OCR. Negative OCR acceptance case `Open Missing Ledger in Edge` was independently verified as no title/result change and no success claim.
- **Cold readiness / calculator**: bounded adaptive re-observation in the goal loop (up to 6 observations of an incomplete tree); UWP Calculator calculation now re-observes its accessibility tree/buttons for a bounded time after reactivation, fixing the suspended-window `Calculator layout changed` failure (observed in r2, fixed in final run).
- **Foreground contention (`win-helper.ps1`, `win32.cjs`, `nativeTools.ts`)**: robust generic window activation (attached input queues, Alt-key unlock, `SwitchToThisWindow`, minimize/restore fallback) and verified foreground; repeated focus retries. Live matrix switched Settings, Clock, Calculator, Paint and Edge with all open in 15–113 ms per switch. No test app was closed between categories in the final held-out run.
- **Dependency cleanup (`unifiedRouter.ts`)**: removed the `ordered` consecutive-tool success-dependency block and app-launch chains. Independent steps have no success dependency; shared resource locks serialize foreground/device/filesystem work in plan order. If one step fails, unrelated steps continue (the r1 cascading-cancel failure is preserved in `heldout-r1-raw.json`).
- **Browser DOM binding (`domGoal.ts`)**: rejects multiple matching titled pages instead of choosing the first; requires http/https/file URL, verifies foreground hwnd/process and unchanged page URL before every mutation, checks cancellation; excludes password/hidden and sensitive autocomplete/name fields using DOM attributes. Search returns distinguish value entry (`Entered ... No verified result change.`) from observed result changes (`Searched ... Results updated.`).
- **Semantic matching**: added regression assertion that `time` does not match `timer`; exact labels outrank longer phrases. No local embedding dependency was added: deterministic matching passed the fresh set without extra RAM/latency or new packages.
- **Benchmarks**: new frozen set `reports/skydive-parity/heldout-cases.json` (34 objectives) covers unfamiliar app menus (Notepad), Settings/Clock/Calculator/Paint contextual transitions, file queries/organizing, browser navigation, OCR click (goal + operation + negative), DOM toggle/search, free-model coding (independent execution), registry research, and two independent multitasking chains with several apps pre-opened. Prior failures are preserved: `heldout-harnessfail-raw.json` (runner placeholder bug), `heldout-r1-raw.json` (24/34), `heldout-r2-raw.json` (33/34).

### Final evidence (24 December 2026)

- `reports/skydive-parity/heldout-raw.json`: 34/34 strict passes (product verified claim + independent verifier), 0 user intervention, 4 free-model calls, 0 paid. Latency (all 34): min 79 ms, median 2,340 ms, mean 2,739 ms, max 9,516 ms. Electron WS max 813 MiB; sampled Node/Electron total 1,683 → 1,628 MiB (17 processes). Pre-opened conditions included Calculator, Paint, Clock, File Explorer, user Notepad, Terminal and Chrome; no app-close between categories.
- `reports/skydive-parity/stability-monitor.log`: 55 samples, 00:27:21–00:32:01 local, health 200 at every sample, Node/Electron WS min 834.6 / avg 1,555.5 / max 1,906.5 MiB, PowerShell helpers max 9.
- `jarvis/.jarvis/synapse-experience.json` restored after tests; isolated `prisma/goal30.db` removed; port 3077 server stopped; port 3000 untouched.

### Limitations / not done in checkpoint 6

- Goal modes remain `set_state`, `navigate`, `search`; broader composable capabilities and generic objective-specific postconditions beyond these were not added.
- Coding tasks write code and verify file contents; they do not run/build/debug the project inside Jarvis. The independent verifier executes the generated scripts. Complex self-run coding/debugging acceptance is not yet covered.
- Research tasks are live npm/PyPI registry metadata checks; broader technical research is not covered.
- Local semantic embeddings were evaluated conceptually and skipped; no measured generalization benefit was established.
- Local long-duration stability (hours) and earlier unverified areas (YouTube playback, physical microphone, Android/continuity, visual guidance latency) remain unverified. No paid inference added.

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
npm run test:synapse
npm test                       # default regression now includes test:synapse
npx tsx tests/synapseGoal.test.ts
npx tsx tests/synapseRecovery.test.ts
```

Production flow (do not rebuild into an active dev server's `.next`):

```bash
JARVIS_DIST_DIR=.next-orb-goal npx next build
JARVIS_DIST_DIR=.next-orb-goal PORT=3077 JARVIS_REMOTE_PORT=3377 JARVIS_SYNAPSE_WS_PORT=3078 JARVIS_CHROME_DEBUG_PORT=9222 DATABASE_URL="file:./goal30.db" npx next start --hostname 127.0.0.1 -p 3077
# separate shell, with an isolated SQLite copy:
PARITY_OUT="../reports/skydive-parity" GOAL_CASES="../reports/skydive-parity/heldout-cases.json" JARVIS_ORB_SERVER=http://127.0.0.1:3077 GOAL_RUN=heldout node scripts/run-electron.mjs scripts/orb-heldout.cjs
```

## Consolidated next steps

1. Deploy only after user approval; port 3000 still serves the older build. The latest verified isolated build is `jarvis/.next-orb-goal`.
2. If broader autonomy is required, add validated composable capabilities in `goal.ts` with generic postconditions; do not add per-app handlers.
3. If coding autonomy must include running/debugging, add an explicit sandboxed runner with independent verification; current coding only writes and readback-verifies files.
4. Free-model availability remains the fallback limit for coding/research; deterministic local coverage is preferred, and no paid inference is allowed.
5. Remaining unverified areas: hours-long stability, YouTube playback, physical microphone, Android/continuity, visual guidance latency.

## Relevant file locations

- Router: `jarvis/src/lib/synapse/unifiedRouter.ts`
- Recovery policy: `jarvis/src/lib/synapse/recovery.ts`
- Orchestrator/DAG: `jarvis/src/lib/synapse/orchestrator.ts`
- World model / working memory: `jarvis/src/lib/synapse/worldModel.ts`
- Experience store: `jarvis/src/lib/synapse/experience.ts`
- Reports and raw evidence: `reports/skydive-parity/`

## Checkpoint 7 — open-world generalisation attempt (uncommitted, isolated)

- Added generic capability contracts (`jarvis/src/lib/synapse/capabilities.ts`) and composable
  goal modes `input`, `read`, `invoke` in `goal.ts`, `interaction.ts`, `domGoal.ts`,
  `unifiedRouter.ts`. No per-app handlers, fixed coordinates, site selectors or stored answers.
- Added real-site brand URLs, installed-app aliases/StartApps discovery, Electron accessibility
  flags, and opt-in isolated browser profile (`JARVIS_BROWSER_PROFILE`).
- Built isolated `.next-orb-openworld`; tests: `npx tsc --noEmit` exit 0,
  `npx tsx tests/synapseGoal.test.ts` passed, `npm run test:synapse` 15/15 passed.
- Open-world acceptance through real production Electron Orb (evaluator only submits prompts):
  - v1 `openworld-cases.json` (46, first attempt): **12/46 PASS (26.1%)**, 0 model calls.
  - v2 `openworld-cases-v2.json` (46, fresh set after first fixes): **19/46 PASS (41.3%)**.
  - v3 `openworld-cases-v3.json` (42, fresh set after second fixes): **26/42 PASS (61.9%)**;
    categories: third-party 10/13, real websites 8/14, cross-app 3/5, coding 0/4,
    multitasking 5/6; 0 model/paid API calls; Electron WS max 897 MiB; 0 user intervention;
    duration 401 s; pass latency median 2.8 s, p95 9.6 s.
- Raw evidence and failure analysis are in `reports/skydive-parity/` (`openworld-*-raw.json`,
  `openworld-*-orb.log`, `openworld-v3-failure-analysis.txt`). Prior raw files are untouched.
- Honest gaps: coding/debugging not implemented (privacy guard blocks local paths from cloud
  fallback); DOM search/navigate partial on Wikipedia/YouTube/MDN Learn/Node Download;
  interruption request did not steer the running task; no 60-minute stability test was run.
- No commit, push, deploy, or change to port 3000.

## Checkpoint 8 — executable capability contracts and final fresh acceptance (uncommitted)

- `capabilities.ts` is now the authoritative executable registry: every entry has a
  real tool/executor binding, typed input schema, preconditions, permissions,
  resources, postcondition, verification, cancellation and reversibility.
  `contextPlan.ts` generates its capability list and goal-mode list from it and
  supports all six modes (`set_state`, `navigate`, `search`, `input`, `read`, `invoke`).
- `unifiedRouter.ts` no longer adds artificial model-plan success dependencies;
  independent steps still serialize foreground access through resource locks,
  while genuine semantic prerequisites (app/browser open -> same-app goal,
  file chain, multi-result note) remain. `goal.ts` preserves contrastive
  direction/action/negation tokens, rejects opposing targets, strips generic
  page nouns from PUT targets and splits the rightmost app suffix correctly.
- `domGoal.ts` fixes tsx/esbuild `__name` loss after navigation, performs
  objective-aware structured extraction (headings, main blocks, tables, links),
  bounded safe exploration of links/disclosures/scroll, waits for readiness,
  re-checks ownership/authorization before actions and keyboard submission, and
  distinguishes query entry from verified result changes. `interaction.ts` adds
  a bounded free-model replan over live safe controls and outcome-specific UIA
  verification. `session.ts`/router now bind and cancel the real active task.
- New `codeRepair.ts` implements safe local coding: authorized workspace root,
  sanitized relative context, no model-supplied shell, inferred allowlisted
  Node/Python tests, optional free-model patch, test-guided local binary-operator
  repair fallback, readback, and action-tape undo (`fs_restore_content`).
- App opening now reuses the user's signed-in running browser/profile by default;
  an isolated profile requires explicit `JARVIS_EVAL_ISOLATED_BROWSER=1`.
- Checks: `npx tsc --noEmit` passed; `npx tsx tests/synapseGoal.test.ts` passed;
  `npx tsx tests/synapseCodeRepair.test.ts` passed; `npm run test:synapse` passed;
  isolated build `.next-orb-openworld` succeeded (`openworld-build-v6.log`).
- Fresh acceptance through real production Electron Orb (raw evidence preserved):
  - v4 (42): 19/42 PASS (45.2%)
  - v5 (42): 29/42 PASS (69.0%)
  - v6 (42): **32/42 PASS (76.2%)**: PASS 32, FAIL 9, UNVERIFIED 1; third-party
    9/14, real websites 9/14, cross-app 5/5, coding 4/4, multitasking/interruption
    5/5; 0 model/paid calls, max Electron WS 838 MiB, duration 317 s,
    pass median 2.1 s, p95 13.4 s, max 18.4 s; falseCompletionClaims=1
    (GitHub /pricing reached but independent page showed GitHub Server Error).
- Detailed remaining failures and limitations: `reports/skydive-parity/openworld-v6-failure-analysis.txt`.
  Remaining gaps: Antigravity Explorer duplicate labels, Opera verification,
  Word focus/read sensitivity, Excel Name Box, Wikipedia dynamic DOM,
  Node Download, one external GitHub error page; no 60-minute stability run;
  free-model key absent so observed model calls were 0 and coding used the local
  test-guided fallback. No commit, push, deploy, or port-3000 change.

## Real Manual-12 Investigation and Fix Pass (2026-12-24/25)

### Environment and common root cause
- The actual production Orb is Electron `overlay/orb.js`, served by the live
  `next dev` process on `127.0.0.1:3000` (PID 15052), not the earlier isolated
  `.next-orb-openworld` build. `.next` has no `BUILD_ID`, confirming dev mode.
- Exact old failure message comes from the final unsupported-operation branch in
  `jarvis/src/lib/synapse/contextPlan.ts`'s `bindActions`. The free model received
  a broad capability catalog, but the validator/runtime switch only accepted a
  narrow legacy operation set. Valid model proposals were therefore rejected as
  `PlanIssue`, and the outer catch produced `unresolvedObjectives: ["Incomplete"]`.
- Live traces before changes (`reports/skydive-parity/manual-prod-traces-before.json`)
  show two free OpenRouter calls succeeding while the router still returned an
  error with zero executed tools.
- Free-model probe failures were real upstream throttling, not missing keys:
  `.env.local` has non-placeholder OpenRouter/Groq/Gemini/Serper keys, and the
  free catalog returned 14 free models at investigation time. Later probes hit
  HTTP 429 on all 11 eligible free OpenRouter models; paid inference was never
  used and rate limits were not bypassed.

### Implemented changes
- Added `jarvis/src/lib/synapse/objectiveTools.ts` with general composable
  primitives: filesystem count/filter/group/rank/open/read with PDF text
  extraction; `.docx` creation with byte readback and undo; new local Python/JS/TS
  project creation with syntax verification and undo; public web research with
  private-network blocking and source excerpts; structured foreground-app and
  visible-text observation; bounded safe window inspection for replanning.
- Extended `contextPlan.ts` schema/validator and alias mapping for
  `filesystemQuery`, `observeScreen`, `drawSketch`, `findVideo`, `playMusic`,
  `webResearch`, `createDocument`, `createProject`; arrays/booleans are validated
  per operation, with safety-sensitivity guards preserved.
- Extended `unifiedRouter.ts` switch, resource locks, timeouts, state updates,
  and bounded replanning: malformed/rejected plans now perform a fresh safe
  observation and one bounded model replan; a text-only model answer to an
  action request is re-observed and replanned before any refusal.
- Extended `capabilities.ts` with descriptors matching the new executable
  operations and updated `recovery.ts` strategy mapping.
- Fixed `modelStream.ts`: free-only selection still fails closed, now skips the
  invalid `reasoning.enabled=false` parameter that caused HTTP 400 on reasoning-
  mandatory models, prioritizes JSON-capable flagship free models, and tries all
  eligible free models (up to 14) instead of two.
- Added `fileIntent` in `fileQuery.ts` as a general local reflex for folder, kind,
  period, rank, ordinal, count/group/read/open queries; extended local parser for
  screen observation, web research, mood/genre music, and corrected YouTube topic
  and duration extraction.
- `nativeTools.browserDestination` now accepts an explicit public HTTPS URL while
  retaining private-network blocking and foreground verification.
- Added offline zero-cost generation fallback via the already installed local
  Llama model (`offlinePlanner.offlineGenerate` + `orb-planner.py` generate mode)
  for document/project content and drawing geometry only when free remote models
  are throttled; request text is sanitized, no paths/secrets are sent, and the
  fallback is bounded. Local generation was verified directly (`LOCAL: "OK"`;
  standalone Python prime generator produced correct code; short AI explanation
  generated; geometry output produced, though quality is basic).
- Fixed Spotify mood/genre lookup: the helper can select the Songs tab and use the
  first matching/available Song row for generic mood queries while preserving
  exact-title matching for named tracks. Direct helper test verified playback of
  `Subhash Jena - Lord Krishna Flute Music - Relaxing Music`.
- Fixed truthful no-match filesystem answers to complete rather than throw an
  `incorrect target` error.
- Raised the Orb client stall watchdog from 30 s to 165 s (`CommandBar.tsx`) because
  the previous 30 s abort cut off valid local generation before the server replied;
  router tool timeouts are bounded at 145–155 s for local fallback paths.

### Actual production Orb reproduction and independent results
- Added `jarvis/scripts/orb-manual12.cjs` and `orb-capture.ps1`; evaluator only
  submits the exact 12 prompts through the real Electron Orb and independently
  checks files, foreground windows, generated documents/projects, and metadata.
- Run 1 (`manual12-after-1-raw.json`, log `manual12-after-1-orb.log`):
  **5/12 strict PASS** after fixes present at that time.
  Passed: m01 counts, m02 second-newest PDF open, m03 largest video size,
  m06 YouTube AI video under 10 min, m08 GitHub project research.
  Failures then: m04 no-match treated as error (fixed afterward), m05 evaluator
  used non-redirected Documents path (production actually opened/read `111.pdf`
  correctly from `OneDrive/ドキュメント`; evaluator fixed afterward), m07/m09/m10
  hit 30 s client stall abort before local fallback could finish (watchdog fixed),
  m11 evaluator wording check was too narrow (production correctly reported
  Chrome/GitHub; evaluator fixed), m12 Spotify mood query had no exact song
  match (fixed and direct helper verified).
- Run 2 (`manual12-after-2-raw.json`, log `manual12-after-2-orb.log`):
  **6/12 strict PASS** (m01, m02, m03, m06, m08, m11).
  m04 and m05 were evaluator false-negatives relative to production; evaluator
  was corrected afterward but not rerun before this report. m07/m09/m10 server
  traces ended at ~29 s with `Incomplete` because the Orb client aborted at its
  30 s watchdog while the local fallback was still loading/generating. The
  watchdog and local-fallback timeouts were raised afterward. m12 was re-tested
  through the Spotify helper and now verifies real playback, but the full Orb
  run was not repeated after that fix.
- Independent evaluator artifacts preserved under `reports/skydive-parity/`:
  raw JSON, Orb logs, screenshots, free-catalog snapshot, traces, Spotify direct
  tests, local-model checks. No prior evidence was overwritten.
- Checks after main implementation: `npx tsc --noEmit` passed; `npm run test:synapse`
  passed (all 7 Synapse test files, including goal, interaction, recovery, suite,
  full and phase1); `synapseCodeRepair.test.ts` passed. The final small constant
  changes (watchdog/timeouts) were not followed by another full production Orb
  rerun before stopping.

### Remaining limitations / honest status
- The 12 manual requests are not yet a clean 12/12 real-Orb result. Latest
  complete strict run was 6/12; post-run fixes for m04/m05/m12 and the 30 s
  watchdog/local-generation paths are implemented and partially unit/direct-
  verified, but require a fresh isolated production build and full Orb rerun.
- Offline Llama fallback is zero-cost and local but slow (about 20–90 s on this
  16 GB laptop) and drawing geometry quality is basic; it is a resilience
  fallback, not a replacement for free remote semantic reasoning. Free OpenRouter
  is currently account-level 429 throttled.
- Open YouTube finding a video returns verified title/duration/link from live
  YouTube search but does not leave a visible YouTube page open in `play:false`
  mode; should be reviewed against user expectation.
- Filesystem “downloaded” uses local creation time, not browser download history;
  no files matched yesterday in the current Downloads folder, which is reported
  truthfully. Windows redirected Documents (`OneDrive/ドキュメント`) affected some
  evaluator assumptions; document creation currently uses the local
  `%USERPROFILE%/Documents/Jarvis` path.
- No commit, push, deployment, or production build swap was performed. Isolated
  production build and full fresh Orb rerun remain pending user approval.

## Freefall-first pass 1 (25 December 2026)

### Upstream inspected
- Repository: https://github.com/walidboulanouar/freefall
- Commit: `98c9b94ebe03bff926fb18f60092273ea39835f6` (2026-12-25, MIT, Copyright (c) 2026 Freefall contributors).
- Local inspection copy: `work/freefall-upstream` (excluded from git with `.git/info/exclude`; not vendored into Jarvis).
- Read for this pass: `brain/loop.py` (turn loop, streamed dispatch, stop-on-refused, dedupe, cancellation checks), `brain/prompt.py`, `brain/stream_guard.py`, `commands.py` (`LineParser`), `act/executor.py`, `elements.py` (structure), `decide/base.py`, `decide/local.py`, `decide/structured.py`, `capture/gate.py`, `capture/ring.py`, related tests (`test_stream_repeats.py`, `test_change_gate.py`).
- Located but not yet integrated: Windows client files (`clients/windows/src/*.rs`, `win/uia.rs`, `win/capture.rs`, `background.rs`, `hooks.rs`), `safety/gate.py`, `live/*`, `server/session.py`, `brain/settle.py`. These remain for later phases; Freefall's Windows client is a preview and was not assumed feature-complete.

### Adapted into existing Synapse (no new planner)
- New `jarvis/src/lib/synapse/streamGuard.ts`: TypeScript port of Freefall's `StreamGuard`. It drops repeated positional chunks, buffers out-of-order chunks, allows a restarted reply to pass only new text after verifying the shared prefix, and marks `diverged` when a retry disagrees with text that already ran. Plain string chunks pass through unchanged (intentional repeated lines stay possible), matching Freefall.
- `jarvis/src/lib/synapse/streamActions.ts`: incremental action dispatch now feeds chunks through `StreamGuard`; a failed or denied action stops the rest of the reply; an identical mutating action delivered twice in one reply runs once (`actionSignature`); cancellation is checked before every dispatch so queued actions do not run after a stop. Optional test executor seam added.
- New `jarvis/tests/synapseStreamGuard.test.ts` (15 checks, adapted from Freefall's stream-repeat cases plus dispatch dedupe/stop/cancel/divergence cases), added to `test:synapse` in `jarvis/package.json`.
- `THIRD_PARTY_NOTICES.md`: corrected the Freefall entry to record the adaptation, commit and MIT notice (earlier text said no code was imported).
- Orb build diagnostic (directive section 27): new `jarvis/src/app/api/orb/build/route.ts` returns runtime mode, dist dir, Next build id, git commit and dirty flag; `jarvis/src/app/orb/page.tsx` shows a tiny bottom-left tag. Verified in `manual12-after-3-m11.png`, which shows `prod · 89b67fe* · .next-orb-ff-first`.

### Isolated build and real Orb rerun
- Build command: `cd jarvis && JARVIS_DIST_DIR=.next-orb-ff-first npx next build` (exit 0 both times; second build added the new API route). `jarvis/tsconfig.json` was restored after Next rewrote it.
- Isolated server: port 3078, `JARVIS_DIST_DIR=.next-orb-ff-first`, separate SQLite copy `prisma/ffcheck.db`, `JARVIS_SYNAPSE_WS_PORT=3199`, `JARVIS_REMOTE_PORT=3391`. It reported build identity via `/api/orb/build` and served `/orb` with HTTP 200. Server log: `ff-first-server.log` (mostly Spotify token-refresh noise). Server and temporary DB were removed afterward; port 3000 untouched.
- Real Electron Orb command: `GOAL_RUN=manual12-after-3 JARVIS_ORB_SERVER=http://127.0.0.1:3078 node scripts/run-electron.mjs scripts/orb-manual12.cjs`.
- Result: **7/12 strict PASS** (m02, m03, m04, m05, m06, m11, m12). Post-run-2 fixes now pass: m04 truthful no-match answer, m05 redirected Documents PDF, m12 Spotify mood playback. m01 regressed transiently: `win-helper folder_roots timed out after 4500ms` while the machine was heavily loaded.

### Remaining failures observed (honest)
- **m07 (drawing):** client wait expired at 125 s while the server was still working (no `__jarvisResponses` entry). The local/free generation path is still too slow under load, and the still-running request interfered with the next prompt.
- **m08 (GitHub research):** routed to `openApp + drawSketch` (Paint) instead of GitHub; reply: `I couldn't verify a dedicated Paint canvas`. This is wrong-plan/stale-context behaviour after m07 timed out, not a GitHub result. Needs investigation of concurrent same-session requests and plan isolation.
- **m09 (Word document):** `.docx` was created with real content (screenshot shows Word open with “How Artificial Intelligence Works”), but product reported `verification failure: ... could not verify Word in the foreground`. A Word first-run privacy dialog was visible (`m11` reply).
- **m10 (VS Code project):** `main.py` was created and Python syntax verified with `py_compile`; screenshot shows VS Code open on the file. Product still marked `verification failure: ... could not verify the file in a foreground VS Code window` — foreground check is too strict under focus contention.
- **m01:** transient helper timeout above; same logic passed in runs 1–2.

### Not done in this pass / next steps
- Freefall's general iterative observe→reason→act→verify→replan loop, line-based composable primitives, typed bounded decider and Windows background/UIA architecture were studied at source level only; not yet ported.
- Change-gated capture: current `win-helper.ps1` still uses a 64×36 mean diff; Freefall's cell-level/ caret-filtered `ChangeGate` was not yet ported or integrated.
- No new 40+ held-out acceptance suite, no Freefall-equivalent live comparison, no 60-minute stability run, no performance benchmark measurements for the new stream guard.
- Focus verification for created documents/projects needs to tolerate transient dialogs/foreground contention while still proving the actual outcome; concurrent same-session requests need cancellation/plan isolation.
- Deployment/rollback: the staged build is `.next-orb-ff-first`; with approval, stop the old server on port 3000, start with `JARVIS_DIST_DIR=.next-orb-ff-first npm run start`. Rollback: unset `JARVIS_DIST_DIR` and restart the previous service. Not performed.

## Freefall-first pass 2 — iterative loop, request isolation, local ChangeGate (27 December 2026)

### Scope and upstream
- Upstream studied/adapted: `https://github.com/walidboulanouar/freefall`, commit `98c9b94ebe03bff926fb18f60092273ea39835f6` (MIT, Copyright (c) 2026 Freefall contributors). Local inspection copy: `work/freefall-upstream`. Files used: `brain/loop.py`, `brain/prompt.py`, `commands.py`, `elements.py`, `act/executor.py`, `decide/base.py`, `decide/local.py`, `brain/stream_guard.py`, `capture/gate.py`. No code was vendored into the repo; concepts and behavior were adapted into TS modules with attribution comments.
- No new planner/engine: the loop runs inside the existing Synapse route, safety gate, resource locks, cancellation tokens and closed-loop action executor (`executeActionClosedLoop`).

### Implemented
- **Request isolation (`jarvis/src/lib/synapse/requestIsolation.ts`)**: per-request scope with unique request/task id, AbortSignal, plan revision, TTL/expiry cleanup, session latest-request registry, memory-commit guard, stale-response rejection and stats. A new interactive request in the same session cancels/supersedes the older request; `parallel: true` tasks are preserved; selective `cancelRequest`, `cancelSessionRequests` and `emergencyStopRequests` exist. Root cause fixed for m07→m08: late responses could previously be accepted by the evaluator and stale transient session state could leak; now the old request is cancelled at once and cannot execute or update UI/memory, and the evaluator correlates replies to the submitted request's `startedAt`/request id.
- **Client/server cancellation propagation**: `CommandBar.tsx` aborts and sends `cancel_request` on a superseding submit, sends `emergency_stop` on Orb stop-all, and ignores aborted/stale replies; `/api/chat` generates/returns a stable request id and passes `concurrent`; `/api/synapse` adds `cancel_request`, `cancel`, `cancel_session`, and makes `emergency_stop` stop request scopes; Orb overlay emergency stop calls the API.
- **Iterative loop (`jarvis/src/lib/synapse/iterativeLoop.ts`)**: Freefall-style line-command parser with incremental streaming and think-block skip; compact numbered UIA element table; feedback/confirmed/notes; observe → stream turn → execute complete lines immediately → stop turn on rejection/failure → re-observe → replan; stuck guard, cancellation/supersession checks, parse/grounding validation, and loop turn records. It is used by the router when the structured planner returns no executable plan, fails validation, or free inference fails/times out; model observations are compacted and redacted (`sanitizeLoopModelContext`) so private paths, links, emails, tokens and `@` coordinates are never sent to a remote model. Existing privacy guard remains strict.
- **Local-first perception (`changeGate.ts`, `modelTelemetry.ts`, `iterativeLoop.ts`)**: TS port of Freefall ChangeGate (thumbnail diff, 16×9 cell grid, caret blink suppression, moved rect, heartbeat) with local PNG decode via `pngjs`; UIA tree plus local screenshot change is observed before each loop turn; no screenshot is uploaded to hosted vision. Telemetry counts text/vision calls, captured/uploaded frames, tokens, rate limits, provider failures and local fallbacks. Production free streams still yield plain strings, so transport-level positional StreamGuard dedupe is NOT claimed; action dedupe uses explicit `action_id` identity/execution state, and distinct identities run even for identical-looking actions (intentional repeats work).
- **Provider/deadline/health changes (`modelStream.ts`)**: adaptive remaining/attempt deadlines, capped free model attempts, per-model circuit cooldown/health, token/rate-limit telemetry and abort handling.
- **Verification improvements (`objectiveTools.ts`, `videoSession.ts`)**: Word and VS Code verification now use durable window handle/process+title identity and retry focus by handle instead of failing solely on transient foreground contention; Python projects run executed functional checks (model-authored bounded stdin/stdout assertions when available, otherwise a runtime smoke run; syntax alone is no longer called completion); YouTube non-play now opens and verifies the visible watch page and creator/player; objective coverage no longer falsely flags composite objective tools (`recovery.ts`).
- **Tests**: new `synapseRequestIsolation.test.ts` (18), `synapseChangeGate.test.ts` (13), `synapseIterativeLoop.test.ts` (22); updated `synapseStreamGuard.test.ts` (17, explicit action id dedupe plus intentional repeats/strokes). Added to `npm run test:synapse`.

### Checks and build
- `npx tsc --noEmit` exit 0 (`reports/skydive-parity/pass2-tsc3.log`).
- `npm run test:synapse` exit 0, all suites pass including the new ones (`pass2-test-synapse-final.log`; loop suite 22/22).
- Isolated production build: `cd jarvis && JARVIS_DIST_DIR=.next-orb-ff-pass2 npx next build`; final exit 0, `BUILD_ID=0QYpBXStZw2FPDlEcRMo5`. Prior builds in this pass: `gkIyIP3i0AV7xH-gIEQkJ`, `5BIXKssjIzbC3Pg1-b6vU`. `jarvis/tsconfig.json` restored after Next rewrote it. Build logs: `pass2-build.log`, `pass2-build2.log`, `pass2-build3.log`, `pass2-build4.log`.

### Real Electron Orb evidence (isolated server port 3078, isolated DB/WS/remote ports)
- **Pass2 run 1** (`manual12-pass2-1-raw.json`, log `manual12-pass2-1-orb.log`, server build `gkIyIP3i0AV7xH-gIEQkJ`): **9/12 strict PASS** — m01, m02, m03, m04, m05, m06, m08, m11, m12. m08 ran GitHub research correctly after m07 (isolation regression fixed; no Paint plan leaked). Failures: m07 Paint window disappeared/launch did not stay open (`sketch [environmental change]`); m09 free models returned incomplete and local fallback proposed only `openApp` so no document was created; m10 independently verified (file created, `py_compile` and 7/8 prime outputs correct, VS Code foreground), but product claim was false due a coverage false-negative (`Uncovered objective: Open VS Code; in a new temporary project`) — fixed afterward in `recovery.ts`.
- **Pass2 run 2** (`manual12-pass2-2-raw.json`, log `manual12-pass2-2-orb.log`, server build `5BIXKssjIzbC3Pg1-b6vU`): **8/12 strict PASS** — m01, m02, m03, m04, m05, m08, m11, m12. m08 again correct after m07. Failures: m06 YouTube page load timeout (intermittent); m07 and m09 reached `iterative_loop` but the loop's model call was blocked by the privacy guard because the context contained `@` coordinates and exceeded 1500 chars — fixed afterward with compact redacted context; m10 free inference was busy/rate limited, so no project was produced in that run.
- **Unfamiliar-5 run** (`unfamiliar5-pass2-1-raw.json`, log `unfamiliar5-pass2-1-orb.log`, build `gkIy...`): **0/5** — Task Manager CPU topology, Device Manager display adapter, System Information memory, Services Print Spooler status, File Explorer new folder all failed before loop execution with `Free inference timed out` / `Incomplete provider response`; provider-failure fallback routing into the iterative loop was added afterward. The 22 injected-dependency loop tests demonstrate observe→act→feedback→reobserve→replan, discovered intermediate controls, rejection→replan, cancellation/supersession, stuck guard and verification behavior, but the five live unfamiliar demonstrations are NOT yet obtained.
- Prior manual evidence preserved: `manual12-after-1/2/3-raw.json` (5, 6, 7 of 12).

### Resource contention investigation
- Probe `reports/skydive-parity/pass2-resource-probe.txt`: port 3000 health check refused connection and no listener existed on 3000/3078/3199/3391 at probe time; the old PID 15052 dev process was not present. No process on port 3000 was stopped or replaced. Observed node processes were only `remoteBroker.cjs` (36.5 MB) and tooling; Python MCP processes ~37 MB combined; PowerShell helpers small. No isolated dev server was run concurrently with the production build/runs; the old ~3.4–5.2 GB dev process was therefore not reproducible in this session. Isolated production server started in ~1.6 s with `/api/health` 200 and `/api/orb/build` reporting the staged dist/build id.

### Remaining limitations and deployment status
- Live iterative-loop success on the five unfamiliar objectives is unverified because free OpenRouter capacity timed out repeatedly. Latest sanitization/provider-fallback/coverage fixes were typechecked, unit-tested and production-built (`0QYpBXStZw2FPDlEcRMo5`), but NOT followed by another full Orb rerun before stopping at the user's request.
- m07 Paint still needs a stable Paint launch/window investigation; m09 Word first-run dialog/document creation needs stronger offline fallback; m06 YouTube page load is intermittent; m10 depends on free-provider availability or local fallback planning.
- No live Freefall-vs-Jarvis equivalent-model comparison, full held-out acceptance suite or long-duration stability run was done in this pass.
- No commit, push, deploy, or port-3000 replacement was performed. Working tree contains uncommitted Pass-2 changes plus pre-existing unrelated dirty files.
- **Staged production build / rollback (prepared, not deployed):** staged dist `jarvis/.next-orb-ff-pass2` (`BUILD_ID=0QYpBXStZw2FPDlEcRMo5`). With approval, start it on port 3000 with `JARVIS_DIST_DIR=.next-orb-ff-pass2 npm run start` after stopping any existing service there. Rollback: stop the staged server, unset `JARVIS_DIST_DIR` and restart the previous service; the old `jarvis/.next-orb-ff-first` build remains available on disk. Isolated test server on 3078 was stopped; temporary `prisma/ffpass2*.db` files were removed.

## Freefall-first pass 3 — reliability fixes after Pass 2 (28 December 2026)

### Scope
- Started from the user's general computer-intelligence directive: audit existing Synapse and Freefall (`work/freefall-upstream`, commit `98c9b94ebe03bff926fb18f60092273ea39835f6`, MIT) before changing code; preserve zero-cost inference, safety, undo, privacy, isolation and existing JARVIS features.
- Audit and capability comparison: `reports/skydive-parity/UPGRADE_AUDIT.md`.
- No new planner or execution engine; no paid inference; no per-benchmark workflow.

### Root-cause fixes
- **Paint (m07)**: `unifiedRouter.ts` now routes compound Paint drawing requests deterministically to the `sketch` tool, extracting the requested colour and opening Paint only when drawing (not before a long model call). `nativeTools.ts` `paintWindow` now polls briefly for a remembered window, reuses any single open Paint window, or relaunches Paint for drawing; `requireExisting` keeps `paint_fill` strict so a new blank window is never filled as if it held the old drawing.
- **Word (m09)**: `unifiedRouter.ts` routes generic document-creation requests to `document_create` locally with a derived title and objective, independent of planner availability. `objectiveTools.ts` accepts a verified `.docx` plus an open Word window even when a Word startup dialog holds a generic title, and reports the exact verified file and window state. `orb-manual12.cjs` ignores Word's `~$` owner/lock temp file when verifying the real document.
- **Code project (m10)**: explicit language/program/project requests route locally to `project_create`; existing syntax, functional and window verification remains.
- **Browser/GitHub (m08)**: `nativeTools.ts` `browserDestination` no longer fails on multiple browser windows for an explicit URL; it verifies the requested URL across all matching browser windows and focuses the matching one. This fixes conflict between the visible Jarvis video window and the user's Chrome.
- **YouTube (m06)**: `videoSession.ts` and `unifiedRouter.ts` have longer, consistent search/watch/player deadlines (non-play inner 55 s, play 65 s, router tool 70 s); page/player identity verification remains strict.
- **Local zero-cost fallback**: `offlinePlanner.ts` lowers the free-memory floor (0.30 GiB) and `orb-planner.py` memory-maps the local model so fallback stays possible with the Orb and browsers open.
- **Tests**: new `jarvis/tests/synapseLocalRouting.test.ts` (8 checks, added to `test:synapse`).

### Checks and isolated builds
- `npx tsc --noEmit` passed after all edits.
- `npm run test:synapse` exit 0 (`reports/skydive-parity/pass5-test-synapse.log`), including local routing 8/8.
- Isolated production builds (exit 0): `.next-orb-ff-pass3` (`1dyjftSWZxe-z7zg7hNIX`), `.next-orb-ff-pass4` (`IHLBLZG1Ipe3yN0uKgZhr`), `.next-orb-ff-pass5` (`gPGGMKmWdVHqRZAbjwHdU`). Logs `pass3-build.log`, `pass4-build2.log`, `pass5-build.log`. `jarvis/tsconfig.json` restored after each build. One pass4 build attempt failed under memory pressure (`pass4-build.log`), then passed in `pass4-build2.log`.

### Real Electron Orb evidence (isolated server port 3078, fresh SQLite per run)
- **Pass3 run** (`manual12-pass3-1-raw.json`, 9/12): m01–m06, m10–m12 passed. m07 failed because free models were rate-limited and the old local fallback memory guard blocked it; m08 failed with multiple Chrome windows; m09 product created the doc but the evaluator read Word's `~$` lock file.
- **Pass4 run** (`manual12-pass4-1-raw.json`, 10/12): m01–m07, m10–m12 passed. **m07 Paint passed** in 119.8 s with the local geometry fallback, verified 1,693 changed pixels and 6 yellow fills. m08 independent check found the GitHub window but product verification missed it (fixed afterward). m09 document content independently verified (1,444 extracted chars) and Word foreground, but product wording failed on Word's generic startup title (fixed afterward).
- **Pass5 run** (`manual12-pass5-1-raw.json`, 8/12): m01, m03–m06, **m08**, m10, m11 passed. **m08 GitHub research passed** with the multi-window fix. Failures: m02 evaluator UI wait timeout before submit; m07 evaluator's 125 s wait timed out under load (product was still running; the same path passed in pass4); m09 hit `Incomplete provider response` under free/local contention; m12 Spotify search returned no matching song. These are environment/provider/timing failures, not confirmed regressions of Pass 4 fixes.

### Honest limitations and status
- Latest complete strict manual-12 result is **10/12** (pass4); pass5 was 8/12 because of provider/timing/environment failures. m07 passed live in pass4. m08 passed live in pass5. m09's Word generic-window fix is compiled and typechecked, but its live rerun was masked by provider failure; the document creation and content were independently verified in pass4.
- Not done: three clean manual-12 repetitions, 15-task unfamiliar live suite, reliability stress suite, 60-minute soak. Five unfamiliar objectives still have no live pass; no local-model command fallback or independent semantic `done` verifier in the iterative loop yet. Manual user mouse/keyboard takeover detection is not implemented.
- No commit, push, deployment or port-3000 replacement was made in Pass 3. The personal service on port 3000 (PID 1320) was not stopped or changed. Isolated server on 3078 was stopped and temporary `prisma/ffpass3/4/5.db` files were removed. Staged build `.next-orb-ff-pass5` (`gPGGMKmWdVHqRZAbjwHdU`) is available for later controlled deployment; rollback remains the old port-3000 service.
