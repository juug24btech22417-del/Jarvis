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

import { focusWindow, highlightRect } from "./desktop";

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
  for (const t of session.timers) clearTimeout(t);
  setSession(null);
}

/** "2 of 3 · Search" — the number is the point of the ring. */
export function ringLabel(index: number, total: number, label: string): string {
  return `${index + 1} of ${total} · ${label}`.slice(0, 60);
}

/**
 * Show every control in order, numbering them, and remember the session so the
 * user can ask for one of them again. Returns immediately; the rings run on
 * their own timers.
 */
export function startWalkthrough(input: {
  goal: string;
  points: RingPoint[];
  windowTitle?: string;
  holdMs?: number;
}): RingSession | null {
  clearWalkthrough();
  if (!input.points.length) return null;

  const holdMs = Math.max(1500, input.holdMs ?? 5200);
  const total = input.points.length;
  const timers: NodeJS.Timeout[] = [];
  const s: RingSession = {
    goal: input.goal,
    points: input.points,
    windowTitle: (input.windowTitle ?? "").trim(),
    cursor: -1,
    at: Date.now(),
    timers,
  };
  setSession(s);

/** A timer that never keeps the process alive (tests import this module too). */
function later(fn: () => void, ms: number): NodeJS.Timeout {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return timer;
}

  input.points.forEach((p, i) => {
    timers.push(
      later(() => {
        if (getSession() !== s) return;
        s.cursor = i;
        highlightRect(p.rect, ringLabel(i, total, p.label), holdMs, "#6EE7A8");
      }, i * holdMs)
    );
  });

  // The session deliberately outlives its rings: "click 2" is still useful
  // after the last ring has faded. Unref'd so importing this module never pins
  // a process open for 20 minutes — which is exactly what it did to the test
  // runner.
  timers.push(
    later(() => {
      if (getSession() === s) setSession(null);
    }, SESSION_TTL_MS)
  );

  return s;
}

export function currentWalkthrough(): {
  goal: string;
  total: number;
  cursor: number;
  points: RingPoint[];
} | null {
  const session = getSession();
  if (!session) return null;
  return {
    goal: session.goal,
    total: session.points.length,
    cursor: session.cursor,
    points: session.points,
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

function paint(s: RingSession, index: number, holdMs = 9000): RingPoint {
  const p = s.points[index];
  s.cursor = index;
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
    startWalkthrough({ goal: s.goal, points: s.points, windowTitle: s.windowTitle });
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

  const p = paint(s, index);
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
