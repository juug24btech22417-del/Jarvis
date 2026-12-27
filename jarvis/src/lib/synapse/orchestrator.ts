// Parallel Task Orchestrator, Resource Arbitration, and Closed-Loop Action Execution.
//
// Coordinates concurrent tasks with dependency graphs while arbitrating
// exclusive physical Windows resources (mouse, keyboard, foreground window,
// browser, filesystem, device) so parallel workers never fight over the cursor.

import type { ResourceLockKind, SynapseAction, TaskStatus } from "./contracts";
import { evaluateActionSafety } from "./safety";
import { isActionCurrent, getTaskToken } from "./cancellation";
import {
  clickAt,
  doubleClickAt,
  dragAt,
  focusWindow,
  getDesktopContext,
  keyChord,
  launchApp,
  pasteGuarded,
  scrollAt,
  sleep,
  typeText,
} from "@/lib/computer/desktop";
import { invokeElement, listElements, matchElement } from "@/lib/computer/uia";
import { getWorldModel } from "./worldModel";
import { recordLatency } from "./profiler";
import { recordExperience } from "./experience";

// ── Resource Arbitration ───────────────────────────────────────────────────

class ResourceLockManager {
  private locks = new Map<ResourceLockKind, { ownerTaskId: string; queue: Array<() => void> }>();

  public async acquire(resources: ResourceLockKind[], ownerTaskId: string, signal?: AbortSignal): Promise<() => void> {
    const unique = [...new Set(resources)].sort();
    const acquired: ResourceLockKind[] = [];

    let released=false;
    const releaseAll = () => {
      if(released)return;
      released=true;
      for (const r of acquired.reverse()) {
        const entry = this.locks.get(r);
        if (!entry) continue;
        const next = entry.queue.shift();
        if (next) {
          next();
        } else {
          this.locks.delete(r);
        }
      }
    };

    for (const r of unique) {
      if (signal?.aborted) {
        releaseAll();
        throw new Error("Aborted while waiting for resource lock");
      }
      const existing = this.locks.get(r);
      if (!existing) {
        this.locks.set(r, { ownerTaskId, queue: [] });
        acquired.push(r);
      } else if (existing.ownerTaskId === ownerTaskId) {
        // Re-entrant for the same task
      } else {
        try {
          await new Promise<void>((resolve,reject)=>{
            const give=()=>{
              signal?.removeEventListener("abort",stop);
              existing.ownerTaskId=ownerTaskId;
              resolve();
            };
            const stop=()=>{
              const index=existing.queue.indexOf(give);
              if(index!==-1)existing.queue.splice(index,1);
              reject(new Error("Cancelled waiting for a resource"));
            };
            existing.queue.push(give);
            signal?.addEventListener("abort",stop,{once:true});
          });
        }catch(e){releaseAll();throw e}
        acquired.push(r);
      }
    }

    return releaseAll;
  }
}

const g = globalThis as unknown as { __jarvisResourceLocks?: ResourceLockManager };
export function getResourceLocks(): ResourceLockManager {
  if (!g.__jarvisResourceLocks) g.__jarvisResourceLocks = new ResourceLockManager();
  return g.__jarvisResourceLocks;
}

// ── Closed-Loop Action Execution ───────────────────────────────────────────

export interface ActionExecutionResult {
  ok: boolean;
  actionId: string;
  verified: boolean;
  detail: string;
  needsApproval?: boolean;
  approvalBinding?: string;
  durationMs: number;
}

export async function executeActionClosedLoop(
  action: SynapseAction,
  opts?: { approvedBinding?: string; dryRun?: boolean }
): Promise<ActionExecutionResult> {
  const t0 = performance.now();

  // 1. Check cancellation & plan revision currency
  if (!isActionCurrent(action.task_id, action.plan_revision)) {
    return {
      ok: false,
      actionId: action.action_id,
      verified: false,
      detail: "Action rejected: task was cancelled or plan revision is stale.",
      durationMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  // 2. Centralized safety evaluation
  const safety = evaluateActionSafety(action, { approvedBinding: opts?.approvedBinding, dryRun: opts?.dryRun });
  if (safety.verdict === "deny") {
    return {
      ok: false,
      actionId: action.action_id,
      verified: false,
      detail: safety.reason,
      durationMs: Number((performance.now() - t0).toFixed(2)),
    };
  }
  if (safety.verdict === "confirm") {
    return {
      ok: false,
      actionId: action.action_id,
      verified: false,
      needsApproval: true,
      approvalBinding: safety.approvalBinding,
      detail: safety.reason,
      durationMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  if (opts?.dryRun) {
    return {
      ok: true,
      actionId: action.action_id,
      verified: true,
      detail: `[dry-run] Would execute ${action.action_type} on "${action.target}".`,
      durationMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const token = getTaskToken(action.task_id);
  const release = await getResourceLocks().acquire(
    action.required_resources,
    action.task_id,
    token?.controller.signal
  );

  const wm = getWorldModel();
  try {
    let ok = false;
    let verified = false;
    let detail = "";
    const args = action.arguments ?? {};

    // Re-check currency after acquiring lock
    if (!isActionCurrent(action.task_id, action.plan_revision)) {
      return {
        ok: false,
        actionId: action.action_id,
        verified: false,
        detail: "Action cancelled while waiting for resource lock.",
        durationMs: Number((performance.now() - t0).toFixed(2)),
      };
    }

    const beforeCtx = await getDesktopContext();
    if (beforeCtx) wm.updateFromContext(beforeCtx);

    switch (action.action_type) {
      case "open_app": {
        const name = String(args.app ?? action.target);
        const launched = await launchApp(name);
        ok = Boolean(launched);
        verified = ok;
        detail = launched ? `Opened ${launched}` : `Could not find "${name}"`;
        break;
      }
      case "focus_window": {
        const hit = await focusWindow(action.target);
        if (hit) {
          const after = await getDesktopContext();
          verified = Boolean(after && after.foregroundTitle.toLowerCase().includes(action.target.toLowerCase()));
          ok = true;
          detail = `Focused "${hit.title}"`;
        } else {
          detail = `Window matching "${action.target}" not found`;
        }
        break;
      }
      case "find_element": {
        const els = await listElements(4000);
        wm.updateFromUia(els);
        const hit = matchElement(action.target, els);
        ok = Boolean(hit);
        verified = ok;
        detail = hit ? `Found "${hit.label}" at (${hit.rect.x},${hit.rect.y})` : `Element "${action.target}" not found`;
        break;
      }
      case "click_element": {
        const px = Number(args.x), py = Number(args.y);
        if (args.focus === true) {
          const inv = await invokeElement({
            name: action.semanticTarget?.name ?? action.target,
            automationId: action.semanticTarget?.automationId,
            hwnd: action.semanticTarget?.hwnd,
            action: "focus",
          });
          ok = inv.ok;
          verified = inv.ok;
          detail = inv.ok ? `Focused "${action.target}" via ${inv.method}` : inv.error || `Could not focus "${action.target}"`;
          break;
        }
        // Screenshot-coordinate click (iterative loop): no lookup by name.
        if (Number.isFinite(px) && Number.isFinite(py)) {
          const button = String(args.button ?? "left").toLowerCase();
          const count = Math.max(1, Math.min(4, Number(args.count) || 1));
          for (let i = 0; i < count; i++) {
            clickAt(px, py);
            if (i + 1 < count) await sleep(90);
          }
          await sleep(160);
          const afterCtx = await getDesktopContext();
          ok = Boolean(afterCtx);
          verified = ok;
          detail = `Clicked (${Math.round(px)},${Math.round(py)}) ${button} x${count} in ${afterCtx?.foregroundProcess || "desktop"}.`;
          break;
        }
        // Semantic UIA InvokePattern first (background-capable when supported), then coordinate click
        const inv = await invokeElement({
          name: action.semanticTarget?.name ?? action.target,
          automationId: action.semanticTarget?.automationId,
          hwnd: action.semanticTarget?.hwnd,
          action: "invoke",
        });
        if (inv.ok) {
          ok = true;
          verified = true;
          detail = `Invoked "${action.target}" via ${inv.method}`;
        } else {
          const els = await listElements(4000);
          const hit = matchElement(action.target, els);
          const rect = hit?.rect ?? action.semanticTarget?.rect;
          if (rect) {
            clickAt(rect.x + rect.w / 2, rect.y + rect.h / 2);
            ok = true;
            await sleep(200);
            const afterCtx = await getDesktopContext();
            verified = Boolean(afterCtx);
            detail = `Clicked "${hit?.label ?? action.target}"`;
          } else {
            detail = `Could not locate "${action.target}" to click`;
          }
        }
        break;
      }
      case "double_click": {
        const px = Number(args.x), py = Number(args.y);
        if (Number.isFinite(px) && Number.isFinite(py)) {
          doubleClickAt(px, py);
          ok = true;
          verified = true;
          detail = `Double-clicked (${Math.round(px)},${Math.round(py)}).`;
          break;
        }
        const els = await listElements(4000);
        const hit = matchElement(action.target, els);
        const rect = hit?.rect ?? action.semanticTarget?.rect;
        if (rect) {
          doubleClickAt(rect.x + rect.w / 2, rect.y + rect.h / 2);
          ok = true;
          verified = true;
          detail = `Double-clicked "${hit?.label ?? action.target}"`;
        } else {
          detail = `Could not locate "${action.target}"`;
        }
        break;
      }
      case "drag": {
        const x1 = Number(args.x1 ?? 0);
        const y1 = Number(args.y1 ?? 0);
        const x2 = Number(args.x2 ?? 0);
        const y2 = Number(args.y2 ?? 0);
        dragAt(x1, y1, x2, y2);
        ok = true;
        verified = true;
        detail = `Dragged (${x1},${y1}) -> (${x2},${y2})`;
        break;
      }
      case "type_text": {
        const text = String(args.text ?? "");
        if (args.elementName) {
          const elName = String(args.elementName);
          const hwnd = typeof args.hwnd === "number" ? args.hwnd : action.semanticTarget?.hwnd;
          const set = await invokeElement({ name: elName, hwnd, action: "value", value: text });
          if (set.ok) {
            ok = true;
            verified = true;
            detail = `Typed ${text.length} chars into "${elName}" via ${set.method}`;
            break;
          }
          const focus = await invokeElement({ name: elName, hwnd, action: "focus" });
          if (focus.ok) {
            const n = await typeText(text);
            ok = n > 0 || text.length === 0;
            verified = ok;
            detail = `Typed ${n} chars into "${elName}"`;
            break;
          }
          detail = set.error || focus.error || `Could not focus "${elName}" to type`;
          break;
        }
        if (args.titleMatch) {
          const res = await pasteGuarded(text, {
            titleMatch: String(args.titleMatch),
            targetHwnd: typeof args.hwnd === "number" ? args.hwnd : undefined,
          });
          ok = res.ok;
          verified = res.ok;
          detail = res.ok ? `Pasted ${res.pasted} chars` : res.reason || "Guarded paste interrupted";
        } else {
          const n = await typeText(text);
          ok = n > 0 || text.length === 0;
          verified = ok;
          detail = `Typed ${n} chars`;
        }
        break;
      }
      case "press_shortcut": {
        const keys = String(args.keys ?? action.target);
        keyChord(keys);
        ok = true;
        verified = true;
        detail = `Pressed ${keys}`;
        break;
      }
      case "scroll": {
        const dy = Number(args.dy ?? -4);
        const dx = Number(args.dx ?? 0);
        scrollAt(dy, dx);
        ok = true;
        verified = true;
        detail = `Scrolled dy=${dy} dx=${dx}`;
        break;
      }
      default: {
        detail = `Unsupported action_type: ${action.action_type}`;
      }
    }

    const durationMs = Number((performance.now() - t0).toFixed(2));
    recordLatency("action_dispatch", durationMs);
    if (verified && detail) wm.recordVerifiedResult(detail);
    wm.recordAction({
      id: action.action_id,
      type: action.action_type,
      target: action.target,
      ok,
      at: Date.now(),
      windowTitle: beforeCtx?.foregroundTitle,
    });
    void recordExperience({
      intentCategory: action.action_type,
      app: beforeCtx?.foregroundProcess || "desktop",
      strategy: action.action_type === "click_element" ? "uia" : "native_api",
      ok,
      durationMs,
    });

    return { ok, actionId: action.action_id, verified, detail, durationMs };
  } finally {
    release();
  }
}

// ── Parallel Task DAG Runner ───────────────────────────────────────────────

export interface DagNode {
  id: string;
  dependsOn?: string[];
  run: () => Promise<unknown>;
}

export interface DagNodeResult {
  id: string;
  status: TaskStatus;
  result?: unknown;
  error?: string;
  durationMs: number;
}

/**
 * Execute independent DAG nodes in parallel while respecting `dependsOn` edges
 * and checking `signal.aborted` before launching any node.
 */
export async function runTaskGraph(
  nodes: DagNode[],
  signal?: AbortSignal
): Promise<Map<string, DagNodeResult>> {
  const ids=new Set(nodes.map(n=>n.id));
  if(ids.size!==nodes.length||nodes.some(n=>!n.id||n.dependsOn?.some(d=>!ids.has(d))))throw Error("Invalid task dependency");
  const validated=new Set<string>();
  while(validated.size<ids.size){
    const b=validated.size;
    for(const n of nodes)if((n.dependsOn??[]).every(d=>validated.has(d)))validated.add(n.id);
    if(validated.size===b)throw Error("Task dependency cycle");
  }
  const results = new Map<string, DagNodeResult>();
  const pending = new Set(nodes.map((n) => n.id));
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  while (pending.size > 0) {
    if (signal?.aborted) {
      for (const id of pending) {
        results.set(id, { id, status: "cancelled", error: "Cancelled", durationMs: 0 });
      }
      break;
    }

    const ready: DagNode[] = [];
    for (const id of pending) {
      const node = nodeMap.get(id)!;
      const deps = node.dependsOn ?? [];
      const depFailed = deps.some((d) => {
        const r = results.get(d);
        return r && (r.status === "failed" || r.status === "cancelled");
      });
      if (depFailed) {
        pending.delete(id);
        results.set(id, { id, status: "cancelled", error: "Dependency failed or cancelled", durationMs: 0 });
        continue;
      }
      const depsDone = deps.every((d) => results.get(d)?.status === "completed");
      if (depsDone) ready.push(node);
    }

    if (!ready.length) {
      if (pending.size > 0) {
        for (const id of pending) {
          results.set(id, { id, status: "failed", error: "Unresolvable dependency cycle", durationMs: 0 });
        }
      }
      break;
    }

    await Promise.all(
      ready.map(async (node) => {
        pending.delete(node.id);
        const t0 = performance.now();
        try {
          const val = await node.run();
          results.set(node.id, {
            id: node.id,
            status: "completed",
            result: val,
            durationMs: Number((performance.now() - t0).toFixed(2)),
          });
        } catch (e: any) {
          results.set(node.id, {
            id: node.id,
            status: "failed",
            error: e?.message || String(e),
            durationMs: Number((performance.now() - t0).toFixed(2)),
          });
        }
      })
    );
  }

  return results;
}
