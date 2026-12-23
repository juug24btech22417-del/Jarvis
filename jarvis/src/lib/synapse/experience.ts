// Experience Memory & Statistical Strategy Ranking for JARVIS Synapse.
//
// Logs verified execution outcomes (never secrets/passwords/private frames)
// and computes statistical rankings so JARVIS learns which strategy
// (reflex, uia, playwright, native_api, vision) works best per app/task type.

import fs from "fs/promises";
import path from "path";

export type ExecutionStrategy =
  | "reflex"
  | "native_api"
  | "filesystem"
  | "mcp"
  | "playwright"
  | "uia"
  | "keyboard_shortcut"
  | "vision_mouse";

export interface ExperienceEntry {
  id: string;
  intentCategory: string;
  app: string;
  strategy: ExecutionStrategy;
  model?: string;
  ok: boolean;
  durationMs: number;
  recoveryUsed?: string;
  at: number;
}

const MAX_ENTRIES = 500;
const STORE_PATH = path.join(process.cwd(), ".jarvis", "synapse-experience.json");

const g = globalThis as unknown as {
  __jarvisExperience?: ExperienceEntry[];
  __jarvisExperienceLoaded?: boolean;
  __jarvisExperienceWrite?: Promise<void>;
};

async function ensureLoaded(): Promise<ExperienceEntry[]> {
  if (g.__jarvisExperienceLoaded && g.__jarvisExperience) return g.__jarvisExperience;
  try {
    const raw = await fs.readFile(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw);
    g.__jarvisExperience = Array.isArray(parsed) ? parsed.slice(-MAX_ENTRIES) : [];
  } catch {
    g.__jarvisExperience = [];
  }
  g.__jarvisExperienceLoaded = true;
  return g.__jarvisExperience;
}

export async function recordExperience(entry: Omit<ExperienceEntry, "id" | "at">): Promise<void> {
  const list = await ensureLoaded();
  list.push({
    ...entry,
    id: `exp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    at: Date.now(),
  });
  if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES);
  // Serialize snapshots so parallel UI steps cannot overwrite a newer snapshot
  // with an older one. Only process names and control categories are stored.
  const snapshot = JSON.stringify(list, null, 2);
  const previous = g.__jarvisExperienceWrite ?? Promise.resolve();
  const next = previous.then(async () => {
    try {
      await fs.mkdir(path.dirname(STORE_PATH), { recursive: true });
      await fs.writeFile(STORE_PATH, snapshot, "utf8");
    } catch {
      // non-fatal if disk is read-only
    }
  });
  g.__jarvisExperienceWrite = next;
  await next;
}

/**
 * Rank execution strategies for a given (app, intentCategory) using
 * Laplace-smoothed success rate and observed latency penalty.
 */
export async function rankStrategies(
  app: string,
  intentCategory: string,
  candidates: ExecutionStrategy[]
): Promise<Array<{ strategy: ExecutionStrategy; score: number; samples: number }>> {
  const list = await ensureLoaded();
  const appNorm = app.toLowerCase().trim();
  const catNorm = intentCategory.toLowerCase().trim();

  const ranked = candidates.map((strategy) => {
    const matches = list.filter(
      (e) =>
        e.strategy === strategy &&
        (!appNorm || e.app.toLowerCase().includes(appNorm)) &&
        (!catNorm || e.intentCategory.toLowerCase() === catNorm)
    );
    const successes = matches.filter((m) => m.ok).length;
    const total = matches.length;
    // Laplace smoothing (prior 0.75)
    const rate = (successes + 1.5) / (total + 2);
    const avgMs = total > 0 ? matches.reduce((s, m) => s + m.durationMs, 0) / total : 500;
    const score = Number((rate * 100 - avgMs / 250).toFixed(2));
    return { strategy, score, samples: total };
  });

  return ranked.sort((a, b) => b.score - a.score);
}

/**
 * Lightweight Contextual UCB1 Bandit for strategy selection.
 * Balances exploitation (observed success rate + speed) with bounded
 * exploration (`alpha * sqrt(ln(N) / n_a)`). Safe strategies only —
 * hard safety constraints in `safety.ts` are never overridden.
 */
/**
 * Pure ranking step used by the bandit. Exported so learning behavior can be
 * tested without touching the on-disk store.
 */
export function rankStrategyCandidates(
  list: ExperienceEntry[],
  app: string,
  intentCategory: string,
  candidates: ExecutionStrategy[],
  alpha = 18
): Array<{ strategy: ExecutionStrategy; ucbScore: number; pulls: number; meanReward: number }> {
  const appNorm = app.toLowerCase().trim();
  const catNorm = intentCategory.toLowerCase().trim();

  const contextMatches = list.filter(
    (e) =>
      (!appNorm || e.app.toLowerCase().includes(appNorm)) &&
      (!catNorm || e.intentCategory.toLowerCase() === catNorm)
  );
  const totalPulls = Math.max(1, contextMatches.length);

  const scored = candidates.map((strategy) => {
    const armEntries = contextMatches.filter((e) => e.strategy === strategy);
    const pulls = armEntries.length;
    if (pulls === 0) {
      // Unexplored safe arm gets optimistic UCB bonus
      return { strategy, ucbScore: 100 + alpha * Math.sqrt(Math.log(totalPulls + 1)), pulls: 0, meanReward: 0 };
    }
    const rewards = armEntries.map((e) => (e.ok ? 100 : 0) - Math.min(40, e.durationMs / 100));
    const meanReward = rewards.reduce((a, b) => a + b, 0) / pulls;
    const bonus = alpha * Math.sqrt(Math.log(totalPulls + 1) / pulls);
    return {
      strategy,
      ucbScore: Number((meanReward + bonus).toFixed(2)),
      pulls,
      meanReward: Number(meanReward.toFixed(2)),
    };
  });

  return scored.sort((a, b) => b.ucbScore - a.ucbScore);
}

export async function selectStrategyBandit(
  app: string,
  intentCategory: string,
  candidates: ExecutionStrategy[],
  alpha = 18
): Promise<Array<{ strategy: ExecutionStrategy; ucbScore: number; pulls: number; meanReward: number }>> {
  const list = await ensureLoaded();
  return rankStrategyCandidates(list, app, intentCategory, candidates, alpha);
}
