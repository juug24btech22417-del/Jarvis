import fs from "fs/promises";
import path from "path";
import { performance } from "perf_hooks";
import {
  getOutboundRequestCount,
  getWinHelper,
  IncrementalActionParser,
  recordExperience,
  selectStrategyBandit,
  streamFreeModelTokens,
} from "../src/lib/synapse";
import { captureScreen } from "../src/lib/computer/desktop";
import { killWarmOcr, ocrElements } from "../src/lib/computer/ocr";
import { callJsonLlm } from "../src/lib/llm/fastJson";

async function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    try {
      const raw = await fs.readFile(path.join(process.cwd(), file), "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        if (!process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    } catch {}
  }
}

async function main() {
  await loadEnv();

  console.log("\n=== 1. Real Model Streaming (TTFT & Time-to-First-Valid-Action) ===");
  let ttftMs = 0;
  let ttfaMs = 0;
  const parser = new IncrementalActionParser();
  const actions: any[] = [];
  const t0 = performance.now();
  for await (const tok of streamFreeModelTokens({
    system: 'Output two JSON action objects, one after another, no markdown: {"action_type":"open_app","target":"notepad","arguments":{}} {"action_type":"type_text","target":"editor","arguments":{"text":"hello"}}',
    user: "Open notepad and type hello",
    maxTokens: 160,
    onFirstToken: (ms) => {
      ttftMs = ms;
    },
  })) {
    const objs = parser.push(tok);
    for (const o of objs) {
      if (actions.length === 0) ttfaMs = Number((performance.now() - t0).toFixed(2));
      actions.push(o);
    }
  }
  const streamTotalMs = Number((performance.now() - t0).toFixed(2));
  console.log(`Stream TTFT=${ttftMs}ms | FirstValidAction=${ttfaMs}ms | Total=${streamTotalMs}ms | Actions=${actions.length}`);

  console.log("\n=== 2. Quota-Aware Hedged callJsonLlm Outbound Request Count ===");
  const reqBefore = getOutboundRequestCount();
  const tJson = performance.now();
  const intent = await callJsonLlm<{ mode: string }>({
    system: 'Return JSON: {"mode":"code"|"guide"|"none"}',
    user: 'Request: "write a python script into my editor"',
    maxTokens: 80,
    label: "QuotaCheck",
  });
  const reqAfter = getOutboundRequestCount();
  console.log(`Intent=${intent?.mode} in ${(performance.now() - tJson).toFixed(1)}ms | Outbound HTTP requests=${reqAfter - reqBefore}`);

  console.log("\n=== 3. Warm MTA OCR Cold vs Warm Benchmark ===");
  const frame = await captureScreen();
  if (frame) {
    killWarmOcr();
    const tCold = performance.now();
    const elsCold = await ocrElements(frame);
    const coldMs = (performance.now() - tCold).toFixed(1);

    const tWarm1 = performance.now();
    const elsWarm1 = await ocrElements(frame);
    const warm1Ms = (performance.now() - tWarm1).toFixed(1);

    const tWarm2 = performance.now();
    const elsWarm2 = await ocrElements(frame);
    const warm2Ms = (performance.now() - tWarm2).toFixed(1);

    console.log(`OCR Cold=${coldMs}ms (${elsCold.length} lines) | Warm1=${warm1Ms}ms (${elsWarm1.length} lines) | Warm2=${warm2Ms}ms (${elsWarm2.length} lines)`);
  } else {
    console.log("OCR skipped (no frame)");
  }

  console.log("\n=== 4. Contextual UCB1 Bandit Learning ===");
  await recordExperience({ intentCategory: "bandit_test", app: "notepad", strategy: "uia", ok: true, durationMs: 35 });
  await recordExperience({ intentCategory: "bandit_test", app: "notepad", strategy: "vision_mouse", ok: false, durationMs: 2200 });
  const bandit = await selectStrategyBandit("notepad", "bandit_test", ["vision_mouse", "uia", "native_api"]);
  console.log("Bandit ranking:", JSON.stringify(bandit));

  killWarmOcr();
  getWinHelper().kill();
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
