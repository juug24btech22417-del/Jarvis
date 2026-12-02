// Guide mode and perform mode — the two halves of "teach me / do it for me".
//
// guide:    look at the real screen, write the walkthrough from what is
//           actually there, then point at each control in turn (click-through
//           rings) while the user does the clicking.
// perform:  same grounding, but JARVIS takes the actions itself — one small
//           verified step at a time, re-looking at the screen after each one.
//
// Both are driven entirely by the live screen. There is no per-app script, no
// layout database and no recording to replay: if the UI changes, the plan is
// derived again from the pixels in front of the user.

import {
  captureScreen,
  clickAt,
  getDesktopContext,
  highlightRect,
  keyChord,
  pasteText,
  sleep,
  typeText,
  type ScreenFrame,
} from "./desktop";
import { callJsonLlm } from "@/lib/llm/fastJson";
import {
  decideNextAction,
  describeScreen,
  groundTarget,
  planWalkthrough,
  visionAvailable,
  type GuidePlan,
} from "./vision";

export interface GuideResult {
  ok: boolean;
  reply: string;
  plan?: GuidePlan;
  pointed: number;
}

export interface PerformResult {
  ok: boolean;
  reply: string;
  actions: string[];
}

/**
 * Point at each control for `holdMs`, one after another, without blocking the
 * reply. Timers are server-side; the rings live in their own processes.
 */
function scheduleHighlights(
  frames: Array<{ rect: { x: number; y: number; w: number; h: number }; label: string }>,
  holdMs: number
): void {
  frames.forEach((f, i) => {
    setTimeout(() => {
      highlightRect(f.rect, f.label, holdMs, "#6EE7A8");
    }, i * holdMs);
  });
}

/**
 * Text-only walkthrough: used when vision is unavailable. Real apps from the
 * live window list, generic steps otherwise — never a canned script.
 */
async function planFromContext(
  goal: string,
  ctx: Awaited<ReturnType<typeof getDesktopContext>>
): Promise<GuidePlan | null> {
  const windows = ctx?.windows?.slice(0, 12).map((w) => `- ${w.process}: ${w.title}`).join("\n") ?? "";
  const raw = await callJsonLlm<Record<string, unknown>>({
    system: `You write a short, correct walkthrough for a non-expert using a Windows PC.
Return STRICT JSON only:
{"summary":"one line naming the app and the outcome","steps":[{"instruction":"imperative sentence","target":""}]}
3 to 6 steps, one action each, no preamble, no alternatives. Use the app the user named; if none is named, use the foreground app from the context. Describe standard menus and dialogs of THAT app.`,
    user: `Goal: ${goal}\n\nOpen windows:\n${windows || "(unknown)"}\nForeground app: ${ctx?.foregroundProcess ?? "unknown"}`,
    maxTokens: 700,
    temperature: 0.2,
    label: "GuidePlannerText",
    timeoutMs: 20_000,
  }).catch(() => null);
  if (!raw || !Array.isArray(raw.steps)) return null;
  const steps = (raw.steps as any[])
    .map((s) => ({ instruction: String(s?.instruction ?? "").trim(), target: "" }))
    .filter((s) => s.instruction.length > 0)
    .slice(0, 6);
  if (!steps.length) return null;
  return { summary: String(raw.summary ?? goal).trim(), steps };
}

/** Teach the user how to do something, pointing at the real controls. */
export async function runGuide(goal: string): Promise<GuideResult> {
  if (!visionAvailable()) {
    return { ok: false, reply: "Screen reading needs GEMINI_API_KEY to be configured.", pointed: 0 };
  }

  const frame = await captureScreen();
  if (!frame) {
    return {
      ok: false,
      reply: "I couldn't capture your screen (it may be locked or on a secure desktop).",
      pointed: 0,
    };
  }

  // Vision first. If every vision provider is rate-limited, plan from the live
  // window list instead of refusing: the steps are still real, only the rings
  // are skipped.
  let plan = await planWalkthrough(frame, goal).catch(() => null);
  if (!plan) {
    const ctx = await getDesktopContext();
    plan = await planFromContext(goal, ctx);
  }
  if (!plan) {
    return {
      ok: false,
      reply: "I could see the screen but couldn't work out a reliable sequence. Try naming the app you're in.",
      pointed: 0,
    };
  }

  // Ground every step that names a target, against the same live frame.
  const points: Array<{ rect: { x: number; y: number; w: number; h: number }; label: string }> = [];
  for (const step of plan.steps) {
    if (!step.target) continue;
    const rect = await groundTarget(frame, step.target).catch(() => null);
    if (rect && (rect.confidence ?? 0) >= 0.25) {
      points.push({ rect, label: step.target.slice(0, 40) });
    }
  }

  const holdMs = 4200;
  if (points.length) scheduleHighlights(points, holdMs);

  const lines = plan.steps.map((s, i) => `${i + 1}. ${s.instruction}`).join("\n");
  const reply = [
    `${plan.summary}`,
    lines,
    points.length
      ? `I'm ringing ${points.length} of those controls on your screen now, one at a time for ~${Math.round(holdMs / 1000)}s each. Do the step, then follow the next ring.`
      : "I couldn't pin those controls to the screen confidently, so go by the numbered steps above.",
  ].join("\n\n");

  return { ok: true, reply, plan, pointed: points.length };
}

/**
 * Do it for the user: perceive → one action → re-perceive. Bounded, and every
 * click has to be backed by an element the model actually saw, or it stops.
 */
export async function runPerform(goal: string, opts?: { maxSteps?: number; budgetMs?: number }): Promise<PerformResult> {
  const maxSteps = Math.min(opts?.maxSteps ?? 6, 10);
  const budgetMs = opts?.budgetMs ?? 50_000;
  const started = Date.now();
  const actions: string[] = [];

  if (!visionAvailable()) {
    return { ok: false, reply: "Driving the screen needs GEMINI_API_KEY to be configured.", actions };
  }

  let frame: ScreenFrame | null = await captureScreen();
  if (!frame) {
    return { ok: false, reply: "I couldn't capture your screen, so I won't act blind.", actions };
  }

  for (let step = 0; step < maxSteps; step++) {
    if (Date.now() - started > budgetMs) {
      actions.push("(stopped: time budget reached)");
      break;
    }

    const action = await decideNextAction(frame, goal, actions);
    if (!action) {
      actions.push("(stopped: could not decide a safe next step)");
      break;
    }

    if (action.action === "done") {
      const look = await describeScreen(frame, "What is on screen now, in one sentence?").catch(() => null);
      return {
        ok: true,
        reply: [
          action.note ? `Done — ${action.note}` : "Done.",
          look ? `Screen now: ${look}` : "",
          actions.length ? `Steps I took:\n${actions.map((a, i) => `${i + 1}. ${a}`).join("\n")}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        actions,
      };
    }

    if (action.action === "click") {
      const rect = await groundTarget(frame, action.target).catch(() => null);
      if (!rect) {
        actions.push(`(stopped: couldn't find “${action.target}” on screen)`);
        break;
      }
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      clickAt(cx, cy);
      actions.push(`Clicked “${rect.label || action.target}”${action.note ? ` (${action.note})` : ""}`);
    } else if (action.action === "type") {
      // Same rail as the code writer: real pastes (Electron apps ignore
      // synthetic unicode keystrokes), streamed so it is still visible.
      const typed = await pasteText(action.text.slice(0, 4000), { chunk: 400, gapMs: 40 });
      if (!typed) await typeText(action.text.slice(0, 2000));
      actions.push(`Typed ${action.text.length} characters${action.note ? ` (${action.note})` : ""}`);
    } else if (action.action === "key") {
      keyChord(action.key);
      actions.push(`Pressed ${action.key}${action.note ? ` (${action.note})` : ""}`);
    } else {
      actions.push(`Waited${action.note ? ` (${action.note})` : ""}`);
    }

    await sleep(1200);
    const next = await captureScreen();
    if (!next) {
      actions.push("(stopped: screen capture lost)");
      break;
    }
    frame = next;
  }

  const look = await describeScreen(frame, "What is on screen now, in one sentence?").catch(() => null);
  return {
    ok: actions.some((a) => !a.startsWith("(")),
    reply: [
      "I stopped there rather than guessing further.",
      look ? `Screen now: ${look}` : "",
      actions.length ? `Steps I took:\n${actions.map((a, i) => `${i + 1}. ${a}`).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    actions,
  };
}
