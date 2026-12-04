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

export type ComputerMode = "code" | "guide" | "perform" | "pipeline" | "none";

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

/**
 * One instruction spanning two applications: take data from a document and put
 * it somewhere else (a spreadsheet) and/or chart it.
 */
const DATA_VERB = /\b(pull|extract|get|copy|move|import|take|bring|transfer|grab)\b/i;
const DATA_FROM = /\b(from|out of|off|inside)\b/i;
const DATA_DOC = /\b(pdf|document|invoice|receipt|report|csv|excel|spreadsheet|sheet|text file|attachment|statement)\b/i;
const DATA_TARGET = /\b(into|to|in|onto)\s+(my\s+)?(spreadsheet|excel|sheet|csv|google sheets|numbers|table|chart|graph)\b/i;
const CHART = /\b(chart|graph|plot|visuali[sz]e)\b/i;

/** "pull the totals out of this PDF into a sheet and chart them". */
function looksLikePipeline(t: string): boolean {
  if (!DATA_VERB.test(t)) return false;
  const crossesApps = DATA_TARGET.test(t) || CHART.test(t);
  if (!crossesApps) return false;
  return DATA_FROM.test(t) || DATA_DOC.test(t);
}

// ── The other direction: data OUT of a sheet, into words ────────────────────

/**
 * "take the totals from this spreadsheet and write a one-page summary / email
 * it to me". Same cross-app family as the extraction pipeline, opposite
 * direction: the source is the sheet and the destination is a document, a
 * summary or the user's inbox.
 */
const REPORT_WORD = /\b(summari[sz]e|summary|summarise|summarize|write[- ]?up|one[- ]?pager|one[- ]?page|brief|recap|digest|highlights?|insights?)\b/i;
const REPORT_SUBJECT = /\b(spreadsheet|sheet|excel|xlsx|xls|workbook|csv|numbers|invoice|invoices|statement|report|pdf|document|table|totals?|data)\b/i;
// A destination can be a document, an inbox, or simply the act of writing one
// ("write a one-page summary" has no other noun pointing at the output).
const REPORT_DEST = /\b(email|e-mail|mail|send|inbox|doc|document|word|google doc|note|write|writing|draft|produce|one[- ]?page|one[- ]?pager|summary)\b/i;

export function looksLikeReportPipeline(t: string): boolean {
  if (!REPORT_WORD.test(t)) return false;
  if (!REPORT_SUBJECT.test(t)) return false;
  // "summarize this and drop it into my spreadsheet" is the extract direction.
  if (DATA_TARGET.test(t)) return false;
  return REPORT_DEST.test(t);
}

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
  if (looksLikePipeline(t) || looksLikeReportPipeline(t)) return true;
  const targetsEditor = EDITOR_TARGET.test(t) && (PRODUCE_VERB.test(t) || STUCK.test(t));
  const explicitEditor =
    /\b(in|into|inside|to)\s+(my\s+)?(code\s+)?(editor|ide|vs ?code|vscode|notepad|buffer|file|project|workspace)\b/i.test(t) ||
    /\btype (it|this|that|the code|this code)\b/i.test(t);

  return wantsTeach || wantsProduce || targetsEditor || explicitEditor;
}

// ── Stage 2: classifier ─────────────────────────────────────────────────────

const SYSTEM = `You route a user's sentence to JARVIS's computer-control engine.

Return STRICT JSON only:
{ "mode": "code" | "guide" | "perform" | "pipeline" | "none",
  "goal": "what to actually do, in one sentence, phrased as an instruction",
  "app": "application name if the user named one, else \\"\\"",
  "language": "programming language if named or obvious, else \\"\\"",
  "path": "filesystem path if the user named one, else \\"\\"" }

Modes:
- "pipeline"— ONE instruction that spans two applications with data:
              (a) data taken OUT of a document (PDF, CSV, invoice, report) and
                  put INTO a spreadsheet, then maybe charted. Examples: "pull
                  the invoice totals from this pdf into my spreadsheet and
                  chart them", "extract the table from the report into excel".
              (b) the reverse: data taken OUT of a spreadsheet/report/document
                  and written INTO words — a summary, a one-pager, a doc, or an
                  email. Examples: "take the totals from this spreadsheet and
                  write a one-page summary", "summarize my expenses sheet and
                  email it to me".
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

/**
 * Deterministic fallback for when no language model answers.
 *
 * The classifier is the judge, but it is also a network call: with every free
 * quota exhausted it returns nothing, and the whole feature silently disappears.
 * These are language shapes (not app workflows) — enough to keep "pull the
 * totals from this PDF into a sheet" working during a rate limit.
 */
function guessTask(t: string): ComputerTask {
  const goal = t.slice(0, 600);
  if (looksLikePipeline(t) || looksLikeReportPipeline(t)) return { mode: "pipeline", goal };


  const inEditor =
    /\b(in|into|inside|to)\s+(my\s+)?(code\s+)?(editor|ide|vs ?code|vscode|notepad|buffer|file|project|workspace)\b/i.test(t) ||
    /\btype (it|this|that|the code|this code)\b/i.test(t);
  const wantsCode = PRODUCE_VERB.test(t) && ARTIFACT.test(t);
  if (inEditor || (wantsCode && EDITOR_TARGET.test(t))) return { mode: "code", goal };

  if (DO_IT.test(t)) return { mode: "perform", goal };
  // "teach me / show me how to…" about a real app or the user's own screen.
  if (/\b(teach me|walk me through|guide me|show me how to|show me where)\b/i.test(t)) {
    return { mode: "guide", goal };
  }
  return NONE;
}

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

  // No model answered (quota, outage): fall back to the language shapes rather
  // than pretending the sentence was ordinary chat.
  if (!raw) {
    const guess = guessTask(t);
    if (guess.mode !== "none") {
      console.warn(`[computer/intent] classifier unavailable — routing by language: ${guess.mode}`);
    }
    return guess;
  }

  const mode = String(raw.mode ?? "none").toLowerCase().trim();
  // The document ↔ spreadsheet shapes are unambiguous; a model that answered
  // "none" for them was being over-cautious, not right.
  if (looksLikePipeline(t) || looksLikeReportPipeline(t)) {
    // The original sentence, not the classifier's paraphrase: it carries the
    // file path or document name the extraction has to read.
    return { mode: "pipeline", goal: t.slice(0, 600) };
  }
  if (mode !== "code" && mode !== "guide" && mode !== "perform" && mode !== "pipeline") return NONE;
  // The pipeline lane needs the data/move shape regardless of what the
  // classifier felt like: it writes files and opens apps, so it must never fire
  // on a chat sentence that merely mentions a spreadsheet.
  if (mode === "pipeline" && !looksLikePipeline(t) && !looksLikeReportPipeline(t)) return NONE;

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
