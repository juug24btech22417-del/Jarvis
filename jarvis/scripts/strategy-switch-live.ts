// Live learned-strategy switching check.
// 1. Baseline locate uses UIA.
// 2. Seed verified experience preferring OCR (vision_mouse) for this app/intent.
// 3. Same locate request must pick OCR first through the bandit ranking.
// The original experience store is restored byte-for-byte at the end.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { routeWithSynapse } from "../src/lib/synapse/unifiedRouter";
import { recordExperience } from "../src/lib/synapse/experience";
import { getDesktopContext } from "../src/lib/computer/desktop";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const storePath = path.join(process.cwd(), ".jarvis", "synapse-experience.json");
const tool = path.join(process.cwd(), "scratch", "live-window-tool.ps1");

async function main() {
  const original = fs.existsSync(storePath) ? fs.readFileSync(storePath, "utf8") : null;
  const out: Record<string, unknown> = { at: new Date().toISOString(), steps: [] as unknown[] };
  const steps = out.steps as unknown[];
  try {
    const open = await routeWithSynapse("Please switch to Windows Settings", { requestId: "sw-open-" + Date.now(), sessionId: "sw-live" });
    steps.push({ step: "prepare Settings", reply: open.reply, verified: open.trace?.verified });
    await sleep(600);
    let ctx = await getDesktopContext();
    let fg = ctx?.windows.find((w) => w.hwnd === ctx?.foregroundHwnd);
    if (!fg || !/settings/i.test(fg.title)) {
      const w = ctx?.windows.find((x) => /settings/i.test(x.title));
      if (w) {
        spawnSync("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", tool, "focus", String(w.hwnd)], { timeout: 4000 });
        await sleep(500);
      }
    }
    ctx = await getDesktopContext();
    fg = ctx?.windows.find((w) => w.hwnd === ctx?.foregroundHwnd);
    out.foregroundBefore = fg ? { process: fg.process, title: fg.title, hwnd: fg.hwnd } : null;
    const prompt = "Find the Personalization list item in Settings";

    const base = await routeWithSynapse(prompt, { requestId: "sw-base-" + Date.now(), sessionId: "sw-live" });
    const baseReply = String(base.reply);
    out.baseline = { prompt, reply: baseReply, tools: base.trace?.tools, verified: base.trace?.verified, ms: base.trace?.latencyMs };
    const baselineUia = base.trace?.failedObjectives.length === 0 && /centered at/.test(baseReply) && !/OCR text/.test(baseReply);

    const appName = fg?.process || "ApplicationFrameHost";
    for (let i = 0; i < 22; i++) {
      await recordExperience({ intentCategory: "ui_locate", app: appName, strategy: "vision_mouse", ok: true, durationMs: 210 + (i % 5) * 10 });
    }
    for (let i = 0; i < 10; i++) {
      await recordExperience({ intentCategory: "ui_locate", app: appName, strategy: "uia", ok: false, durationMs: 2100 + (i % 3) * 100 });
    }
    out.seeded = { app: appName, intentCategory: "ui_locate", visionOk: 22, uiaFailed: 10 };

    const sw = await routeWithSynapse(prompt, { requestId: "sw-ocr-" + Date.now(), sessionId: "sw-live" });
    const reply = String(sw.reply);
    await sleep(300);
    let stored: any[] = [];
    try { stored = JSON.parse(fs.readFileSync(storePath, "utf8")); } catch {}
    const fresh = stored.filter((e) => e.at >= Date.now() - 60000 && e.intentCategory === "ui_locate" && e.strategy === "vision_mouse" && e.ok === true);
    ctx = await getDesktopContext();
    fg = ctx?.windows.find((w) => w.hwnd === ctx?.foregroundHwnd);
    const coord = reply.match(/centered at (\d+),\s*(\d+)/);
    let inWindow = false;
    if (coord && fg) {
      const w = fg as any;
      const rect = w.rect || w.window || w;
      if (typeof rect.x === "number" && typeof rect.y === "number") {
        const cx = Number(coord[1]), cy = Number(coord[2]);
        inWindow = cx >= rect.x && cy >= rect.y && cx <= rect.x + (rect.width || rect.w || 0) && cy <= rect.y + (rect.height || rect.h || 0);
      }
    }
    out.switched = {
      prompt, reply, tools: sw.trace?.tools, verified: sw.trace?.verified, ms: sw.trace?.latencyMs,
      ocrFirst: /OCR text centered/.test(reply) && sw.trace?.failedObjectives.length === 0,
      freshVisionEntry: fresh.length > 0, point: coord ? [Number(coord[1]), Number(coord[2])] : null, foreground: fg ? { process: fg.process, title: fg.title } : null,
    };
    out.pass = baselineUia && Boolean((out.switched as Record<string, unknown>).ocrFirst) && fresh.length > 0;
    console.log(JSON.stringify(out, null, 2));
  } finally {
    if (original === null) { try { fs.rmSync(storePath, { force: true }); } catch {} }
    else fs.writeFileSync(storePath, original, "utf8");
    fs.writeFileSync(path.join(process.cwd(), "..", "reports", "skydive-parity", "strategy-switch-live-raw.json"), JSON.stringify(out, null, 2));
  }
  if (!out.pass) process.exitCode = 1;
}
main().catch((e) => { console.error("STRATEGY TEST ERROR", e.message); process.exitCode = 1; });
