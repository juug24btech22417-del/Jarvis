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

export type ComputerOutcome =
  | { mode: "none" }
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
  const task = await detectComputerTask(text);
  if (task.mode === "none") return null;

  const outcome = await runComputerTask(task);
  if (outcome.mode === "none") return null;

  return { reply: outcome.result.reply, task, outcome };
}

export { detectComputerTask, looksLikeComputerRequest } from "./intent";
export type { ComputerTask, ComputerMode } from "./intent";
