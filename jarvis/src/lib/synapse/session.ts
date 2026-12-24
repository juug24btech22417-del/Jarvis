// Persistent Live Multimodal Session Manager for JARVIS Synapse.
//
// Provides a sequence-numbered, replayable event bus + WebSocket server
// (localhost-only, token-authenticated) for the Orb and desktop clients so
// speech transcripts, screen observations, streaming actions, cancellations,
// approvals, and TTS chunks flow over one persistent duplex connection.

import crypto from "crypto";
import type { SynapseEvent, SynapseEventType } from "./contracts";
import { bumpPlanRevision, cancelTask, createTaskToken, emergencyStopAll, listActiveTasks } from "./cancellation";

type EventListener = (event: SynapseEvent) => void;

export interface LiveSession {
  sessionId: string;
  token: string;
  createdAt: number;
  lastActiveAt: number;
  seq: number;
  buffer: SynapseEvent[];
  listeners: Set<EventListener>;
  activeTaskId?: string;
}

const MAX_EVENT_BUFFER = 250;

const g = globalThis as unknown as {
  __jarvisSynapseSessions?: Map<string, LiveSession>;
};
if (!g.__jarvisSynapseSessions) g.__jarvisSynapseSessions = new Map();
const sessions = g.__jarvisSynapseSessions;

export function createLiveSession(sessionId?: string): LiveSession {
  const id = sessionId || `syn_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const existing = sessions.get(id);
  if (existing) {
    existing.lastActiveAt = Date.now();
    emitSessionEvent(id, "session.resumed", { sessionId: id });
    return existing;
  }
  const s: LiveSession = {
    sessionId: id,
    token: crypto.randomBytes(16).toString("hex"),
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    seq: 0,
    buffer: [],
    listeners: new Set(),
  };
  sessions.set(id, s);
  emitSessionEvent(id, "session.started", { sessionId: id });
  return s;
}

export function getLiveSession(sessionId: string): LiveSession | undefined {
  return sessions.get(sessionId);
}

export function emitSessionEvent<T extends Record<string, unknown>>(
  sessionId: string,
  type: SynapseEventType,
  payload: T,
  meta?: { taskId?: string; planRevision?: number; correlationId?: string }
): SynapseEvent<T> | null {
  const s = sessions.get(sessionId);
  if (!s) return null;
  s.seq += 1;
  s.lastActiveAt = Date.now();
  const ev: SynapseEvent<T> = {
    v: 1,
    seq: s.seq,
    type,
    sessionId,
    taskId: meta?.taskId,
    planRevision: meta?.planRevision,
    correlationId: meta?.correlationId,
    at: Date.now(),
    payload,
  };
  s.buffer.push(ev);
  if (s.buffer.length > MAX_EVENT_BUFFER) s.buffer.shift();
  for (const fn of s.listeners) {
    try {
      fn(ev);
    } catch {
      // isolated listener
    }
  }
  return ev;
}

export function subscribeSession(sessionId: string, fn: EventListener, sinceSeq = 0): () => void {
  const s = sessions.get(sessionId);
  if (!s) return () => {};
  if (sinceSeq > 0) {
    for (const ev of s.buffer) {
      if (ev.seq > sinceSeq) fn(ev);
    }
  }
  s.listeners.add(fn);
  return () => s.listeners.delete(fn);
}

/**
 * Handle a user interruption / steering utterance mid-session:
 *  1. Emit `user.interrupted` immediately (clients stop TTS playback)
 *  2. Bump plan revision or cancel affected active task
 *  3. Start a fresh task token for the new instruction
 */
export function interruptAndSteer(
  sessionId: string,
  newUtterance: string,
  opts?: { cancelActive?: boolean }
): { newTaskId: string; planRevision: number } {
  const s = sessions.get(sessionId) ?? createLiveSession(sessionId);
  emitSessionEvent(s.sessionId, "user.interrupted", { utterance: newUtterance });

  // Route chat turns and Orb voice turns both default to this session family.
  // Cancel every matching live task so an interrupt cannot miss the running
  // graph because the client used "desktop" while Orb used "orb_desktop".
  const aliases = new Set([sessionId, "desktop", "orb_desktop", "orb"]);
  const targets = new Map<string, string>();
  if (s.activeTaskId) targets.set(s.activeTaskId, s.sessionId);
  for (const t of listActiveTasks()) {
    if (aliases.has(t.sessionId)) targets.set(t.taskId, t.sessionId);
  }
  for (const [taskId, ownerSession] of targets) {
    if (opts?.cancelActive ?? true) {
      cancelTask(taskId, `Interrupted by user: "${newUtterance.slice(0, 60)}"`);
      emitSessionEvent(ownerSession, "task.cancelled", { taskId });
    } else {
      const rev = bumpPlanRevision(taskId);
      emitSessionEvent(ownerSession, "plan.revised", { taskId, planRevision: rev });
    }
  }

  const newTaskId = `task_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  const tok = createTaskToken(newTaskId, s.sessionId, 1);
  s.activeTaskId = tok.taskId;
  emitSessionEvent(s.sessionId, "intent.detected", { text: newUtterance }, { taskId: newTaskId, planRevision: 1 });
  return { newTaskId, planRevision: 1 };
}

export function triggerEmergencyStop(sessionId?: string,epoch?:string): string[] {
  const stopped = emergencyStopAll("Emergency stop",epoch);
  if (sessionId) {
    emitSessionEvent(sessionId, "task.cancelled", { stopped, emergency: true });
  }
  return stopped;
}
