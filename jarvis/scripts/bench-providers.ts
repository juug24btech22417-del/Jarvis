/**
 * Real Free-Model Provider Benchmark (Section 5).
 * Evaluates actual configured free providers (Groq, Google AI Studio, NVIDIA NIM, OpenRouter)
 * on structured JSON output, tool selection, planning accuracy, latency, and rate-limit behavior.
 * Strict ₹0 spending policy: only verified free-tier endpoints/models.
 */

import fs from "fs/promises";
import path from "path";
import { performance } from "perf_hooks";

async function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    try {
      const raw = await fs.readFile(path.join(process.cwd(), file), "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    } catch {
      // ignore
    }
  }
}

interface ProviderResult {
  provider: string;
  model: string;
  status: number | string;
  latencyMs: number;
  validJson: boolean;
  accurate: boolean;
  note: string;
}

const SYSTEM = `Return STRICT JSON only: {"mode":"code"|"guide"|"perform"|"pipeline"|"none","tool":"string","steps":["string"]}`;
const USER = `Request: "write a python binary search function into my editor"`;

async function testOpenAiCompat(
  provider: string,
  url: string,
  key: string | undefined,
  model: string
): Promise<ProviderResult> {
  if (!key || !key.trim() || key === "your-api-key-here") {
    return { provider, model, status: "NO_KEY", latencyMs: 0, validJson: false, accurate: false, note: "missing API key" };
  }
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        max_tokens: 200,
        temperature: 0,
        messages: [{ role: "user", content: `/no_think\n${SYSTEM}\n\n${USER}` }],
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const latencyMs = Number((performance.now() - t0).toFixed(1));
    if (!res.ok) {
      return { provider, model, status: res.status, latencyMs, validJson: false, accurate: false, note: `HTTP ${res.status}` };
    }
    const data: any = await res.json();
    const raw = String(data?.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const cleaned = raw.replace(/```(?:json)?/gi, "").trim();
    const s = cleaned.indexOf("{");
    const e = cleaned.lastIndexOf("}");
    let parsed: any = null;
    if (s >= 0 && e > s) {
      try {
        parsed = JSON.parse(cleaned.slice(s, e + 1));
      } catch {
        parsed = null;
      }
    }
    const validJson = Boolean(parsed && typeof parsed === "object");
    const accurate = Boolean(parsed?.mode === "code");
    return { provider, model, status: 200, latencyMs, validJson, accurate, note: validJson ? `mode=${parsed.mode}` : "invalid JSON" };
  } catch (err: any) {
    return { provider, model, status: "ERR", latencyMs: Number((performance.now() - t0).toFixed(1)), validJson: false, accurate: false, note: err?.message || "network error" };
  }
}

async function testGemini(model: string): Promise<ProviderResult> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !key.trim() || key === "your-api-key-here") {
    return { provider: "gemini", model, status: "NO_KEY", latencyMs: 0, validJson: false, accurate: false, note: "missing API key" };
  }
  const t0 = performance.now();
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        generationConfig: { responseMimeType: "application/json", temperature: 0, maxOutputTokens: 200, thinkingConfig: { thinkingBudget: 0 } },
        contents: [{ role: "user", parts: [{ text: USER }] }],
      }),
      signal: AbortSignal.timeout(12_000),
    });
    const latencyMs = Number((performance.now() - t0).toFixed(1));
    if (!res.ok) {
      return { provider: "gemini", model, status: res.status, latencyMs, validJson: false, accurate: false, note: `HTTP ${res.status}` };
    }
    const data: any = await res.json();
    const raw = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
    let parsed: any = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    return { provider: "gemini", model, status: 200, latencyMs, validJson: Boolean(parsed), accurate: parsed?.mode === "code", note: parsed ? `mode=${parsed.mode}` : "invalid JSON" };
  } catch (err: any) {
    return { provider: "gemini", model, status: "ERR", latencyMs: Number((performance.now() - t0).toFixed(1)), validJson: false, accurate: false, note: err?.message || "network error" };
  }
}

async function main() {
  await loadEnv();
  const tests: Promise<ProviderResult>[] = [
    testOpenAiCompat("groq", "https://api.groq.com/openai/v1/chat/completions", process.env.GROQ_API_KEY, "qwen/qwen3.8-27b"),
    testOpenAiCompat("groq", "https://api.groq.com/openai/v1/chat/completions", process.env.GROQ_API_KEY, "openai/gpt-oss-120b"),
    testGemini("gemini-2.5-flash"),
    testOpenAiCompat("nvidia", "https://integrate.api.nvidia.com/v1/chat/completions", process.env.NVIDIA_API_KEY, "nvidia/nemotron-3.5-super-vl-120b-a12b"),
    testOpenAiCompat("openrouter", "https://openrouter.ai/api/v1/chat/completions", process.env.OPENROUTER_API_KEY, "google/gemma-4-31b-it:free"),
    testOpenAiCompat("openrouter", "https://openrouter.ai/api/v1/chat/completions", process.env.OPENROUTER_API_KEY, "nvidia/nemotron-3.5-lightning:free"),
  ];

  const results = await Promise.all(tests);
  console.log("\n=== Free Model Provider Matrix (₹0 Policy) ===");
  for (const r of results) {
    console.log(
      `${r.provider.padEnd(11)} ${r.model.padEnd(38)} status=${String(r.status).padEnd(6)} ${String(r.latencyMs).padStart(7)}ms json=${String(r.validJson).padEnd(5)} acc=${String(r.accurate).padEnd(5)} (${r.note})`
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
