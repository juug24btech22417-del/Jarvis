// Persistent World Model for JARVIS Synapse.
//
// Continuously maintains a structured, timestamped, confidence-scored
// representation of the user's live environment so JARVIS can resolve
// deictic references ("fix this", "open that one", "do the same for this")
// without reconstructing everything from scratch on every turn.

import type { DesktopContext, DesktopWindow } from "@/lib/computer/desktop";
import type { UiElement } from "@/lib/computer/uia";

export interface ObservedFact<T> {
  value: T;
  timestamp: number;
  source: "win32" | "uia" | "ocr" | "vision" | "dom" | "user" | "system";
  confidence: number;
  expiresAt: number;
  windowHwnd?: number;
}

export interface ActionRecord {
  id: string;
  type: string;
  target: string;
  ok: boolean;
  at: number;
  windowTitle?: string;
}

export interface VerifiedCalculationRecord {
  expression: string;
  value: number;
  verifiedAt: number;
  requestId?: string;
}

export interface SemanticTaskRecord {
  requestId: string;
  instruction: string;
  decision: string;
  objectives: string[];
  targets: string[];
  completed: string[];
  failed: string[];
  unresolved: string[];
  evidence: string[];
  verified: boolean;
  at: number;
}

export interface ReferencedDocumentRecord {
  title?: string;
  path?: string;
  summary?: string;
  updatedAt: number;
}

export interface WorkingMemory {
  currentGoal: string;
  activeSubgoals: string[];
  completedSubgoals: string[];
  verifiedResults: string[];
  unresolvedErrors: string[];
  userCorrections: string[];
  lastVerifiedCalculation?: VerifiedCalculationRecord;
  lastSemanticTask?: SemanticTaskRecord;
  referencedDocument?: ReferencedDocumentRecord;
  activeTaskIds: string[];
  taskRecords: Record<string, SemanticTaskRecord>;
  updatedAt: number;
}

export interface MediaContextState {
  activeApp: "youtube" | "spotify" | "system" | null;
  currentTitle: string;
  currentUrl?: string;
  previousTitle?: string;
  previousUrl?: string;
  playbackState: "playing" | "paused" | "unknown";
  updatedAt: number;
}

export interface WorldSnapshot {
  activeApp: ObservedFact<string> | null;
  activeWindow: ObservedFact<string> | null;
  foregroundHwnd: number | null;
  openWindows: ObservedFact<DesktopWindow[]> | null;
  uiElements: ObservedFact<UiElement[]> | null;
  focusedElement: ObservedFact<UiElement | null> | null;
  cursor: ObservedFact<{ x: number; y: number }> | null;
  clipboardPreview: ObservedFact<string> | null;
  lastScreenDiff: number;
  lastCaptureAt: number;
  recentInstructions: Array<{ text: string; at: number }>;
  previousActions: ActionRecord[];
}

const g = globalThis as unknown as { __jarvisWorldModel?: WorldModel };

export class WorldModel {
  private activeApp: ObservedFact<string> | null = null;
  private activeWindow: ObservedFact<string> | null = null;
  private foregroundHwnd: number | null = null;
  private openWindows: ObservedFact<DesktopWindow[]> | null = null;
  private uiElements: ObservedFact<UiElement[]> | null = null;
  private focusedElement: ObservedFact<UiElement | null> | null = null;
  private cursor: ObservedFact<{ x: number; y: number }> | null = null;
  private clipboardPreview: ObservedFact<string> | null = null;
  private lastScreenDiff = 0;
  private lastCaptureAt = 0;
  private recentInstructions: Array<{ text: string; at: number }> = [];
  private previousActions: ActionRecord[] = [];
  private workingMemory: WorkingMemory = {
    currentGoal: "",
    activeSubgoals: [],
    completedSubgoals: [],
    verifiedResults: [],
    unresolvedErrors: [],
    userCorrections: [],
    activeTaskIds: [],
    taskRecords: {},
    updatedAt: 0,
  };
  private mediaContext: MediaContextState = {
    activeApp: null,
    currentTitle: "",
    playbackState: "unknown",
    updatedAt: 0,
  };

  public updateMedia(update: Partial<MediaContextState>): void {
    const prevTitle = this.mediaContext.currentTitle;
    const prevUrl = this.mediaContext.currentUrl;
    const isNewItem = Boolean(
      update.currentTitle && update.currentTitle !== prevTitle && prevTitle
    );
    this.mediaContext = {
      ...this.mediaContext,
      ...update,
      previousTitle: isNewItem ? prevTitle : (update.previousTitle ?? this.mediaContext.previousTitle),
      previousUrl: isNewItem ? prevUrl : (update.previousUrl ?? this.mediaContext.previousUrl),
      updatedAt: Date.now(),
    };
  }

  public getMediaContext(): MediaContextState {
    return { ...this.mediaContext };
  }

  public setWorkingGoal(goal: string, subgoals: string[] = []): void {
    this.workingMemory = {
      ...this.workingMemory,
      currentGoal: goal.slice(0, 300),
      activeSubgoals: subgoals.slice(0, 8),
      completedSubgoals: [],
      verifiedResults: [],
      unresolvedErrors: [],
      userCorrections: [],
      updatedAt: Date.now(),
    };
  }

  public recordVerifiedCalculation(expression: string, value: number, requestId?: string): void {
    if (!Number.isFinite(value)) return;
    this.workingMemory.lastVerifiedCalculation = {
      expression: expression.slice(0, 120),
      value,
      verifiedAt: Date.now(),
      requestId,
    };
    this.recordVerifiedResult(`${expression} = ${value}`);
  }

  public getLastVerifiedCalculation(): VerifiedCalculationRecord | undefined {
    return this.workingMemory.lastVerifiedCalculation
      ? { ...this.workingMemory.lastVerifiedCalculation }
      : undefined;
  }

  public recordReferencedDocument(doc: Partial<ReferencedDocumentRecord>): void {
    this.workingMemory.referencedDocument = {
      ...this.workingMemory.referencedDocument,
      ...doc,
      updatedAt: Date.now(),
    };
  }

  public getReferencedDocument(): ReferencedDocumentRecord | undefined {
    return this.workingMemory.referencedDocument
      ? { ...this.workingMemory.referencedDocument }
      : undefined;
  }

  public recordSemanticTask(rec: SemanticTaskRecord): void {
    this.workingMemory.taskRecords[rec.requestId] = rec;
    const keys = Object.keys(this.workingMemory.taskRecords);
    if (keys.length > 40) {
      delete this.workingMemory.taskRecords[keys[0]];
    }
    if (rec.decision !== "passthrough" && rec.decision !== "repeat_last") {
      this.workingMemory.lastSemanticTask = rec;
    }
    this.workingMemory.updatedAt = Date.now();
  }

  public getLastSemanticTask(): SemanticTaskRecord | undefined {
    return this.workingMemory.lastSemanticTask
      ? { ...this.workingMemory.lastSemanticTask }
      : undefined;
  }

  public getTaskRecord(requestId: string): SemanticTaskRecord | undefined {
    return this.workingMemory.taskRecords[requestId];
  }

  public recordVerifiedResult(summary: string): void {
    this.workingMemory.verifiedResults.push(summary.slice(0, 200));
    if (this.workingMemory.verifiedResults.length > 10) this.workingMemory.verifiedResults.shift();
    this.workingMemory.updatedAt = Date.now();
  }

  public recordCorrection(correction: string): void {
    this.workingMemory.userCorrections.push(correction.slice(0, 200));
    if (this.workingMemory.userCorrections.length > 6) this.workingMemory.userCorrections.shift();
    this.workingMemory.updatedAt = Date.now();
  }

  public getWorkingMemory(): WorkingMemory {
    return { ...this.workingMemory };
  }

  public updateFromContext(ctx: DesktopContext): void {
    const now = Date.now();
    this.foregroundHwnd = ctx.foregroundHwnd ?? null;
    this.activeApp = {
      value: ctx.foregroundProcess,
      timestamp: now,
      source: "win32",
      confidence: 1.0,
      expiresAt: now + 15_000,
      windowHwnd: ctx.foregroundHwnd,
    };
    this.activeWindow = {
      value: ctx.foregroundTitle,
      timestamp: now,
      source: "win32",
      confidence: 1.0,
      expiresAt: now + 15_000,
      windowHwnd: ctx.foregroundHwnd,
    };
    this.openWindows = {
      value: ctx.windows,
      timestamp: now,
      source: "win32",
      confidence: 1.0,
      expiresAt: now + 15_000,
    };
  }

  public updateFromUia(
    elements: UiElement[],
    focused?: UiElement | null,
    source: "uia" | "ocr" = "uia"
  ): void {
    const now = Date.now();
    this.uiElements = {
      value: elements,
      timestamp: now,
      source,
      confidence: source === "uia" ? 0.98 : 0.82,
      expiresAt: now + 10_000,
      windowHwnd: this.foregroundHwnd ?? undefined,
    };
    if (focused !== undefined) {
      this.focusedElement = {
        value: focused,
        timestamp: now,
        source: "uia",
        confidence: 0.98,
        expiresAt: now + 8_000,
        windowHwnd: this.foregroundHwnd ?? undefined,
      };
    }
  }

  public updateCursor(x: number, y: number): void {
    const now = Date.now();
    this.cursor = {
      value: { x, y },
      timestamp: now,
      source: "win32",
      confidence: 1.0,
      expiresAt: now + 5_000,
    };
  }

  public updateScreenFrame(diffScore: number): void {
    this.lastScreenDiff = diffScore;
    this.lastCaptureAt = Date.now();
  }

  public updateClipboard(text: string): void {
    const now = Date.now();
    this.clipboardPreview = {
      value: text.slice(0, 500),
      timestamp: now,
      source: "user",
      confidence: 1.0,
      expiresAt: now + 120_000,
    };
  }

  public recordInstruction(text: string): void {
    this.recentInstructions.push({ text, at: Date.now() });
    if (this.recentInstructions.length > 20) this.recentInstructions.shift();
  }

  public recordAction(rec: ActionRecord): void {
    this.previousActions.push(rec);
    if (this.previousActions.length > 30) this.previousActions.shift();
  }

  public getLastAction(): ActionRecord | null {
    return this.previousActions.length ? this.previousActions[this.previousActions.length - 1] : null;
  }

  /**
   * Resolve a deictic reference ("this", "that", "here", "the previous one")
   * using live observed facts (focused element -> element under cursor -> active window -> clipboard).
   */
  public resolveReference(phrase: string): {
    kind: "element" | "window" | "clipboard" | "action" | "none";
    label: string;
    confidence: number;
    rect?: { x: number; y: number; w: number; h: number };
  } {
    const now = Date.now();
    const p = phrase.toLowerCase();

    if (/\b(again|same|repeat|that again)\b/.test(p)) {
      const last = this.getLastAction();
      if (last) return { kind: "action", label: `${last.type}:${last.target}`, confidence: 0.9 };
    }

    if (this.cursor && this.cursor.expiresAt > now && this.uiElements && this.uiElements.expiresAt > now) {
      const { x, y } = this.cursor.value;
      const under = this.uiElements.value.find(
        (el) => x >= el.x && x <= el.x + el.w && y >= el.y && y <= el.y + el.h && el.w < 1200
      );
      if (under) {
        return {
          kind: "element",
          label: under.name,
          confidence: 0.9,
          rect: { x: under.x, y: under.y, w: under.w, h: under.h },
        };
      }
    }

    if (this.focusedElement?.value && this.focusedElement.expiresAt > now) {
      const f = this.focusedElement.value;
      return {
        kind: "element",
        label: f.name || f.type,
        confidence: 0.85,
        rect: { x: f.x, y: f.y, w: f.w, h: f.h },
      };
    }

    if (this.clipboardPreview?.value && /\b(copied|clipboard|text|this)\b/.test(p)) {
      return { kind: "clipboard", label: this.clipboardPreview.value.slice(0, 80), confidence: 0.75 };
    }

    if (this.activeWindow?.value && this.activeWindow.expiresAt > now) {
      return { kind: "window", label: this.activeWindow.value, confidence: 0.7 };
    }

    return { kind: "none", label: "", confidence: 0 };
  }

  public snapshot(): WorldSnapshot {
    const now = Date.now();
    const fresh = <T,>(f: ObservedFact<T> | null) => (f && f.expiresAt > now ? f : null);
    return {
      activeApp: fresh(this.activeApp),
      activeWindow: fresh(this.activeWindow),
      foregroundHwnd: this.foregroundHwnd,
      openWindows: fresh(this.openWindows),
      uiElements: fresh(this.uiElements),
      focusedElement: fresh(this.focusedElement),
      cursor: fresh(this.cursor),
      clipboardPreview: fresh(this.clipboardPreview),
      lastScreenDiff: this.lastScreenDiff,
      lastCaptureAt: this.lastCaptureAt,
      recentInstructions: [...this.recentInstructions],
      previousActions: [...this.previousActions],
    };
  }

  /** Compact summary suitable for LLM prompts (token-efficient). */
  public summarizeForPrompt(): string {
    const s = this.snapshot();
    const lines: string[] = [];
    if (s.activeWindow) {
      lines.push(`Active: "${s.activeWindow.value}" (${s.activeApp?.value || "unknown"})`);
    }
    if (s.focusedElement?.value) {
      lines.push(`Focused control: ${s.focusedElement.value.type} "${s.focusedElement.value.name}"`);
    }
    if (s.openWindows?.value?.length) {
      lines.push(
        `Windows (${s.openWindows.value.length}): ${s.openWindows.value
          .slice(0, 10)
          .map((w) => `${w.process}:"${w.title.slice(0, 35)}"`)
          .join(", ")}`
      );
    }
    if (s.uiElements?.value?.length) {
      lines.push(
        `Controls (${s.uiElements.value.length}): ${s.uiElements.value
          .slice(0, 25)
          .map((e) => `${e.type}:"${e.name.slice(0, 30)}"`)
          .join(", ")}`
      );
    }
    if (this.workingMemory.currentGoal) {
      lines.push(`Goal: "${this.workingMemory.currentGoal}"`);
      if (this.workingMemory.verifiedResults.length) {
        lines.push(`Verified: ${this.workingMemory.verifiedResults.slice(-3).join("; ")}`);
      }
      if (this.workingMemory.userCorrections.length) {
        lines.push(`Corrections: ${this.workingMemory.userCorrections.slice(-2).join("; ")}`);
      }
    }
    return lines.join("\n");
  }
}

export function getWorldModel(): WorldModel {
  if (!g.__jarvisWorldModel) g.__jarvisWorldModel = new WorldModel();
  return g.__jarvisWorldModel;
}
