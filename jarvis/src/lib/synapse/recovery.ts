// Failure classification and bounded recovery policy for the Synapse task graph.
//
// The production router uses this module to:
//   1. Tell failure types apart (focus change, wrong target, missing app,
//      provider failure, privacy restriction, ambiguous request, bad plan and
//      unverified outcome) instead of reporting one generic error.
//   2. Allow one fresh-observation retry only for safe steps that failed
//      because the desktop environment changed while they ran.
//   3. Map completed or failed steps to the existing experience store so
//      strategy learning uses real, verified router outcomes.
//
// Writes, media, drawing and clarification steps are never retried here.

import type { ExecutionStrategy } from "./experience";

export type FailureCategory =
  | "environmental_change"
  | "permission_restriction"
  | "provider_failure"
  | "ambiguous_objective"
  | "missing_application"
  | "incorrect_target"
  | "invalid_plan"
  | "verification_failure"
  | "unsupported_operation";

export interface FailureInfo {
  category: FailureCategory;
  /** Short user-facing explanation of the remaining limitation. */
  reason: string;
  /** True only when a fresh environment read can plausibly fix the failure. */
  recoverable: boolean;
}

interface Rule {
  category: FailureCategory;
  reason: string;
  recoverable: boolean;
  match: RegExp;
}

// Order matters: the most specific and the environment-dependent cases come
// first, because a single error message can contain several keywords.
const RULES: Rule[] = [
  {
    category: "environmental_change",
    reason: "The window focus or environment changed during the step.",
    recoverable: true,
    match:
      /(focus changed|foreground changed|active window changed|target window changed|opened in the background|is open in the background|select the .*taskbar|bring .*forward|bring the intended window|bring the one you want|no longer open|the control changed before|explorer stayed in the same location|check the taskbar|bring the relevant pane|select one explorer window)/i,
  },
  {
    category: "permission_restriction",
    reason: "The target is excluded or blocked by privacy and safety settings.",
    recoverable: false,
    match:
      /(excluded from screen awareness|privacy settings|screen awareness is paused|denied access|not allowed|permission|kept this request local|blocked destructive|blocked external transfer|requires confirmation|sensitive)/i,
  },
  {
    category: "provider_failure",
    reason: "No eligible free model response was available for this step.",
    recoverable: false,
    match:
      /(no verified free model|free inference|free pricing lookup|openrouter denied|rejected the request format|incomplete provider response|incomplete model plan|malformed output|interrupted model stream|model response too large|incomplete model|rate limited|returned \d{3})/i,
  },
  {
    category: "missing_application",
    reason: "The application, folder or window is not available.",
    recoverable: false,
    match:
      /(couldn't locate|could not find|couldn't find|not in my launch|no open .*window|isn't open|folder not found|is unavailable|not found in|i couldn't see an accessible|couldn't see an accessible|no accessible desktop)/i,
  },
  {
    category: "incorrect_target",
    reason: "The requested control or item could not be matched.",
    recoverable: false,
    match:
      /(no exact accessible match|several controls match|multiple .*windows|more than one|requires a specific|ambiguous|not found|no accessible .*controls|no accessible match|no ocr match|no matching|does not fit)/i,
  },
  {
    category: "ambiguous_objective",
    reason: "More specific detail is needed for this request.",
    recoverable: false,
    match:
      /(^(?:which|what should)\b|which (?:folder|file|app|application|control|setting|song|artist|picture|result|target|one|item|should)|i need (?:between|a recent)|specify the|choose a (?:dedicated|between)|ask a specific question|what should the file contain)/i,
  },
  {
    category: "invalid_plan",
    reason: "The planned step did not match an available action.",
    recoverable: false,
    match:
      /(didn't match|couldn't match|invalid expression|no actions were validated|unsupported action|check interpreted|between one and six|can't safely separate|not an available action|did not match|invalid code|invalid point|invalid stroke|invalid shape|invalid coordinates)/i,
  },
  {
    category: "verification_failure",
    reason: "The result could not be independently verified.",
    recoverable: false,
    match:
      /(could not verify|couldn't verify|did not confirm|didn't confirm|readback was|unverified outcome|did not return|not verified|couldn't anchor|still open|stayed in the same)/i,
  },
  {
    category: "unsupported_operation",
    reason: "This operation is not supported or did not finish in time.",
    recoverable: false,
    match: /(timed out|took too long|timeout|not supported|unsupported|i couldn't safely)/i,
  },
];

/** Classify a step error into one bounded category with a short reason. */
export function classifyFailure(message: string): FailureInfo {
  const text = String(message ?? "").trim();
  const rule = RULES.find((r) => r.match.test(text));
  if (rule) {
    return { category: rule.category, reason: rule.reason, recoverable: rule.recoverable };
  }
  return {
    category: "unsupported_operation",
    reason: text ? "The step did not complete with a verified result." : "The step returned no verified result.",
    recoverable: false,
  };
}

// Read, observation and navigation steps only. A re-run cannot duplicate a
// write or an external action.
const FRESH_OBSERVATION_TOOLS = new Set([
  "interaction",
  "screen_inspect",
  "file_query",
  "folder_open",
  "app_open",
  "focus",
  "explorer_action",
]);

/**
 * True only when one bounded fresh-observation retry is permitted:
 * the step is read/navigation and the failure was an environment change.
 */
export function shouldRetryWithFreshObservation(tool: string, info: FailureInfo, operation?: string): boolean {
  // Click and type may already have changed the interface before a focus
  // error is reported, so they are never retried automatically. Goal steps
  // replan internally (bounded) and are never auto-retried.
  if (tool === "interaction" && (operation === "click" || operation === "type")) return false;
  if (tool === "ui_goal") return false;
  return info.recoverable && info.category === "environmental_change" && FRESH_OBSERVATION_TOOLS.has(tool);
}

/** Steps that may use a different grounding strategy after a failure. */
export function canReplanGrounding(tool: string, operation: string | undefined, info: FailureInfo): boolean {
  return tool === "interaction" && ["locate", "click", "select", "expand", "type"].includes(operation || "") &&
    ["environmental_change", "incorrect_target", "verification_failure"].includes(info.category);
}

export interface PlannedStepLike {
  tool: string;
  input: string;
}

const COVERAGE_STOP = new Set([
  "the", "a", "an", "in", "on", "to", "into", "of", "and", "then", "please", "jarvis",
  "my", "this", "that", "it", "for", "with", "me", "can", "you", "could", "would",
  "from", "at", "by", "all", "up", "down", "that's", "what", "which", "is",
]);

function clauseHint(clause: string): string[] {
  if (/\b(?:turn (?:on|off)|enable|disable|activate|deactivate)\b/i.test(clause)) return ["ui_goal", "interaction", "control"];
  if (/\b(?:click|press|tap|activate)\b/i.test(clause)) return ["interaction", "ui_goal"];
  if (/\b(?:open|launch|start|focus|bring up)\b/i.test(clause)) return ["app_open", "focus", "folder_open", "browser_open"];
  if (/\bswitch to\b/i.test(clause)) {
    if (/\b(?:tab|button|menu|control|item|list)\b/i.test(clause)) return ["interaction"];
    return ["app_open", "focus", "folder_open", "browser_open"];
  }
  if (/\bgo to\b/i.test(clause)) {
    if (/\b(?:tab|button|menu|control|item|list)\b/i.test(clause)) return ["interaction"];
    return ["folder_open", "browser_open", "focus", "app_open"];
  }
  if (/\b(?:select|choose|pick)\b/i.test(clause)) return ["interaction", "ui_goal"];
  if (/\b(?:expand|reveal)\b/i.test(clause)) return ["interaction"];
  if (/\b(?:type|enter)\b/i.test(clause)) return ["interaction"];
  if (/\b(?:scroll|page)\b/i.test(clause)) return ["interaction"];
  if (/\b(?:locate|find|where is|highlight|point)\b/i.test(clause)) return ["interaction", "file_query", "screen_inspect"];
  if (/\b(?:calculate|compute|multiply|divide|add|subtract|percent)\b/i.test(clause)) return ["math_eval", "calculator"];
  if (/\b(?:play|pause|resume|skip|mute|unmute|volume)\b/i.test(clause)) return ["media_control", "spotify_query", "media_discover", "volume"];
  if (/\b(?:resolution|display)\b/i.test(clause)) return ["display"];
  if (/\b(?:memory|ram)\b/i.test(clause)) return ["memory"];
  if (/\b(?:save|write|note)\b/i.test(clause)) return ["note", "file_write_code", "reference_save"];
  if (/\b(?:organize|sort)\b/i.test(clause)) return ["file_organize"];
  if (/\b(?:research|compare)\b/i.test(clause)) return ["web_research", "reference"];
  return [];
}

/**
 * Split a request into independent objective clauses and return clauses that
 * no proposed action appears to cover. Conservative: unclear clauses are
 * reported, never silently accepted. Returns [] when everything maps.
 */
export function uncoveredObjectives(instruction: string, steps: PlannedStepLike[]): string[] {
  if (!steps.length) return [instruction.trim() || "request"];
  // Composite objective tools own the whole request (they open the app,
  // perform the work, and verify the result). Treating their incidental
  // prerequisite wording ("Open VS Code; in a new temporary project") as an
  // uncovered clause falsely marked a completed, independently verified task
  // as unverified.
  const WHOLE_OBJECTIVE_TOOLS = new Set([
    "filesystemQuery", "file_query", "document_create", "project_create", "sketch",
    "paint_fill", "web_research", "findVideo", "media_discover", "playMusic",
    "spotify_query", "observeScreen", "screen_inspect", "ui_goal", "iterative_loop",
  ]);
  if (steps.some((s) => WHOLE_OBJECTIVE_TOOLS.has(s.tool))) return [];
  const raw = instruction.trim().replace(/[.!?]+$/, "");
  const pieces = raw.split(/\s*(?:;|\s+(?:and then|then|and)\s+|,\s+(?:and\s+|then\s+)?)\s*/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 1);
  const clauses = pieces.filter((c) => c.split(/\s+/).filter((w) => !COVERAGE_STOP.has(w.toLowerCase())).length >= 1);
  if (!clauses.length) return [];
  const used = new Set<number>();
  const uncovered: string[] = [];
  for (const clause of clauses) {
    const hints = clauseHint(clause);
    const tokens = clause.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !COVERAGE_STOP.has(w));
    let match = -1;
    for (let i = 0; i < steps.length; i++) {
      if (used.has(i)) continue;
      const step = steps[i];
      const hay = (step.tool + " " + step.input).toLowerCase();
      if (hints.length) {
        if (hints.includes(step.tool)) {
          match = i;
          break;
        }
      } else if (tokens.some((t) => hay.includes(t))) {
        match = i;
        break;
      }
    }
    if (match >= 0) used.add(match);
    else uncovered.push(clause);
  }
  return uncovered;
}

const FILESYSTEM_TOOLS = new Set([
  "file_query",
  "folder_open",
  "note",
  "file_organize",
  "file_write_code",
  "document_create",
  "project_create",
  "reference_save",
]);
const UIA_TOOLS = new Set(["interaction", "ui_goal", "control", "calculator", "media_control", "sketch", "paint_fill", "screen_inspect"]);
const PLAYWRIGHT_TOOLS = new Set(["media_discover", "reference", "browser_open", "web_research"]);

/** Map a router capability to the existing experience strategy names. */
export function strategyForTool(tool: string): ExecutionStrategy {
  if (FILESYSTEM_TOOLS.has(tool)) return "filesystem";
  if (UIA_TOOLS.has(tool)) return "uia";
  if (PLAYWRIGHT_TOOLS.has(tool)) return "playwright";
  return "native_api";
}
