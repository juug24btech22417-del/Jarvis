// Live checkpoint test for the production router path (routeWithSynapse).
// Uses real Windows apps. It closes only Settings and Notepad it opened for tests.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { routeWithSynapse } from "../src/lib/synapse/unifiedRouter";
import { getWorldModel } from "../src/lib/synapse/worldModel";
import { getDesktopContext } from "../src/lib/computer/desktop";

const require = createRequire(import.meta.url);
const native = require("../src/lib/os/win32.cjs");
const tool = path.join(process.cwd(), "scratch", "live-window-tool.ps1");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown> = {};
const startedAt = Date.now();
const sessionId = "livecheck-" + startedAt;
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
const closeWindow = (hwnd: number) => ps(["close", String(hwnd)]);
async function focusHwnd(hwnd: number) {
  native.focusExact(hwnd);
  await sleep(300);
  return (await nowForeground())?.hwnd === hwnd;
}

async function main() {
  // Cleanup from earlier test runs: close Settings only (safe, no documents).
  const priorSettings = await findWindow(/^(SystemSettings.exe|ApplicationFrameHost)$/i);
  const priorSettingsByTitle = (await getDesktopContext())?.windows.find((w) => /^Settings$/i.test(w.title));
  if (priorSettingsByTitle?.hwnd) {
    closeWindow(priorSettingsByTitle.hwnd);
    await sleep(900);
  }

  // B. Notepad and control matching.
  let notepad = await findWindow(/notepad/i);
  const notepadHwnd = () => Number(notepad?.hwnd || 0);
  if (!notepad) {
    const open = await routeWithSynapse("Please open Notepad", { requestId: "open-" + Date.now(), sessionId });
    results.openNotepad = { reply: open.reply, trace: open.trace };
    await sleep(250);
  } else {
    const focused = await focusHwnd(notepadHwnd());
    results.notepadPreopen = { hwnd: notepadHwnd(), focused };
    if (!focused) {
      const open = await routeWithSynapse("Please open Notepad", { requestId: "open-" + Date.now(), sessionId });
      results.openNotepad = { reply: open.reply, trace: open.trace };
      await sleep(250);
    }
  }
  const fgB = await nowForeground();
  results.notepadForeground = fgB;
  check("Notepad is foreground", Boolean(fgB && /notepad/i.test(fgB.process)), fgB);

  const b2 = await routeWithSynapse("Expand the Edit menu in Notepad", { requestId: "expand-" + Date.now(), sessionId });
  results.expandEdit = { reply: b2.reply, trace: b2.trace };
  check("Edit menu expands", b2.trace?.failedObjectives.length === 0 && /menu open/i.test(String(b2.reply)), b2.reply);

  const locateReq = "locate-" + Date.now();
  const b3 = await routeWithSynapse("Find the Select all menu item in Notepad", { requestId: locateReq, sessionId });
  results.locateSelectAll = { reply: b3.reply, trace: b3.trace };
  check(
    "role-word label matches Select all",
    b3.trace?.failedObjectives.length === 0 &&
      /^Select all\b/.test(String(b3.reply)) &&
      !/No exact accessible match/i.test(String(b3.reply)),
    b3.reply
  );

  // E. Learning stores (check after the successful locate).
  const semantic = getWorldModel().getLastSemanticTask();
  check("WorldModel records the verified locate task", semantic?.requestId === locateReq && semantic?.verified === true, semantic);
  await sleep(500);
  {
    const p = path.join(process.cwd(), ".jarvis", "synapse-experience.json");
    let entries: any[] = [];
    try {
      entries = JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {}
    const fresh = entries.filter((e) => e.at >= startedAt && e.intentCategory === "interaction" && e.ok === true);
    check("experience store records new verified interaction outcome", fresh.length > 0, fresh.slice(-2));
  }

  // C. Wrong target classification.
  const c = await routeWithSynapse("Find the Gooseberry button in Notepad", { requestId: "fail-" + Date.now(), sessionId });
  results.wrongTarget = { reply: c.reply, trace: c.trace };
  check(
    "missing control is classified incorrect_target in reply and trace",
    c.trace?.failures?.[0]?.category === "incorrect_target" &&
      /\[incorrect target\]/i.test(String(c.reply)) &&
      /No exact accessible match/i.test(String(c.reply)),
    { reply: c.reply, failures: c.trace?.failures }
  );

  // D. Bounded recovery after a transient real focus change (a popup shows and closes).
  notepad = await findWindow(/notepad/i);
  const recoveryAttempts: unknown[] = [];
  let recovered = false;
  const plans: Array<[number, number]> = [
    [40, 600],
    [90, 650],
    [150, 700],
    [220, 800],
  ];
  for (const [spawnDelay, showMs] of plans) {
    if (!notepad?.hwnd) break;
    const focused = await focusHwnd(notepadHwnd());
    if (!focused) {
      recoveryAttempts.push({ spawnDelay, showMs, skipped: "notepad not foreground", fg: await nowForeground() });
      continue;
    }
    const req = "recover-" + spawnDelay + "-" + showMs + "-" + Date.now();
    // Deterministically coordinate the focus pulse: PowerShell is loaded and
    // waiting before the request starts, then the trigger shows the window.
    const stamp = req.replace(/[^a-z0-9-]/gi, "") + "-" + Date.now();
    const ready = path.join(process.cwd(), "scratch", "pulse-" + stamp + ".ready");
    const trigger = path.join(process.cwd(), "scratch", "pulse-" + stamp + ".go");
    for (const f of [ready, trigger]) { try { fs.rmSync(f, { force: true }); } catch {} }
    const pulse = ps(["pulse", "0", String(showMs), ready, trigger]);
    const exited = new Promise<void>((resolve) => pulse.once("exit", () => resolve()));
    for (let i = 0; i < 100 && !fs.existsSync(ready); i++) await sleep(40);
    const pending = routeWithSynapse("Find the View menu in Notepad", { requestId: req, sessionId });
    await sleep(spawnDelay);
    fs.writeFileSync(trigger, "go");
    const d = await pending;
    await Promise.race([exited, sleep(showMs + 1200)]);
    for (const f of [ready, trigger]) { try { fs.rmSync(f, { force: true }); } catch {} }
    const evidence = d.trace?.evidence || [];
    recoveryAttempts.push({ spawnDelay, showMs, reply: d.reply, evidence, failures: d.trace?.failures, ms: d.trace?.latencyMs, fgAfter: await nowForeground() });
    if (evidence.some((e) => /^Recovered interaction after environment change/.test(e))) {
      recovered = true;
      results.recovery = { recovered: true, attempt: recoveryAttempts.at(-1), attempts: recoveryAttempts };
      check("focus-change failure recovers with one fresh observation", d.trace?.failedObjectives.length === 0, d.trace);
      break;
    }
    await sleep(400);
  }
  if (!recovered) {
    results.recovery = { recovered: false, attempts: recoveryAttempts };
    const attempted = recoveryAttempts.some((a: any) => (a.evidence || []).some((e: string) => /^Recovery failed for/.test(e)));
    check("focus-change failure recovers with one fresh observation", false, { attemptedEvidence: attempted, attempts: recoveryAttempts });
  }

  // A. Switch to an app that is not running must open it.
  const sw = await routeWithSynapse("Please switch to Windows Settings", { requestId: "switch-" + Date.now(), sessionId });
  await sleep(300);
  const fgA = await nowForeground();
  results.switchToSettings = { reply: sw.reply, trace: sw.trace, foreground: fgA };
  check(
    "switch to Settings opens and reaches a Settings foreground window",
    Boolean(fgA && (/settings/i.test(fgA.title) || /systemsettings/i.test(fgA.process))) &&
      sw.trace?.failedObjectives.length === 0 &&
      sw.trace?.completedObjectives.includes("focus"),
    { fg: fgA, reply: sw.reply, trace: sw.trace }
  );

  // Cleanup: close Settings we opened. Notepad is left open.
  const settingsNow = await findWindow(/^Settings$/i);
  if (settingsNow?.hwnd) {
    closeWindow(settingsNow.hwnd);
    await sleep(500);
  }

  results.summary = { pass, fail, at: new Date().toISOString() };
  fs.writeFileSync(
    path.join(process.cwd(), "..", "reports", "skydive-parity", "live-checkpoint-raw.json"),
    JSON.stringify(results, null, 2)
  );
  console.log(`Summary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error("LIVE TEST ERROR", e);
  process.exitCode = 1;
});
