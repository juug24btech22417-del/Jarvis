// Adaptive Resource Governor for JARVIS Synapse.
// Monitors CPU load, free RAM, and active task count to dynamically adjust
// perception frequency, OCR throttling, and worker concurrency.

import os from "os";
import { listActiveTasks } from "./cancellation";
import { setPerceptionMode, type PerceptionMode } from "./perception";

export interface ResourceBudget {
  cpuLoadRatio: number;
  freeMemMb: number;
  totalMemMb: number;
  freeMemRatio: number;
  activeTasks: number;
  recommendedPerception: PerceptionMode;
  maxConcurrentWorkers: number;
  throttled: boolean;
}

export function evaluateResourceBudget(userActive = false): ResourceBudget {
  const cpus = os.cpus();
  const load1m = os.loadavg()[0] || 0;
  // On Windows, os.loadavg() returns [0,0,0], so also estimate from idle vs total cpu times
  let cpuRatio = cpus.length ? Math.min(1, load1m / cpus.length) : 0;
  if (cpuRatio === 0 && cpus.length > 0) {
    let idle = 0;
    let total = 0;
    for (const c of cpus) {
      idle += c.times.idle;
      total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
    }
    if (total > 0) cpuRatio = Math.max(0, Math.min(1, 1 - idle / total));
  }

  const totalMemMb = Math.round(os.totalmem() / 1024 / 1024);
  const freeMemMb = Math.round(os.freemem() / 1024 / 1024);
  const freeMemRatio = totalMemMb > 0 ? freeMemMb / totalMemMb : 0.5;
  const activeTasks = listActiveTasks().length;

  const throttled = cpuRatio > 0.85 || freeMemRatio < 0.12;
  let recommendedPerception: PerceptionMode = "idle";
  if (!throttled) {
    recommendedPerception = activeTasks > 0 ? "interactive" : userActive ? "conversation" : "idle";
  }

  const maxConcurrentWorkers = throttled ? 1 : freeMemRatio < 0.25 ? 2 : 4;
  setPerceptionMode(recommendedPerception);

  return {
    cpuLoadRatio: Number(cpuRatio.toFixed(2)),
    freeMemMb,
    totalMemMb,
    freeMemRatio: Number(freeMemRatio.toFixed(2)),
    activeTasks,
    recommendedPerception,
    maxConcurrentWorkers,
    throttled,
  };
}
