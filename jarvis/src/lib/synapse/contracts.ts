// Unified action contracts, risk levels, and typed live-session event schemas
// for JARVIS Synapse. Every execution path (Reflex, Decision, Deep Reasoning,
// Desktop, Browser, Files, Phone, MCP) speaks this contract.

export type ActionType =
  | "open_app"
  | "focus_window"
  | "find_element"
  | "click_element"
  | "double_click"
  | "drag"
  | "type_text"
  | "press_shortcut"
  | "scroll"
  | "read_screen"
  | "navigate_browser"
  | "invoke_tool"
  | "transfer_file"
  | "file_write"
  | "file_delete"
  | "run_command"
  | "verify_result"
  | "request_approval";

export type RiskLevel = "low" | "medium" | "high" | "critical";

export type ResourceLockKind =
  | "mouse"
  | "keyboard"
  | "foreground_window"
  | "browser"
  | "filesystem"
  | "device";

export interface RetryPolicy {
  maxAttempts: number;
  backoffMs: number;
  reResolveTarget?: boolean;
}

export interface SynapseAction {
  action_id: string;
  task_id: string;
  session_id: string;
  plan_revision: number;
  action_type: ActionType;
  target: string;
  arguments: Record<string, unknown>;
  preconditions?: string[];
  expected_result?: string;
  dependencies?: string[];
  risk_level: RiskLevel;
  required_resources: ResourceLockKind[];
  timeout: number;
  retry_policy: RetryPolicy;
  /** Semantic target metadata when available (UIA/DOM). */
  semanticTarget?: {
    name?: string;
    automationId?: string;
    controlType?: string;
    hwnd?: number;
    selector?: string;
    rect?: { x: number; y: number; w: number; h: number };
    inDialog?: boolean;
  };
}

export type ExecutionMode = "background" | "drive" | "guide" | "dry_run";

export type TaskStatus =
  | "queued"
  | "running"
  | "suspended"
  | "awaiting_approval"
  | "completed"
  | "cancelled"
  | "failed";

export type SynapseEventType =
  | "session.started"
  | "session.resumed"
  | "audio.chunk"
  | "speech.partial"
  | "speech.final"
  | "screen.changed"
  | "world.updated"
  | "intent.detected"
  | "plan.created"
  | "plan.revised"
  | "action.ready"
  | "action.started"
  | "action.completed"
  | "action.failed"
  | "task.progress"
  | "task.cancelled"
  | "user.interrupted"
  | "approval.required"
  | "annotation.updated"
  | "tts.chunk"
  | "session.error";

export interface SynapseEvent<T = Record<string, unknown>> {
  v: 1;
  seq: number;
  type: SynapseEventType;
  sessionId: string;
  taskId?: string;
  planRevision?: number;
  correlationId?: string;
  at: number;
  payload: T;
}
