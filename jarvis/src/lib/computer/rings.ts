// The teaching rings, kept alive after the first walkthrough.
//
// Rings used to be fire-and-forget: they appeared in order, then the
// conversation forgot them. That made a natural follow-up — "click 2", "next",
// "show all of them" — into a brand new question, which had to re-read the
// screen to answer.
//
// This module remembers the walkthrough that was just built: the exact
// rectangles the live accessible tree (or OCR) reported, what each one is
// called, and which step it belongs to. A short follow-up is then an
// instruction about what is already on screen: it re-rings that one control,
// for longer, and repeats its step.
//
// Nothing here knows any application. If the UI changed since the walkthrough,
// the ring is only as current as the plan was — which is why every reply says
// how many rings there are and names the control.

import { focusWindow, getDesktopContext, highlightRect } from "./desktop";
import { listElements } from "./uia";

export interface RingPoint {
  rect: { x: number; y: number; w: number; h: number };
  /** The control's real label, as Windows (or OCR) reported it. */
  label: string;
  /** The walkthrough step this control belongs to, if it had one. */
  instruction?: string;
}

interface RingSession {
  goal: string;
  points: RingPoint[];
  windowTitle: string;
  /** 0-based index of the ring currently on screen; -1 before the first. */
  cursor: number;
  at: number;
  timers: NodeJS.Timeout[];
  /** How long a ring is shown before moving on if nothing is detected. */
  holdMs: number;
  /** Detect the step being done and advance early. */
  auto: boolean;
  /** When the current ring went up. */
  shownAt: number;
  /** Screen fingerprint from just before the ring went up. */
  baseline?: ScreenSignal;
  /** A one-off different reading, waiting to be confirmed by the next poll. */
  pending?: ScreenSignal;
  busy?: boolean;
  pollTick?: number;
  watcher?: NodeJS.Timeout;
  stepTimer?: NodeJS.Timeout;
  /** Why the walkthrough last moved: the user, or the fallback clock. */
  lastAdvance?: "timer" | "change";
}

/** A walkthrough is worth re-ringing for this long after it was built. */
const SESSION_TTL_MS = 20 * 60 * 1000;

// The session has to survive more than one module instance: Next compiles each
// route into its own bundle, so a walkthrough built by /api/computer was
// invisible to /api/chat's copy of this file and "click 2" answered "I'm not
// pointing at anything". Process-global state (also survives dev hot reload).
const STORE_KEY = "__jarvisRingSession";
const store = globalThis as unknown as { [STORE_KEY]?: RingSession | null };

function getSession(): RingSession | null {
  return store[STORE_KEY] ?? null;
}

function setSession(next: RingSession | null): void {
  store[STORE_KEY] = next;
}

export function clearWalkthrough(): void {
  const session = getSession();
  if (!session) return;
  if (session.watcher) clearInterval(session.watcher);
  if (session.stepTimer) clearTimeout(session.stepTimer);
  for (const t of session.timers) clearTimeout(t);
  setSession(null);
}

export interface ScreenSignal {
  /** `process::title` of the foreground window. */
  foreground: string;
  /** Type:name for the controls Windows publishes. */
  controls: string;
  count: number;
}

/**
 * What "the user did the step" looks like from outside the app: the foreground
 * window changed, or the set of controls Windows publishes changed. Names only
 * — rectangles jitter on animated pages and would look like a change every
 * second.
 */
async function screenSignal(): Promise<ScreenSignal> {
  const [ctx, els] = await Promise.all([
    getDesktopContext().catch(() => null),
    listElements().catch(() => []),
  ]);
  return {
    foreground: `${ctx?.foregroundProcess ?? ""}::${ctx?.foregroundTitle ?? ""}`,
    controls: els
      .slice(0, 90)
      .map((e) => `${e.type}:${e.name}`)
      .join("|"),
    count: els.length,
  };
}

/**
 * Decide whether the screen says the step was done.
 *
 * A new foreground window/title is unambiguous and advances immediately — that
 * is every navigation, dialog and app switch. A changed control tree is only
 * trusted when it persists across two polls (menus fade in, lists animate) and
 * only when both readings actually have controls: Chrome drops its whole
 * accessibility tree when it goes idle, and "no controls" is not evidence that
 * anything happened.
 */
export function signalMoved(
  seen: ScreenSignal,
  baseline: ScreenSignal,
  pending: ScreenSignal | null
): { advance: boolean; pending: ScreenSignal | null; reason: "foreground" | "controls" | null } {
  if (seen.foreground !== baseline.foreground) {
    return { advance: true, pending: null, reason: "foreground" };
  }
  if (!seen.count || !baseline.count) return { advance: false, pending: null, reason: null };
  if (seen.controls === baseline.controls) return { advance: false, pending: null, reason: null };
  if (pending && pending.foreground === seen.foreground && pending.controls === seen.controls) {
    return { advance: true, pending: null, reason: "controls" };
  }
  return { advance: false, pending: seen, reason: null };
}

/** "2 of 3 · Search" — the number is the point of the ring. */
export function ringLabel(index: number, total: number, label: string): string {
  return `${index + 1} of ${total} · ${label}`.slice(0, 60);
}

/** A timer that never keeps the process alive (tests import this module too). */
function later(fn: () => void, ms: number): NodeJS.Timeout {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return timer;
}

function stopWatcher(s: RingSession) {
  if (s.watcher) clearInterval(s.watcher);
  s.watcher = undefined;
}

/**
 * Ring `i`.
 *
 * The baseline is read BEFORE the ring goes up, and awaited: reading it after
 * the ring meant a user who acted quickly (or even the test's own click) was
 * baked into the baseline, so the change could never be seen. The overlay is a
 * separate topmost window and is not part of the foreground window's control
 * tree, so showing it does not disturb the signal.
 */
async function present(s: RingSession, i: number) {
  if (getSession() !== s) return;
  s.cursor = i;
  s.shownAt = Date.now();
  s.pending = undefined;
  s.baseline = s.auto ? await screenSignal() : undefined;
  if (getSession() !== s || s.cursor !== i) return;

  const p = s.points[i];
  highlightRect(p.rect, ringLabel(i, s.points.length, p.label), s.holdMs, "#6EE7A8");

  if (s.stepTimer) clearTimeout(s.stepTimer);
  s.stepTimer = later(() => advance(s, "timer"), s.holdMs);
}

/** Move to the next ring, or settle on the last one. */
function advance(s: RingSession, why: "timer" | "change") {
  if (getSession() !== s) return;
  if (s.stepTimer) {
    clearTimeout(s.stepTimer);
    s.stepTimer = undefined;
  }
  s.lastAdvance = why;
  if (process.env.JARVIS_COMPUTER_DEBUG) {
    console.log(`[rings] step ${s.cursor + 1}/${s.points.length} → ${why === "change" ? "user moved on" : "timer"}`);
  }
  if (s.cursor + 1 < s.points.length) {
    void present(s, s.cursor + 1);
  } else {
    stopWatcher(s);
  }
}

async function pollStep(s: RingSession) {
  if (getSession() !== s || s.busy || s.baseline === undefined) return;
  if (Date.now() - s.shownAt < 1400) return;
  s.busy = true;
  try {
    // Foreground first: it is the cheap read and it covers navigation, dialogs
    // and app switches — the things a step actually does. Reading the control
    // tree on every tick took ~3s under a busy browser, which is slower than
    // the fallback it is meant to beat.
    const ctx = await getDesktopContext().catch(() => null);
    if (getSession() !== s || s.baseline === undefined) return;
    const foreground = `${ctx?.foregroundProcess ?? ""}::${ctx?.foregroundTitle ?? ""}`;
    if (foreground !== s.baseline.foreground) {
      if (process.env.JARVIS_COMPUTER_DEBUG) {
        console.log(`[rings] foreground changed → "${foreground}"`);
      }
      advance(s, "change");
      return;
    }

    // In-page changes (a menu, a toggled button) have to come from the control
    // tree; check it every third tick so the fast check stays fast.
    s.pollTick = (s.pollTick ?? 0) + 1;
    if (s.pollTick % 3 !== 0) return;

    const els = await listElements().catch(() => []);
    if (getSession() !== s || s.baseline === undefined) return;
    const seen: ScreenSignal = {
      foreground,
      controls: els
        .slice(0, 90)
        .map((e) => `${e.type}:${e.name}`)
        .join("|"),
      count: els.length,
    };
    const verdict = signalMoved(seen, s.baseline, s.pending ?? null);
    s.pending = verdict.pending ?? undefined;
    if (process.env.JARVIS_COMPUTER_DEBUG) {
      console.log(
        `[rings] controls ${seen.count} vs ${s.baseline.count} advance=${verdict.advance}`
      );
    }
    if (verdict.advance) advance(s, "change");
  } finally {
    s.busy = false;
  }
}

/**
 * Show every control in order, numbering them, and remember the session so the
 * user can ask for one of them again.
 *
 * Rings advance on their own when the screen actually changes (the user did the
 * step), and fall back to the timer if it doesn't. Nothing here asks a model
 * anything: the signal is the live foreground window and the controls Windows
 * already publishes.
 */
export function startWalkthrough(input: {
  goal: string;
  points: RingPoint[];
  windowTitle?: string;
  holdMs?: number;
  auto?: boolean;
}): RingSession | null {
  clearWalkthrough();
  if (!input.points.length) return null;

  const timers: NodeJS.Timeout[] = [];
  const s: RingSession = {
    goal: input.goal,
    points: input.points,
    windowTitle: (input.windowTitle ?? "").trim(),
    cursor: -1,
    at: Date.now(),
    timers,
    holdMs: Math.max(1500, input.holdMs ?? 5200),
    auto: input.auto ?? true,
    shownAt: Date.now(),
  };
  setSession(s);

  if (s.auto) {
    s.watcher = setInterval(() => void pollStep(s), 1200);
    s.watcher.unref?.();
  }

  // The session deliberately outlives its rings: "click 2" is still useful
  // after the last ring has faded. Unref'd so importing this module never pins
  // a process open for 20 minutes — which is exactly what it did to the test
  // runner.
  timers.push(
    later(() => {
      if (getSession() === s) setSession(null);
    }, SESSION_TTL_MS)
  );

  void present(s, 0);
  return s;
}

export function currentWalkthrough(): {
  goal: string;
  total: number;
  cursor: number;
  points: RingPoint[];
  /** Why it last moved — the user acting, or the fallback clock. */
  lastAdvance?: "timer" | "change";
  watching: boolean;
  /** The pre-ring fingerprint is captured; detection is armed. */
  baselineReady: boolean;
} | null {
  const session = getSession();
  if (!session) return null;
  return {
    goal: session.goal,
    total: session.points.length,
    cursor: session.cursor,
    points: session.points,
    lastAdvance: session.lastAdvance,
    watching: Boolean(session.watcher),
    baselineReady: session.baseline !== undefined,
  };
}

// ── "click 2" ───────────────────────────────────────────────────────────────

export type RingCommand =
  | { kind: "ring"; index: number }
  | { kind: "next" }
  | { kind: "all" }
  | { kind: "status" };

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const RING_VERB = "click|show|ring|highlight|point at|point to|where is|where's|find|go to|jump to";

/**
 * Only short, unambiguous follow-ups parse. "Click the search box" is a new
 * request and must not be mistaken for ring 2, so a digit (or number word) is
 * required and the whole sentence has to be about that number.
 */
export function parseRingCommand(text: string): RingCommand | null {
  const t = (text || "")
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
  if (!t || t.length > 48) return null;

  if (/^(next|next step|next one|go on|continue|again|repeat|repeat that|show it again|show that again|show me again|once more)$/.test(t)) {
    return { kind: "next" };
  }
  if (/^(show all|show all rings|all rings|all steps|ring them all|show all steps|ring everything)$/.test(t)) {
    return { kind: "all" };
  }
  if (/^(where are we|which step|what step|which one is next|status)$/.test(t)) {
    return { kind: "status" };
  }

  const numeric = t.match(
    new RegExp(
      `^(?:${RING_VERB})\\s+(?:step\\s+|number\\s+|no\\.?\\s*|#)?(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(?:one|step|control|button|ring))?$`
    )
  );
  if (numeric) {
    const n = Number(numeric[1]);
    if (n >= 1) return { kind: "ring", index: n - 1 };
  }

  const worded = t.match(
    new RegExp(`^(?:${RING_VERB})\\s+(?:step\\s+|number\\s+)?([a-z]+)(?:\\s+(?:one|step|control|button|ring))?$`)
  );
  if (worded && WORD_NUMBERS[worded[1]]) {
    return { kind: "ring", index: WORD_NUMBERS[worded[1]] - 1 };
  }

  const bare = t.match(/^(?:step|number|no\.?|#)\s*#?(\d{1,2})$/);
  if (bare) {
    const n = Number(bare[1]);
    if (n >= 1) return { kind: "ring", index: n - 1 };
  }

  return null;
}

export interface RingCommandResult {
  reply: string;
  /** 0-based ring that was (re)shown. */
  index?: number;
  total?: number;
}

/**
 * Re-ring one control on request. No clock is started — the user asked to stop
 * here — but the watcher is re-armed, so doing that step still carries the
 * walkthrough on to the next ring.
 */
async function paint(s: RingSession, index: number, holdMs = 9000): Promise<RingPoint> {
  const p = s.points[index];
  s.cursor = index;
  s.shownAt = Date.now();
  s.pending = undefined;
  if (s.stepTimer) {
    clearTimeout(s.stepTimer);
    s.stepTimer = undefined;
  }
  s.baseline = s.auto ? await screenSignal() : undefined;
  if (getSession() !== s || s.cursor !== index) return p;
  highlightRect(p.rect, ringLabel(index, s.points.length, p.label), holdMs, "#8DE3FF");
  return p;
}

/**
 * Answer a ring follow-up, or return null when the sentence was something
 * else entirely. Never throws: a ring that cannot be drawn still gets an
 * honest answer.
 */
export async function handleRingCommand(text: string): Promise<RingCommandResult | null> {
  const cmd = parseRingCommand(text);
  if (!cmd) return null;

  const s = getSession();
  if (!s || Date.now() - s.at > SESSION_TTL_MS || !s.points.length) {
    return {
      reply:
        "I'm not pointing at anything right now. Ask me to teach you something on screen first — then \"click 2\" will light up that step.",
    };
  }

  const total = s.points.length;
  const list = s.points
    .map((p, i) => `${i + 1}. ${p.label}${p.instruction ? ` — ${p.instruction}` : ""}`)
    .join("\n");

  if (cmd.kind === "status") {
    const current = s.cursor >= 0 ? s.cursor + 1 : 1;
    return {
      reply: `Teaching “${s.goal}” — ${total} ringed control${total === 1 ? "" : "s"}, you're on ${current} of ${total}.\n\n${list}`,
      index: s.cursor >= 0 ? s.cursor : undefined,
      total,
    };
  }

  if (cmd.kind === "all") {
    // Re-run the sequence from the top, same rectangles, same numbering.
    startWalkthrough({
      goal: s.goal,
      points: s.points,
      windowTitle: s.windowTitle,
      holdMs: s.holdMs,
      auto: s.auto,
    });
    return {
      reply: `Ringing all ${total} again, one at a time.\n\n${list}`,
      index: 0,
      total,
    };
  }

  let index: number;
  if (cmd.kind === "next") {
    index = Math.min(Math.max(s.cursor + 1, 0), total - 1);
  } else {
    index = cmd.index;
    if (index < 0 || index >= total) {
      return {
        reply: `There ${total === 1 ? "is" : "are"} only ${total} ring${total === 1 ? "" : "s"} in this walkthrough, so there's no ${index + 1}. These are the ones I have:\n\n${list}`,
        total,
      };
    }
  }

  // The control lives in the window we taught in; bring it forward so the ring
  // is visible, not hidden behind whatever the user switched to.
  if (s.windowTitle) await focusWindow(s.windowTitle).catch(() => null);

  const p = await paint(s, index);
  const step = p.instruction ? `\n\n${p.instruction}` : "";
  const after =
    index < total - 1
      ? `Say “next” or “click ${index + 2}” when you've done it.`
      : "That's the last one.";

  return {
    reply: `Ring ${index + 1} of ${total} — “${p.label}”.${step}\n\n${after}`,
    index,
    total,
  };
}
