// Computer-task intent — decides when a plain sentence means "go do this on my
// machine" instead of "tell me about it".
//
// There is no mode switch and no slash command: the user just talks. This file
// is the only place that decides, so every surface (orb, CommandBar, Telegram,
// clipboard) behaves identically.
//
// Two stages, deliberately:
//   1. `looksLikeComputerRequest` — a cheap, GENERIC language prefilter. It
//      never decides the outcome; it only avoids paying for an LLM call on
//      "what's the weather".
//   2. `detectComputerTask` — a small JSON classifier that reads the whole
//      sentence. It is told to be conservative: talking ABOUT code is chat,
//      asking for code to be TYPED is a computer task.
//
// Nothing here contains an app list, a per-app script or a hardcoded workflow:
// the app (if any) comes from the user's own words and, failing that, from the
// live foreground window.

import { callJsonLlm } from "@/lib/llm/fastJson";

export type ComputerMode = "code" | "guide" | "perform" | "none";

export interface ComputerTask {
  mode: ComputerMode;
  /** What the user actually wants done, in their own terms. */
  goal: string;
  /** Application they named, if they named one ("in Photoshop"). */
  app?: string;
  /** Programming language they named, if any. */
  language?: string;
  /** Where the file should go, if they named a path. */
  path?: string;
}

const NONE: ComputerTask = { mode: "none", goal: "" };

// ── Stage 1: generic prefilter ──────────────────────────────────────────────

/**
 * Verbs that ask for something to be *produced on the machine*.
 * These are language patterns, not app names.
 */
const PRODUCE_VERB =
  /\b(write|type|implement|code|refactor|fix|patch|build|create|generate|rewrite|complete|finish)\b/i;

/** Words for the artifact being produced. */
const ARTIFACT =
  /\b(code|function|script|program|class|component|module|algorithm|query|sql|html|css|js|javascript|typescript|python|java|c\+\+|react|api|endpoint|snippet|solution)\b/i;

/** Explicit "put it where I work" language. */
const EDITOR_TARGET =
  /\b(editor|code editor|ide|vs ?code|vscode|notepad|sublime|intellij|webstorm|neovim|vim|emacs|file|project|repo|workspace|buffer|terminal)\b/i;

/** Asking to be taught / shown how to operate something. */
const TEACH =
  /\b(teach me|show me how|how do i|how do you|how can i|walk me through|guide me|guide you me|show me where|where do i click|where is the|help me use|help me operate|explain how to use|steps to)\b/i;

/** Asking JARVIS to do it, not explain it. */
const DO_IT =
  /\b(do it for me|do that for me|do it yourself|you do it|you drive|take over|take control|do the clicks|do it on my (screen|pc|computer|laptop)|actually do it|just do it|handle it for me|do it on screen|operate (it|this|the app))\b/i;

/** Something currently broken that lives on the screen. */
const STUCK =
  /\b(i'?m stuck|stuck on|not working|isn'?t working|doesn'?t work|broken|error|failing|won'?t run|won'?t start|crash(ed|ing)?|debug)\b/i;

/**
 * Cheap gate. True when the sentence *could* be a request to operate the
 * machine. Deliberately loose — the classifier downstream is the judge.
 */
export function looksLikeComputerRequest(text: string): boolean {
  const t = (text || "").trim();
  if (!t || t.length < 4) return false;
  // Questions about concepts stay chat.
  if (/^(what|who|why|when|where is|define|explain (what|why|how does))\b/i.test(t) && !DO_IT.test(t)) {
    return false;
  }

  const wantsTeach = TEACH.test(t) || DO_IT.test(t);
  const wantsProduce = PRODUCE_VERB.test(t) && ARTIFACT.test(t);
  const targetsEditor = EDITOR_TARGET.test(t) && (PRODUCE_VERB.test(t) || STUCK.test(t));
  const explicitEditor =
    /\b(in|into|inside|to)\s+(my\s+)?(code\s+)?(editor|ide|vs ?code|vscode|notepad|buffer|file|project|workspace)\b/i.test(t) ||
    /\btype (it|this|that|the code|this code)\b/i.test(t);

  return wantsTeach || wantsProduce || targetsEditor || explicitEditor;
}

// ── Stage 2: classifier ─────────────────────────────────────────────────────

const SYSTEM = `You route a user's sentence to JARVIS's computer-control engine.

Return STRICT JSON only:
{ "mode": "code" | "guide" | "perform" | "none",
  "goal": "what to actually do, in one sentence, phrased as an instruction",
  "app": "application name if the user named one, else \\"\\"",
  "language": "programming language if named or obvious, else \\"\\"",
  "path": "filesystem path if the user named one, else \\"\\"" }

Modes:
- "code"    — the user wants real code produced and put into their editor/file
              (typed in, saved), not pasted into the chat. Examples: "write this
              in vs code", "type a python script into my editor", "i'm stuck on
              this problem, write the code in my file".
- "guide"   — the user wants to be TAUGHT to do something on their computer:
              which menus to open, which button to click, in what order.
              They stay in control.
- "perform" — the user wants JARVIS to actually do it: click, type, operate the
              app for them while they watch.
- "none"    — anything else, including: explaining code, discussing an error,
              general knowledge, "how do I write better code", "show me an
              example of X", writing prose, or any request that is satisfied by
              words in the chat.

Be conservative. If the sentence could be answered in chat, choose "none".
Only choose a computer mode when the user clearly wants action on their own
machine. Never invent an app, language or path that the user did not imply.`;

export async function detectComputerTask(text: string): Promise<ComputerTask> {
  const t = (text || "").trim();
  if (!t || t.length < 4) return NONE;
  if (!looksLikeComputerRequest(t)) return NONE;

  const raw = await callJsonLlm<Record<string, unknown>>({
    system: SYSTEM,
    user: t.slice(0, 1200),
    maxTokens: 300,
    temperature: 0,
    label: "ComputerIntent",
    timeoutMs: 7000,
  }).catch(() => null);

  if (!raw) return NONE;

  const mode = String(raw.mode ?? "none").toLowerCase().trim();
  if (mode !== "code" && mode !== "guide" && mode !== "perform") return NONE;

  const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const goal = clean(raw.goal) || t;

  return {
    mode,
    goal: goal.slice(0, 600),
    app: clean(raw.app) || undefined,
    language: clean(raw.language) || undefined,
    path: clean(raw.path) || undefined,
  };
}
