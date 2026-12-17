// Jarvis Cortex — Capability-Aware, Strictly Zero-Cost Adaptive Model Router.
//
// Replaces blind sequential provider fallback with a capability registry,
// observed latency & success-rate tracking, and circuit breakers.
// Enforces a strict ₹0 / $0 policy: only verified free-tier providers and
// `:free` OpenRouter models are eligible; unknown pricing fails closed.

export type FreeProvider = "groq" | "gemini" | "nvidia" | "openrouter";

export interface ModelCapability {
  provider: FreeProvider;
  model: string;
  freeVerified: boolean;
  supportsText: boolean;
  supportsVision: boolean;
  supportsAudio: boolean;
  supportsStreaming: boolean;
  supportsTools: boolean;
  supportsStructuredJson: boolean;
  contextWindow: number;
  // Runtime telemetry
  avgLatencyMs: number;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  circuitOpenUntil: number;
  lastStatus: number | "ok" | "empty" | "error" | null;
}

export type TaskRequirement = {
  needsVision?: boolean;
  needsAudio?: boolean;
  needsTools?: boolean;
  needsStructuredJson?: boolean;
  preferLowLatency?: boolean;
};

const REGISTRY: ModelCapability[] = [
  {
    provider: "groq",
    model: "qwen/qwen3.8-27b",
    freeVerified: true,
    supportsText: true,
    supportsVision: false,
    supportsAudio: false,
    supportsStreaming: true,
    supportsTools: true,
    supportsStructuredJson: true,
    contextWindow: 32768,
    avgLatencyMs: 350,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
  {
    provider: "groq",
    model: "openai/gpt-oss-120b",
    freeVerified: true,
    supportsText: true,
    supportsVision: false,
    supportsAudio: false,
    supportsStreaming: true,
    supportsTools: true,
    supportsStructuredJson: true,
    contextWindow: 131072,
    avgLatencyMs: 750,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
  {
    provider: "gemini",
    model: "gemini-2.5-flash",
    freeVerified: true,
    supportsText: true,
    supportsVision: true,
    supportsAudio: true,
    supportsStreaming: true,
    supportsTools: true,
    supportsStructuredJson: true,
    contextWindow: 1048576,
    avgLatencyMs: 900,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
  {
    provider: "nvidia",
    model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    freeVerified: true,
    supportsText: true,
    supportsVision: true,
    supportsAudio: false,
    supportsStreaming: true,
    supportsTools: false,
    supportsStructuredJson: true,
    contextWindow: 32768,
    avgLatencyMs: 1400,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
  {
    provider: "openrouter",
    model: "nvidia/nemotron-3.5-super-vl:free",
    freeVerified: true,
    supportsText: true,
    supportsVision: true,
    supportsAudio: false,
    supportsStreaming: true,
    supportsTools: false,
    supportsStructuredJson: true,
    contextWindow: 32768,
    avgLatencyMs: 2400,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
  {
    provider: "openrouter",
    model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    freeVerified: true,
    supportsText: true,
    supportsVision: true,
    supportsAudio: false,
    supportsStreaming: true,
    supportsTools: false,
    supportsStructuredJson: true,
    contextWindow: 32768,
    avgLatencyMs: 1800,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
  {
    provider: "openrouter",
    model: "google/gemma-4-31b-it:free",
    freeVerified: true,
    supportsText: true,
    supportsVision: true,
    supportsAudio: false,
    supportsStreaming: true,
    supportsTools: false,
    supportsStructuredJson: true,
    contextWindow: 32768,
    avgLatencyMs: 1500,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
  {
    provider: "openrouter",
    model: "google/gemma-4-26b-a4b-it:free",
    freeVerified: true,
    supportsText: true,
    supportsVision: true,
    supportsAudio: false,
    supportsStreaming: true,
    supportsTools: false,
    supportsStructuredJson: true,
    contextWindow: 32768,
    avgLatencyMs: 1300,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    circuitOpenUntil: 0,
    lastStatus: null,
  },
];

function providerKeyConfigured(provider: FreeProvider): boolean {
  const map: Record<FreeProvider, string | undefined> = {
    groq: process.env.GROQ_API_KEY,
    gemini: process.env.GEMINI_API_KEY,
    nvidia: process.env.NVIDIA_API_KEY,
    openrouter: process.env.OPENROUTER_API_KEY,
  };
  const val = (map[provider] ?? "").trim();
  return Boolean(val && val !== "your-api-key-here");
}

/** Fail-closed check: never allow a non-free OpenRouter model or unverified entry. */
export function isStrictlyFreeModel(provider: FreeProvider, model: string): boolean {
  if (provider === "openrouter") {
    return model.endsWith(":free");
  }
  return REGISTRY.some((m) => m.provider === provider && m.model === model && m.freeVerified);
}

/** Select ranked candidate models matching task requirements, health, and latency. */
export function selectModels(req: TaskRequirement = {}): ModelCapability[] {
  const now = Date.now();
  const candidates = REGISTRY.filter((m) => {
    if (!m.freeVerified || !isStrictlyFreeModel(m.provider, m.model)) return false;
    if (!providerKeyConfigured(m.provider)) return false;
    if (m.circuitOpenUntil > now) return false;
    if (req.needsVision && !m.supportsVision) return false;
    if (req.needsAudio && !m.supportsAudio) return false;
    if (req.needsTools && !m.supportsTools) return false;
    if (req.needsStructuredJson && !m.supportsStructuredJson) return false;
    return true;
  });

  return candidates.sort((a, b) => {
    const totalA = a.successes + a.failures;
    const totalB = b.successes + b.failures;
    const rateA = totalA > 0 ? a.successes / totalA : 0.8;
    const rateB = totalB > 0 ? b.successes / totalB : 0.8;

    const scoreA = rateA * 100 - (req.preferLowLatency ? a.avgLatencyMs / 40 : a.avgLatencyMs / 100);
    const scoreB = rateB * 100 - (req.preferLowLatency ? b.avgLatencyMs / 40 : b.avgLatencyMs / 100);
    return scoreB - scoreA;
  });
}

export function recordModelOutcome(
  provider: FreeProvider,
  model: string,
  outcome: { ok: boolean; latencyMs: number; status: ModelCapability["lastStatus"] }
): void {
  const entry = REGISTRY.find((m) => m.provider === provider && m.model === model);
  if (!entry) return;
  entry.lastStatus = outcome.status;
  if (outcome.ok) {
    entry.successes += 1;
    entry.consecutiveFailures = 0;
    entry.circuitOpenUntil = 0;
    entry.avgLatencyMs = Math.round(entry.avgLatencyMs * 0.7 + outcome.latencyMs * 0.3);
  } else {
    entry.failures += 1;
    entry.consecutiveFailures += 1;
    // Open circuit on 401/403 (bad key) or 404 (dead model) or repeated 429s
    if (outcome.status === 401 || outcome.status === 403 || outcome.status === 404) {
      entry.circuitOpenUntil = Date.now() + 5 * 60_000;
    } else if (outcome.status === 429) {
      entry.circuitOpenUntil = Date.now() + Math.min(60_000, 10_000 * entry.consecutiveFailures);
    } else if (entry.consecutiveFailures >= 3) {
      entry.circuitOpenUntil = Date.now() + 30_000;
    }
  }
}

export function isModelHealthy(provider: FreeProvider, model: string): boolean {
  const entry = REGISTRY.find((m) => m.provider === provider && m.model === model);
  if (!entry) return true;
  return entry.circuitOpenUntil <= Date.now();
}

const gCortex = globalThis as unknown as { __jarvisOutboundReqs?: number };
export function recordOutboundRequest(): void {
  gCortex.__jarvisOutboundReqs = (gCortex.__jarvisOutboundReqs ?? 0) + 1;
}
export function getOutboundRequestCount(): number {
  return gCortex.__jarvisOutboundReqs ?? 0;
}

export function getCortexHealth() {
  const now = Date.now();
  return REGISTRY.map((m) => ({
    provider: m.provider,
    model: m.model,
    configured: providerKeyConfigured(m.provider),
    healthy: m.circuitOpenUntil <= now,
    avgLatencyMs: m.avgLatencyMs,
    successes: m.successes,
    failures: m.failures,
    lastStatus: m.lastStatus,
  }));
}
