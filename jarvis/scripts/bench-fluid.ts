/**
 * Multi-Category Free Model Benchmark (Section 11) + Fluid Intelligence E2E Check:
 * Tests Groq Qwen, Groq GPT-OSS-120B (with json_object + low reasoning), and
 * OpenRouter :free vision/reasoning models across:
 *   1. Intent classification
 *   2. Tool selection
 *   3. Multi-step planning
 *   4. Coding generation
 *   5. Vision grounding (image input)
 * Plus verifies OS-level emergency stop flag + WorkingMemory + UCB1 Bandit.
 */
import fs from "fs/promises";
import path from "path";
import { performance } from "perf_hooks";
import {
  clearEmergencyStop,
  createTaskToken,
  EMERGENCY_STOP_FLAG,
  getWorldModel,
  isActionCurrent,
  isEmergencyStopped,
  selectStrategyBandit,
} from "../src/lib/synapse";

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

async function callChat(url: string, key: string, model: string, bodyExtras: Record<string, unknown>, prompt: string) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      max_tokens: 220,
      temperature: 0,
      ...bodyExtras,
      messages: [{ role: "user", content: prompt }],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const ms = Number((performance.now() - t0).toFixed(1));
  if (!res.ok) return { ok: false, status: res.status, ms, validJson: false };
  const j: any = await res.json();
  const raw = String(j?.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const cleaned = raw.replace(/```(?:json)?/gi, "").trim();
  const s = cleaned.indexOf("{");
  const e = cleaned.lastIndexOf("}");
  let validJson = false;
  if (s >= 0 && e > s) {
    try {
      JSON.parse(cleaned.slice(s, e + 1));
      validJson = true;
    } catch {}
  }
  return { ok: true, status: 200, ms, validJson };
}

async function main() {
  await loadEnv();
  const groqKey = process.env.GROQ_API_KEY || "";
  const orKey = process.env.OPENROUTER_API_KEY || "";

  const tasks = [
    { cat: "Intent", prompt: '/no_think Return STRICT JSON {"mode":"code"|"guide"} for: "write a python script in vscode"' },
    { cat: "ToolSelect", prompt: '/no_think Return STRICT JSON {"tool":"uia"|"browser"|"fs"} for: "click Save button in Notepad"' },
    { cat: "Plan", prompt: '/no_think Return STRICT JSON {"steps":["step1","step2"]} for: "open notepad and save a file"' },
    { cat: "Coding", prompt: '/no_think Return STRICT JSON {"filename":"add.py","code":"def add(a,b): return a+b"} for adding two numbers' },
  ];

  console.log("\n=== Multi-Category Free Model Matrix ===");
  for (const t of tasks) {
    const qwen = await callChat("https://api.groq.com/openai/v1/chat/completions", groqKey, "qwen/qwen3.8-27b", {}, t.prompt);
    const oss = await callChat(
      "https://api.groq.com/openai/v1/chat/completions",
      groqKey,
      "openai/gpt-oss-120b",
      { response_format: { type: "json_object" }, reasoning_effort: "low" },
      t.prompt.replace("/no_think ", "")
    );
    console.log(`${t.cat.padEnd(11)} | qwen3.8-27b: HTTP ${qwen.status} ${qwen.ms}ms json=${qwen.validJson} | gpt-oss-120b: HTTP ${oss.status} ${oss.ms}ms json=${oss.validJson}`);
  }

  // Vision check on OpenRouter :free
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC";
  const tVis = performance.now();
  const visRes = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${orKey}` },
    body: JSON.stringify({
      model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
      max_tokens: 120,
      messages: [{ role: "user", content: [{ type: "text", text: 'Return JSON {"color":"red|blue|green"}' }, { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }] }],
    }),
    signal: AbortSignal.timeout(15_000),
  }).catch((e) => ({ status: "ERR", ok: false, json: async () => ({ error: e.message }) }));
  console.log(`Vision      | nemotron-3-nano-omni:free: HTTP ${visRes.status} ${(performance.now() - tVis).toFixed(1)}ms`);

  console.log("\n=== OS-Level Emergency Kill-Switch & Working Memory Check ===");
  const tok = createTaskToken("kill_test_1", "orb_desktop", 1);
  await fs.writeFile(EMERGENCY_STOP_FLAG, String(Date.now()), "utf8");
  const blocked = !isActionCurrent(tok.taskId, 1) && isEmergencyStopped();
  clearEmergencyStop();
  const restored = isActionCurrent(tok.taskId, 1) && !isEmergencyStopped();

  const wm = getWorldModel();
  wm.setWorkingGoal("Fix failing test", ["Read log", "Patch bug"]);
  wm.recordVerifiedResult("Patched bug");
  wm.recordCorrection("Use UCB1 bandit");
  const summary = wm.summarizeForPrompt();
  const bandit = await selectStrategyBandit("desktop", "ground_target", ["uia", "vision_mouse"]);

  console.log(`OS Kill-Switch: blocked=${blocked} restoredAfterClear=${restored}`);
  console.log(`WorkingMemory:  hasGoal=${summary.includes("Fix failing test")} hasCorrection=${summary.includes("Use UCB1 bandit")}`);
  console.log(`Bandit Arms:    ${JSON.stringify(bandit)}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
