// Unified Free-Model SSE Token Streamer for JARVIS Synapse.
// Connects real provider token streams (Groq / OpenRouter :free) directly
// into `dispatchStreamedActions` so the first valid action executes before
// the model finishes generating the rest of the plan.

import { isModelHealthy, recordModelOutcome, recordOutboundRequest, type FreeProvider } from "./cortex";
import { redactSecrets } from "./privacy";

export interface StreamOptions {
  system: string;
  user: string;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onFirstToken?: (ttftMs: number) => void;
}

async function* readSseDeltas(
  res: Response,
  t0: number,
  onFirstToken?: (ttftMs: number) => void
): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let first = true;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const j = JSON.parse(data);
        const delta = j?.choices?.[0]?.delta?.content;
        if (typeof delta === "string" && delta.length > 0) {
          if (first) {
            first = false;
            onFirstToken?.(Number((performance.now() - t0).toFixed(2)));
          }
          yield delta;
        }
      } catch {
        // ignore partial SSE line
      }
    }
  }
}

/**
 * Stream tokens from the healthiest free provider (Groq first, OpenRouter :free fallback).
 */
export async function* streamFreeModelTokens(opts: StreamOptions): AsyncGenerator<string> {
  const safeUser = redactSecrets(opts.user);
  const candidates: Array<{ provider: FreeProvider; url: string; key: string | undefined; model: string }> = [
    {
      provider: "groq",
      url: "https://api.groq.com/openai/v1/chat/completions",
      key: process.env.GROQ_API_KEY,
      model: "qwen/qwen3.8-27b",
    },
    {
      provider: "openrouter",
      url: "https://openrouter.ai/api/v1/chat/completions",
      key: process.env.OPENROUTER_API_KEY,
      model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    },
  ];

  for (const c of candidates) {
    if (!c.key || !c.key.trim() || c.key === "your-api-key-here") continue;
    if (!isModelHealthy(c.provider, c.model)) continue;

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20_000);
    const t0 = performance.now();

    try {
      recordOutboundRequest();
      const res = await fetch(c.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${c.key}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: c.model,
          stream: true,
          temperature: opts.temperature ?? 0.1,
          max_tokens: opts.maxTokens ?? 900,
          messages: [
            { role: "user", content: `/no_think\n${opts.system}\n\n${safeUser}` },
          ],
        }),
      });

      if (!res.ok) {
        recordModelOutcome(c.provider, c.model, {
          ok: false,
          latencyMs: Math.round(performance.now() - t0),
          status: res.status,
        });
        continue;
      }

      let yielded = false;
      for await (const tok of readSseDeltas(res, t0, opts.onFirstToken)) {
        yielded = true;
        yield tok;
      }
      recordModelOutcome(c.provider, c.model, {
        ok: yielded,
        latencyMs: Math.round(performance.now() - t0),
        status: yielded ? "ok" : "empty",
      });
      if (yielded) return;
    } catch {
      recordModelOutcome(c.provider, c.model, {
        ok: false,
        latencyMs: Math.round(performance.now() - t0),
        status: "error",
      });
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }
}
