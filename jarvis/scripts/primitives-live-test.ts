// Live test of the new safe primitives and prerequisite-recovery unblocking.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { routeWithSynapse } from "../src/lib/synapse/unifiedRouter";
import { getDesktopContext } from "../src/lib/computer/desktop";
import { getWinHelper } from "../src/lib/synapse/winHelper";

const require = createRequire(import.meta.url);
const native = require("../src/lib/os/win32.cjs");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sessionId = "primlive-" + Date.now();
const record: Record<string, unknown> = { checks: [] };
let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} :: ${JSON.stringify(detail)}`); }
}
const tool = path.join(process.cwd(), "scratch", "live-window-tool.ps1");
const verify = path.join(process.cwd(), "scripts", "e2e-verify.ps1");
function psTool(args: string[]) {
  spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", tool, ...args], { windowsHide: true, stdio: "ignore" });
}
function probe(hwnd: number, mode: string, name = "") {
  const out = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", verify, "-Hwnd", String(hwnd), "-Mode", mode, "-Name", name], { windowsHide: true, encoding: "utf8", timeout: 8000 });
  try { return JSON.parse(String(out.stdout || "{}").trim().split(/\r?\n/).pop() || "{}"); } catch { return { ok: false, raw: out.stdout }; }
}
async function ctxWindow(re: RegExp) {
  const ctx = await getDesktopContext();
  return (ctx?.windows || []).find((w) => re.test(w.title) || re.test(w.process)) || null;
}
async function foreground() {
  const ctx = await getDesktopContext();
  return ctx?.windows.find((w) => w.hwnd === ctx.foregroundHwnd) || null;
}
async function run(prompt: string) {
  const r = await routeWithSynapse(prompt, { requestId: "pl-" + Date.now(), sessionId });
  console.log(`PROMPT ${prompt} => ${JSON.stringify(r.reply)}`);
  return r;
}
function thumbDiff(a: number[], b: number[]) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

async function main() {
  // Close leftover Clock/Settings from prior probes if any.
  for (const re of [/^Clock$/i, /^Settings$/i, /^Paint$/i]) {
    const w = await ctxWindow(re);
    if (w?.hwnd) { psTool(["close", String(w.hwnd)]); await sleep(500); }
  }

  // 1. Clock: independent discovery, ListItem select, list controls.
  let r = await run("Please open Windows Clock");
  check("Clock opens", r.trace?.verified === true, r);
  await sleep(800);
  const clock = await ctxWindow(/^Clock$/i);
  check("Clock window exists", Boolean(clock?.hwnd), clock);
  r = await run("Find the Stopwatch tab in Clock");
  check("Stopwatch tab discovered without explicit expand", r.trace?.verified === true && /^Stopwatch\b/.test(String(r.reply)), r.reply);
  r = await run("Select the Stopwatch tab in Clock");
  await sleep(400);
  await sleep(400);
  const stopwatchPage = clock?.hwnd ? probe(clock.hwnd, "exists", "Laps and Splits") : {};
  check("Stopwatch ListItem selection opens the Stopwatch page (independent UIA text)", r.trace?.verified === true && (stopwatchPage as any).exists === true, { reply: r.reply, stopwatchPage });
  r = await run("List the controls in Clock");
  check("control discovery lists Clock labels", r.trace?.verified === true && /Start/.test(String(r.reply)) && /Toggle navigation/.test(String(r.reply)), r.reply);
  if (clock?.hwnd) psTool(["close", String(clock.hwnd)]);
  await sleep(500);

  // 2. Settings: typing with readback and scrolling with visual change.
  r = await run("Please open Windows Settings");
  check("Settings opens", r.trace?.verified === true, r);
  await sleep(1000);
  const settings = await ctxWindow(/^Settings$/i);
  r = await run("Type mouse into the Search box in Settings");
  await sleep(500);
  const val = settings?.hwnd ? probe(settings.hwnd, "value", "Search box") : {};
  check("Settings search box contains typed text (independent ValuePattern)", r.trace?.verified === true && (val as any).value === "mouse", { reply: r.reply, val });
  await sleep(500);
  const beforeThumb = settings?.hwnd ? probe(settings.hwnd, "thumb") : {};
  const beforeScroll = settings?.hwnd ? probe(settings.hwnd, "scrollpercent") : {};
  r = await run("Scroll down in Settings");
  await sleep(500);
  const afterThumb = settings?.hwnd ? probe(settings.hwnd, "thumb") : {};
  const afterScroll = settings?.hwnd ? probe(settings.hwnd, "scrollpercent") : {};
  const scrollDelta = thumbDiff((beforeThumb as any).bytes, (afterThumb as any).bytes);
  check("Settings scroll is verified and changes visible content independently", r.trace?.verified === true && scrollDelta > 0.2, { reply: r.reply, scrollDelta, beforeScroll, afterScroll });
  record.scrollEvidence = { scrollDelta, beforeScroll, afterScroll };
  if (settings?.hwnd) psTool(["close", String(settings.hwnd)]);
  await sleep(500);

  // 3. Calculator: generic click and independent display readback.
  r = await run("Please open Calculator");
  check("Calculator opens", r.trace?.verified === true, r);
  await sleep(500);
  const calc = await ctxWindow(/calculator/i);
  await run("Click the Clear button in Calculator");
  r = await run("Click the Eight button in Calculator");
  await sleep(400);
  const disp = calc?.hwnd ? probe(calc.hwnd, "exists", "Display is 8") : {};
  check("Calculator shows 8 after grounded click (independent UIA text)", r.trace?.verified === true && (disp as any).exists === true, { reply: r.reply, disp });

  // 4. Prerequisite recovery unblocks a dependent without duplicating work.
  let settingsForThief = await ctxWindow(/^Settings$/i);
  if (!settingsForThief?.hwnd) {
    spawn("explorer.exe", ["ms-settings:"], { stdio: "ignore" });
    await sleep(1200);
    settingsForThief = await ctxWindow(/^Settings$/i);
  }
  if (settingsForThief?.hwnd) psTool(["minimize", String(settingsForThief.hwnd)]);
  await sleep(300);
  if (calc?.hwnd) native.focusExact(calc.hwnd);
  await sleep(300);
  const plans: Array<[number, number]> = [[35, 260], [55, 260], [75, 280], [95, 280], [115, 300]];
  let recoveredUnblocked = false;
  const attempts: unknown[] = [];
  for (const [delay, hold] of plans) {
    if (!settingsForThief?.hwnd || !calc?.hwnd) break;
    psTool(["minimize", String(settingsForThief.hwnd)]);
    await sleep(220);
    native.focusExact(calc.hwnd);
    await sleep(250);
    const fg = await foreground();
    if (!fg || !/calculator/i.test(String(fg.process) + String(fg.title))) continue;
    const pending = routeWithSynapse("Find the Clear button in Calculator and find the Seven button in Calculator", { requestId: "pl-rec-" + Date.now(), sessionId });
    await sleep(delay);
    native.focusExact(settingsForThief.hwnd);
    await sleep(80);
    await sleep(hold);
    psTool(["minimize", String(settingsForThief.hwnd)]);
    const d = await pending;
    const ev = d.trace?.evidence || [];
    attempts.push({ delay, hold, reply: d.reply, evidence: ev, failures: d.trace?.failures, ms: d.trace?.latencyMs });
    if (ev.some((e) => /^Recovered interaction after environment change/.test(e)) && ev.some((e) => /^Unblocked dependent interaction/.test(e)) && d.trace?.failedObjectives.length === 0) {
      recoveredUnblocked = true;
      check("recovered prerequisite unblocks dependent without rerunning completed work", /Clear · Button/.test(String(d.reply)) && /Seven · Button/.test(String(d.reply)), d);
      record.recovery = attempts.at(-1);
      break;
    }
    await sleep(300);
  }
  if (!recoveredUnblocked) {
    check("recovered prerequisite unblocks dependent without rerunning completed work", false, attempts);
    record.recovery = attempts;
  }
  record.attempts = attempts;
  if (settingsForThief?.hwnd) psTool(["close", String(settingsForThief.hwnd)]);
  if (calc?.hwnd) psTool(["close", String(calc.hwnd)]);
  await sleep(500);

  record.summary = { pass, fail, at: new Date().toISOString() };
  fs.writeFileSync(path.join(process.cwd(), "..", "reports", "skydive-parity", "primitives-live-raw.json"), JSON.stringify(record, null, 2));
  console.log(`Summary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}
main().catch((e) => { console.error("PRIM LIVE ERROR", e); process.exitCode = 1; });
