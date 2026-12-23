// Real-desktop evaluation suite: 30+ unseen tasks across five applications.
// Every task runs through routeWithSynapse (same production router path as
// /api/chat) and is checked by an independent UI Automation probe script
// (scripts/e2e-verify.ps1), not only by the router reply.
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { routeWithSynapse } from "../src/lib/synapse/unifiedRouter";
import { getDesktopContext } from "../src/lib/computer/desktop";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sessionId = "e2e30-" + Date.now();
const tool = path.join(process.cwd(), "scratch", "live-window-tool.ps1");
const verifyScript = path.join(process.cwd(), "scripts", "e2e-verify.ps1");
const rows: Array<Record<string, unknown>> = [];
let pass = 0;
let fail = 0;

function psTool(args: string[]) {
  spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", tool, ...args], { windowsHide: true, stdio: "ignore" });
}
function probe(hwnd: number, mode: string, name = "") {
  const out = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", verifyScript, "-Hwnd", String(hwnd), "-Mode", mode, "-Name", name], { windowsHide: true, encoding: "utf8", timeout: 9000 });
  try { return JSON.parse(String(out.stdout || "{}").trim().split(/\r?\n/).pop() || "{}"); } catch { return { ok: false, raw: out.stdout }; }
}
async function ctxWindow(re: RegExp) {
  const ctx = await getDesktopContext();
  return (ctx?.windows || []).find((w) => re.test(w.title) || re.test(w.process)) || null;
}
function thumbDiff(a: number[], b: number[]) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}
function scrollMoved(before: { thumb?: any; scroll?: any }, after: { thumb?: any; scroll?: any }) {
  if (thumbDiff(before.thumb?.bytes, after.thumb?.bytes) > 0.2) return true;
  const b = before.scroll?.values || [];
  const a = after.scroll?.values || [];
  if (b.length === a.length && b.length > 0) {
    for (let i = 0; i < b.length; i++) {
      if (Math.abs(Number(a[i].vertical) - Number(b[i].vertical)) > 0.5) return true;
      if (Math.abs(Number(a[i].horizontal) - Number(b[i].horizontal)) > 0.5) return true;
    }
  }
  return false;
}
async function closeWindow(w: { hwnd?: number } | null) {
  if (!w?.hwnd) return;
  psTool(["close", String(w.hwnd)]);
  const hwnd = w.hwnd;
  for (let i = 0; i < 24; i++) {
    await sleep(250);
    const alive = (await getDesktopContext())?.windows?.some((x: any) => x.hwnd === hwnd);
    if (!alive) break;
  }
  await sleep(250);
}
async function openSettingsFresh() {
  for (let attempt = 0; attempt < 4; attempt++) {
    const id = "setup-s-" + Date.now() + "-" + attempt;
    const r = await routeWithSynapse("Please open Windows Settings", { requestId: id, sessionId });
    for (let i = 0; i < 16; i++) {
      await sleep(300);
      const w = await ctxWindow(/^Settings$/i);
      if (w?.hwnd && r.trace?.verified !== false) {
        // Wait until the Settings navigation has rendered its controls.
        for (let j = 0; j < 12; j++) {
          const p: any = probe(Number(w.hwnd), "exists", "^Personalization$");
          if (p.exists) { await sleep(250); return w; }
          await sleep(200);
        }
        return w;
      }
    }
  }
  throw Error("Settings did not reopen for evaluation setup");
}

type Task = {
  app: string;
  prompt: string;
  verify: (reply: string, verified: boolean, trace: any, before?: any) => Promise<{ ok: boolean; detail?: unknown }> | { ok: boolean; detail?: unknown };
  before?: () => Promise<any> | any;
  waitMs?: number;
  window?: () => Promise<{ hwnd?: number } | null>;
};
async function runTask(t: Task) {
  const before = t.before ? await t.before() : undefined;
  const r = await routeWithSynapse(t.prompt, { requestId: "e2e-" + Date.now(), sessionId });
  await sleep(t.waitMs ?? 350);
  const v = await t.verify(String(r.reply || ""), r.trace?.verified === true, r.trace, before);
  const ok = r.trace?.failedObjectives?.length === 0 && r.trace?.verified === true && v.ok;
  const row = {
    app: t.app,
    prompt: t.prompt,
    reply: String(r.reply || "").slice(0, 500),
    routerVerified: r.trace?.verified,
    tools: r.trace?.tools,
    failures: r.trace?.failures,
    ms: r.trace?.latencyMs,
    independent: v,
    pass: ok,
  };
  rows.push(row);
  if (ok) { pass++; console.log(`PASS [${t.app}] ${t.prompt}`); }
  else { fail++; console.log(`FAIL [${t.app}] ${t.prompt} :: ${JSON.stringify(row)}`); }
  return r;
}

async function main() {
  // Clean only test apps we use; leave existing Notepad untouched.
  for (const re of [/^Clock$/i, /^Settings$/i, /Calculator$/i, /Untitled - Paint/i, /^Paint$/i]) {
    const w = await ctxWindow(re);
    if (w?.hwnd) await closeWindow(w);
  }

  // ── Settings: 9 tasks ────────────────────────────────────────────────
  await openSettingsFresh();
  let sw = () => ctxWindow(/^Settings$/i);

  await runTask({
    app: "Settings", prompt: "Find the Search box in Settings", waitMs: 250,
    verify: async () => {
      const w = await sw();
      const r = probe(Number(w?.hwnd), "exists", "^Search box");
      return { ok: Boolean((r as any).exists), detail: r };
    },
  });
  await runTask({
    app: "Settings", prompt: "Type keyboard into the Search box in Settings", waitMs: 450,
    verify: async () => {
      const w = await sw();
      const r = probe(Number(w?.hwnd), "value", "Search box");
      return { ok: (r as any).value === "keyboard", detail: r };
    },
  });
  await closeWindow(await ctxWindow(/^Settings$/i));
  await openSettingsFresh();
  await runTask({
    app: "Settings", prompt: "Page down in Settings", waitMs: 450,
    before: async () => {
      const w = await sw();
      return { thumb: probe(Number(w?.hwnd), "thumb"), scroll: probe(Number(w?.hwnd), "scrollpercent") };
    },
    verify: async (_reply, _verified, _trace, before) => {
      const w = await sw();
      const after = { thumb: probe(Number(w?.hwnd), "thumb"), scroll: probe(Number(w?.hwnd), "scrollpercent") };
      const moved = scrollMoved(before, after);
      return { ok: moved, detail: { moved, before: before?.scroll, after: after.scroll } };
    },
  });
  await runTask({
    app: "Settings", prompt: "Page up in Settings", waitMs: 450,
    before: async () => {
      const w = await sw();
      return { thumb: probe(Number(w?.hwnd), "thumb"), scroll: probe(Number(w?.hwnd), "scrollpercent") };
    },
    verify: async (_reply, _verified, _trace, before) => {
      const w = await sw();
      const after = { thumb: probe(Number(w?.hwnd), "thumb"), scroll: probe(Number(w?.hwnd), "scrollpercent") };
      const moved = scrollMoved(before, after);
      return { ok: moved, detail: { moved, before: before?.scroll, after: after.scroll } };
    },
  });
  await runTask({
    app: "Settings", prompt: "Type network into the Search box in Settings", waitMs: 600,
    verify: async () => {
      const w = await sw();
      const r = probe(Number(w?.hwnd), "value", "Search box");
      return { ok: (r as any).value === "network", detail: r };
    },
  });
  await closeWindow(await ctxWindow(/^Settings$/i));
  await openSettingsFresh();
  for (const nav of ["Personalization", "Apps", "Gaming"]) {
    await runTask({
      app: "Settings", prompt: `Click the ${nav} list item in Settings`, waitMs: 500,
      verify: async () => {
        const w = await sw();
        const r = probe(Number(w?.hwnd), "selected", nav);
        return { ok: (r as any).selected === true, detail: r };
      },
    });
  }
  await runTask({
    app: "Settings", prompt: "Show the visible controls in Settings", waitMs: 250,
    verify: async (reply) => ({ ok: /Search box/i.test(reply) && /Personalization/i.test(reply), detail: reply.slice(0, 160) }),
  });
  await closeWindow(await ctxWindow(/^Settings$/i));

  // ── Calculator: 8 tasks ──────────────────────────────────────────────
  await routeWithSynapse("Please open Calculator", { requestId: "setup-c-" + Date.now(), sessionId });
  await sleep(650);
  const cw = () => ctxWindow(/Calculator$/i);
  const calc = await cw();
  if (!calc?.hwnd) throw Error("Calculator did not open for evaluation setup");
  await runTask({
    app: "Calculator", prompt: "Find the Five button in Calculator", waitMs: 200,
    verify: async (reply) => {
      const w = await cw();
      const r = probe(Number(w?.hwnd), "exists", "^Five$");
      return { ok: /^Five\b/.test(reply) && (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Calculator", prompt: "Click the Five button in Calculator", waitMs: 300,
    verify: async () => {
      const w = await cw();
      const r = probe(Number(w?.hwnd), "exists", "Display is 5");
      return { ok: (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Calculator", prompt: "Click the Plus button in Calculator", waitMs: 300,
    verify: async () => {
      const w = await cw();
      const r = probe(Number(w?.hwnd), "exists", "Expression is 5");
      return { ok: (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Calculator", prompt: "Click the Clear entry button in Calculator", waitMs: 300,
    verify: async () => {
      const w = await cw();
      const r = probe(Number(w?.hwnd), "exists", "Display is 0");
      return { ok: (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Calculator", prompt: "Click the Three button in Calculator", waitMs: 300,
    verify: async () => {
      const w = await cw();
      const r = probe(Number(w?.hwnd), "exists", "Display is 3");
      return { ok: (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Calculator", prompt: "Click the Divide by button in Calculator", waitMs: 300,
    verify: async () => {
      const w = await cw();
      const r = probe(Number(w?.hwnd), "exists", "Expression is .*÷");
      return { ok: (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Calculator", prompt: "List the controls in Calculator", waitMs: 200,
    verify: async (reply) => ({ ok: /Multiply by/i.test(reply) && /Equals/i.test(reply), detail: reply.slice(0, 160) }),
  });
  await runTask({
    app: "Calculator", prompt: "Expand the navigation menu in Calculator", waitMs: 400,
    verify: async () => {
      const w = await cw();
      const r = probe(Number(w?.hwnd), "exists", "Scientific");
      return { ok: (r as any).exists === true, detail: r };
    },
  });
  await closeWindow(await ctxWindow(/Calculator$/i));

  // ── Clock: 4 tasks ───────────────────────────────────────────────────
  await routeWithSynapse("Please open Windows Clock", { requestId: "setup-k-" + Date.now(), sessionId });
  await sleep(950);
  const kw = () => ctxWindow(/^Clock$/i);
  const clock = await kw();
  if (!clock?.hwnd) throw Error("Clock did not open for evaluation setup");
  await runTask({
    app: "Clock", prompt: "Find the Minimize Clock button in Clock", waitMs: 250,
    verify: async (reply) => {
      const w = await kw();
      const r = probe(Number(w?.hwnd), "exists", "^Minimize Clock$");
      return { ok: /^Minimize Clock\b/.test(reply) && (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Clock", prompt: "Find the Toggle navigation button in Clock", waitMs: 250,
    verify: async (reply) => {
      const w = await kw();
      const r = probe(Number(w?.hwnd), "exists", "^Toggle navigation$");
      return { ok: /^Toggle navigation\b/.test(reply) && (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Clock", prompt: "Click the Toggle navigation button in Clock", waitMs: 500,
    verify: async () => {
      const w = await kw();
      const r = probe(Number(w?.hwnd), "exists", "^Alarm$");
      return { ok: (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Clock", prompt: "Find the Alarm tab in Clock", waitMs: 250,
    verify: async (reply) => {
      const w = await kw();
      const r = probe(Number(w?.hwnd), "exists", "^Alarm$");
      return { ok: /^Alarm\b/.test(reply) && (r as any).exists === true, detail: r };
    },
  });
  await closeWindow(await ctxWindow(/^Clock$/i));

  // ── Paint: 7 tasks ───────────────────────────────────────────────────
  await routeWithSynapse("Please open Paint", { requestId: "setup-p-" + Date.now(), sessionId });
  await sleep(1250);
  const pw = () => ctxWindow(/Paint/i);
  const paint = await pw();
  if (!paint?.hwnd) throw Error("Paint did not open for evaluation setup");
  await runTask({
    app: "Paint", prompt: "Find the Fill button in Paint", waitMs: 200,
    verify: async (reply) => {
      const w = await pw();
      const r = probe(Number(w?.hwnd), "exists", "^Fill$");
      return { ok: /^Fill\b/.test(reply) && (r as any).exists === true, detail: r };
    },
  });
  await runTask({
    app: "Paint", prompt: "Find the Colour picker button in Paint", waitMs: 200,
    verify: async (reply) => {
      const w = await pw();
      const r = probe(Number(w?.hwnd), "exists", "^Colour picker$");
      return { ok: /^Colour picker\b/.test(reply) && (r as any).exists === true, detail: r };
    },
  });
  for (const toolName of ["Fill", "Colour picker", "Magnifier"]) {
    await runTask({
      app: "Paint", prompt: `Click the ${toolName} button in Paint`, waitMs: 350,
      verify: async () => {
        const w = await pw();
        const r = probe(Number(w?.hwnd), "toggle", toolName);
        return { ok: (r as any).exists === true && (r as any).state === "On", detail: r };
      },
    });
  }
  await runTask({
    app: "Paint", prompt: "Click the Text button in Paint", waitMs: 350,
    verify: async () => {
      const w = await pw();
      const r = probe(Number(w?.hwnd), "focused");
      return { ok: (r as any).name === "Text", detail: r };
    },
  });
  await runTask({
    app: "Paint", prompt: "Show the visible controls in Paint", waitMs: 200,
    verify: async (reply) => {
      const w = await pw();
      const zoom: any = probe(Number(w?.hwnd), "exists", "^Zoom$");
      const ctx: any = await getDesktopContext();
      const foreground = /paint/i.test(String(ctx?.foregroundTitle || "")) || /mspaint/i.test(String(ctx?.foregroundProcess || ""));
      const labels = reply.split(":").slice(1).join(":").split(" · ").filter(Boolean).length;
      return { ok: /mspaint · \d+ visible control labels/.test(reply) && labels >= 8 && /File/i.test(reply) && /Zoom/i.test(reply) && foreground, detail: { foreground, ctxTitle: ctx?.foregroundTitle, zoom, reply: reply.slice(0, 120) } };
    },
  });
  await closeWindow(await ctxWindow(/Untitled - Paint/i) || await ctxWindow(/Paint/i));

  // ── Notepad read-only locate tasks: 4 tasks ──────────────────────────
  await routeWithSynapse("Please open Notepad", { requestId: "setup-n-" + Date.now(), sessionId });
  await sleep(500);
  const nw = () => ctxWindow(/Notepad/i);
  const np = await nw();
  if (!np?.hwnd) throw Error("Notepad window not available for evaluation");
  for (const control of ["Writing tools", "Add New Tab", "Markdown syntax", "Settings"]) {
    await runTask({
      app: "Notepad", prompt: `Find the ${control} button in Notepad`, waitMs: 200,
      verify: async (reply) => {
        const w = await nw();
        const r = probe(Number(w?.hwnd), "exists", `^${control.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
        return { ok: reply.toLowerCase().startsWith(control.toLowerCase()) && (r as any).exists === true, detail: r };
      },
    });
  }

  // Cleanup test apps; Notepad is left untouched.
  for (const re of [/^Clock$/i, /^Settings$/i, /Calculator$/i, /Untitled - Paint/i, /^Paint$/i]) {
    const w = await ctxWindow(re);
    if (w?.hwnd) await closeWindow(w);
  }
  const raw = { at: new Date().toISOString(), total: rows.length, pass, fail, rows };
  fs.writeFileSync(path.join(process.cwd(), "..", "reports", "skydive-parity", "e2e-30-raw.json"), JSON.stringify(raw, null, 2));
  console.log(`Summary: ${rows.length} tasks, ${pass} passed, ${fail} failed.`);
  if (fail > 0 || rows.length < 30) process.exitCode = 1;
}
main().catch((e) => { console.error("E2E ERROR", e); process.exitCode = 1; });
