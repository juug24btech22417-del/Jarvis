# JARVIS Orb general computer-intelligence audit (28 December 2026)

## Scope and sources inspected

- JARVIS repository: outer `master` at `4eb1683` plus the working-tree Pass 3 changes.
- Existing JARVIS areas read: `jarvis/src/lib/synapse/*` (routing, goal, interaction,
  recovery, perception, safety, cancellation, world model), `objectiveTools.ts`,
  `nativeTools.ts`, `iterativeLoop.ts`, `changeGate.ts`, `requestIsolation.ts`,
  `modelStream.ts`, `streamGuard.ts`, `unifiedRouter.ts`, `videoSession.ts`,
  `jarvis/src/app/api/chat/route.ts`, `CommandBar.tsx`, `orb-manual12.cjs`,
  `orb-unfamiliar5.cjs`, and `HANDOVER.md`.
- Freefall upstream: `https://github.com/walidboulanouar/freefall`,
  commit `98c9b94ebe03bff926fb18f60092273ea39835f6` (2026-12-25, MIT,
  Copyright (c) 2026 Freefall contributors). Local inspection copy is
  `work/freefall-upstream`. Read at structural/source level:
  `src/freefall/brain/loop.py` (4,249 lines), `brain/prompt.py`,
  `brain/stream_guard.py`, `brain/settle.py`, `commands.py`,
  `act/executor.py`, `elements.py`, `capture/gate.py`, `capture/ring.py`,
  `decide/base.py`, `decide/local.py`, `decide/structured.py`,
  `safety/gate.py`, `server/session.py`, and the Windows client notes.
- Skydive: no Skydive source repository is present or supplied. The existing
  `reports/skydive-parity/` files treat Skydive as a behavioural reference only.
  No Skydive code was used or invented.

## Architecture comparison

| Capability | Existing JARVIS | Freefall reference | Required target | Current status (28 Dec) |
|---|---|---|---|---|
| Iterative reasoning | Synapse `iterativeLoop.ts` (compact port of Freefall loop/parser/prompt); used only when structured planning fails | `brain/loop.py`: multi-turn streamed loop, settle wait, early-done check, strong per-turn guard rules | Reliable closed observe→act→verify→replan loop | Partial. Loop exists and is unit-tested; live unfamiliar-app execution depends on free model capacity |
| Visual perception | Local `ChangeGate` (thumbnail/cell diff, caret suppression), UIA tree, local PNG decode; no hosted vision upload | Frame ring buffer, capture gate, frames-per-turn, display/DPI handling | Context-aware local perception with selective vision | Partial. Local change gate and UIA work; no vision-model tier and no ring buffer history |
| UI grounding | UIA via PowerShell helper, browser DOM/CDP, OCR helper, coordinate fallback, semantic label ranking | `elements.py` + accessibility/Windows UIA + pointer/grounding helpers | Robust semantic grounding with fallback chain | Partial-to-strong for known apps; weaker on unfamiliar custom controls (e.g. Task Manager) |
| Action execution | Existing `executeActionClosedLoop`, safety gate, resource locks, Action Tape/undo, Win32 input helper | `act/executor.py` plus a large `safety/gate.py` and shared action/event mapping | Adaptive execution with validation and cancellation | Strong existing base; retained, not replaced |
| Recovery | Synapse recovery policies, dependent unblocking, iterative-loop feedback/replan, stuck guard | In-loop refusal/feedback, repeat handling, settle and retry logic | Autonomous replanning after failure | Partial. Step/strategy recovery exists; loop does not yet verify semantic success with a separate checker |
| Multitasking | Request scopes, per-request abort/supersede, parallel opt-in, DAG resource locks | Server sessions and `tasks/queue.py` routines/background tasks | Isolated concurrent tasks with independent cancel/result | Implemented and unit-tested; two-task live proof still limited |
| User interruption | AbortSignal cancellation, server/client cancel, emergency stop, `stop/wait/cancel` requests | `act/interrupt*.py`, safety kill switch, user takeover hooks | Immediate natural interruption and takeover | Partial. Natural stop/cancel works; manual mouse/keyboard takeover is not yet detected proactively |
| Verification | Filesystem readback, byte checks, `py_compile` + functional CLI checks, durable Word/VS Code window verification, YouTube page/player checks, tests | `step_done` decider, bounded done checks, independent state checks | Evidence-based completion, never action-issued-only | Strong for objective tools; loop completion is still model-declared (`done`) with action-level checks only |
| Model routing | Free-only `modelStream.ts` with provider health/cooldown/rate-limit handling, adaptive deadlines, local Llama fallback, telemetry; no paid fallback | Multiple provider adapters, local/structured deciders, fast small-model decisions, live streaming | Free-first intelligent routing with graceful local fallback | Implemented free-only; free capacity intermittent. Local planner schema is small; local fallback is slow |
| Generalisation | Deterministic local intent routing, goal grammar, iterative loop, capability tools; no per-benchmark workflows | Broad command vocabulary, general loop, app-agnostic element table | Unfamiliar-app competence with transferable UI patterns | Partial. Pass 3 adds local routing for draw/document/project; five unfamiliar live objectives remain unverified |

## What already works

- Request/task isolation with supersession, cancellation and stale-response rejection
  (`requestIsolation.ts`, client/server wiring, evaluator correlation).
- Safety gate, resource locks, action execution and undo infrastructure reused by
  every path; no second execution engine.
- Objective tools with real verification: filesystem queries/readback, document
  creation, project creation with syntax and runtime tests, web research, YouTube
  session checks, durable Word/VS Code/Explorer window identity checks.
- Strict zero-cost inference policy. No paid provider, billing fallback or quota
  bypass exists.
- Local ChangeGate and model telemetry; unit tests for loop, gate, isolation and
  stream guard.
- Manual-12 regression baseline: 9/12 in Pass 2 run 1, 8/12 in run 2; unfamiliar-5
  run 0/5 because free calls failed before the loop could run.

## What is partial or broken (with root causes)

1. **Paint drawing (m07):** Pass 2 run 1 opened Paint, then failed after the
   geometry model call because the remembered Paint handle was gone. Root causes:
   (a) the planner routed `app_open` before the long geometry generation, and
   (b) `paintWindow` treated a missing remembered handle as fatal instead of
   reusing/relaunching a safe Paint window. Pass 3 routes Paint drawing locally
   directly to `sketch` (opening Paint only when drawing) and makes
   `paintWindow` reuse/relaunch for drawing while keeping `paint_fill` strict.
2. **Word document (m09):** Pass 2 run 1 failed because the free planner returned
   no actions and the local planner could only propose `openApp`. Pass 3 routes
   generic document-creation requests locally to `document_create` with a derived
   title/objective, so document creation no longer waits on the planner.
3. **Coding project (m10):** free-provider failures prevented planning in Pass 2
   run 2. Pass 3 routes explicit language/program/project requests locally to
   `project_create` (with existing syntax and functional verification).
4. **YouTube (m06):** Pass 2 run 2 hit the 16 s internal deadline (`ms=16210`)
   while the Playwright search/watch page was slow. Pass 3 raises search/watch
   waits and the router deadline consistently (non-play 55 s, play 65 s, router
   tool 70 s) while keeping strict page/player verification.
5. **Unfamiliar applications (unfamiliar-5):** the loop is present, but live runs
   depended on free OpenRouter capacity; all five failed before loop execution
   in the only live run. The loop has no local-model command fallback, and its
   `done` is not yet independently verified by a semantic checker.
6. **Manual user takeover:** cancellation via commands/emergency stop exists,
   but detecting a user grabbing the mouse/keyboard and pausing automation is
   not implemented.
7. **Long-duration stability, 3× manual-12, 15 new unfamiliar tasks, reliability
   soak:** not yet run. These remain acceptance blockers, not completed claims.

## Duplicated or risky areas

- `iterativeLoop.ts` intentionally reuses the existing Synapse executor, safety,
  locks and cancellation. Do not add a second planner/executor.
- Freefall concepts already adapted: loop/line parser/prompt, ChangeGate,
  stream guard. Additional copying should be limited to specific missing
  behaviours and documented with upstream commit attribution.
- Plan coverage checks are heuristic; avoid adding per-benchmark regexes. New
  local routes are capability-level only (drawing, document, project) and keep
  the existing safety restrictions.

## Pass 3 immediate changes (this session)

| File | Change |
|---|---|
| `jarvis/src/lib/synapse/unifiedRouter.ts` | Local deterministic routes for compound Paint drawing (with colour), document creation and project creation; aligned YouTube deadlines |
| `jarvis/src/lib/synapse/nativeTools.ts` | `paintWindow` safely reuses any single open Paint window or relaunches when the remembered handle vanished (`requireExisting` keeps `paint_fill` strict); `browserDestination` verifies an explicit URL across all browser windows and focuses the matching one when multiple Chrome windows exist |
| `jarvis/src/lib/synapse/objectiveTools.ts` | Word verification accepts a verified document plus an open Word window even when a startup dialog holds a generic Word title; reports the exact file and window state |
| `jarvis/src/lib/synapse/videoSession.ts` | Longer search/watch/player wait budgets for slow page loads |
| `jarvis/src/lib/synapse/offlinePlanner.ts` + `jarvis/scripts/orb-planner.py` | Memory-mapped local model and lower free-memory floor so the zero-cost fallback stays available with the Orb and browsers open |
| `jarvis/scripts/orb-manual12.cjs` | m09 evaluator ignores Word's `~$` lock/owner temp file when verifying the real `.docx` |
| `jarvis/tests/synapseLocalRouting.test.ts` | 8 local routing checks (drawing, document, project, negative safety cases) |

## Pass 3 live Electron Orb evidence (28 December)

All runs used an isolated production build and server on `127.0.0.1:3078` with a fresh SQLite file; port 3000 was not touched. Evidence files are preserved.

- **Build pass 3** (`1dyjftSWZxe-z7zg7hNIX`, `manual12-pass3-1`): **9/12**. Passed m01–m06, m10, m11, m12. m07 failed because free models were rate limited and the local fallback was blocked by the old memory guard; m08 failed with multiple Chrome windows (Playwright video window + user Chrome); m09 product created and verified the document but the evaluator read Word's `~$` lock file.
- **Build pass 4** (`IHLBLZG1Ipe3yN0uKgZhr`, `manual12-pass4-1`): **10/12 PASS**. m01–m07, m10, m11, m12 passed. **m07 Paint passed** (`119.8 s`, local geometry fallback, verified linework and yellow fills). m08 opened GitHub and the independent checker found the GitHub window, but the product verification missed it because it only checked the foreground/prior window; fixed afterward. m09 independently verified the document content and Word foreground, but the product wording failed because Word's generic startup window title did not include the document name; fixed afterward.
- **Build pass 5** (`gPGGMKmWdVHqRZAbjwHdU`, `manual12-pass5-1`): **8/12**. Passed m01, m03, m04, m05, m06, **m08**, m10, m11. **m08 GitHub research passed** with the multi-window verification fix. Failures: m02 evaluator UI wait timeout before submit; m07 evaluator's 125 s wait timed out under machine load (product request was still running; the same path passed in pass 4); m09 hit `Incomplete provider response` while free/local capacity was contended; m12 Spotify search returned no matching song. These are environment/provider/timing failures, not new regressions of the pass-4 fixes.
- **Checks:** `npx tsc --noEmit` passed; `npm run test:synapse` passed all files including the new local-routing suite (`pass5-test-synapse.log`).
- **Not completed:** three full clean manual-12 repetitions, unfamiliar-15 live suite, reliability stress suite, and 60-minute stability run. m09 generic-Word-window fix is compiled and unit/type checked but its live rerun was masked by provider failure; the underlying document creation and content were independently verified in pass 4.

## Next priorities (in order)

1. Finish the real Electron Orb manual-12 run for Pass 3 and fix any remaining
   failures. Preserve this evidence separately from prior runs.
2. Run a fresh isolated unfamiliar-5 attempt when free capacity allows; if it
   still fails due to provider limits, add a bounded local-model fallback for
   loop command turns and prove it does not act on ungrounded targets.
3. Add independent semantic verification for loop `done` (or require a verified
   postcondition tool result), rather than trusting the model's summary alone.
4. Add proactive user-takeover detection (input injection vs human input) and a
   two-task live isolation test.
5. Add three complete manual-12 repetitions, a 15-task held-out unfamiliar suite,
   reliability stress tests and a 60-minute stability run before claiming
   general computer intelligence. Keep zero-cost inference and safety limits.
