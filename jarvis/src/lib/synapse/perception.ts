// Sentinel Eyes 2.0 — Continuous, Change-Gated, Local-First Perception Engine.
//
// Combines native Win32 window state, warm UIA tree snapshots, and
// change-gated screen capture (perceptual diff score computed inside
// `win-helper.ps1`) so JARVIS stays aware of the desktop without burning
// cloud vision quotas or CPU.

import { getDesktopContext, type ScreenFrame } from "@/lib/computer/desktop";
import { getFocusedElement, listElements, type UiElement } from "@/lib/computer/uia";
import { getWinHelper } from "./winHelper";
import { getWorldModel } from "./worldModel";

export type PerceptionMode = "idle" | "conversation" | "interactive";

export interface PerceptionConfig {
  mode: PerceptionMode;
  diffThreshold: number;
  heartbeatMs: number;
}

export interface PerceptionSample {
  changed: boolean;
  diffScore: number;
  frame?: ScreenFrame;
  elements?: UiElement[];
  at: number;
}

const MODE_INTERVALS_MS: Record<PerceptionMode, number> = {
  idle: 2500,
  conversation: 500,
  interactive: 160,
};

let loopTimer: NodeJS.Timeout | null = null;
let currentMode: PerceptionMode = "idle";
let lastSampleAt = 0;
let lastFrame: ScreenFrame | null = null;
let running = false;

export function setPerceptionMode(mode: PerceptionMode): void {
  currentMode = mode;
}

export function getPerceptionStatus() {
  return {
    running,
    mode: currentMode,
    intervalMs: MODE_INTERVALS_MS[currentMode],
    lastSampleAt,
    hasLastFrame: Boolean(lastFrame),
  };
}

/**
 * Perform one local perception tick:
 *  1. Fast native Win32 context (~1ms) -> updates WorldModel
 *  2. Warm capture with in-process 64x36 perceptual diff score
 *  3. Only refresh UIA elements when screen or active window changed
 */
export async function perceiveOnce(opts?: {
  force?: boolean;
  activeWindow?: boolean;
  withUia?: boolean;
  diffThreshold?: number;
}): Promise<PerceptionSample> {
  const wm = getWorldModel();
  const prevWindow = wm.snapshot().activeWindow?.value ?? "";

  const ctx = await getDesktopContext();
  if (ctx) wm.updateFromContext(ctx);
  const windowChanged = Boolean(ctx && ctx.foregroundTitle !== prevWindow);

  let frame: ScreenFrame | undefined;
  let diffScore = 0;
  let changed = windowChanged || Boolean(opts?.force);

  try {
    const res = await getWinHelper().request<{
      ok?: boolean;
      png?: string;
      width?: number;
      height?: number;
      diffScore?: number;
    }>("capture", { activeWindow: opts?.activeWindow ?? false }, 8000);

    if (res?.ok && res.png && res.width && res.height) {
      diffScore = Number(res.diffScore ?? 0);
      wm.updateScreenFrame(diffScore);
      const threshold = opts?.diffThreshold ?? 1.5;
      if (diffScore >= threshold || !lastFrame || opts?.force) {
        changed = true;
        frame = { png: res.png, width: Number(res.width), height: Number(res.height) };
        lastFrame = frame;
      }
    }
  } catch {
    // Capture unavailable (e.g. locked session) — degrade gracefully
  }

  let elements: UiElement[] | undefined;
  if ((opts?.withUia ?? true) && changed) {
    elements = await listElements(5000).catch(() => []);
    const focused = await getFocusedElement().catch(() => null);
    wm.updateFromUia(elements, focused, "uia");
  }

  lastSampleAt = Date.now();
  return {
    changed,
    diffScore,
    frame: frame ?? (lastFrame ?? undefined),
    elements,
    at: lastSampleAt,
  };
}

export function startPerceptionLoop(mode: PerceptionMode = "conversation"): void {
  currentMode = mode;
  if (running) return;
  running = true;

  const tick = async () => {
    if (!running) return;
    await perceiveOnce({ withUia: false }).catch(() => {});
    if (!running) return;
    loopTimer = setTimeout(tick, MODE_INTERVALS_MS[currentMode]);
  };
  loopTimer = setTimeout(tick, 50);
}

export function stopPerceptionLoop(): void {
  running = false;
  if (loopTimer) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }
}
