// One entry point for everything the assistant does *on the machine*.
//
//   code     → type a real file into the user's editor
//   guide    → walk them through it, pointing at the controls
//   perform  → do the clicks and typing itself
//   pipeline → take data out of a document and put it in a spreadsheet + chart
//
// The chat route calls `handleComputerRequest` with the user's sentence and
// only gets a reply when the sentence really was a computer request. Nothing
// needs to be enabled first.

import { writeCodeToEditor, type CodeWriteResult } from "./code";
import { runGuide, runPerform } from "./guide";
import { runPipeline, type PipelineResult } from "./pipeline";
import { detectComputerTask, type ComputerTask } from "./intent";
import { tryReflex } from "@/lib/synapse/reflex";
import { getWorldModel } from "@/lib/synapse/worldModel";
import { recordLatency } from "@/lib/synapse/profiler";
import { clearEmergencyStop } from "@/lib/synapse/cancellation";
import { findMatchingWorkflow } from "@/lib/synapse/workflows";
import { executeActionClosedLoop } from "@/lib/synapse/orchestrator";
import { createTaskToken } from "@/lib/synapse/cancellation";

export type ComputerOutcome =
  | { mode: "none" }
  | { mode: "reflex"; result: { ok: boolean; reply: string; action?: string; latencyMs: number } }
  | { mode: "code"; result: CodeWriteResult }
  | { mode: "guide"; result: Awaited<ReturnType<typeof runGuide>> }
  | { mode: "perform"; result: Awaited<ReturnType<typeof runPerform>> }
  | { mode: "pipeline"; result: PipelineResult };

/** The outcome after "none" has been ruled out — every branch has a result. */
export type ComputerDone = Exclude<ComputerOutcome, { mode: "none" }>;

export async function runComputerTask(task: ComputerTask): Promise<ComputerOutcome> {
  switch (task.mode) {
    case "code":
      return {
        mode: "code",
        result: await writeCodeToEditor(task.goal, {
          language: task.language,
          path: task.path,
          app: task.app,
        }),
      };
    case "guide":
      return { mode: "guide", result: await runGuide(task.goal) };
    case "perform":
      return { mode: "perform", result: await runPerform(task.goal) };
    case "pipeline":
      return { mode: "pipeline", result: await runPipeline(task.goal) };
    default:
      return { mode: "none" };
  }
}

/**
 * Ask → decide → act. Returns null when the sentence was ordinary
 * conversation, so the caller falls through to the normal chat pipeline.
 */
export async function handleComputerRequest(
  text: string
): Promise<{ reply: string; task: ComputerTask; outcome: ComputerDone } | null> {
  const t0 = performance.now();
  const wm = getWorldModel();
  wm.recordInstruction(text);

  // Tier 1: Local Reflex Engine (0-50ms, zero LLM cost)
  const reflex = await tryReflex(text);
  if (reflex.matched && reflex.reply) {
    recordLatency("reflex", reflex.latencyMs);
    return {
      reply: reflex.reply,
      task: { mode: "perform", goal: text },
      outcome: {
        mode: "reflex",
        result: {
          ok: reflex.ok ?? true,
          reply: reflex.reply,
          action: reflex.action,
          latencyMs: reflex.latencyMs,
        },
      },
    };
  }

  // User issued a new non-stop command: clear any previous emergency-stop flag
  clearEmergencyStop();
  wm.setWorkingGoal(text);

  // Check approved learned workflows before calling cloud models
  const wf = await findMatchingWorkflow(text).catch(() => null);
  if (wf && wf.steps.length > 0) {
    const tok = createTaskToken(`wf_${Date.now()}`, "orb_desktop", 1);
    const notes: string[] = [];
    let allOk = true;
    for (let i = 0; i < wf.steps.length; i++) {
      const s = wf.steps[i];
      const res = await executeActionClosedLoop({
        action_id: `wf_step_${i}`,
        task_id: tok.taskId,
        session_id: "orb_desktop",
        plan_revision: 1,
        action_type: s.action_type as any,
        target: s.target,
        arguments: s.argTemplate ?? {},
        risk_level: "low",
        required_resources: ["foreground_window"],
        timeout: 8000,
        retry_policy: { maxAttempts: 1, backoffMs: 200 },
      });
      notes.push(res.detail);
      if (!res.ok) {
        allOk = false;
        break;
      }
    }
    if (allOk) {
      wm.recordVerifiedResult(`Reused workflow "${wf.name}"`);
      return {
        reply: `Reused learned workflow "${wf.name}": ${notes.join(" → ")}`,
        task: { mode: "perform", goal: text, app: wf.app },
        outcome: { mode: "perform", result: { ok: true, reply: `Reused workflow "${wf.name}"`, actions: notes } },
      };
    }
  }

  const task = await detectComputerTask(text);
  if (task.mode === "none") return null;

  const outcome = await runComputerTask(task);
  if (outcome.mode === "none") return null;
  recordLatency("task_total", performance.now() - t0);

  return { reply: outcome.result.reply, task, outcome };
}

export { detectComputerTask, looksLikeComputerRequest } from "./intent";
export type { ComputerTask, ComputerMode } from "./intent";
