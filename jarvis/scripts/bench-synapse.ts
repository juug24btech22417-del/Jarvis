/**
 * Baseline & Upgrade Benchmark for JARVIS Synapse.
 * Measures real local execution latencies (P50 / P95) for:
 *  - getDesktopContext
 *  - captureScreen
 *  - listElements (UIA)
 *  - ocrElements (Windows OCR)
 *  - native input query (getMouseState)
 */
import { performance } from "perf_hooks";

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? sorted[sorted.length - 1] ?? 0;
  return {
    n: sorted.length,
    min: Number((sorted[0] ?? 0).toFixed(1)),
    p50: Number(p50.toFixed(1)),
    p95: Number(p95.toFixed(1)),
  };
}

async function bench(name: string, n: number, fn: () => Promise<unknown>) {
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }
  const s = stats(times);
  console.log(`${name.padEnd(28)} n=${s.n} min=${s.min}ms p50=${s.p50}ms p95=${s.p95}ms`);
  return s;
}

async function main() {
  const { getDesktopContext, captureScreen } = await import("../src/lib/computer/desktop");
  const { listElements } = await import("../src/lib/computer/uia");
  const { ocrElements } = await import("../src/lib/computer/ocr");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const input = require("../src/lib/os/input.cjs");

  console.log("=== JARVIS Synapse Performance Benchmark ===");
  await bench("input.getMouseState (FFI)", 10, async () => input.getMouseState());
  await bench("getDesktopContext", 5, () => getDesktopContext());
  const frame = await captureScreen();
  await bench("captureScreen", 3, () => captureScreen());
  await bench("listElements (UIA)", 3, () => listElements());
  if (frame) {
    await bench("ocrElements (WinRT OCR)", 3, () => ocrElements(frame));
  } else {
    console.log("ocrElements (WinRT OCR)      skipped (no frame)");
  }
  const { getWinHelper } = await import("../src/lib/synapse/winHelper");
  getWinHelper().kill();
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
