// Vision for computer control: look at a real screenshot and answer with either
// a target's pixels, a plan, or the single next action.
//
// Three providers, tried in order, because a free-tier quota is not a reason
// for the orb to go blind mid-task: Gemini (inline image + JSON mode), then
// Groq and OpenRouter's vision models over the OpenAI-compatible shape.
// Grounding is asked for in FRACTIONS and scaled with the frame's real size,
// so nothing here assumes 1920×1080 or a particular scaling factor.

import type { ScreenFrame } from "./desktop";

const KEY = process.env.GEMINI_API_KEY || "";
const MODELS = [
  process.env.GEMINI_VISION_MODEL,
  "gemini-2.5-flash",
  "gemini-flash-latest",
  "gemini-3.6-flash",
].filter(Boolean) as string[];

// Groq's catalogue carries no image-input models at the moment, so the second
// rail is NVIDIA NIM's vision-language model and the third is OpenRouter's
// free VL endpoints (both OpenAI-compatible).
const NVIDIA_KEY = process.env.NVIDIA_API_KEY || "";
const NVIDIA_VISION = [
  process.env.NVIDIA_VISION_MODEL,
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
].filter(Boolean) as string[];

const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || "";
const OPENROUTER_VISION = [
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "google/gemma-4-26b-a4b-it:free",
  "google/gemma-4-31b-it:free",
];

/** Provider that answered last, so an exhausted one is not retried every call. */
let preferred: "gemini" | "nvidia" | "openrouter" | null = null;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  confidence?: number;
  label?: string;
}

export interface GuideStep {
  instruction: string;
  /** What to point at, described by appearance/position, not a selector. */
  target: string;
}

export interface GuidePlan {
  summary: string;
  steps: GuideStep[];
}

export type NextAction =
  | { action: "click"; target: string; note?: string }
  | { action: "type"; text: string; note?: string }
  | { action: "key"; key: string; note?: string }
  | { action: "wait"; note?: string }
  | { action: "done"; note?: string };

export function visionAvailable(): boolean {
  return Boolean(KEY || NVIDIA_KEY || OPENROUTER_KEY);
}

// ── Why a look failed ───────────────────────────────────────────────────────
// "I couldn't pin those controls" told the user nothing. These statuses let the
// reply name the actual cause (quota, dead key, malformed answer).
type VisionStatus = number | "ok" | "empty" | "junk" | "error";
const visionStatus: Record<string, VisionStatus> = {};

/** One plain-language line about the last vision attempt across providers. */
export function visionFailureNote(): string {
  const parts: string[] = [];
  for (const [provider, status] of Object.entries(visionStatus)) {
    const label = provider[0].toUpperCase() + provider.slice(1);
    if (status === 429) parts.push(`${label} is rate-limited`);
    else if (status === 403 || status === 401) parts.push(`${label} rejected the key`);
    else if (status === "ok") parts.push(`${label} answered`);
    else if (status === "empty") parts.push(`${label} returned nothing`);
    else if (status === "junk") parts.push(`${label} returned unusable JSON`);
    else if (status === "error") parts.push(`${label} is unreachable`);
    else if (typeof status === "number") parts.push(`${label} failed (HTTP ${status})`);
  }
  return parts.length ? parts.join("; ") : "no vision key is configured";
}

function parseJsonLoose(text: string): any | null {
  let raw = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();

  const attempt = (s: string): any | null => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };

  const direct = attempt(raw);
  if (direct) return direct;

  // Small models mix `"y":0.6` and `y=0.6` in the same object. Repair the
  // equals form before giving up on an otherwise correct answer.
  raw = raw.replace(/([{,]\s*)([A-Za-z_][\w]*)\s*=/g, '$1"$2":');
  const repaired = attempt(raw);
  if (repaired) return repaired;

  // Models sometimes wrap JSON in prose or prepend a sentence.
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) return attempt(raw.slice(start, end + 1));
  return null;
}

/** One vision call. Returns the model's text, or null on any failure. */
async function visionCall(
  frame: ScreenFrame,
  system: string,
  user: string,
  opts?: { json?: boolean; maxTokens?: number; timeoutMs?: number }
): Promise<string | null> {
  if (!visionAvailable()) return null;

  const body = {
    contents: [
      {
        parts: [
          { text: `${system}\n\n${user}` },
          { inline_data: { mime_type: "image/png", data: frame.png } },
        ],
      },
    ],
    generationConfig: {
      maxOutputTokens: opts?.maxTokens ?? 700,
      temperature: 0.1,
      ...(opts?.json ? { responseMimeType: "application/json" } : {}),
    },
  };

  // Gemini 2.5+ spends the token budget on hidden reasoning and can return an
  // EMPTY text part with finishReason=MAX_TOKENS. Turning thinking off is what
  // makes a 30-token JSON answer arrive whole; models that reject the knob are
  // retried without it on the next pass.
  const withThinkingOff = (b: typeof body, off: boolean) => ({
    ...b,
    generationConfig: {
      ...b.generationConfig,
      ...(off ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    },
  });

  const debug = Boolean(process.env.JARVIS_VISION_DEBUG);

  const callGemini = async (): Promise<string | null> => {
    if (!KEY) return null;
    for (const model of MODELS) {
      for (const off of [true, false]) {
        try {
          const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${KEY}`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(withThinkingOff(body, off)),
              signal: AbortSignal.timeout(opts?.timeoutMs ?? 25_000),
            }
          );
          if (!res.ok) {
            visionStatus.gemini = res.status;
            if (debug) console.log(`[vision] gemini ${model} off=${off} HTTP ${res.status}`);
            continue;
          }
          const j: any = await res.json();
          const parts = j?.candidates?.[0]?.content?.parts ?? [];
          const text = parts
            .filter((p: any) => !p?.thought)
            .map((p: any) => p?.text ?? "")
            .join("")
            .trim();
          if (text) {
            visionStatus.gemini = "ok";
            return text;
          }
          visionStatus.gemini = "empty";
          if (debug) console.log(`[vision] gemini ${model} empty finish=${j?.candidates?.[0]?.finishReason}`);
        } catch {
          visionStatus.gemini = "error";
          // next configuration
        }
      }
    }
    return null;
  };

  const callOpenAiCompat = async (
    provider: "nvidia" | "openrouter",
    url: string,
    key: string,
    models: string[]
  ): Promise<string | null> => {
    if (!key) return null;
    for (const model of models) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            max_tokens: opts?.maxTokens ?? 700,
            temperature: 0.1,
            messages: [
              { role: "system", content: system },
              {
                role: "user",
                content: [
                  { type: "text", text: user },
                  { type: "image_url", image_url: { url: `data:image/png;base64,${frame.png}` } },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(opts?.timeoutMs ?? 25_000),
        });
        if (!res.ok) {
          visionStatus[provider] = res.status;
          if (debug) console.log(`[vision] ${provider} ${model} HTTP ${res.status}`);
          continue;
        }
        const j: any = await res.json();
        const text = String(j?.choices?.[0]?.message?.content ?? "").trim();
        if (text) {
          visionStatus[provider] = "ok";
          return text;
        }
        visionStatus[provider] = "empty";
      } catch {
        visionStatus[provider] = "error";
        // next model
      }
    }
    return null;
  };

  const providers: Array<() => Promise<string | null>> = [
    callGemini,
    () =>
      callOpenAiCompat(
        "nvidia",
        "https://integrate.api.nvidia.com/v1/chat/completions",
        NVIDIA_KEY,
        NVIDIA_VISION
      ),
    () =>
      callOpenAiCompat(
        "openrouter",
        "https://openrouter.ai/api/v1/chat/completions",
        OPENROUTER_KEY,
        OPENROUTER_VISION
      ),
  ];
  const names = ["gemini", "nvidia", "openrouter"] as const;

  // Start with whichever provider worked last time (faster, kinder to quotas).
  const order = preferred
    ? [...names.filter((n) => n === preferred), ...names.filter((n) => n !== preferred)]
    : [...names];

  for (const name of order) {
    const fn = providers[names.indexOf(name)];
    const text = await fn();
    if (text) {
      preferred = name;
      return text;
    }
  }
  return null;
}

// ── Grounding ───────────────────────────────────────────────────────────────

const GROUND_SYSTEM = `You locate ONE UI element in a screenshot of the user's screen.
Reply with ONE line of JSON and nothing else:
{"found":true,"name":"visible label","x":0.10,"y":0.20,"w":0.08,"h":0.03,"confidence":0.9}

x,y,w,h are FRACTIONS of the image: 0.0 is the left/top edge, 1.0 is the
right/bottom edge. x,y is the top-left corner of the element; w,h its size.
Example: a button at the far left of the top menu bar is around
x=0.01, y=0.02, w=0.04, h=0.03. Cover the whole clickable area, not just the
text. If the element is not visible, reply exactly {"found":false}.`;

/** Find one element on screen and return its pixel rectangle. */
export async function groundTarget(
  frame: ScreenFrame,
  target: string,
  timeoutMs = 25_000
): Promise<Rect | null> {
  const text = await visionCall(
    frame,
    GROUND_SYSTEM,
    `Screen is ${frame.width}×${frame.height} pixels. Find: "${target}"`,
    { json: true, maxTokens: 300, timeoutMs }
  );
  if (!text) return null;
  const j = parseJsonLoose(text);
  if (process.env.JARVIS_VISION_DEBUG) console.log("[vision/ground]", target, "→", text.slice(0, 300));
  if (!j || j.found === false) return null;

  // Models answer in one of three conventions even when told otherwise:
  //   fractions 0..1, Gemini's native 0..1000, or raw pixels — sometimes a
  //   MIX of them in one object. Normalise each field on its own so a correct
  //   location is not thrown away over a unit it chose unilaterally.
  const b = j.box ?? j.bbox ?? j.rect;
  const arr = Array.isArray(j.box_2d) ? j.box_2d : Array.isArray(b) ? b : null;

  let raw: { x: number; y: number; w: number; h: number } | null = null;
  if (b && typeof b === "object" && !Array.isArray(b)) {
    const o = b as Record<string, unknown>;
    const x = Number(o.x ?? o.left ?? o.xmin ?? o.x_min);
    const y = Number(o.y ?? o.top ?? o.ymin ?? o.y_min);
    const w = Number(o.w ?? o.width);
    const h = Number(o.h ?? o.height);
    const x2 = Number(o.x2 ?? o.xmax ?? o.x_max);
    const y2 = Number(o.y2 ?? o.ymax ?? o.y_max);
    if ([x, y].every(Number.isFinite)) {
      if ([w, h].every(Number.isFinite) && w > 0 && h > 0) raw = { x, y, w, h };
      else if ([x2, y2].every(Number.isFinite)) raw = { x, y, w: x2 - x, h: y2 - y };
    }
  } else if (arr && arr.length === 4) {
    const [y1, x1, y2, x2] = arr.map(Number);
    if ([y1, x1, y2, x2].every(Number.isFinite)) raw = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  } else {
    const x = Number(j.x ?? j.left);
    const y = Number(j.y ?? j.top);
    const w = Number(j.w ?? j.width);
    const h = Number(j.h ?? j.height);
    if ([x, y, w, h].every(Number.isFinite)) raw = { x, y, w, h };
  }

  if (!raw || !(raw.w > 0) || !(raw.h > 0)) return null;

  // A value > 1.5 cannot be a fraction; treat it as pixels of that axis.
  const frac = (v: number, size: number) => (Math.abs(v) <= 1.5 ? v : Math.min(1, v / size));
  const nx = Math.min(1, Math.max(0, frac(raw.x, frame.width)));
  const ny = Math.min(1, Math.max(0, frac(raw.y, frame.height)));
  const nw = Math.min(1, Math.max(0, frac(raw.w, frame.width)));
  const nh = Math.min(1, Math.max(0, frac(raw.h, frame.height)));

  const rect = {
    x: nx * frame.width,
    y: ny * frame.height,
    w: nw * frame.width,
    h: nh * frame.height,
    confidence: Number(j.confidence ?? 0.5),
    label: typeof j.name === "string" ? j.name : target,
  };

  // A model that hallucinates off-screen geometry is worse than no answer.
  if (rect.x < -8 || rect.y < -8) return null;
  if (rect.x + rect.w > frame.width + 12 || rect.y + rect.h > frame.height + 12) return null;
  if (rect.w < 4 || rect.h < 4) return null;
  return rect;
}

// ── Reading the screen ──────────────────────────────────────────────────────

export async function describeScreen(
  frame: ScreenFrame,
  question: string,
  timeoutMs = 20_000
): Promise<string | null> {
  return visionCall(
    frame,
    "You are JARVIS looking at the user's screen. Answer in at most 60 words. Be concrete about what is visible and what changed.",
    question,
    { maxTokens: 300, timeoutMs }
  );
}

// ── Planning a walkthrough ──────────────────────────────────────────────────

export async function planWalkthrough(
  frame: ScreenFrame,
  goal: string,
  timeoutMs = 30_000
): Promise<GuidePlan | null> {
  const text = await visionCall(
    frame,
    `You write short, precise walkthroughs for a non-expert who is looking at the screen in the image.
Return STRICT JSON only:
{"summary": "one line naming the app and the outcome",
 "steps": [{"instruction": "imperative sentence telling the user exactly what to click/type", "target": "the visible label of the control to point at, e.g. 'File menu' — empty string if the step has no on-screen target"}]}

Rules:
- Read the ACTUAL screen in the image: use the real labels, menus and fields you can see, not generic advice.
- 3 to 7 steps. One action per step. No preamble, no tips, no alternatives.
- If a step opens something new (a dialog, a menu), do not invent its contents — phrase that step as the action to open it.
- If the screen does not show the app the user asked about, still give the first steps for opening it, described by what is actually on screen.`,
    `Goal: ${goal}`,
    { json: true, maxTokens: 900, timeoutMs }
  );
  if (!text) return null;
  const j = parseJsonLoose(text);
  if (!j || !Array.isArray(j.steps)) return null;
  const steps = j.steps
    .map((s: any) => ({
      instruction: String(s?.instruction ?? "").trim(),
      target: String(s?.target ?? "").trim(),
    }))
    .filter((s: GuideStep) => s.instruction.length > 0)
    .slice(0, 7);
  if (!steps.length) return null;
  return { summary: String(j.summary ?? goal).trim(), steps };
}

// ── Deciding the next action ────────────────────────────────────────────────

export async function decideNextAction(
  frame: ScreenFrame,
  goal: string,
  history: string[],
  timeoutMs = 25_000
): Promise<NextAction | null> {
  const text = await visionCall(
    frame,
    `You are operating a Windows desktop for the user, one action at a time, by looking at the screen.
Return STRICT JSON only, one of:
{"action":"click","target":"the visible label of the control","note":"why"}
{"action":"type","text":"exact text to type","note":"why"}
{"action":"key","key":"ctrl+s","note":"why"}
{"action":"wait","note":"why"}
{"action":"done","note":"what was accomplished"}

Rules:
- Take the SMALLEST next step toward the goal. Never guess a control you cannot see.
- "target" must match a label visible in THIS screenshot.
- Use "type" only when a text field already has focus, otherwise click the field first.
- Use "key" for plain keyboard shortcuts that any app understands.
- When the goal is already achieved on screen, return "done".
- Never type destructive commands. Never close documents.`,
    `Goal: ${goal}\n\nAlready done:\n${history.length ? history.map((h, i) => `${i + 1}. ${h}`).join("\n") : "(nothing yet)"}`,
    { json: true, maxTokens: 350, timeoutMs }
  );
  if (!text) return null;
  const j = parseJsonLoose(text);
  if (!j || typeof j.action !== "string") return null;
  const note = typeof j.note === "string" ? j.note : undefined;
  switch (j.action) {
    case "click":
      return typeof j.target === "string" && j.target.trim()
        ? { action: "click", target: j.target.trim(), note }
        : null;
    case "type":
      return typeof j.text === "string" ? { action: "type", text: j.text, note } : null;
    case "key":
      return typeof j.key === "string" && j.key.trim()
        ? { action: "key", key: j.key.trim(), note }
        : null;
    case "wait":
      return { action: "wait", note };
    case "done":
      return { action: "done", note };
    default:
      return null;
  }
}
