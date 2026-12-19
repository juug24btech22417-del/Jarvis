// Cancellation, Plan Revision Guards, and Emergency Stop for JARVIS Synapse.
//
// Every task gets a unique taskId, parent sessionId, planRevision, and
// AbortController. When the user interrupts or changes their mind:
//   - pending actions with an outdated planRevision are rejected immediately
//   - active AbortSignals propagate to LLM calls, Playwright, and helpers
//   - independent tasks remain untouched unless emergencyStopAll() is called

import fs from "fs";
import os from "os";
import path from "path";
import type { ResourceLockKind, TaskStatus } from "./contracts";

export const EMERGENCY_STOP_FLAG = path.join(os.tmpdir(), "jarvis-synapse-stop.flag");

export function isEmergencyStopped(): boolean {
  try {
    return fs.existsSync(EMERGENCY_STOP_FLAG);
  } catch {
    return false;
  }
}

// A new turn may clear the compatibility flag, but never the stop epoch.
export function stopEpoch(): string {
  try {return fs.readFileSync(EMERGENCY_STOP_FLAG+".epoch","utf8")}catch{return ""}
}
export function clearEmergencyStop(): void {
  try {
    if (fs.existsSync(EMERGENCY_STOP_FLAG)) fs.unlinkSync(EMERGENCY_STOP_FLAG);
  } catch {
    // ignore
  }
}

export interface TaskToken {
  taskId: string;
  sessionId: string;
  planRevision: number;
  status: TaskStatus;
  controller: AbortController;
  ownedResources: Set<ResourceLockKind>;
  startedAt: number;
  epoch: string;
  cancelReason?: string;
}

type CancelListener = (token: TaskToken) => void;

const g = globalThis as unknown as {
  __jarvisSynapseTasks?: Map<string, TaskToken>;
  __jarvisSynapseCancelListeners?: Set<CancelListener>;
};
if (!g.__jarvisSynapseTasks) g.__jarvisSynapseTasks = new Map();
if (!g.__jarvisSynapseCancelListeners) g.__jarvisSynapseCancelListeners = new Set();

const tasks = g.__jarvisSynapseTasks;
const listeners = g.__jarvisSynapseCancelListeners;

export function createTaskToken(
  taskId: string,
  sessionId: string,
  planRevision = 1
): TaskToken {
  for(const [id,old] of tasks)if(tasks.size>=192&&["completed","failed","cancelled"].includes(old.status))tasks.delete(id);
  const token: TaskToken = {
    taskId,
    sessionId,
    planRevision,
    status: "running",
    controller: new AbortController(),
    ownedResources: new Set(),
    startedAt: Date.now(),epoch:stopEpoch(),
  };
  tasks.set(taskId, token);
  return token;
}

export function getTaskToken(taskId: string): TaskToken | undefined {
  return tasks.get(taskId);
}

/** Bump plan revision so any in-flight model outputs from older revisions are ignored. */
export function bumpPlanRevision(taskId: string): number {
  const t = tasks.get(taskId);
  if (!t) return 0;
  t.planRevision += 1;
  return t.planRevision;
}

/** True only if the task is still active, not emergency-stopped, AND matches the current planRevision. */
export function isActionCurrent(taskId: string, actionPlanRevision: number): boolean {
  if (isEmergencyStopped()) return false;
  const t = tasks.get(taskId);
  if (!t || t.epoch!==stopEpoch()) return false;
  if (t.controller.signal.aborted) return false;
  if (t.status === "cancelled" || t.status === "failed" || t.status === "completed") return false;
  return t.planRevision === actionPlanRevision;
}

export function cancelTask(taskId: string, reason = "Cancelled by user"): boolean {
  const t = tasks.get(taskId);
  if (!t) return false;
  if (t.status === "cancelled") return true;
  t.status = "cancelled";
  t.cancelReason = reason;
  t.controller.abort(reason);
  for (const fn of listeners) {
    try {
      fn(t);
    } catch {
      // listener isolation
    }
  }
  return true;
}

export function completeTask(taskId: string, status: "completed" | "failed" = "completed"): void {
  const t = tasks.get(taskId);
  if (!t) return;
  if (t.status !== "cancelled") t.status = status;
}

/**
 * Emergency stop: immediately cancels all active tasks across all sessions,
 * independent of cloud inference.
 */
export function emergencyStopAll(reason = "Emergency stop triggered",epoch?:string): string[] {
  if(epoch && epoch!==stopEpoch())return [];
  if(!epoch)try {
    fs.writeFileSync(EMERGENCY_STOP_FLAG+".epoch",crypto.randomUUID(),"utf8");
    fs.writeFileSync(EMERGENCY_STOP_FLAG, String(Date.now()), "utf8");
  } catch {
    // ignore
  }
  const stopped: string[] = [];
  for (const [id, t] of tasks.entries()) {
    if(epoch && t.epoch===epoch)continue;
    if (t.status === "running" || t.status === "queued" || t.status === "awaiting_approval" || t.status === "suspended") {
      cancelTask(id, reason);
      stopped.push(id);
    }
  }
  return stopped;
}

export function listActiveTasks(): TaskToken[] {
  return [...tasks.values()].filter((t) => t.status === "running" || t.status === "queued" || t.status === "awaiting_approval");
}

export function onTaskCancelled(fn: CancelListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
