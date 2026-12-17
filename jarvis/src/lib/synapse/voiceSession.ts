// Streaming Voice, Barge-In, Echo Suppression & Act-While-Listening for JARVIS Synapse.
//
// Coordinates partial transcript stabilization, safe speculative prewarming
// (never destructive actions on incomplete speech), mid-sentence correction
// handling ("Open Chrome... actually Edge"), and TTS barge-in.

import { getDesktopContext } from "@/lib/computer/desktop";
import { emitSessionEvent, interruptAndSteer } from "./session";
import { getWorldModel } from "./worldModel";

const g = globalThis as unknown as {
  __jarvisTtsSpeaking?: boolean;
  __jarvisTtsEndedAt?: number;
  __jarvisSpeculationCache?: Map<string, { prefix: string; prefetchedAt: number }>;
};
if (!g.__jarvisSpeculationCache) g.__jarvisSpeculationCache = new Map();

export function setTtsSpeaking(speaking: boolean): void {
  g.__jarvisTtsSpeaking = speaking;
  if (!speaking) g.__jarvisTtsEndedAt = Date.now();
}

/** True while Jarvis is speaking or within a 300ms acoustic tail window. */
export function isTtsActiveOrEchoWindow(): boolean {
  if (g.__jarvisTtsSpeaking) return true;
  return Boolean(g.__jarvisTtsEndedAt && Date.now() - g.__jarvisTtsEndedAt < 300);
}

/**
 * Act While Listening: safely prewarm read-only context when a partial
 * transcript shows a stable intent prefix, and cancel/drop stale prewarming
 * if the user corrects themselves mid-sentence.
 */
export async function handlePartialTranscript(
  sessionId: string,
  partialText: string
): Promise<{ prewarmed: boolean; corrected: boolean; note?: string }> {
  const t = (partialText || "").trim();
  if (!t || t.length < 8) return { prewarmed: false, corrected: false };

  emitSessionEvent(sessionId, "speech.partial", { text: t });

  const prev = g.__jarvisSpeculationCache!.get(sessionId);
  const corrected = /\b(actually|no wait|instead|never ?mind|sorry)\b/i.test(t);
  if (corrected) {
    g.__jarvisSpeculationCache!.delete(sessionId);
    return { prewarmed: false, corrected: true, note: "Speculative context cleared due to user correction." };
  }

  // Only prewarm once per ~2s for a stable prefix
  if (prev && Date.now() - prev.prefetchedAt < 2000) {
    return { prewarmed: false, corrected: false };
  }

  // Safe, reversible read-only prewarming: refresh desktop context into WorldModel
  if (/\b(open|vs ?code|chrome|edge|notepad|error|fix|this|window|file)\b/i.test(t)) {
    const ctx = await getDesktopContext();
    if (ctx) getWorldModel().updateFromContext(ctx);
    g.__jarvisSpeculationCache!.set(sessionId, { prefix: t, prefetchedAt: Date.now() });
    return { prewarmed: true, corrected: false, note: "Prefetched live desktop context." };
  }

  return { prewarmed: false, corrected: false };
}

/** Handle user speaking while Jarvis is speaking or executing. */
export function handleBargeIn(sessionId: string, utterance: string) {
  setTtsSpeaking(false);
  return interruptAndSteer(sessionId, utterance, { cancelActive: true });
}
