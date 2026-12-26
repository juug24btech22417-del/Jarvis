// TypeScript bridge for triggering proactive JARVIS Relay calls from
// Synapse, the task engine, or any desktop API route.

export type RelayPriority =
  | "low"
  | "normal"
  | "important"
  | "critical"
  | "approval_required";

export interface RelayTriggerRequest {
  priority: RelayPriority;
  reason: string;
  openingLine?: string;
  taskId?: string;
  dedupKey?: string;
  followUps?: string[];
  force?: boolean;
}

export interface RelayTriggerResult {
  success: boolean;
  initiated?: boolean;
  notifiedOnly?: boolean;
  busy?: boolean;
  reason?: string;
  call?: Record<string, unknown> | null;
}

function brokerUrl(path: string): string {
  const port = Number(process.env.JARVIS_REMOTE_PORT) || 3311;
  return `http://127.0.0.1:${port}${path}`;
}

export async function triggerRelayCall(
  req: RelayTriggerRequest
): Promise<RelayTriggerResult> {
  try {
    const res = await fetch(brokerUrl("/api/relay/call/trigger"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return { success: false, reason: `Relay broker returned HTTP ${res.status}` };
    }
    return (await res.json()) as RelayTriggerResult;
  } catch (err: unknown) {
    return {
      success: false,
      reason:
        err instanceof Error
          ? err.message
          : "Relay broker unavailable. Open Phone Remote in Jarvis.",
    };
  }
}

export async function getRelayStatus(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(brokerUrl("/api/relay/status"), {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function notifyRelayTaskEvent(event: {
  kind: "completed" | "failed" | "error" | "approval_required" | "reminder";
  taskId?: string;
  title: string;
  detail?: string;
}): Promise<RelayTriggerResult> {
  const priorityMap: Record<typeof event.kind, RelayPriority> = {
    completed: "important",
    failed: "important",
    error: "critical",
    approval_required: "approval_required",
    reminder: "important",
  };
  const opening = event.detail
    ? `${event.title}. ${event.detail}`
    : event.title;
  return triggerRelayCall({
    priority: priorityMap[event.kind],
    reason: event.title,
    openingLine: opening,
    taskId: event.taskId,
    dedupKey: `${event.kind}:${event.taskId || event.title}`,
  });
}

export async function bindCallWhenDone(input: {
  taskId: string;
  label: string;
  priority?: RelayPriority;
}): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(brokerUrl("/api/relay/call/watch"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function resolveCallWatch(input: {
  taskId: string;
  status: "completed" | "failed";
  summary: string;
}): Promise<RelayTriggerResult> {
  try {
    const res = await fetch(brokerUrl("/api/relay/call/resolve-watch"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
    });
    return res.ok
      ? ((await res.json()) as RelayTriggerResult)
      : { success: false, reason: `HTTP ${res.status}` };
  } catch (err: unknown) {
    return { success: false, reason: err instanceof Error ? err.message : "Relay unavailable" };
  }
}

export async function requestRelayApproval(input: {
  title: string;
  detail?: string;
  actionKind?: string;
  expiresInMs?: number;
}): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(brokerUrl("/api/relay/approval"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function reportDesktopActivity(): Promise<boolean> {
  try {
    const res = await fetch(brokerUrl("/api/relay/presence"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activeAt: Date.now() }),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
