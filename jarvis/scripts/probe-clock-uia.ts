// Live probe: inspect the accessibility tree of packaged apps (Clock) vs other windows.
import { routeWithSynapse } from "../src/lib/synapse/unifiedRouter";
import { getDesktopContext } from "../src/lib/computer/desktop";
import { getWinHelper } from "../src/lib/synapse/winHelper";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function main() {
  const sessionId = "uiaprobe-" + Date.now();
  const open = await routeWithSynapse("Please open Windows Clock", { requestId: "probe-open-" + Date.now(), sessionId });
  console.log("OPEN reply:", open.reply, "tools:", open.trace?.tools, "failed:", open.trace?.failedObjectives);
  await sleep(1800);
  const ctx = await getDesktopContext();
  const clockWins = (ctx?.windows || []).filter((w) => /clock/i.test(w.title) || /clock/i.test(w.process));
  console.log("CLOCK WINDOWS:", JSON.stringify(clockWins));
  console.log("FOREGROUND:", ctx?.foregroundHwnd, ctx?.foregroundProcess, ctx?.foregroundTitle);
  for (const w of clockWins) {
    if (!w.hwnd) continue;
    const res = await getWinHelper().request<{ elements?: Array<{ name: string; type: string }> }>(
      "uia_tree",
      { hwnd: w.hwnd, maxItems: 400, maxDepth: 20, readControls: true },
      8000
    ).catch((e) => ({ elements: [], error: String(e) }));
    const els = (res as any).elements || [];
    console.log(`\nHWND ${w.hwnd} title=${JSON.stringify(w.title)} count=${els.length}`);
    console.log("TYPES:", JSON.stringify([...new Set(els.map((e: any) => e.type))]));
    console.log("NAMES:", els.slice(0, 45).map((e: any) => `${e.type}:${e.name}`).join(" | "));
  }
  // Try the locate interaction directly for Timer tab.
  const loc = await routeWithSynapse("Find the Timer tab in Clock", { requestId: "probe-loc-" + Date.now(), sessionId });
  console.log("\nLOCATE reply:", loc.reply);
  console.log("LOCATE trace failures:", JSON.stringify(loc.trace?.failures));
  getWinHelper().kill();
}
main().catch((e) => {
  console.error("PROBE ERROR", e);
  getWinHelper().kill();
  process.exitCode = 1;
});
