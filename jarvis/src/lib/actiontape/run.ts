// Undo orchestration: load the tape, build the plan, ask for confirmation when
// needed, run executors newest-first, and record the result on each entry.

import { runExecutor } from "./execute";
import { listEntries, updateEntry } from "./store";
import {
  buildUndoPlan,
  type TapeEntry,
  type UndoPlan,
  type UndoRequest,
} from "./tape";

export type UndoOutcomeStatus = "needs_confirm" | "done" | "partial" | "failed" | "nothing";

export interface UndoOutcome {
  ok: boolean;
  status: UndoOutcomeStatus;
  message: string;
  plan: {
    steps: Array<{ id: string; label: string; kind: string; target?: string; at: number }>;
    skipped: Array<{ id: string; label: string; reason: string }>;
  };
  results: Array<{
    id: string;
    label: string;
    ok: boolean;
    done: number;
    failed: number;
    errors: string[];
  }>;
}

const REASON_TEXT: Array<[string, string]> = [
  ["no undo payload", "this action can't be undone"],
  ["too old", "it is too old to undo (undo works for 7 days)"],
  ["already undone", "it is already undone"],
  ["last undo", "an earlier undo for it failed"],
];

function reasonText(reason: string): string {
  for (const [key, text] of REASON_TEXT) {
    if (reason.includes(key)) return text;
  }
  return reason;
}

function serializePlan(plan: UndoPlan): UndoOutcome["plan"] {
  return {
    steps: plan.steps.map((s) => ({
      id: s.entry.id,
      label: s.entry.label,
      kind: s.entry.kind,
      target: s.entry.target,
      at: s.entry.at,
    })),
    skipped: plan.skipped.map((s) => ({
      id: s.entry.id,
      label: s.entry.label,
      reason: reasonText(s.reason),
    })),
  };
}

function nothingMessage(plan: UndoPlan): string {
  if (plan.skipped.length > 0) {
    const first = plan.skipped[0];
    return `Can't undo "${first.entry.label}": ${reasonText(first.reason)}.`;
  }
  return "Nothing to undo right now.";
}

function needsConfirmMessage(plan: UndoPlan): string {
  const labels = plan.steps.map((s) => s.entry.label);
  const shown = labels.slice(0, 4).join("; ");
  const more = labels.length > 4 ? ` and ${labels.length - 4} more` : "";
  const lines = [`This will undo ${labels.length} actions: ${shown}${more}.`];
  if (plan.skipped.length) {
    lines.push(
      "Skipped: " +
        plan.skipped
          .slice(0, 3)
          .map((s) => `${s.entry.label} (${reasonText(s.reason)})`)
          .join("; ") +
        "."
    );
  }
  return lines.join(" ");
}

/**
 * Run an undo request.
 *  - `confirm: false` returns a plan first when it touches more than one
 *    action or skips something. A single clean action runs at once.
 */
export async function executeUndoRequest(
  req: UndoRequest,
  opts?: { expected?:string[]; confirm?: boolean; source?: string }
): Promise<UndoOutcome> {
  const entries = await listEntries(500);
  const plan = buildUndoPlan(entries, req, Date.now());
  const serialized = serializePlan(plan);

  if (plan.steps.length === 0) {
    return {
      ok: false,
      status: "nothing",
      message: nothingMessage(plan),
      plan: serialized,
      results: [],
    };
  }

  const changed=opts?.expected&&JSON.stringify(opts.expected)!==JSON.stringify(plan.steps.map(s=>s.entry.id))
  const needsConfirm = changed || (opts?.confirm !== true && (plan.steps.length > 1 || plan.skipped.length > 0));
  if (needsConfirm) {
    return {
      ok: false,
      status: "needs_confirm",
      message: needsConfirmMessage(plan),
      plan: serialized,
      results: [],
    };
  }

  const results: UndoOutcome["results"] = [];
  for (const step of plan.steps) {
    const entry: TapeEntry = step.entry;
    const res = await runExecutor(entry);
    const success = res.ok && res.failed === 0;
    await updateEntry(entry.id, {
      status: success ? "undone" : "undo_failed",
      undoneAt: Date.now(),
      meta: {
        undo: {
          done: res.done,
          failed: res.failed,
          errors: res.errors.slice(0, 5),
          at: Date.now(),
        },
      },
    });
    results.push({
      id: entry.id,
      label: entry.label,
      ok: success,
      done: res.done,
      failed: res.failed,
      errors: res.errors,
    });
  }

  const okCount = results.filter((r) => r.ok).length;
  const allOk = okCount === results.length;

  let message: string;
  if (allOk) {
    const parts = results.map((r) => `${r.label}.`);
    message = results.length === 1 ? `Undone: ${parts[0]}` : `Undone ${results.length} actions: ${parts.join(" ")}`;
  } else if (okCount > 0) {
    const failed = results.filter((r) => !r.ok);
    const detail = failed.flatMap((r) => r.errors).slice(0, 2).join(" ");
    message = `Partly undone: ${okCount} of ${results.length} actions reversed. ${detail}`.trim();
  } else {
    const failed = results[0];
    message = `Could not undo: ${failed.label}. ${failed.errors[0] ?? ""}`.trim();
  }

  return {
    ok: allOk,
    status: allOk ? "done" : okCount > 0 ? "partial" : "failed",
    message,
    plan: serialized,
    results,
  };
}
