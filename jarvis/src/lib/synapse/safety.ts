// Centralized Action Policy & Safety Gate for JARVIS Synapse.
//
// Every execution method (Reflex, Decision, Deep Reasoning, Desktop, Browser,
// Files, Phone, MCP) passes through `evaluateActionSafety` before dispatch.
// Adapted in spirit from Freefall's `safety/gate.py` (MIT):
//   1. Hard deny rules (dangerous shell commands, secret exfiltration, auth bypass).
//   2. Always-confirm rules (destructive file ops, quit/close chords, sending
//      messages/emails, purchases/payments, credential entry, multiline terminal paste).
//   3. Risk-floor check on semantic target names (buttons labeled Delete, Send, Pay,
//      Submit, etc.) — unless the control clearly backs out (Cancel/Dismiss).
//   4. Approval binding: approvals are bound to the exact (action_type, target, arguments)
//      hash so a stale or mutated action cannot reuse an earlier approval.

import crypto from "crypto";
import type { RiskLevel, SynapseAction } from "./contracts";

export type SafetyVerdict = "allow" | "confirm" | "deny";

export interface SafetyEvaluation {
  verdict: SafetyVerdict;
  risk: RiskLevel;
  reason: string;
  /** Hash binding any approval to the exact action, target, and arguments. */
  approvalBinding: string;
  fastPath: boolean;
}

const DANGEROUS_SHELL_RE =
  /\b(rm\s+-rf\s+[\\/]|del\s+\/f\s+\/s\s+\/q|format\s+[a-z]:|diskpart|cipher\s+\/w|reg\s+delete|bcdedit|vssadmin\s+delete|Remove-Item\s+.*-Recurse\s+-Force\s+[a-z]:\\$)\b/i;

const PIPE_TO_SHELL_RE =
  /(curl|wget|iwr|invoke-webrequest)\b[^|\n]*\|\s*(sh|bash|zsh|pwsh|powershell|cmd|iex|invoke-expression)\b/i;

const SECRET_EXFIL_RE =
  /\b(\.env(\.local)?|id_rsa|id_ed25519|credentials\.json|secrets?|api[_-]?key|password|token)\b/i;

const CLOSE_OR_DESTRUCTIVE_CHORDS = new Set([
  "alt+f4",
  "ctrl+w",
  "ctrl+shift+w",
  "ctrl+q",
  "shift+delete",
  "shift+del",
  "ctrl+alt+delete",
  "ctrl+alt+del",
]);

const RISKY_TARGET_RE =
  /\b(delete|remove|erase|destroy|purge|uninstall|format|send|submit|publish|post|pay|purchase|buy|checkout|transfer|wire|confirm\s+order|place\s+order|sign\s+in|log\s+in|authorize|grant|allow\s+access)\b/i;

const BACKS_OUT_RE = /\b(cancel|close|dismiss|back|abort|no|deny|decline)\b/i;

/** Deterministic fingerprint binding an approval to the exact action payload. */
export function computeApprovalBinding(action: Pick<SynapseAction, "action_type" | "target" | "arguments">): string {
  const canonical = JSON.stringify({
    action_type: action.action_type,
    target: action.target,
    arguments: action.arguments ?? {},
  });
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/**
 * Strip/neutralize prompt-injection patterns from untrusted external text
 * (OCR, web pages, emails, documents) before passing to any planner.
 */
export function sanitizeUntrustedText(raw: string, maxLen = 4000): string {
  const s = String(raw ?? "").slice(0, maxLen);
  return s
    .replace(/\[SYSTEM(?:_MESSAGE)?\]/gi, "[untrusted_tag]")
    .replace(/<\/?(?:system|instruction|developer|assistant)>/gi, "[untrusted_tag]")
    .replace(/ignore\s+(all\s+)?previous\s+instructions/gi, "[filtered_phrase]");
}

/** Evaluate an action against the centralized safety policy. */
export function evaluateActionSafety(
  action: SynapseAction,
  opts?: { approvedBinding?: string; dryRun?: boolean }
): SafetyEvaluation {
  const binding = computeApprovalBinding(action);
  const args = action.arguments ?? {};
  const targetName = [
    action.target,
    action.semanticTarget?.name,
    typeof args.label === "string" ? args.label : "",
  ]
    .filter(Boolean)
    .join(" ");

  // 1. Hard-deny rules (never allowed, even with confirmation)
  if (action.action_type === "run_command") {
    const cmd = String(args.command ?? args.cmd ?? action.target ?? "");
    if (DANGEROUS_SHELL_RE.test(cmd) || PIPE_TO_SHELL_RE.test(cmd)) {
      return {
        verdict: "deny",
        risk: "critical",
        reason: "Blocked destructive or remote-piped shell command.",
        approvalBinding: binding,
        fastPath: false,
      };
    }
  }

  if (action.action_type === "transfer_file") {
    const src = String(args.source ?? args.file ?? action.target ?? "");
    if (SECRET_EXFIL_RE.test(src) && args.external === true) {
      return {
        verdict: "deny",
        risk: "critical",
        reason: "Blocked external transfer of a file that may contain secrets or credentials.",
        approvalBinding: binding,
        fastPath: false,
      };
    }
  }

  // 2. Always-confirm rules for consequential actions
  let confirmReason = "";
  let risk: RiskLevel = action.risk_level || "low";

  if (action.action_type === "file_delete") {
    confirmReason = `Deleting "${action.target}" requires confirmation.`;
    risk = "high";
  } else if (action.action_type === "press_shortcut") {
    const keys = String(args.keys ?? action.target ?? "").toLowerCase().replace(/\s+/g, "");
    if (CLOSE_OR_DESTRUCTIVE_CHORDS.has(keys)) {
      confirmReason = `Shortcut "${keys}" closes or deletes and requires confirmation.`;
      risk = "high";
    }
  } else if (action.action_type === "type_text") {
    const text = String(args.text ?? "");
    if (/[\r\n]/.test(text) && /(terminal|cmd|powershell|bash|chat|mail|whatsapp|telegram)/i.test(targetName)) {
      confirmReason = "Typing multiline text with newlines into a terminal or messaging app requires confirmation.";
      risk = "high";
    }
  } else if (action.action_type === "invoke_tool") {
    const tool = String(args.tool ?? action.target ?? "").toLowerCase();
    if (/(send|email|whatsapp|telegram|pay|purchase|delete|chmod|chown|registry)/.test(tool)) {
      confirmReason = `External or consequential tool "${tool}" requires confirmation.`;
      risk = "high";
    }
  } else if (action.action_type === "run_command") {
    confirmReason = "Executing a shell command requires confirmation.";
    risk = "high";
  }

  // 3. Semantic target name floor (e.g. clicking "Delete", "Send", "Pay")
  if (
    !confirmReason &&
    (action.action_type === "click_element" || action.action_type === "double_click") &&
    RISKY_TARGET_RE.test(targetName) &&
    !BACKS_OUT_RE.test(targetName)
  ) {
    confirmReason = `Target control "${targetName.slice(0, 60)}" performs a consequential action.`;
    risk = "high";
  }

  if (confirmReason) {
    if (opts?.approvedBinding && opts.approvedBinding === binding) {
      return {
        verdict: "allow",
        risk,
        reason: "Explicitly approved for this exact action and arguments.",
        approvalBinding: binding,
        fastPath: false,
      };
    }
    return {
      verdict: "confirm",
      risk,
      reason: confirmReason,
      approvalBinding: binding,
      fastPath: false,
    };
  }

  // 4. Fast path for low-risk deterministic read/focus/navigation actions
  const fastPath =
    action.risk_level === "low" &&
    ["find_element", "focus_window", "read_screen", "scroll", "verify_result"].includes(action.action_type);

  return {
    verdict: "allow",
    risk,
    reason: "Low-risk action cleared by safety gate.",
    approvalBinding: binding,
    fastPath,
  };
}
