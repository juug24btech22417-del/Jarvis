// Incremental Action Streamer for JARVIS Synapse.
//
// Consumes streamed LLM text chunks, extracts complete top-level JSON action
// objects as soon as each object closes (never executing partial JSON),
// validates schema + revision currency + safety, and dispatches immediately.
//
// Execution semantics adapted from Freefall's streamed command loop
// (MIT License, Copyright (c) 2026 Freefall contributors; upstream
// walidboulanouar/freefall commit 98c9b94ebe03bff926fb18f60092273ea39835f6):
// - `StreamGuard` drops repeated/reordered chunks and stops on a diverging retry.
// - A failed or denied action stops the rest of the reply: later actions were
//   planned on it having run.
// - An action carrying the same explicit action_id that already ran is a
//   repeated delivery and runs once. Two identical-looking actions with
//   different identities (two clicks, two drawing strokes) are intentional
//   repeats and both run. A plain string stream carries no offsets, so the
//   guard does not claim transport-level deduplication for it.
// - Cancellation is checked before every dispatch, so queued actions never run
//   after the user stops the task.

import type { SynapseAction } from "./contracts";
import { executeActionClosedLoop, type ActionExecutionResult } from "./orchestrator";
import { isActionCurrent } from "./cancellation";
import { StreamGuard, type StreamChunk } from "./streamGuard";

export class IncrementalActionParser {
  private buf = "";
  private depth = 0;
  private inStr = false;
  private esc = false;
  private objStart = -1;

  /** Push a streamed text chunk and return any complete JSON objects extracted. */
  public push(chunk: string): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    const baseLen = this.buf.length;
    this.buf += chunk;

    for (let i = baseLen; i < this.buf.length; i++) {
      const c = this.buf[i];
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (c === "\\") this.esc = true;
        else if (c === '"') this.inStr = false;
        continue;
      }
      if (c === '"') {
        this.inStr = true;
        continue;
      }
      if (c === "{") {
        if (this.depth === 0) this.objStart = i;
        this.depth += 1;
      } else if (c === "}" && this.depth > 0) {
        this.depth -= 1;
        if (this.depth === 0 && this.objStart >= 0) {
          const slice = this.buf.slice(this.objStart, i + 1);
          this.objStart = -1;
          try {
            const parsed = JSON.parse(slice);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              out.push(parsed as Record<string, unknown>);
            }
          } catch {
            // malformed object — skip safely
          }
        }
      }
    }

    if (this.depth === 0 && this.buf.length > 4096) {
      this.buf = "";
    }
    return out;
  }
}

const MUTATING_ACTIONS: ReadonlySet<string> = new Set([
  "open_app",
  "focus_window",
  "click_element",
  "double_click",
  "drag",
  "type_text",
  "press_shortcut",
  "scroll",
  "navigate_browser",
  "invoke_tool",
  "transfer_file",
  "file_write",
  "file_delete",
  "run_command",
]);

export function isMutatingActionType(actionType: string): boolean {
  return MUTATING_ACTIONS.has(actionType);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Stable identity of a concrete action, used to drop repeated deliveries. */
export function actionSignature(action: Pick<SynapseAction, "action_type" | "target" | "arguments">): string {
  return `${action.action_type}|${action.target}|${canonical(action.arguments ?? {})}`;
}

export function validateStreamedAction(
  raw: Record<string, unknown>,
  defaults: { taskId: string; sessionId: string; planRevision: number }
): SynapseAction | null {
  const actionType = String(raw.action_type ?? "").trim();
  const target = String(raw.target ?? "").trim();
  if (!actionType || !target) return null;

  return {
    action_id: String(raw.action_id || `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
    task_id: String(raw.task_id || defaults.taskId),
    session_id: String(raw.session_id || defaults.sessionId),
    plan_revision: Number(raw.plan_revision || defaults.planRevision),
    action_type: actionType as SynapseAction["action_type"],
    target,
    arguments: (typeof raw.arguments === "object" && raw.arguments !== null ? raw.arguments : {}) as Record<string, unknown>,
    risk_level: (raw.risk_level as SynapseAction["risk_level"]) || "low",
    required_resources: Array.isArray(raw.required_resources)
      ? (raw.required_resources as SynapseAction["required_resources"])
      : ["foreground_window"],
    timeout: Number(raw.timeout || 10_000),
    retry_policy: { maxAttempts: 1, backoffMs: 250 },
  };
}

export interface StreamDispatchOptions {
  /** Stop the rest of the reply after a failed or denied action. Default true. */
  stopOnFailure?: boolean;
  /** Suppress an action_id that already ran in this reply. Default true. */
  dedupeActions?: boolean;
  /** @deprecated Kept for callers; identity dedupe is always action_id based. */
  dedupeMutations?: boolean;
  /** Test seam and custom executor. Default `executeActionClosedLoop`. */
  execute?: (action: SynapseAction) => Promise<ActionExecutionResult>;
  approvedBinding?: string;
  dryRun?: boolean;
}

export async function dispatchStreamedActions(
  stream: AsyncIterable<StreamChunk>,
  defaults: { taskId: string; sessionId: string; planRevision: number },
  opts: StreamDispatchOptions = {}
): Promise<ActionExecutionResult[]> {
  const parser = new IncrementalActionParser();
  const guard = new StreamGuard();
  const results: ActionExecutionResult[] = [];
  const executedIds = new Set<string>();
  const actionStates = new Map<string, "running" | "succeeded" | "failed">();
  const stopOnFailure = opts.stopOnFailure ?? true;
  const dedupeActions = opts.dedupeActions ?? true;
  const execute = opts.execute ?? ((action: SynapseAction) => executeActionClosedLoop(action, {
    approvedBinding: opts.approvedBinding,
    dryRun: opts.dryRun,
  }));

  let stopped = false;
  for await (const rawChunk of stream) {
    if (!isActionCurrent(defaults.taskId, defaults.planRevision)) break;
    // Each part of the reply once, in order: a repeated or reordered chunk, or a
    // retried reply, never runs an action twice.
    const chunk = guard.feed(rawChunk);
    if (guard.diverged !== null) break;
    if (!chunk) continue;

    const objs = parser.push(chunk);
    for (const obj of objs) {
      if (!isActionCurrent(defaults.taskId, defaults.planRevision)) {
        stopped = true;
        break;
      }
      const action = validateStreamedAction(obj, defaults);
      if (!action) continue;
      // Only a repeated delivery with the same explicit action identity is a
      // duplicate. Distinct identities run even when the action looks the same
      // (two deliberate clicks or drawing strokes).
      const explicitId = typeof obj.action_id === "string" && obj.action_id.trim() ? action.action_id : "";
      if (dedupeActions && explicitId && executedIds.has(explicitId)) continue;
      if (explicitId) executedIds.add(explicitId);
      const state = explicitId ? actionStates.get(explicitId) : undefined;
      if (state === "succeeded" || state === "running") continue;
      if (explicitId) actionStates.set(explicitId, "running");
      const res = await execute(action);
      if (explicitId) actionStates.set(explicitId, res.ok ? "succeeded" : "failed");
      results.push(res);
      if (stopOnFailure && !res.ok) {
        stopped = true;
        break;
      }
    }
    if (stopped) break;
  }
  return results;
}
