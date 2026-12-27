// Process-wide inference and perception counters for zero-cost routing.
// They make local-first behavior observable: text calls, vision calls (none),
// captured frames, uploaded frames (none), tokens and rate-limit events.

export interface ModelTelemetrySnapshot {
  textCalls: number;
  visionCalls: number;
  framesCaptured: number;
  framesUploaded: number;
  tokens: number;
  rateLimitEvents: number;
  providerFailures: number;
  localFallbacks: number;
  lastRateLimitModel?: string;
  lastRateLimitAt?: number;
}

const g = globalThis as unknown as { __jarvisModelTelemetry?: ModelTelemetrySnapshot };
if (!g.__jarvisModelTelemetry) {
  g.__jarvisModelTelemetry = {
    textCalls: 0,
    visionCalls: 0,
    framesCaptured: 0,
    framesUploaded: 0,
    tokens: 0,
    rateLimitEvents: 0,
    providerFailures: 0,
    localFallbacks: 0,
  };
}

const counters = g.__jarvisModelTelemetry;

export function recordTextCall(): void {
  counters.textCalls += 1;
}
export function recordVisionCall(): void {
  counters.visionCalls += 1;
}
export function recordFrameCaptured(): void {
  counters.framesCaptured += 1;
}
export function recordFrameUploaded(): void {
  counters.framesUploaded += 1;
}
export function recordTokens(tokens: number): void {
  if (Number.isFinite(tokens) && tokens > 0) counters.tokens += Math.round(tokens);
}
export function recordRateLimit(model: string): void {
  counters.rateLimitEvents += 1;
  counters.lastRateLimitModel = model;
  counters.lastRateLimitAt = Date.now();
}
export function recordProviderFailure(): void {
  counters.providerFailures += 1;
}
export function recordLocalFallback(): void {
  counters.localFallbacks += 1;
}
export function getModelTelemetry(): ModelTelemetrySnapshot {
  return { ...counters };
}
export function resetModelTelemetryForTests(): void {
  counters.textCalls = 0;
  counters.visionCalls = 0;
  counters.framesCaptured = 0;
  counters.framesUploaded = 0;
  counters.tokens = 0;
  counters.rateLimitEvents = 0;
  counters.providerFailures = 0;
  counters.localFallbacks = 0;
  delete counters.lastRateLimitModel;
  delete counters.lastRateLimitAt;
}
