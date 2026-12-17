// Incremental Action Streamer for JARVIS Synapse.
//
// Consumes streamed LLM text chunks, extracts complete top-level JSON action
// objects as soon as each object closes (never executing partial JSON),
// validates schema + revision currency + safety, and dispatches immediately.

import type { SynapseAction } from "./contracts";
import { executeActionClosedLoop, type ActionExecutionResult } from "./orchestrator";
import { isActionCurrent } from "./cancellation";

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

export async function dispatchStreamedActions(
  stream: AsyncIterable<string>,
  defaults: { taskId: string; sessionId: string; planRevision: number }
): Promise<ActionExecutionResult[]> {
  const parser = new IncrementalActionParser();
  const results: ActionExecutionResult[] = [];

  for await (const chunk of stream) {
    if (!isActionCurrent(defaults.taskId, defaults.planRevision)) break;
    const objs = parser.push(chunk);
    for (const obj of objs) {
      if (!isActionCurrent(defaults.taskId, defaults.planRevision)) break;
      const action = validateStreamedAction(obj, defaults);
      if (!action) continue;
      const res = await executeActionClosedLoop(action);
      results.push(res);
    }
  }
  return results;
}
