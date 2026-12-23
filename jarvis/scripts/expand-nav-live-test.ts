// Live test: expand a collapsed navigation pane in Clock, then locate a tab.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { routeWithSynapse } from "../src/lib/synapse/unifiedRouter";
import { getDesktopContext } from "../src/lib/computer/desktop";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sessionId = "navlive-" + Date.now();
const record: Record<string, unknown> = {};
const tool = path.join(process.cwd(), "scratch", "live-window-tool.ps1");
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
async function main() {
  const open = await routeWithSynapse("Please open Windows Clock", { requestId: "nav-open-" + Date.now(), sessionId });
  record.open = { reply: open.reply, trace: open.trace };
  await sleep(1800);
  const ctx = await getDesktopContext();
  const clock = (ctx?.windows || []).find((w) => /^Clock$/i.test(w.title));
  record.clockHwnd = clock?.hwnd;
  check("Clock window is present", Boolean(clock?.hwnd), clock);

  const before = await routeWithSynapse("Find the Timer tab in Clock", { requestId: "nav-before-" + Date.now(), sessionId });
  record.before = { reply: before.reply, trace: before.trace };

  const expand = await routeWithSynapse("Expand the navigation menu in Clock", { requestId: "nav-expand-" + Date.now(), sessionId });
  record.expand = { reply: expand.reply, trace: expand.trace };
  check(
    "navigation menu expands",
    expand.trace?.failedObjectives.length === 0 && expand.trace?.completedObjectives.includes("interaction"),
    { reply: expand.reply, trace: expand.trace }
  );

  await sleep(400);
  const after = await routeWithSynapse("Find the Timer tab in Clock", { requestId: "nav-after-" + Date.now(), sessionId });
  record.after = { reply: after.reply, trace: after.trace };
  check(
    "Timer tab becomes locatable after expanding navigation",
    after.trace?.failedObjectives.length === 0 && /^Timer\b/.test(String(after.reply)),
    { before: before.reply, after: after.reply, trace: after.trace }
  );

  record.summary = { pass, fail, at: new Date().toISOString() };
  fs.writeFileSync(
    path.join(process.cwd(), "..", "reports", "skydive-parity", "expand-nav-live-raw.json"),
    JSON.stringify(record, null, 2)
  );
  if (clock?.hwnd) {
    spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", tool, "close", String(clock.hwnd)], {
      windowsHide: true,
      stdio: "ignore",
    });
    await sleep(600);
  }
  console.log(`Summary: ${pass} passed, ${fail} failed.`);
  if (fail > 0) process.exitCode = 1;
}
main().catch((e) => {
  console.error("NAV TEST ERROR", e);
  process.exitCode = 1;
});
