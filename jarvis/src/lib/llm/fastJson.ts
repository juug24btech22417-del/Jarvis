import { isModelHealthy, recordModelOutcome, recordOutboundRequest, type FreeProvider } from "@/lib/synapse/cortex";
import { redactSecrets } from "@/lib/synapse/privacy";

// Shared fast JSON-LLM helper for JARVIS's feature routes.
//
// Why this exists: routes used to call providers SEQUENTIALLY —
// a dead first hop meant every request paid its full timeout before the
// working provider was even attempted. This helper races providers in
// PARALLEL and returns the first valid JSON.
//
// Provider status (2026-10):
//   Gemini: gemini-2.5-flash — live but free-tier quota limited (429)
//   Gemini: gemini-3.5-flash-lite / 3.6 alias — dead (400/503)
//   Groq:   qwen/qwen3.8-27b — works in TEXT mode with /no_think (~250ms)
//           openai/gpt-oss-120b / 20b — slower reasoners, kept as fallback
//   NVIDIA: nvapi key expired (410)
//   OpenRouter: free tier — separate account-wide quota, slower but reliable;
//               the safety net when both above are throttled

// Model IDs verified live Oct 2026. GEMINI_JSON_MODEL can override the first
// entry; every model in the list is tried before the provider is abandoned.
const GEMINI_MODELS = [
  process.env.GEMINI_JSON_MODEL,
  "gemini-2.5-flash",
  "gemini-flash-latest",
].filter(Boolean) as string[];

// Groq models, fastest first.
const GROQ_MODELS = [
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
];

// ── Why a request failed ────────────────────────────────────────────────────
// `callJsonLlm` resolves null when nothing worked, which used to reach the user
// as "try again in a moment" whether the cause was an exhausted quota, a dead
// model id or a network fault. The statuses below record what each provider
// actually answered so the reply can name the real reason.
type ProviderStatus = number | "ok" | "empty" | "error";
const providerStatus: Record<string, ProviderStatus> = {};

function noteStatus(provider: string, status: ProviderStatus, model = "", latencyMs = 400): void {
  providerStatus[provider] = status;
  if (model && (provider === "groq" || provider === "gemini" || provider === "nvidia" || provider === "openrouter")) {
    recordModelOutcome(provider as FreeProvider, model, {
      ok: status === "ok",
      latencyMs,
      status,
    });
  }
}

/** One line describing the last failure, in plain language. */
export function llmStatusSummary(): string {
  const parts: string[] = [];
  for (const [provider, status] of Object.entries(providerStatus)) {
    const label = provider[0].toUpperCase() + provider.slice(1);
    if (status === 429) parts.push(`${label} is rate-limited (HTTP 429)`);
    else if (status === "ok") parts.push(`${label} answered`);
    else if (status === "empty") parts.push(`${label} returned nothing`);
    else if (status === "error") parts.push(`${label} is unreachable`);
    else parts.push(`${label} refused the request (HTTP ${status})`);
  }
  return parts.length ? parts.join("; ") : "no language-model key is configured";
}

/**
 * A sentence a caller can put straight into a reply: what could not be done,
 * why, and that nothing on the machine was touched.
 */
export function llmFailureMessage(action: string): string {
  return `I couldn't ${action} — every language model I tried refused or timed out (${llmStatusSummary()}). Nothing was changed on your machine. Try again in a minute.`;
}

export interface JsonLlmOptions {
  /** System instruction describing the required JSON shape. */
  system: string;
  /** User payload to analyse. */
  user: string;
  maxTokens?: number;
  temperature?: number;
  /** Per-provider abort ceiling. Defaults to 10s. */
  timeoutMs?: number;
  /** Label used in console warnings. */
  label?: string;
}

/**
 * Best-effort repair for a JSON object cut off mid-generation: closes an open
 * string, drops a dangling separator and balances any unclosed braces. Small
 * max-token budgets occasionally truncate the model's reply, and without this
 * the whole (otherwise usable) response would be discarded.
 */
function repairTruncatedJson(s: string): string | null {
  let inStr = false;
  let esc = false;
  const stack: string[] = [];
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    out += c;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{" || c === "[") stack.push(c);
    else if (c === "}" || c === "]") stack.pop();
  }
  if (inStr) out += '"';
  out = out.replace(/[,:\s]+$/, "");
  while (stack.length) out += stack.pop() === "{" ? "}" : "]";
  return out;
}

/** Extract the first JSON object from a possibly-fenced LLM response. */
export function parseJsonLoose<T = Record<string, unknown>>(text: string): T | null {
  if (!text) return null;
  // Strip think tags that qwen may emit even with /no_think
  const noThink = text.replace(/ thinking[\s\S]*?<\/think>/gi, "").trim();
  const cleaned = noThink.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  if (start === -1) return null;

  const end = cleaned.lastIndexOf("}");
  if (end > start) {
    try {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    } catch {
      // fall through to the truncation repair below
    }
  }

  const repaired = repairTruncatedJson(cleaned.slice(start));
  if (!repaired) return null;
  try {
    return JSON.parse(repaired) as T;
  } catch {
    return null;
  }
}

async function tryGeminiJson(opts: JsonLlmOptions): Promise<string | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key.trim() === "" || key === "your-api-key-here") return null;

  for (const model of GEMINI_MODELS) {
    if (!isModelHealthy("gemini", model)) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10000);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: opts.system }] },
            generationConfig: {
              responseMimeType: "application/json",
              temperature: opts.temperature ?? 0.3,
              maxOutputTokens: opts.maxTokens ?? 900,
              thinkingConfig: { thinkingBudget: 0 },
            },
            contents: [{ role: "user", parts: [{ text: opts.user }] }],
          }),
        }
      );
      if (!res.ok) {
        clearTimeout(timer);
        // 400 = invalid model, 404 = gone, 429 = quota exhausted, 503 =
        // temporarily unavailable — all mean "try the next model", never
        // "give up", because the caller races providers and needs a winner.
        if ([400, 404, 429, 503].includes(res.status)) {
          noteStatus("gemini", res.status);
          console.warn(`[fastJson] Gemini ${model} HTTP ${res.status} — trying next model`);
          continue;
        }
        noteStatus("gemini", res.status);
        console.warn(`[fastJson] Gemini ${model} HTTP ${res.status}`);
        return null;
      }
      const data = await res.json();
      const raw: string | undefined = data?.candidates?.[0]?.content?.parts
        ?.map((p: { text?: string }) => p.text ?? "")
        .join("");
      clearTimeout(timer);
      if (raw && raw.trim()) {
        noteStatus("gemini", "ok");
        return raw;
      }
      noteStatus("gemini", "empty");
      return null;
    } catch (e: unknown) {
      noteStatus("gemini", "error");
      console.warn(`[fastJson] Gemini ${model} failed:`, (e as Error)?.name ?? (e as Error)?.message);
      clearTimeout(timer);
    }
  }
  return null;
}

async function tryGroqJson(opts: JsonLlmOptions): Promise<string | null> {
  const key = process.env.GROQ_API_KEY;
  if (!key || key.trim() === "" || key === "your-api-key-here") return null;

  // /no_think disables qwen3's chain-of-thought (~20x faster); JSON is
  // extracted from free text with parseJsonLoose. Each model gets its own
  // deadline so one dead id cannot consume the whole budget.
  for (const model of GROQ_MODELS) {
    if (!isModelHealthy("groq", model)) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10000);
    const t0 = performance.now();
    try {
      recordOutboundRequest();
      const isGptOss = model.includes("gpt-oss");
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: opts.temperature ?? 0.2,
          max_tokens: opts.maxTokens ?? 900,
          ...(isGptOss ? { response_format: { type: "json_object" }, reasoning_effort: "low" } : {}),
          messages: [
            { role: "user", content: isGptOss ? `${opts.system}\n\n${opts.user}` : `/no_think\n${opts.system}\n\n${opts.user}` },
          ],
        }),
      });
      const lat = Math.round(performance.now() - t0);
      if (!res.ok) {
        noteStatus("groq", res.status, model, lat);
        console.warn(`[fastJson] Groq ${model} HTTP ${res.status} — trying next model`);
        continue;
      }
      const data = await res.json();
      const raw: string | undefined = data?.choices?.[0]?.message?.content;
      if (!raw || !raw.trim()) continue;
      const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
      if (cleaned) {
        noteStatus("groq", "ok", model, lat);
        return cleaned;
      }
      noteStatus("groq", "empty", model, lat);
    } catch (e: unknown) {
      noteStatus("groq", "error", model, Math.round(performance.now() - t0));
      console.warn(`[fastJson] Groq ${model} failed:`, (e as Error)?.name ?? (e as Error)?.message);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * Free OpenRouter models, fastest first.
 *
 * Why this provider matters: Gemini's free quota is routinely exhausted (429)
 * and Groq rate-limits PER MODEL — qwen at 7k input tokens/min, gpt-oss-120b at
 * 8k tokens/min. A single ~4k-token prompt therefore exhausts a model's minute
 * after one or two calls, and the agent then has no model to think with. These
 * models sit on a separate account-wide quota, so they keep the app alive when
 * both primary providers are throttled.
 * Verified returning clean JSON (all four, Oct 2026).
 */
const OPENROUTER_MODELS = [
  process.env.OPENROUTER_JSON_MODEL,
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "google/gemma-4-26b-a4b-it:free",
  "google/gemma-4-31b-it:free",
].filter(Boolean) as string[];

async function tryOpenRouterJson(opts: JsonLlmOptions): Promise<string | null> {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key || key.trim() === "" || key === "your-api-key-here") return null;

  // These are slower than Groq (a few seconds), so they only ever win the race
  // when the fast providers are throttled — which is exactly the case they
  // exist for. /no_think suppresses the reasoning preamble the way it does for
  // Groq's qwen, so parseJsonLoose gets a bare object.
  for (const model of OPENROUTER_MODELS) {
    if (!isModelHealthy("openrouter", model)) continue;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(opts.timeoutMs ?? 10000, 15000));
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
          // OpenRouter uses these for attribution; harmless and recommended.
          "HTTP-Referer": "http://localhost:3000",
          "X-Title": "JARVIS",
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: opts.temperature ?? 0.2,
          max_tokens: opts.maxTokens ?? 900,
          messages: [
            { role: "user", content: `/no_think\n${opts.system}\n\n${opts.user}` },
          ],
        }),
      });
      if (!res.ok) {
        noteStatus("openrouter", res.status);
        console.warn(`[fastJson] OpenRouter ${model} HTTP ${res.status} — trying next model`);
        continue;
      }
      const data = await res.json();
      const raw: string | undefined = data?.choices?.[0]?.message?.content;
      if (!raw || !raw.trim()) continue;
      const cleaned = raw.replace(/<\/?think>/gi, "").trim();
      if (cleaned) {
        noteStatus("openrouter", "ok");
        return cleaned;
      }
      noteStatus("openrouter", "empty");
    } catch (e: unknown) {
      noteStatus("openrouter", "error");
      console.warn(`[fastJson] OpenRouter ${model} failed:`, (e as Error)?.name ?? (e as Error)?.message);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * Race the configured providers and return the first parseable JSON object.
 * Resolves `null` (never throws) when every provider fails, so callers can
 * serve their deterministic fallback immediately.
 */
/**
 * Quota-aware hedged model execution:
 *  1. Try primary healthy provider (Groq) first — saves 2x-3x free-tier API calls.
 *  2. Only launch backup providers (Gemini / OpenRouter) if primary fails OR
 *     exceeds 1,400ms (delayed hedge).
 */
export async function callJsonLlm<T = Record<string, unknown>>(
  opts: JsonLlmOptions
): Promise<T | null> {
  const safeOpts: JsonLlmOptions = {
    ...opts,
    user: redactSecrets(opts.user),
  };
  const label = safeOpts.label ?? "fastJson";

  // Try primary fast provider (Groq) first to conserve free-tier quotas
  const groqRaw = await Promise.race([
    tryGroqJson(safeOpts).then((raw) => ({ kind: "groq" as const, raw })),
    new Promise<{ kind: "timeout"; raw: null }>((r) => setTimeout(() => r({ kind: "timeout", raw: null }), 1600)),
  ]);
  if (groqRaw.kind === "groq" && groqRaw.raw) {
    const parsed = parseJsonLoose<T>(groqRaw.raw);
    if (parsed) return parsed;
  }

  // Primary failed or slow: try healthy backups
  const attempts: Array<Promise<string | null>> = [
    tryGeminiJson(safeOpts),
    tryOpenRouterJson(safeOpts),
  ];
  try {
    const first = await new Promise<T>((resolve, reject) => {
      let pending = attempts.length;
      let done = false;
      for (const p of attempts) {
        p.then((raw) => {
          if (done) return;
          const parsed = raw ? parseJsonLoose<T>(raw) : null;
          if (parsed) {
            done = true;
            resolve(parsed);
            return;
          }
          if (--pending === 0) reject(new Error(`${label}: no provider returned valid JSON`));
        }).catch(() => {
          if (!done && --pending === 0) reject(new Error(`${label}: all providers failed`));
        });
      }
    });
    return first;
  } catch (e) {
    console.warn(`[fastJson] ${label} —`, (e as Error)?.message);
    return null;
  }
}
