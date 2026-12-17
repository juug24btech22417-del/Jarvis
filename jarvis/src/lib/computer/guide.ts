// Guide mode and perform mode — the two halves of "teach me / do it for me".
//
// guide:    make sure the app the user asked about is actually on screen (open
//           it if it isn't), write the walkthrough from what is really there,
//           then point at each control in turn with click-through rings while
//           the user does the clicking.
// perform:  same grounding, but JARVIS takes the actions itself — one small
//           verified step at a time, re-looking at the screen after each one.
//
// Grounding never depends on a vision quota: Windows UI Automation already
// publishes every control's real label and rectangle, so it is tried first and
// the vision models are only a fallback. There is no per-app script and no
// layout database: if the UI changes, everything is derived again from the live
// window.

import {
  captureScreen,
  clickAt,
  focusWindow,
  getDesktopContext,
  keyChord,
  launchApp,
  openPath,
  pasteText,
  sleep,
  waitForNewWindow,
  waitForWindow,
  type ScreenFrame,
} from "./desktop";
import { callJsonLlm, llmFailureMessage } from "@/lib/llm/fastJson";
import {
  decideNextAction,
  describeScreen,
  groundTarget,
  planWalkthrough,
  visionAvailable,
  visionFailureNote,
  type GuidePlan,
} from "./vision";
import { findElementOffline, listElements, matchElement, type OfflineMatch } from "./uia";
import { ocrElements } from "./ocr";
import { startWalkthrough, type RingPoint } from "./rings";
import { recordExperience, selectStrategyBandit } from "@/lib/synapse/experience";
import { streamFreeModelTokens } from "@/lib/synapse/modelStream";
import { dispatchStreamedActions } from "@/lib/synapse/streamActions";
import { createTaskToken } from "@/lib/synapse/cancellation";

export interface GuideResult {
  ok: boolean;
  reply: string;
  plan?: GuidePlan;
  pointed: number;
  /** App or page JARVIS opened to teach in, when it had to. */
  opened?: string;
}

export interface PerformResult {
  ok: boolean;
  reply: string;
  actions: string[];
}

/**
 * One control, located as cheaply as possible: the accessible UI tree first
 * (free, exact, offline), the vision model only when the tree has no match.
 */
async function locate(
  target: string,
  frame: ScreenFrame | null,
  elements?: Awaited<ReturnType<typeof listElements>>
): Promise<OfflineMatch | { rect: { x: number; y: number; w: number; h: number }; label: string; confidence: number; type: string } | null> {
  const els = elements ?? (await listElements().catch(() => []));
  const ranked = await selectStrategyBandit("desktop", "ground_target", ["uia", "vision_mouse"]).catch(() => [
    { strategy: "uia" as const },
    { strategy: "vision_mouse" as const },
  ]);

  for (const arm of ranked) {
    const t0 = performance.now();
    if (arm.strategy === "uia") {
      const offline = matchElement(target, els);
      void recordExperience({
        intentCategory: "ground_target",
        app: "desktop",
        strategy: "uia",
        ok: Boolean(offline),
        durationMs: Math.round(performance.now() - t0),
      });
      if (offline) return offline;
    } else if (arm.strategy === "vision_mouse" && frame && visionAvailable()) {
      const rect = await groundTarget(frame, target).catch(() => null);
      const ok = Boolean(rect && (rect.confidence ?? 0) >= 0.25);
      void recordExperience({
        intentCategory: "ground_target",
        app: "desktop",
        strategy: "vision_mouse",
        ok,
        durationMs: Math.round(performance.now() - t0),
      });
      if (ok && rect) {
        return { rect, label: rect.label || target, confidence: rect.confidence ?? 0.5, type: "vision" };
      }
    }
  }
  return null;
}

/**
 * What needs to be open for this goal, and what to launch. Generic: the model
 * reads the goal, and Windows resolves the app by name.
 */
async function resolveEntry(
  goal: string
): Promise<{ kind: "app" | "url" | "none"; name: string; url: string }> {
  const raw = await callJsonLlm<Record<string, unknown>>({
    system: `The user wants to be taught something on their own Windows PC.
Name the ONE app or website that has to be open for this task.
Return STRICT JSON only: {"kind":"app"|"url"|"none","name":"the application's common name","url":"its real website"}
Rules:
- Use "app" for desktop software (Zoom, Excel, Photoshop, Notepad, VS Code) and ALWAYS give its real website too, as a fallback for when it isn't installed.
- Use "url" for something that only exists on the web, and give its real address (e.g. https://mail.google.com).
- Use "none" when the task is about whatever is already on screen (e.g. "this window").`,
    user: goal,
    maxTokens: 120,
    temperature: 0,
    label: "GuideEntry",
    timeoutMs: 12_000,
  }).catch(() => null);

  const kind = String(raw?.kind ?? "none").toLowerCase();
  const name = String(raw?.name ?? "").trim();
  let url = String(raw?.url ?? "").trim();
  if (url && !/^https?:\/\//i.test(url)) url = "";
  if (kind === "app" && name) return { kind: "app", name, url };
  if (kind === "url" && url) return { kind: "url", name, url };
  return { kind: "none", name: "", url: "" };
}

/**
 * Make sure the app is on screen before teaching. Returns a human note about
 * what it opened, or null when nothing had to be opened.
 */
async function ensureTargetOpen(
  goal: string
): Promise<{ note: string | null; focus: string | null }> {
  const entry = await resolveEntry(goal);
  if (entry.kind === "none") return { note: null, focus: null };

  const ctx = await getDesktopContext();
  const needle = entry.name.toLowerCase().replace(/\s+/g, "");
  const already = ctx?.windows.find((w) => {
    const hay = `${w.process} ${w.title}`.toLowerCase().replace(/\s+/g, "");
    return needle ? hay.includes(needle) : false;
  });
  if (already) {

    // It is running — bring it forward so the plan is written from its window.
    await focusWindow(already.title || already.process).catch(() => null);
    await sleep(500);
    return { note: `You already had ${entry.name} open, so I'm teaching in that window.`, focus: entry.name };
  }

  if (entry.kind === "app") {
    const launched = await launchApp(entry.name).catch(() => null);
    if (launched) {
      const win = await waitForWindow(launched, 18_000);
      if (win) {
        await focusWindow(win.title || win.process).catch(() => null);
        await sleep(1200);
        return { note: `I opened ${launched} for you.`, focus: launched };
      }
      // It started but no window appeared yet — a splash screen may still be up.
      await sleep(2500);
      return { note: `I started ${launched}, but its window hasn't appeared yet.`, focus: launched };
    }
  }

  if (entry.url) {
    // Snapshot first, then focus whatever window the browser actually opened —
    // the default browser's process is not known in advance.
    const before = (await getDesktopContext())?.windows ?? [];
    openPath(entry.url);
    const fresh = await waitForNewWindow(before, 20_000).catch(() => null);
    if (fresh) {
      await focusWindow(fresh.title || fresh.process).catch(() => null);
      await sleep(1200);
    }
    return { note: `I opened ${entry.url} in your browser.`, focus: fresh?.title ?? null };
  }

  // Named app was not installed and no web address was known.
  return {
    note: `I couldn't find “${entry.name}” installed on this PC, and I won't guess at its address.`,
    focus: null,
  };
}

/**
 * Text-only walkthrough: used when vision is unavailable. Real controls from
 * the live accessible tree, real app from the live window list — never a canned
 * script.
 */
async function planFromContext(
  goal: string,
  ctx: Awaited<ReturnType<typeof getDesktopContext>>,
  controls: Awaited<ReturnType<typeof listElements>>,
  openedNote: string | null = null
): Promise<GuidePlan | null> {
  const windows = ctx?.windows?.slice(0, 12).map((w) => `- ${w.process}: ${w.title}`).join("\n") ?? "";
  const names = controls.slice(0, 60).map((c) => `${c.type}: ${c.name}`).join("\n");
  const raw = await callJsonLlm<Record<string, unknown>>({
    system: `You write a short, correct walkthrough for a non-expert using a Windows PC.
Return STRICT JSON only:
{"summary":"one line naming the app and the outcome","steps":[{"instruction":"imperative sentence","target":"the exact control label from the list, or an empty string"}]}
3 to 6 steps, one action each, no preamble, no alternatives.
The app is ALREADY OPEN in the foreground window — start from what is on that
screen. Never tell the user to open, install, launch or search for the app, and
never start with the Start menu.
Prefer targets that appear verbatim in the control list — those get ringed on screen.`,
    user: `Goal: ${goal}\n\n${
      openedNote ? `Already done for the user: ${openedNote}\n\n` : ""
    }Open windows:\n${windows || "(unknown)"}\nForeground window: \"${
      ctx?.foregroundTitle ?? "unknown"
    }\" (${ctx?.foregroundProcess ?? "unknown"})\n\nControls on the foreground window:\n${
      names || "(this window exposes no named controls — describe actions by what is visible in the app)"
    }`,
    maxTokens: 700,
    temperature: 0.2,
    label: "GuidePlannerText",
    timeoutMs: 20_000,
  }).catch(() => null);
  if (!raw || !Array.isArray(raw.steps)) return null;
  const steps = (raw.steps as any[])
    .map((s) => ({ instruction: String(s?.instruction ?? "").trim(), target: String(s?.target ?? "").trim() }))
    .filter((s) => s.instruction.length > 0)
    .slice(0, 6);
  if (!steps.length) return null;
  return { summary: String(raw.summary ?? goal).trim(), steps };
}

// ── Walkthrough built from the live controls ────────────────────────────────

const PLAN_STOP = new Set([
  "the", "a", "an", "to", "of", "in", "on", "for", "my", "your", "how", "do", "i",
  "it", "this", "that", "me", "and", "with", "can", "you", "please", "open", "click",
]);

const PLAN_TYPES = new Set([
  "Button",
  "Hyperlink",
  "MenuItem",
  "TabItem",
  "ListItem",
  "SplitButton",
  "CheckBox",
  "RadioButton",
  "ComboBox",
  "Text", // OCR hits are typed "Text"
]);

function goalWords(goal: string): string[] {
  return goal
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !PLAN_STOP.has(w));
}

/** How well a control's real label fits the goal (exact > contains > shared stem). */
function labelScore(name: string, words: string[]): number {
  const n = name.toLowerCase().trim();
  let score = 0;
  for (const w of words) {
    if (n === w) score += 2;
    else if (n.includes(w) || w.includes(n)) score += 1;
    else if (w.length > 4 && n.includes(w.slice(0, 4))) score += 0.6;
  }
  return score;
}

/**
 * A walkthrough written from the controls that are actually on screen.
 *
 * Used when the model's step targets don't exist on this window (it often
 * writes what an app *usually* has rather than what this page shows). Steps and
 * rings then agree, because both come from the same real labels.
 */
export function planFromControls(
  goal: string,
  elements: Awaited<ReturnType<typeof listElements>>,
  windowTitle: string
): GuidePlan | null {
  const words = goalWords(goal);
  if (!words.length) return null;

  const ranked = elements
    .filter(
      (e) => PLAN_TYPES.has(e.type) && e.name.length <= 48 && e.w >= 24 && e.h >= 12
    )
    .map((e) => ({ e, score: labelScore(e.name, words) + (e.type === "Button" ? 0.2 : 0) }))
    .filter((x) => x.score >= 0.6)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  if (!ranked.length) return null;
  return {
    summary: `I couldn't find a control named after “${goal}” on “${windowTitle}”. These are the closest real controls there:`,
    steps: ranked.map((r) => ({
      instruction: `Click “${r.e.name}”.`,
      target: r.e.name,
    })),
  };
}

/** Teach the user how to do something, pointing at the real controls. */
export async function runGuide(goal: string): Promise<GuideResult> {
  const started = Date.now();
  const budgetMs = 75_000;

  // 1. Get the right window in front before looking at anything.
  const entry = await ensureTargetOpen(goal).catch(() => ({ note: null, focus: null }));

  // 2. Read the screen: screenshot (for vision + ring geometry) and the
  //    accessible tree (free, works with no quota).
  const frame = await captureScreen();
  // Explicit type: this array is later extended with OCR results.
  const elements: Awaited<ReturnType<typeof listElements>> = await listElements().catch(() => []);

  if (!frame && !elements.length) {
    return {
      ok: false,
      reply:
        "I couldn't see your screen or read the UI tree — the desktop may be locked or showing a secure window. Nothing was changed.",
      pointed: 0,
      opened: entry.note ?? undefined,
    };
  }

  // 3. Plan. Vision reads the pixels; when it is throttled, the plan is written
  //    from the live window list and the real control labels instead.
  let fromScreen = false;
  let plan = frame && visionAvailable() ? await planWalkthrough(frame, goal).catch(() => null) : null;
  if (!plan) {
    plan = await planFromContext(goal, await getDesktopContext(), elements, entry.note);
  }
  // No model answered at all. The controls on screen are still a walkthrough:
  // the user gets grounded steps and rings instead of an apology.
  if (!plan && elements.length) {
    plan = planFromControls(goal, elements, (await getDesktopContext())?.foregroundTitle || "this window");
    fromScreen = Boolean(plan);
  }
  if (!plan) {
    return {
      ok: false,
      reply: [
        entry.note,
        `I couldn't build a reliable walkthrough for that. ${llmFailureMessage("reach a planning model")}`,
      ]
        .filter(Boolean)
        .join("\n\n"),
      pointed: 0,
      opened: entry.note ?? undefined,
    };
  }

  // 4. Ground every step that names a target, offline first.
  const points: RingPoint[] = [];
  const groundPlan = async () => {
    for (const step of plan!.steps) {
      if (!step.target) continue;
      if (Date.now() - started > budgetMs) break;
      const hit = await locate(step.target, frame, elements);
      if (!hit) continue;
      // Several steps can resolve to the same control ("click the search box",
      // "type the name", "press enter"). Ringing it three times just looks
      // like one failing ring, so keep each rectangle once.
      const key = `${hit.rect.x},${hit.rect.y},${hit.rect.w},${hit.rect.h}`;
      if (points.some((p) => `${p.rect.x},${p.rect.y},${p.rect.w},${p.rect.h}` === key)) continue;
      // The instruction travels with the control so a later "click 2" can
      // repeat the step, not just the ring.
      points.push({ rect: hit.rect, label: hit.label.slice(0, 40), instruction: step.instruction });
    }
  };
  await groundPlan();

  // 4a. Still nothing, and this window may simply publish no controls at all
  //     (a browser with renderer accessibility off, a canvas app, a game).
  //     Windows' own OCR can read the pixels offline, so try that before giving
  //     up on rings entirely.
  let ocrUsed = false;
  if (!points.length && frame) {
    const read = await ocrElements(frame).catch(() => []);
    if (read.length) {
      ocrUsed = true;
      elements.push(...read);
      await groundPlan();
    }
  }

  // 4b. Nothing in the plan exists on this window. Rather than a wall of text
  //     with no rings, rebuild the walkthrough from the real controls so the
  //     steps and the rings describe the same thing.
  if (!points.length && elements.length) {
    const ctx = await getDesktopContext();
    const grounded = planFromControls(
      goal,
      elements,
      ctx?.foregroundTitle || "this window"
    );
    if (grounded) {
      plan = grounded;
      fromScreen = true;
      await groundPlan();
    }
  }

  const holdMs = 5200;
  if (process.env.JARVIS_COMPUTER_DEBUG) {
    console.log(
      `[guide] rings: ${
        points.map((p) => `${p.label}@${p.rect.x},${p.rect.y} ${p.rect.w}x${p.rect.h}`).join(" | ") || "(none)"
      }`
    );
  }
  if (points.length) {
    startWalkthrough({
      goal,
      points,
      windowTitle: (await getDesktopContext().catch(() => null))?.foregroundTitle ?? "",
      holdMs,
    });
  }

  const lines = plan.steps.map((s, i) => `${i + 1}. ${s.instruction}`).join("\n");
  const ringLine = points.length
    ? fromScreen
      ? `${ocrUsed ? "Windows' built-in OCR read this window " : ""}I'm ringing ${points.length} real controls on that window now, numbered ${points.length === 1 ? "1 of 1" : `1 of ${points.length}`}, one at a time for ~${Math.round(
          holdMs / 1000
        )}s each — start with the first.`
      : `I'm ringing ${points.length} of those controls on your screen now, numbered 1 to ${points.length}. Do the step and I'll move the ring on as soon as the screen changes (about ${Math.round(
          holdMs / 1000
        )}s if nothing does) — or say “click 2” / “next” to jump.`
    : elements.length === 0
      ? `I couldn't ring the controls: this window exposes no named controls to Windows, and no vision provider would look at the screen right now (${visionFailureNote()}). The numbered steps above come from the live window — nothing on your machine was changed.`
      : `I couldn't ring the controls: none of the steps' targets matched a control on this window, and vision couldn't place them (${visionFailureNote()}). The numbered steps above come from the live window — nothing on your machine was changed.`;

  const reply = [entry.note, plan.summary, lines, ringLine].filter(Boolean).join("\n\n");
  return { ok: true, reply, plan, pointed: points.length, opened: entry.note ?? undefined };
}

/**
 * Do it for the user: perceive → one action → re-perceive. Bounded, and every
 * click has to be backed by a control that was actually seen, or it stops.
 */
export async function runPerform(
  goal: string,
  opts?: { maxSteps?: number; budgetMs?: number }
): Promise<PerformResult> {
  const maxSteps = Math.min(opts?.maxSteps ?? 6, 10);
  const budgetMs = opts?.budgetMs ?? 50_000;
  const started = Date.now();
  const actions: string[] = [];

  const entry = await ensureTargetOpen(goal).catch(() => ({ note: null, focus: null }));
  if (entry.note) actions.push(entry.note);

  let frame: ScreenFrame | null = await captureScreen();
  let elements = await listElements().catch(() => []);
  if (!frame && !elements.length) {
    return { ok: false, reply: "I couldn't see your screen, so I won't act blind. Nothing was changed.", actions };
  }

  // Fast streaming action path when UIA controls are present (avoids vision-model latency)
  if (elements.length > 0) {
    const tok = createTaskToken(`perform_${Date.now()}`, "orb_desktop", 1);
    const controlList = elements.slice(0, 40).map((e) => `${e.type}:"${e.name}"`).join(", ");
    const stream = streamFreeModelTokens({
      system: `You output 1 to 3 JSON action objects (no markdown) to complete the user's goal using these controls: ${controlList}.
Schema per object: {"action_type":"click_element"|"type_text"|"press_shortcut"|"scroll","target":"exact control name or key","arguments":{}}`,
      user: `Goal: ${goal}`,
      maxTokens: 250,
      timeoutMs: 12_000,
      signal: tok.controller.signal,
    });
    const streamedResults = await dispatchStreamedActions(stream, {
      taskId: tok.taskId,
      sessionId: "orb_desktop",
      planRevision: 1,
    }).catch(() => []);
    if (streamedResults.length > 0 && streamedResults.every((r) => r.ok)) {
      const details = streamedResults.map((r) => r.detail);
      actions.push(...details);
      return {
        ok: true,
        reply: `Done.\n\nSteps I took:\n${actions.map((a, i) => `${i + 1}. ${a}`).join("\n")}`,
        actions,
      };
    }
  }

  for (let step = 0; step < maxSteps; step++) {
    if (Date.now() - started > budgetMs) {
      actions.push("(stopped: time budget reached)");
      break;
    }

    // Without vision, the accessible tree still tells us what is on screen.
    const action = frame
      ? await decideNextAction(frame, goal, actions)
      : null;
    if (!action) {
      actions.push(
        visionAvailable()
          ? "(stopped: could not decide a safe next step)"
          : `(stopped: no vision provider available — ${visionFailureNote()})`
      );
      break;
    }

    if (action.action === "done") {
      const look = frame
        ? await describeScreen(frame, "What is on screen now, in one sentence?").catch(() => null)
        : null;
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
      const hit = await locate(action.target, frame, elements);
      if (!hit) {
        actions.push(`(stopped: couldn't find “${action.target}” on screen)`);
        break;
      }
      const cx = hit.rect.x + hit.rect.w / 2;
      const cy = hit.rect.y + hit.rect.h / 2;
      clickAt(cx, cy);
      actions.push(`Clicked “${hit.label}”${action.note ? ` (${action.note})` : ""}`);
    } else if (action.action === "type") {
      // Same rail as the code writer: real pastes (Electron apps ignore
      // synthetic unicode keystrokes), streamed so it is still visible.
      const typed = await pasteText(action.text.slice(0, 4000), { chunk: 400, gapMs: 40 });
      actions.push(`Typed ${action.text.length} characters${action.note ? ` (${action.note})` : ""}`);
      if (!typed) actions.push("(the paste rail failed — text may not have landed)");
    } else if (action.action === "key") {
      keyChord(action.key);
      actions.push(`Pressed ${action.key}${action.note ? ` (${action.note})` : ""}`);
    } else {
      actions.push(`Waited${action.note ? ` (${action.note})` : ""}`);
    }

    await sleep(1200);
    if (frame) {
      const next = await captureScreen();
      if (next) frame = next;
    }
    elements = await listElements().catch(() => elements);
  }

  const look = frame
    ? await describeScreen(frame, "What is on screen now, in one sentence?").catch(() => null)
    : null;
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
