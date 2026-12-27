// Per-request objective isolation and response correlation for Synapse.
//
// A new interactive request in the same session supersedes the older
// interactive request. The older task is cancelled at once: its AbortSignal
// fires, its model output can no longer execute actions, and its session
// memory writes are rejected. Requests marked `parallel: true` are explicitly
// authorized independent tasks and are left running.
//
// Adapted from the cancellation/revision discipline in Freefall's brain loop
// (MIT License, Copyright (c) 2026 Freefall contributors; upstream commit
// 98c9b94ebe03bff926fb18f60092273ea39835f6) and extended for Synapse's
// per-request correlation.

import {
  bumpPlanRevision,
  cancelTask,
  completeTask,
  createTaskToken,
  emergencyStopAll,
  isActionCurrent,
  isEmergencyStopped,
} from "./cancellation";
import { emitSessionEvent } from "./session";

export type RequestStatus = "running" | "completed" | "failed" | "cancelled";

export interface RequestScope {
  requestId: string;
  taskId: string;
  sessionId: string;
  objective: string;
  planRevision: number;
  parallel: boolean;
  status: RequestStatus;
  controller: AbortController;
  signal: AbortSignal;
  startedAt: number;
  expiresAt: number;
  supersededBy?: string;
  cancelReason?: string;
  cleanup?: ReturnType<typeof setTimeout>;
  externalAbort?: () => void;
}

export interface RequestIsolationStats {
  active: number;
  total: number;
  superseded: number;
  staleRejected: number;
  expired: number;
  cancelled: number;
}

const REQUEST_TTL_MS = 10 * 60 * 1000;
const FINISHED_RETENTION_MS = 30 * 1000;
const MAX_REQUESTS = 256;

const g = globalThis as unknown as {
  __jarvisRequestScopes?: Map<string, RequestScope>;
  __jarvisSessionLatest?: Map<string, string>;
  __jarvisRequestStats?: RequestIsolationStats;
};
if (!g.__jarvisRequestScopes) g.__jarvisRequestScopes = new Map();
if (!g.__jarvisSessionLatest) g.__jarvisSessionLatest = new Map();
if (!g.__jarvisRequestStats) {
  g.__jarvisRequestStats = { active: 0, total: 0, superseded: 0, staleRejected: 0, expired: 0, cancelled: 0 };
}

const scopes = g.__jarvisRequestScopes;
const sessionLatest = g.__jarvisSessionLatest;
const stats = g.__jarvisRequestStats;

function emit(scope: RequestScope, type: "task.progress" | "task.cancelled" | "action.failed" | "action.completed", payload: Record<string, unknown>) {
  try {
    emitSessionEvent(scope.sessionId, type, { ...payload, requestId: scope.requestId }, {
      taskId: scope.taskId,
      planRevision: scope.planRevision,
      correlationId: scope.requestId,
    });
  } catch {
    // Event delivery must never block cancellation or cleanup.
  }
}

function scheduleCleanup(scope: RequestScope, delayMs: number) {
  if (scope.cleanup) clearTimeout(scope.cleanup);
  scope.cleanup = setTimeout(() => {
    const current = scopes.get(scope.requestId);
    if (current?.status !== "running") scopes.delete(scope.requestId);
  }, delayMs);
  scope.cleanup.unref?.();
}

export function beginRequest(opts: {
  requestId: string;
  taskId: string;
  sessionId: string;
  objective: string;
  signal?: AbortSignal;
  parallel?: boolean;
  ttlMs?: number;
  now?: number;
}): RequestScope {
  const now = opts.now ?? Date.now();
  cleanupExpiredRequests(now);
  const parallel = opts.parallel === true;

  if (!parallel) {
    for (const prev of [...scopes.values()]) {
      if (
        prev.sessionId === opts.sessionId &&
        prev.requestId !== opts.requestId &&
        prev.status === "running" &&
        !prev.parallel
      ) {
        supersedeRequest(prev, opts.requestId, "Superseded by a newer request.");
      }
    }
  }

  const existing = scopes.get(opts.requestId);
  if (existing && existing.status === "running") return existing;

  const token = createTaskToken(opts.taskId, opts.sessionId, 1);
  const combined = opts.signal
    ? AbortSignal.any([token.controller.signal, opts.signal])
    : token.controller.signal;
  const scope: RequestScope = {
    requestId: opts.requestId,
    taskId: opts.taskId,
    sessionId: opts.sessionId,
    objective: opts.objective.slice(0, 400),
    planRevision: 1,
    parallel,
    status: "running",
    controller: token.controller,
    signal: combined,
    startedAt: now,
    expiresAt: now + (opts.ttlMs ?? REQUEST_TTL_MS),
  };
  if (opts.signal) {
    if (opts.signal.aborted) {
      scope.cancelReason = "Client cancelled the request.";
      scope.status = "cancelled";
      token.controller.abort(scope.cancelReason);
    } else {
      const onAbort = () => cancelRequest(scope.requestId, "Client cancelled the request.");
      opts.signal.addEventListener("abort", onAbort, { once: true });
      scope.externalAbort = () => opts.signal?.removeEventListener("abort", onAbort);
    }
  }

  scopes.set(scope.requestId, scope);
  stats.total += 1;
  if (!parallel) sessionLatest.set(opts.sessionId, scope.requestId);
  else if (!sessionLatest.has(opts.sessionId)) sessionLatest.set(opts.sessionId, scope.requestId);

  if (scopes.size > MAX_REQUESTS) {
    for (const [id, old] of scopes) {
      if (scopes.size <= MAX_REQUESTS) break;
      if (old.status !== "running") scopes.delete(id);
    }
  }
  return scope;
}

export function getRequestScope(requestId: string): RequestScope | undefined {
  return scopes.get(requestId);
}

export function isRequestActive(requestId: string, planRevision?: number): boolean {
  if (isEmergencyStopped()) return false;
  const scope = scopes.get(requestId);
  if (!scope || scope.status !== "running" || scope.supersededBy) return false;
  if (planRevision !== undefined && scope.planRevision !== planRevision) return false;
  if (!isActionCurrent(scope.taskId, planRevision ?? scope.planRevision)) return false;
  return true;
}

/** Reject a model response that belongs to a cancelled, superseded or expired request/revision. */
export function isModelResponseCurrent(requestId: string, revision: number, attempt?: number): boolean {
  const scope = scopes.get(requestId);
  if (!scope) return false;
  if (attempt !== undefined && attempt < 0) return false;
  const current = isRequestActive(requestId, revision);
  if (!current) stats.staleRejected += 1;
  return current;
}

export function bumpRequestRevision(requestId: string): number {
  const scope = scopes.get(requestId);
  if (!scope || scope.status !== "running") return 0;
  scope.planRevision += 1;
  bumpPlanRevision(scope.taskId);
  emit(scope, "task.progress", { label: "Plan revision " + scope.planRevision });
  return scope.planRevision;
}

/** True only when this request is still the newest interactive request for its session. */
export function canCommitMemory(sessionId: string, requestId: string): boolean {
  const scope = scopes.get(requestId);
  if (!scope || scope.status !== "running" || scope.supersededBy) return false;
  const latest = sessionLatest.get(sessionId);
  if (latest && latest !== requestId) {
    const newest = scopes.get(latest);
    if (newest && newest.sessionId === sessionId && (newest.status === "running" || newest.status === "completed")) return false;
  }
  return true;
}

export function acceptMemoryWrite(sessionId: string, requestId: string): boolean {
  const ok = canCommitMemory(sessionId, requestId);
  if (!ok) stats.staleRejected += 1;
  return ok;
}

function supersedeRequest(scope: RequestScope, byRequestId: string, reason: string): void {
  if (scope.status !== "running") return;
  scope.supersededBy = byRequestId;
  scope.cancelReason = reason;
  scope.status = "cancelled";
  stats.superseded += 1;
  stats.cancelled += 1;
  cancelTask(scope.taskId, reason);
  scope.controller.abort(reason);
  scope.externalAbort?.();
  if (sessionLatest.get(scope.sessionId) === scope.requestId) sessionLatest.delete(scope.sessionId);
  emit(scope, "task.cancelled", { reason, supersededBy: byRequestId });
  scheduleCleanup(scope, FINISHED_RETENTION_MS);
}

export function cancelRequest(requestId: string, reason = "Cancelled by user."): boolean {
  const scope = scopes.get(requestId);
  if (!scope) return false;
  if (scope.status === "cancelled") return true;
  if (scope.status === "completed" || scope.status === "failed") return false;
  scope.status = "cancelled";
  scope.cancelReason = reason;
  stats.cancelled += 1;
  cancelTask(scope.taskId, reason);
  scope.controller.abort(reason);
  scope.externalAbort?.();
  if (sessionLatest.get(scope.sessionId) === scope.requestId) sessionLatest.delete(scope.sessionId);
  emit(scope, "task.cancelled", { reason });
  scheduleCleanup(scope, FINISHED_RETENTION_MS);
  return true;
}

export function cancelSessionRequests(sessionId: string, reason = "Cancelled by user.", includeParallel = false): string[] {
  const stopped: string[] = [];
  for (const scope of scopes.values()) {
    if (scope.sessionId !== sessionId || scope.status !== "running") continue;
    if (scope.parallel && !includeParallel) continue;
    if (cancelRequest(scope.requestId, reason)) stopped.push(scope.requestId);
  }
  return stopped;
}

export function finishRequest(requestId: string, status: "completed" | "failed" = "completed"): void {
  const scope = scopes.get(requestId);
  if (!scope) return;
  if (scope.status === "cancelled" || scope.supersededBy) return;
  scope.status = status;
  completeTask(scope.taskId, status);
  if (sessionLatest.get(scope.sessionId) === scope.requestId) sessionLatest.delete(scope.sessionId);
  emit(scope, status === "completed" ? "action.completed" : "action.failed", { status });
  scheduleCleanup(scope, FINISHED_RETENTION_MS);
}

export function cleanupExpiredRequests(now = Date.now()): number {
  let removed = 0;
  for (const scope of [...scopes.values()]) {
    if (scope.status === "running" && now > scope.expiresAt) {
      stats.expired += 1;
      cancelRequest(scope.requestId, "Request expired before completion.");
      removed += 1;
      continue;
    }
    if (scope.status !== "running" && now - scope.startedAt > REQUEST_TTL_MS + FINISHED_RETENTION_MS) {
      if (scope.cleanup) clearTimeout(scope.cleanup);
      scopes.delete(scope.requestId);
      removed += 1;
    }
  }
  for (const [sessionId, requestId] of sessionLatest) {
    const scope = scopes.get(requestId);
    if (!scope || scope.status !== "running") sessionLatest.delete(sessionId);
  }
  return removed;
}

/** Emergency stop cancels every active request scope as well as every task token. */
export function emergencyStopRequests(reason = "Emergency stop triggered."): string[] {
  const stopped = emergencyStopAll(reason);
  for (const scope of [...scopes.values()]) {
    if (scope.status !== "running") continue;
    scope.status = "cancelled";
    scope.cancelReason = reason;
    scope.controller.abort(reason);
    scope.externalAbort?.();
    stats.cancelled += 1;
    if (sessionLatest.get(scope.sessionId) === scope.requestId) sessionLatest.delete(scope.sessionId);
    emit(scope, "task.cancelled", { reason, emergency: true });
    scheduleCleanup(scope, FINISHED_RETENTION_MS);
    if (!stopped.includes(scope.taskId)) stopped.push(scope.taskId);
  }
  return stopped;
}

export function listActiveRequests(): RequestScope[] {
  return [...scopes.values()].filter((s) => s.status === "running");
}

export function getRequestIsolationStats(): RequestIsolationStats {
  cleanupExpiredRequests();
  stats.active = listActiveRequests().length;
  return { ...stats };
}

export function resetRequestIsolationForTests(): void {
  for (const scope of scopes.values()) {
    if (scope.cleanup) clearTimeout(scope.cleanup);
    scope.externalAbort?.();
  }
  scopes.clear();
  sessionLatest.clear();
  stats.active = 0;
  stats.total = 0;
  stats.superseded = 0;
  stats.staleRejected = 0;
  stats.expired = 0;
  stats.cancelled = 0;
}
