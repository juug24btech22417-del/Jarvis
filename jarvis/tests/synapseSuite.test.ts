/**
 * Comprehensive JARVIS Synapse Suite (Phases 2-12):
 *  - Tier 1 Reflex Engine (latency < 50ms, zero LLM)
 *  - Jarvis Cortex Free Model Router & Strict Zero-Cost Guard
 *  - Persistent World Model & Deictic Reference Resolution
 *  - Sentinel Eyes 2.0 Change-Gated Local Perception
 *  - Parallel Task DAG + Exclusive Resource Lock Arbitration
 *  - Live Session Sequence Replay & Interruption/Steering
 *  - Experience Memory & Strategy Ranking
 *  - Performance Profiler
 */

import {
  clearEmergencyStop,
  createLiveSession,
  createTaskToken,
  getAllProfilerStats,
  getCortexHealth,
  getResourceLocks,
  getWorldModel,
  interruptAndSteer,
  isActionCurrent,
  isStrictlyFreeModel,
  perceiveOnce,
  rankStrategies,
  recordExperience,
  recordLatency,
  recordModelOutcome,
  runTaskGraph,
  selectModels,
  subscribeSession,
  tryReflex,
} from "../src/lib/synapse";
import { getWinHelper } from "../src/lib/synapse/winHelper";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    pass++;
    console.log(`  \u2713 ${name}`);
  } else {
    fail++;
    console.log(`  \u2717 ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

async function main() {
  console.log("\n1. Tier 1 Reflex Engine (local, 0 LLM)");
  const stopRef = await tryReflex("Jarvis stop that");
  check("reflex handles stop under 50ms", stopRef.matched && stopRef.action === "emergency_stop" && stopRef.latencyMs < 50, `${stopRef.latencyMs}ms`);
  clearEmergencyStop();

  const chatRef = await tryReflex("what is a closure in javascript?");
  check("reflex ignores ordinary questions", !chatRef.matched);

  console.log("\n2. Jarvis Cortex Free Model Router (Zero-Cost Policy)");
  check("paid OpenRouter model rejected (fail closed)", !isStrictlyFreeModel("openrouter", "openai/gpt-4o"));
  check("free OpenRouter model allowed", isStrictlyFreeModel("openrouter", "google/gemma-4-31b-it:free"));
  recordModelOutcome("gemini", "gemini-2.5-flash", { ok: false, latencyMs: 500, status: 401 });
  const health = getCortexHealth();
  const gem = health.find((h) => h.provider === "gemini");
  check("circuit breaker opens on HTTP 401", Boolean(gem && !gem.healthy));
  const visionModels = selectModels({ needsVision: true });
  check("vision selection filters only vision-capable healthy models", visionModels.every((m) => m.supportsVision && m.provider !== "gemini"));

  console.log("\n3. Persistent World Model & Deictic Resolution");
  const wm = getWorldModel();
  wm.updateFromContext({
    foregroundTitle: "notes.txt - Notepad",
    foregroundProcess: "notepad",
    foregroundHwnd: 12345,
    windows: [{ process: "notepad", title: "notes.txt - Notepad", hwnd: 12345 }],
  });
  wm.updateFromUia([{ name: "Save", type: "Button", x: 100, y: 100, w: 60, h: 30 }], {
    name: "Save",
    type: "Button",
    x: 100,
    y: 100,
    w: 60,
    h: 30,
  });
  wm.updateCursor(120, 115);
  const resolved = wm.resolveReference("click this");
  check("resolves 'this' to element under cursor", resolved.kind === "element" && resolved.label === "Save", JSON.stringify(resolved));
  check("world summary is compact", wm.summarizeForPrompt().includes("notes.txt - Notepad"));

  console.log("\n4. Sentinel Eyes 2.0 Change-Gated Perception");
  const p1 = await perceiveOnce({ force: true, withUia: false });
  check("first perception completes", p1.at > 0);

  console.log("\n5. Parallel Task DAG & Resource Arbitration");
  const order: string[] = [];
  const locks = getResourceLocks();
  const dagResults = await runTaskGraph([
    {
      id: "parallel_a",
      run: async () => {
        const rel = await locks.acquire(["mouse"], "t_a");
        order.push("a_start");
        await new Promise((r) => setTimeout(r, 30));
        order.push("a_end");
        rel();
        return "A";
      },
    },
    {
      id: "parallel_b",
      run: async () => {
        const rel = await locks.acquire(["mouse"], "t_b");
        order.push("b_start");
        await new Promise((r) => setTimeout(r, 10));
        order.push("b_end");
        rel();
        return "B";
      },
    },
    {
      id: "dependent_c",
      dependsOn: ["parallel_a", "parallel_b"],
      run: async () => {
        order.push("c_done");
        return "C";
      },
    },
  ]);
  check("resource lock serializes exclusive mouse access", order.indexOf("a_end") < order.indexOf("b_start"), JSON.stringify(order));
  check("dependent node runs after both parents", order[order.length - 1] === "c_done" && dagResults.get("dependent_c")?.status === "completed");

  console.log("\n6. Live Session Interruption & Sequence Replay");
  const sess = createLiveSession("test_synapse_sess");
  const tok = createTaskToken("old_task_1", sess.sessionId, 1);
  sess.activeTaskId = tok.taskId;
  const seen: string[] = [];
  const unsub = subscribeSession(sess.sessionId, (ev) => seen.push(ev.type), 0);
  const steered = interruptAndSteer(sess.sessionId, "Actually open Edge instead");
  unsub();
  check("old task cancelled and new task created on steer", tok.controller.signal.aborted && !isActionCurrent("old_task_1", 1) && isActionCurrent(steered.newTaskId, 1));
  check("session emitted interruption & intent events", seen.includes("user.interrupted") && seen.includes("task.cancelled") && seen.includes("intent.detected"), JSON.stringify(seen));

  console.log("\n7. Experience Memory & Profiler");
  await recordExperience({ intentCategory: "open_menu", app: "notepad", strategy: "uia", ok: true, durationMs: 42 });
  await recordExperience({ intentCategory: "open_menu", app: "notepad", strategy: "vision_mouse", ok: false, durationMs: 2400 });
  const ranked = await rankStrategies("notepad", "open_menu", ["vision_mouse", "uia"]);
  check("experience ranking prefers faster/successful uia over vision_mouse", ranked[0].strategy === "uia", JSON.stringify(ranked));
  recordLatency("reflex", 4.2, "corr_1");
  const prof = getAllProfilerStats();
  check("profiler tracks P50/P95 and memory", prof.stages.reflex.count >= 1 && prof.memoryMb.rss > 0);

  getWinHelper().kill();
  console.log(`\nSummary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
