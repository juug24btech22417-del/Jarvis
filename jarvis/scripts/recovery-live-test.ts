// Isolated live test of bounded recovery after a focus change.
// Uses Calculator as the target and a minimised Settings window as the focus thief.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { routeWithSynapse } from "../src/lib/synapse/unifiedRouter";
import { getDesktopContext } from "../src/lib/computer/desktop";

const require = createRequire(import.meta.url);
const native = require("../src/lib/os/win32.cjs");
const tool = path.join(process.cwd(), "scratch", "live-window-tool.ps1");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sessionId = "recoverylive-" + Date.now();
const record: Record<string, unknown> = { attempts: [] };
let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    pass++;
    console.log(`PASS ${name}`);
  } else {
    fail++;
    console.log(`FAIL ${name} :: ${JSON.stringify(detail)}`);
  }
}
const nowForeground = async () => {
  const ctx = await getDesktopContext();
  const w = ctx?.windows.find((x) => x.hwnd === ctx.foregroundHwnd);
  return w ? { hwnd: w.hwnd, process: w.process, title: w.title } : null;
};
const findWindow = async (re: RegExp) => {
  const ctx = await getDesktopContext();
  return (ctx?.windows || []).find((w) => re.test(w.title) || re.test(w.process)) || null;
};
function ps(args: string[]) {
  return spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", tool, ...args], {
    windowsHide: true,
    stdio: "ignore",
  });
}
async function waitForWindow(re: RegExp, ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const w = await findWindow(re);
    if (w?.hwnd) return w;
    await sleep(80);
  }
  return null;
}

async function main() {
  const open = await routeWithSynapse("Please open Calculator", { requestId: "calc-open-" + Date.now(), sessionId });
  record.open = { reply: open.reply, trace: open.trace };
  await sleep(400);
  const calc = await findWindow(/calculator/i);
  if (calc?.hwnd) native.focusExact(calc.hwnd);
  await sleep(300);
  const fg = await nowForeground();
  record.openForeground = fg;
  check("Calculator is foreground", Boolean(fg && /calculator/i.test(String(fg.process) + String(fg.title))), fg);

  const base = await routeWithSynapse("Find the Clear button in Calculator", { requestId: "calc-locate-" + Date.now(), sessionId });
  record.baseline = { reply: base.reply, trace: base.trace };
  check("baseline locate works in Calculator", base.trace?.failedObjectives.length === 0, base.reply);

  // Make sure one Settings window exists, then minimise it so Calculator is foreground.
  let settings = await findWindow(/^Settings$/i);
  if (!settings?.hwnd) {
    spawn("explorer.exe", ["ms-settings:"], { stdio: "ignore" });
    settings = await waitForWindow(/^Settings$/i, 6000);
  }
  if (settings?.hwnd) {
    ps(["minimize", String(settings.hwnd)]);
    await sleep(400);
    if (calc?.hwnd) native.focusExact(calc.hwnd);
    await sleep(300);
  }
  record.settingsHwnd = settings?.hwnd;

  const plans: Array<[number, number]> = [
    [40, 220],
    [70, 220],
    [100, 250],
    [130, 250],
  ];
  let recovered = false;
  for (const [stealDelay, stealHoldMs] of plans) {
    if (!settings?.hwnd || !calc?.hwnd) break;
    // Restore Calculator foreground, keeping Settings minimised.
    ps(["minimize", String(settings.hwnd)]);
    await sleep(250);
    native.focusExact(calc.hwnd);
    await sleep(250);
    const pre = await nowForeground();
    if (!pre || !/calculator/i.test(String(pre.process) + String(pre.title))) {
      (record.attempts as unknown[]).push({ stealDelay, skipped: "calculator not foreground", pre });
      continue;
    }
    const req = "calc-recover-" + stealDelay + "-" + Date.now();
    const pending = routeWithSynapse("Find the Clear button in Calculator", { requestId: req, sessionId });
    await sleep(stealDelay);
    native.focusExact(settings.hwnd);
    await sleep(80);
    const during = await nowForeground();
    await sleep(stealHoldMs);
    ps(["minimize", String(settings.hwnd)]);
    const d = await pending;
    const evidence = d.trace?.evidence || [];
    (record.attempts as unknown[]).push({
      stealDelay,
      stealHoldMs,
      reply: d.reply,
      evidence,
      failures: d.trace?.failures,
      ms: d.trace?.latencyMs,
      duringSteal: during,
      after: await nowForeground(),
    });
    if (evidence.some((e) => /^Recovered interaction after environment change/.test(e))) {
      recovered = true;
      record.recoveredAttempt = (record.attempts as unknown[]).at(-1);
      check("focus-change failure recovers with one fresh observation", d.trace?.failedObjectives.length === 0, d.trace);
      break;
    }
    await sleep(300);
  }
  if (!recovered) check("focus-change failure recovers with one fresh observation", false, record.attempts);
  record.summary = { pass, fail, at: new Date().toISOString() };
  fs.writeFileSync(
    path.join(process.cwd(), "..", "reports", "skydive-parity", "recovery-live-raw.json"),
    JSON.stringify(record, null, 2)
  );
  console.log(`Summary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error("RECOVERY TEST ERROR", e);
  process.exitCode = 1;
});
