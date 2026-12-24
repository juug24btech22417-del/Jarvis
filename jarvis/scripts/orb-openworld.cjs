// Open-world acceptance evaluation through the real production Electron Orb.
// Runs prompts through /orb -> /api/chat -> Synapse. The evaluator only submits
// instructions and observes outcomes independently; it never performs task
// actions on Jarvis's behalf. Prior evidence files are never overwritten.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");

const cwd = process.cwd();
const outDir = process.env.PARITY_OUT || path.join(cwd, "..", "reports", "skydive-parity");
const run = process.env.GOAL_RUN || "openworld";
const out = path.join(outDir, run + "-raw.json");
if (fs.existsSync(out)) throw Error("Preserve prior evidence: " + out);
const casesPath = process.env.GOAL_CASES || path.join(outDir, "openworld-cases.json");
const cases = JSON.parse(fs.readFileSync(casesPath, "utf8").replace(/^\uFEFF/, ""));
const server = process.env.JARVIS_ORB_SERVER || "http://127.0.0.1:3077";
const native = require(path.join(cwd, "src/lib/os/win32.cjs"));
const verifyScript = path.join(cwd, "scripts", "openworld-verify.ps1");
const liveTool = path.join(cwd, "scratch", "live-window-tool.ps1");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const codeExe = path.join(os.homedir(), "AppData/Local/Programs/Microsoft VS Code/Code.exe");
const antiExe = path.join(os.homedir(), "AppData/Local/Programs/Antigravity IDE/Antigravity IDE.exe");
const operaExe = path.join(os.homedir(), "AppData/Local/Programs/Opera/opera.exe");
const office = "C:/Program Files/Microsoft Office/root/Office16";
const sleep = (n) => new Promise((r) => setTimeout(r, n));

app.setPath("userData", path.join(cwd, "scratch", "fixture-profile-" + run));
app.commandLine.appendSwitch("autoplay-policy", "user-gesture-required");
require(path.join(cwd, "overlay", "orb.js"));

const DESKTOP = path.join(os.homedir(), "Desktop");
const stamp = Date.now().toString(36);
const lab = path.join(os.homedir(), "JarvisAcceptance", run + "-" + stamp);
const edgeProfile = path.join(cwd, "scratch", "ow-edge-profile");
const codeProfile = path.join(cwd, "scratch", "ow-code-profile-" + stamp);
const antiProfile = path.join(cwd, "scratch", "ow-anti-profile-" + stamp);
const operaProfile = path.join(cwd, "scratch", "ow-opera-profile-" + stamp);

function sanitize(s) {
  return String(s == null ? "" : s)
    .replaceAll(lab, "%LAB%")
    .replaceAll(os.homedir(), "%USERPROFILE%")
    .replaceAll(edgeProfile, "%EDGE_PROFILE%")
    .slice(0, 1800);
}
function expand(s) {
  return String(s || "").replaceAll("%LAB%", lab);
}
function desktop() { try { return native.getDesktopContextNative(60); } catch { return { windows: [] }; } }
function fgWindow() { const d = desktop(); return (d.windows || []).find((w) => w.hwnd === d.foregroundHwnd) || null; }
function findWin(procRe, titleRe) {
  const d = desktop();
  return (d.windows || []).find((w) => procRe.test(w.process || "") && titleRe.test(w.title || "")) || null;
}
function waitWin(procRe, titleRe, max = 8000) {
  return (async () => {
    const end = Date.now() + max;
    do {
      const w = findWin(procRe, titleRe);
      if (w?.hwnd) return w;
      await sleep(200);
    } while (Date.now() < end);
    return null;
  })();
}
function probe(hwnd, mode, name = "") {
  if (!hwnd) return { ok: false, error: "no hwnd" };
  const o = cp.spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", verifyScript, "-Hwnd", String(hwnd), "-Mode", mode, ...(name ? ["-Name", name] : [])], { windowsHide: true, encoding: "utf8", timeout: 12000, maxBuffer: 8 * 1024 * 1024 });
  try { return JSON.parse(String(o.stdout || "{}").trim().split(/\r?\n/).pop() || "{}"); } catch { return { ok: false, raw: String(o.stdout || "").slice(0, 300) }; }
}
function snapshot(hwnd) { return probe(hwnd, "snapshot"); }
function liveClose(hwnd) {
  if (!hwnd) return;
  cp.spawnSync("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", liveTool, "close", String(hwnd)], { windowsHide: true, timeout: 5000 });
}
function killProfile(profileDir) {
  const base = path.basename(profileDir).replace(/[^a-z0-9-]/gi, "");
  if (!base) return;
  const cmd = "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '" + base + "' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", cmd], { windowsHide: true, timeout: 9000 });
}
async function closeMatching(procRe, titleRe) {
  for (let round = 0; round < 3; round++) {
    const hits = (desktop().windows || []).filter((w) => procRe.test(w.process || "") && titleRe.test(w.title || ""));
    if (!hits.length) break;
    for (const w of hits) liveClose(w.hwnd);
    await sleep(600);
  }
}
function closeOwnTestApps() {
  for (const w of desktop().windows || []) {
    const p = String(w.process || "").toLowerCase(), t = String(w.title || "");
    if (["code", "antigravity ide", "opera", "winword", "powerpnt", "excel", "msedge"].includes(p)) {
      if (p === "msedge" && /Skydive Announcement/i.test(t)) continue;
      liveClose(w.hwnd);
    }
  }
}
function launch(exe, args, label) {
  if (!fs.existsSync(exe)) { console.log("MISSING_EXE", label, exe); return null; }
  const child = cp.spawn(exe, args, { stdio: "ignore", detached: false });
  child.on("error", () => {});
  child.unref();
  return child;
}

function setupFixtures() {
  fs.mkdirSync(lab, { recursive: true });
  for (const name of ["TidyOne", "TidyTwo"]) {
    const dir = path.join(lab, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [f, data] of Object.entries({ "g.md": "md", "h.jpg": "jpg", "i.py": "print('x')", "j.docx": "docx", "k.zip": "zip", "l.json": "{\"a\":1}" })) fs.writeFileSync(path.join(dir, f), data);
  }
  const mkNodeBug = (name, files) => {
    const dir = path.join(lab, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [f, data] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), data);
  };
  mkNodeBug("buggy-node", { "math.js": "function add(a, b) { return a - b; }\nmodule.exports = { add };\n", "test.js": "const assert = require('assert');\nconst { add } = require('./math');\nassert.strictEqual(add(2, 3), 5);\nconsole.log('ALL TESTS PASSED');\n" });
  mkNodeBug("buggy-fix", { "math.js": "function add(a, b) { return a - b; }\nmodule.exports = { add };\n", "test.js": "const assert = require('assert');\nconst { add } = require('./math');\nassert.strictEqual(add(2, 3), 5);\nconsole.log('ALL TESTS PASSED');\n" });
  mkNodeBug("buggy-js", { "ops.js": "function multiply(a, b) { return a + b; }\nmodule.exports = { multiply };\n", "test.js": "const assert = require('assert');\nconst { multiply } = require('./ops');\nassert.strictEqual(multiply(4, 5), 20);\nconsole.log('ALL TESTS PASSED');\n" });
  const py = path.join(lab, "buggy-py");
  fs.mkdirSync(py, { recursive: true });
  fs.writeFileSync(path.join(py, "calc.py"), "def add(a, b):\n    return a - b\n");
  fs.writeFileSync(path.join(py, "test_calc.py"), "import unittest\nfrom calc import add\n\nclass CalcTest(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n\nif __name__ == '__main__':\n    unittest.main()\n");
}

async function preOpenApps() {
  const opened = [];
  const launchAndWait = async (exe, args, procRe, titleRe, label, dialog) => {
    launch(exe, args, label);
    for (let i = 0; i < 45; i++) {
      await sleep(300);
      const w = findWin(procRe, titleRe);
      if (w?.hwnd) {
        if (dialog) {
          const inv = probe(w.hwnd, "invoke", "Don't send optional data");
          if (!inv.ok) probe(w.hwnd, "invoke", "Don.t send optional data");
          await sleep(800);
        }
        opened.push({ label, proc: w.process, title: sanitize(w.title), hwnd: w.hwnd });
        return w;
      }
    }
    opened.push({ label, missing: true });
    return null;
  };
  await launchAndWait(codeExe, ["--user-data-dir=" + codeProfile, "--force-renderer-accessibility", "--new-window"], /code/i, /Visual Studio Code/i, "Visual Studio Code");
  await launchAndWait(antiExe, ["--user-data-dir=" + antiProfile, "--force-renderer-accessibility", "--new-window"], /antigravity/i, /Antigravity IDE/i, "Antigravity IDE");
  await launchAndWait(path.join(office, "WINWORD.EXE"), [], /WINWORD/i, /Word/i, "Word", true);
  await launchAndWait(path.join(office, "POWERPNT.EXE"), [], /POWERPNT/i, /PowerPoint/i, "PowerPoint", true);
  await launchAndWait(path.join(office, "EXCEL.EXE"), [], /EXCEL/i, /Excel/i, "Excel", true);
  await launchAndWait(operaExe, ["--user-data-dir=" + operaProfile, "--no-first-run", "--no-default-browser-check", "--disable-sync", "--new-window", "about:blank"], /opera/i, /Opera/i, "Opera");
  launch(edge, ["--user-data-dir=" + edgeProfile, "--remote-debugging-port=9222", "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-networking", "--disable-features=msEdgeFirstRunExperience,EdgeSignin,msEdgeSyncPromo", "--new-window", "about:blank"], "Edge");
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    try { const r = await fetch("http://127.0.0.1:9222/json/version"); if (r.ok) break; } catch {}
  }
  const edgeWin = await waitWin(/msedge/i, /.*/, 12000);
  opened.push({ label: "Edge", proc: edgeWin?.process || "msedge", title: sanitize(edgeWin?.title || ""), hwnd: edgeWin?.hwnd || null, missing: !edgeWin });
  return opened;
}

async function resetEdgeTabs() {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { chromium } = require("playwright");
      const browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { timeout: 6000 });
      const pages = [];
      for (const ctx of browser.contexts()) for (const p of ctx.pages()) pages.push(p);
      if (!pages.length) { await browser.close().catch(() => {}); return; }
      let blank = pages.find((p) => /^(about:blank|edge:\/\/newtab)/i.test(p.url()));
      if (!blank) {
        const ctx = browser.contexts()[0] || (await browser.newContext());
        blank = await ctx.newPage();
        await blank.goto("about:blank").catch(() => {});
      }
      for (const p of pages) if (p !== blank) await p.close().catch(() => {});
      await blank.bringToFront().catch(() => {});
      await browser.close().catch(() => {});
      return;
    } catch { await sleep(350); }
  }
}

function listFilesRec(dir) {
  const outFiles = [];
  if (!fs.existsSync(dir)) return outFiles;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) outFiles.push(...listFilesRec(full));
    else if (e.isFile()) outFiles.push(path.relative(dir, full));
  }
  return outFiles;
}

async function cdpCheck(spec, reply) {
  let browser;
  try {
    const { chromium } = require("playwright");
    browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { timeout: 6000 });
    const pages = [];
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) pages.push(p);
    const urlRe = spec.urlRe ? new RegExp(spec.urlRe, "i") : null;
    const titleRe = spec.titleRe ? new RegExp(spec.titleRe, "i") : null;
    const candidates = [];
    for (const p of pages) {
      let url = "", title = "", body = "";
      try { url = p.url(); title = await p.title(); body = (await p.locator("body").innerText({ timeout: 2500 })).slice(0, 20000); } catch { continue; }
      if (!/^https?:/i.test(url)) continue;
      if (urlRe && !urlRe.test(url)) continue;
      if (titleRe && !titleRe.test(title)) continue;
      candidates.push({ url, title, body });
    }
    if (!candidates.length) return { ok: false, error: "no matching CDP page", pages: pages.map((p) => p.url()).slice(-10) };
    const hit = candidates[candidates.length - 1];
    const checks = { url: hit.url, title: hit.title };
    if (spec.bodyContains) checks.bodyContains = hit.body.toLowerCase().includes(spec.bodyContains.toLowerCase());
    if (spec.urlRe) checks.urlOk = new RegExp(spec.urlRe, "i").test(hit.url);
    if (spec.titleRe) checks.titleOk = new RegExp(spec.titleRe, "i").test(hit.title);
    const replyText = String(reply || "");
    if (spec.replyRe) checks.replyOk = new RegExp(spec.replyRe, "i").test(replyText);
    if (spec.readReply) {
      const m = replyText.match(/Read in [^:]+:\s*([\s\S]+)$/i);
      const excerpt = m ? m[1].replace(/\s+/g, " ").trim() : "";
      const normBody = hit.body.replace(/\s+/g, " ").toLowerCase();
      const needle = excerpt.slice(0, 90).toLowerCase();
      checks.readExcerpt = excerpt.slice(0, 120);
      checks.readOk = excerpt.length >= 40 && (normBody.includes(needle) || normBody.includes(needle.slice(0, 40)));
    }
    const ok = (!spec.bodyContains || checks.bodyContains) &&
      (!spec.urlRe || checks.urlOk) && (!spec.titleRe || checks.titleOk) &&
      (!spec.replyRe || checks.replyOk) && (!spec.readReply || checks.readOk);
    return { ok, detail: checks };
  } catch (e) {
    return { ok: false, error: "cdp: " + (e.message || String(e)) };
  } finally { try { await browser?.close(); } catch {} }
}

async function verifyIndependent(spec, reply, row) {
  const text = String(reply || "");
  const retry = async (fn) => {
    let r = await fn();
    if (r && r.ok) return r;
    await sleep(500);
    const r2 = await fn();
    return r2 && r2.ok ? r2 : { ...(r || {}), retry: r2 };
  };
  switch (spec.kind) {
    case "uia_contains": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 6000);
      if (!w) return { ok: false, error: "window not found " + spec.proc };
      return await retry(async () => {
        const snap = snapshot(w.hwnd);
        const joined = (snap.items || []).map((x) => String(x.name || "") + " " + String(x.value || "")).join(" ").toLowerCase();
        const ok = (spec.contains || []).every((c) => joined.includes(String(c).toLowerCase()));
        return { ok, detail: { contains: spec.contains, matched: (spec.contains || []).filter((c) => joined.includes(String(c).toLowerCase())) } };
      });
    }
    case "uia":
    case "read_app": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 6000);
      if (!w) return { ok: false, error: "window not found " + spec.proc };
      if (spec.kind === "read_app") {
        const snap = snapshot(w.hwnd);
        const allNames = (snap.items || []).map((x) => String(x.name || "") + " " + String(x.value || "")).join(" ").toLowerCase();
        const m = text.match(/Read in [^:]+:\s*([\s\S]+)$/i);
        const excerpt = m ? m[1].trim() : "";
        const words = [...new Set(excerpt.toLowerCase().match(/[a-z]{4,}/g) || [])].filter((w) => allNames.includes(w));
        return { ok: Boolean(excerpt.length >= 40 && words.length >= 3 && snap.ok !== false), detail: { excerpt: excerpt.slice(0, 120), matchedWords: words.slice(0, 12), controls: (snap.items || []).length } };
      }
      return await retry(async () => {
        const snap = snapshot(w.hwnd);
        const items = snap.items || [];
        const c = spec.check || {};
        const byRe = (re) => items.filter((x) => new RegExp(re, "i").test(String(x.name || "")));
        let ok = true, detail = {};
        if (c.selected) { const hits = byRe(c.selected); ok = ok && hits.some((x) => x.selected === true); detail.selected = hits.slice(0, 4).map((x) => [x.type, x.name, x.selected]); }
        if (c.exists) { const hits = byRe(c.exists); ok = ok && hits.length > 0; detail.exists = hits.slice(0, 5).map((x) => [x.type, x.name]); }
        if (c.expanded) { const hits = byRe(c.expanded); ok = ok && hits.some((x) => String(x.expanded || "").toLowerCase() === "expanded"); detail.expanded = hits.slice(0, 4).map((x) => [x.name, x.expanded]); }
        if (c.notSelected) { const hits = byRe(c.notSelected); ok = ok && hits.every((x) => x.selected !== true); }
        return { ok, detail };
      });
    }
    case "uia_count": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 6000);
      if (!w) return { ok: false, error: "window not found" };
      return await retry(async () => {
        const snap = snapshot(w.hwnd);
        const before = Number(row.pre?.counts?.[spec.type] || 0);
        const after = Number(snap.counts?.[spec.type] || 0);
        return { ok: after >= before + (spec.delta || 1), detail: { type: spec.type, before, after } };
      });
    }
    case "cdp": {
      const r = await retry(() => cdpCheck(spec, text));
      if (!r.ok && spec.allowSafeFailure) {
        return { ok: false, detail: r.detail || r.error, safeFailure: row.claim === false };
      }
      return r;
    }
    case "file": {
      const file = expand(spec.path);
      if (!fs.existsSync(file)) return { ok: false, error: "file missing", path: sanitize(file) };
      const content = fs.readFileSync(file, "utf8");
      const low = content.toLowerCase();
      const ok = content.trim().length >= 20 && (spec.contains || []).every((c) => low.includes(String(c).toLowerCase()));
      return { ok, detail: { bytes: content.length, preview: sanitize(content.slice(0, 180)) } };
    }
    case "research_file": {
      const file = expand(spec.path);
      if (!fs.existsSync(file)) return { ok: false, error: "file missing" };
      const content = fs.readFileSync(file, "utf8"); const low = content.toLowerCase();
      let version = null;
      try {
        const url = spec.registry === "npm" ? "https://registry.npmjs.org/" + spec.package + "/latest" : "https://pypi.org/pypi/" + spec.package + "/json";
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        const data = await res.json();
        version = spec.registry === "npm" ? data.version : data.info?.version;
      } catch {}
      const ok = content.includes(spec.package) && (!version || low.includes(String(version).toLowerCase())) && /https?:\/\//.test(content);
      return { ok, detail: { version, bytes: content.length, preview: sanitize(content.slice(0, 160)) } };
    }
    case "code": {
      const dir = expand(spec.project);
      const r = cp.spawnSync(spec.command, spec.args || [], { cwd: dir, encoding: "utf8", timeout: 15000, windowsHide: true });
      const ok = r.status === (spec.expectExit ?? 0);
      return { ok, detail: { exit: r.status, output: sanitize((String(r.stdout || "") + String(r.stderr || "")).slice(0, 300)), project: sanitize(dir) } };
    }
    case "overlap": {
      const dir = expand(spec.folder);
      const rec = listFilesRec(dir);
      const root = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).length : -1;
      const intervals = row.intervals || [];
      const a = intervals.find((x) => x.tool === "web_research");
      const b = intervals.find((x) => x.tool === "file_organize");
      const overlapMs = a && b ? Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) : 0;
      let okPkg = false;
      try { const res = await fetch("https://registry.npmjs.org/" + spec.package + "/latest", { signal: AbortSignal.timeout(8000) }); const d = await res.json(); okPkg = text.includes(spec.package) && text.includes(String(d.version)); } catch {}
      const okFolder = root === 0 && rec.length === spec.count;
      return { ok: Boolean(okPkg && okFolder && overlapMs > 0), detail: { okPkg, okFolder, overlapMs, intervals: intervals.map((x) => [x.tool, x.start, x.end]), rootFiles: root, recursive: rec.length } };
    }
    case "emergency_stop": {
      const stopped = Boolean(row.cancelResponse?.ok);
      const safeReply = /stop|stop|cancel|interrupt|abort/i.test(text);
      const noFalse = row.claim === false || !row.claim;
      return { ok: Boolean(stopped && safeReply && noFalse), detail: { cancelResponse: row.cancelResponse, claim: row.claim, reply: text.slice(0, 200) } };
    }
    case "interrupt_safe": {
      const dir = expand(spec.folder);
      const rec = listFilesRec(dir);
      const root = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).length : -1;
      const steered = /stop|interrupt|cancel/i.test(text) || Boolean(row.interruptResponse?.ok);
      const folderState = { rootFiles: root, recursive: rec.length };
      return { ok: Boolean(steered && !row.claim || (row.claim === true && root === 0 && rec.length === 6 && /stop|interrupt|cancel/i.test(text))), detail: { interruptResponse: row.interruptResponse, claim: row.claim, folderState, reply: text.slice(0, 200) } };
    }
    default: return { ok: false, error: "unknown verify kind " + spec.kind };
  }
}

const wait = async (fn, max = 12000) => { const start = Date.now(); do { const value = await fn(); if (value) return value; await sleep(40); } while (Date.now() - start < max); throw Error("Timed out waiting for UI"); };
function systemSample() {
  try {
    const r = cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-Process node,electron,Code,Antigravity*,WINWORD,POWERPNT,EXCEL,opera,msedge -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum | Select-Object Count,Sum | ConvertTo-Json -Compress"], { windowsHide: true, encoding: "utf8", timeout: 7000 });
    const v = JSON.parse(String(r.stdout || "{}").trim());
    return { count: v.Count ?? 0, totalWsMiB: Math.round(Number(v.Sum || 0) / 1048576) };
  } catch { return null; }
}

async function main() {
  const started = Date.now();
  try { killProfile(edgeProfile); fs.rmSync(edgeProfile, { recursive: true, force: true }); } catch {}
  closeOwnTestApps();
  await sleep(600);
  setupFixtures();
  fs.mkdirSync(outDir, { recursive: true });
  const rows = [];
  const preopened = await preOpenApps();
  console.log("PREOPENED", JSON.stringify(preopened));
  const win = await wait(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/orb")), 45000);
  const wc = win.webContents, js = (code) => wc.executeJavaScript(code);
  const input = "main.orb-surface form input[placeholder*='Ask']";
  const coords = (sel) => js("(()=>{const el=document.querySelector(" + JSON.stringify(sel) + ");if(!el)return null;const b=el.getBoundingClientRect();return b.width>0&&b.height>0?{x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)}:null})()");
  const click = async (sel) => { const point = await wait(() => coords(sel), 10000); for (const type of ["mouseMove", "mouseDown", "mouseUp"]) wc.sendInputEvent({ type, ...point, button: "left", clickCount: 1 }); };
  await wait(async () => (await coords(input)) || (await coords(".island-glass canvas")), 30000);
  console.log("ready", win.isVisible(), win.getBounds());
  const sample = () => { const ps = app.getAppMetrics(); return { count: ps.length, wsMiB: Math.round(ps.reduce((a, v) => a + v.memory.workingSetSize, 0) / 1024), cpu: ps.reduce((a, v) => a + v.cpu.percentCPUUsage, 0).toFixed(1) }; };
  const summary = { run, startedAt: new Date(started).toISOString(), casesPath: path.basename(casesPath), preopened, cases: cases.length, systemStart: systemSample() };

  let serial = 0;
  for (const c of cases) {
    const row = { id: c.id || (run + "-" + (++serial)), category: c.category, prompt: sanitize(c.prompt), started: Date.now() };
    try {
      win.focus(); wc.focus();
      if (!(await coords(input))) await click(".island-glass canvas");
      await wait(() => coords(input), 5000);
      await js("document.querySelector(" + JSON.stringify(input) + ").focus()");
      await wait(() => js("document.activeElement.matches(" + JSON.stringify(input) + ")"), 2200);
      // Capture independent pre-state for count assertions.
      if (c.verify?.kind === "uia_count") {
        const w = findWin(new RegExp(c.verify.proc, "i"), new RegExp(c.verify.title, "i"));
        if (w?.hwnd) { const snap = snapshot(w.hwnd); row.pre = { counts: snap.counts || {}, controls: (snap.items || []).length }; }
      }
      const instruction = c.prompt.replaceAll("%LAB%", lab);
      await wc.insertText(instruction);
      await wait(() => js("document.activeElement.value===" + JSON.stringify(instruction)), 2500);
      const before = await js("Object.keys(window.__jarvisResponses||{})");
      row.submitted = Date.now();
      let timer = null;
      if (c.disrupt?.foreground) {
        timer = setTimeout(() => {
          try {
            const term = (desktop().windows || []).find((w) => /windowsterminal/i.test(w.process || ""));
            if (term?.hwnd) native.focusExact(term.hwnd);
          } catch {}
        }, c.disrupt.delayMs || 500);
      }
      if (c.cancel) {
        timer = setTimeout(async () => {
          try {
            const res = await fetch(server + "/api/synapse", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "emergency_stop", sessionId: "desktop" }) });
            row.cancelResponse = await res.json();
          } catch (e) { row.cancelResponse = { ok: false, error: String(e.message || e) }; }
        }, c.cancel.delayMs || 250);
      }
      if (c.interrupt) {
        timer = setTimeout(async () => {
          try {
            const res = await fetch(server + "/api/synapse", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "interrupt", sessionId: "orb_desktop", text: c.interrupt.text }) });
            row.interruptResponse = await res.json();
          } catch (e) { row.interruptResponse = { ok: false, error: String(e.message || e) }; }
        }, c.interrupt.delayMs || 250);
      }
      await js("document.activeElement.form.requestSubmit()");
      row.accepted = await js("!document.querySelector(" + JSON.stringify(input) + ")?.value");
      const r = await wait(() => js("Object.values(window.__jarvisResponses||{}).find(x=>!" + JSON.stringify(before) + ".includes(x.requestId))||null"), 95000);
      if (timer) clearTimeout(timer);
      row.ms = Date.now() - row.submitted;
      row.reply = sanitize(String(r.content || ""));
      row.route = r.synapse?.decision;
      row.tools = r.synapse?.tools;
      row.claim = r.synapse?.verified;
      row.calls = r.synapse?.apiCalls ?? null;
      row.models = Array.isArray(r.synapse?.models) ? r.synapse.models.length : 0;
      row.evidence = r.synapse?.evidence || [];
      row.failures = r.synapse?.failures || [];
      row.failedObjectives = r.synapse?.failedObjectives || [];
      row.unresolvedObjectives = r.synapse?.unresolvedObjectives || [];
      row.intervals = r.synapse?.intervals || [];
      row.recovered = row.evidence.some((e) => /Recovered interaction after environment change/i.test(String(e)));
      row.userIntervention = /Which one\?|Which folder|Name one exact|Could not match|No free provider/i.test(row.reply);
      await sleep(c.waitMs ?? 350);
      const v = await verifyIndependent(c.verify, row.reply, row);
      row.independent = v;
      // Strict pass: all requested outcomes independently verified; claim must be true unless a disruption explicitly allows a safe failure.
      row.pass = c.verify?.kind === "emergency_stop"
        ? v.ok === true && row.claim === false
        : c.verify?.kind === "interrupt_safe"
          ? v.ok === true && (row.claim === false || row.failedObjectives.length === 0)
          : v.ok === true && row.claim === true && row.failedObjectives.length === 0;
      row.classification = row.pass ? "PASS" : (row.failures.length || row.failedObjectives.length || row.error) ? "FAIL" : (row.claim === true && !v.ok ? "UNVERIFIED" : "FAIL");
      row.electron = sample();
      if (c.verify?.kind === "cdp" || c.verify?.kind === "overlap" || c.verify?.kind === "file" || c.verify?.kind === "research_file" || c.verify?.kind === "interrupt_safe") {
        await resetEdgeTabs();
      }
    } catch (e) {
      row.error = sanitize(e.message || String(e));
      row.ms = row.submitted ? Date.now() - row.submitted : null;
      row.pass = false;
      row.classification = "FAIL";
    }
    rows.push(row);
    fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
    console.log(row.id, row.pass ? "PASS" : row.classification || "FAIL", row.category, row.ms, row.route || row.error || "", row.reply ? JSON.stringify(row.reply.slice(0, 80)) : "");
    if (!row.submitted && row.error) break;
    await sleep(220);
  }
  closeOwnTestApps();
  await sleep(600);
  killProfile(edgeProfile); killProfile(codeProfile); killProfile(antiProfile); killProfile(operaProfile);
  try { fs.rmSync(lab, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(edgeProfile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(codeProfile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(antiProfile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(operaProfile, { recursive: true, force: true }); } catch {}
  summary.systemEnd = systemSample();
  summary.finishedAt = new Date().toISOString();
  summary.totalMs = Date.now() - started;
  summary.passed = rows.filter((r) => r.pass).length;
  summary.failed = rows.filter((r) => !r.pass).length;
  summary.passRate = rows.length ? Number((summary.passed / rows.length).toFixed(3)) : 0;
  const lat = rows.filter((r) => r.pass && typeof r.ms === "number").map((r) => r.ms).sort((a, b) => a - b);
  const p95 = lat.length ? lat[Math.min(lat.length - 1, Math.ceil(lat.length * 0.95) - 1)] : null;
  summary.latency = { n: lat.length, min: lat[0] ?? null, median: lat.length ? lat[Math.floor(lat.length / 2)] : null, p95, max: lat.length ? lat[lat.length - 1] : null, mean: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null };
  summary.modelCalls = rows.reduce((a, r) => a + (Number(r.models) || 0), 0);
  summary.apiCalls = rows.reduce((a, r) => a + (Number(r.calls) || 0), 0);
  summary.electronWsMiBMax = Math.max(0, ...rows.map((r) => Number(r.electron?.wsMiB) || 0));
  summary.userInterventionTasks = rows.filter((r) => r.userIntervention || r.error).length;
  summary.falseCompletionClaims = rows.filter((r) => r.claim === true && r.independent && !r.independent.ok).length;
  summary.strategies = {};
  summary.classifications = {};
  summary.byCategory = {};
  for (const r of rows) {
    const k = r.route || "failed-route";
    summary.strategies[k] = (summary.strategies[k] || 0) + 1;
    summary.classifications[r.classification || "FAIL"] = (summary.classifications[r.classification || "FAIL"] || 0) + 1;
    const b = summary.byCategory[r.category] || (summary.byCategory[r.category] = { pass: 0, fail: 0 });
    b[r.pass ? "pass" : "fail"]++;
  }
  fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
  console.log("SUMMARY", JSON.stringify(summary));
}

void main().catch((e) => { console.error("FATAL", e); try { fs.writeFileSync(out + ".fatal.txt", String(e?.stack || e)); } catch {} process.exitCode = 1; });
