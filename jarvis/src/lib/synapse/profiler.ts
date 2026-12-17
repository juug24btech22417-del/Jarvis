// Performance Profiler for JARVIS Synapse.
// Records correlation-tracked latencies across pipeline stages and computes P50 / P95 / P99.

export type MetricStage =
  | "reflex"
  | "intent"
  | "capture"
  | "uia_lookup"
  | "model_ttft"
  | "action_dispatch"
  | "verification"
  | "cancellation"
  | "task_total";

interface MetricSample {
  stage: MetricStage;
  ms: number;
  correlationId?: string;
  at: number;
}

const MAX_SAMPLES_PER_STAGE = 200;

const g = globalThis as unknown as {
  __jarvisProfilerSamples?: Map<MetricStage, MetricSample[]>;
};
if (!g.__jarvisProfilerSamples) g.__jarvisProfilerSamples = new Map();
const store = g.__jarvisProfilerSamples;

export function recordLatency(stage: MetricStage, ms: number, correlationId?: string): void {
  const arr = store.get(stage) ?? [];
  arr.push({ stage, ms: Number(ms.toFixed(2)), correlationId, at: Date.now() });
  if (arr.length > MAX_SAMPLES_PER_STAGE) arr.shift();
  store.set(stage, arr);
}

export async function measureStage<T>(
  stage: MetricStage,
  fn: () => Promise<T>,
  correlationId?: string
): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    recordLatency(stage, performance.now() - t0, correlationId);
  }
}

export function getStageStats(stage: MetricStage) {
  const arr = (store.get(stage) ?? []).map((s) => s.ms).sort((a, b) => a - b);
  if (!arr.length) return { count: 0, p50: 0, p95: 0, p99: 0, min: 0, max: 0 };
  const pct = (p: number) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
  return {
    count: arr.length,
    min: arr[0],
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    max: arr[arr.length - 1],
  };
}

export function getAllProfilerStats() {
  const mem = process.memoryUsage();
  const stages: Record<string, ReturnType<typeof getStageStats>> = {};
  for (const stage of store.keys()) {
    stages[stage] = getStageStats(stage);
  }
  return {
    stages,
    memoryMb: {
      rss: Math.round(mem.rss / 1024 / 1024),
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
    },
  };
}
