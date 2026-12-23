// Real Electron Orb evaluation for goal-level computer autonomy.
// Runs prompts through the actual /orb UI form -> /api/chat -> Synapse router,
// and checks every outcome independently (UIA probe, filesystem, registry, runtime).
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");
const { pathToFileURL } = require("node:url");

const cwd = process.cwd();
const outDir = process.env.PARITY_OUT || path.join(cwd, "..", "reports", "skydive-parity");
const run = process.env.GOAL_RUN || "heldout";
const out = path.join(outDir, run + "-raw.json");
if (fs.existsSync(out)) throw Error("Preserve prior evidence: " + out);
const cases = JSON.parse(fs.readFileSync(process.env.GOAL_CASES || path.join(outDir, "heldout-cases.json"), "utf8"));
const native = require(path.join(cwd, "src/lib/os/win32.cjs"));
const verifyScript = path.join(cwd, "scripts", "e2e-verify.ps1");
const liveTool = path.join(cwd, "scratch", "live-window-tool.ps1");
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const sleep = (n) => new Promise((r) => setTimeout(r, n));

app.setPath("userData", path.join(cwd, "scratch", "fixture-profile-" + run));
app.commandLine.appendSwitch("autoplay-policy", "user-gesture-required");
require(path.join(cwd, "overlay", "orb.js"));

const DESKTOP = path.join(os.homedir(), "Desktop");
const stamp = Date.now().toString(36);
const lab = path.join(os.homedir(), "JarvisAcceptance", run + "-" + stamp);
const organizeDir = path.join(lab, "Tidy");
const archiveName = "JarvisHeldout-Archive-" + stamp;
const shotsName = "JarvisHeldout-Shots-" + stamp;
const archiveDir = path.join(DESKTOP, archiveName);
const shotsDir = path.join(DESKTOP, shotsName);
const edgeFixtureUrl = pathToFileURL(path.join(cwd, "scripts", "fixtures", "heldout.html")).href;
const ocrProfile = path.join(cwd, "scratch", "edge-profile-heldout-ocr-" + stamp);
const domProfile = path.join(cwd, "scratch", "edge-profile-heldout-dom-" + stamp);

function sanitize(s) {
  return String(s == null ? "" : s)
    .replaceAll(lab, "%LAB%")
    .replaceAll(os.homedir(), "%USERPROFILE%")
    .slice(0, 1800);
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
function waitFg(procRe, titleRe, max = 6000) {
  return (async () => {
    const end = Date.now() + max;
    do {
      const w = fgWindow();
      if (w && procRe.test(w.process || "") && titleRe.test(w.title || "")) return w;
      await sleep(200);
    } while (Date.now() < end);
    return null;
  })();
}
function probe(hwnd, mode, name = "") {
  if (!hwnd) return { ok: false, error: "no hwnd" };
  const o = cp.spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", verifyScript, "-Hwnd", String(hwnd), "-Mode", mode, "-Name", name], { windowsHide: true, encoding: "utf8", timeout: 9000 });
  try { return JSON.parse(String(o.stdout || "{}").trim().split(/\r?\n/).pop() || "{}"); } catch { return { ok: false, raw: String(o.stdout || "").slice(0, 200) }; }
}
function liveClose(hwnd) {
  if (!hwnd) return;
  cp.spawnSync("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", liveTool, "close", String(hwnd)], { windowsHide: true, timeout: 5000 });
}
async function closeMatching(procRe, titleRe) {
  for (let round = 0; round < 3; round++) {
    const d = desktop();
    const hits = (d.windows || []).filter((w) => procRe.test(w.process || "") && titleRe.test(w.title || ""));
    if (!hits.length) break;
    for (const w of hits) liveClose(w.hwnd);
    await sleep(600);
  }
}
function killEdgeAll() {
  cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-Process msedge -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue"], { windowsHide: true, timeout: 8000 });
}
function killEdgeProfile(profileDir) {
  const base = path.basename(profileDir).replace(/[^a-z0-9-]/gi, "");
  if (!base) return;
  const cmd = "Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object { $_.CommandLine -match '" + base + "' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", cmd], { windowsHide: true, timeout: 8000 });
}
function closeTestApps() {
  const d = desktop();
  for (const w of d.windows || []) {
    const p = String(w.process || "").toLowerCase();
    const t = String(w.title || "");
    if ((["applicationframehost", "mspaint", "msedge"].includes(p) && /^(Settings|Clock|Calculator|Untitled - Paint|Paint|Heldout Workspace|PopupHost)/i.test(t)) || (p === "explorer" && /Downloads|Documents|Pictures|Desktop/i.test(t)) || (p === "notepad" && /^Untitled - Notepad$/i.test(t)) || p === "code") liveClose(w.hwnd);
  }
}
function setupFixtures() {
  fs.mkdirSync(organizeDir, { recursive: true });
  for (const [n, data] of Object.entries({ "g.md": "doc-md-heldout", "h.jpg": "jpg-heldout", "i.py": "print('heldout')", "j.docx": "docx-heldout", "k.zip": "zip-heldout", "l.json": "{\"heldout\":true}" })) fs.writeFileSync(path.join(organizeDir, n), data);
  fs.mkdirSync(archiveDir, { recursive: true });
  fs.writeFileSync(path.join(archiveDir, "tiny.txt"), "a");
  fs.writeFileSync(path.join(archiveDir, "large.txt"), "x".repeat(5000));
  fs.writeFileSync(path.join(archiveDir, "medium.txt"), "m".repeat(300));
  fs.writeFileSync(path.join(archiveDir, "scan.pdf"), "pdf-heldout");
  fs.mkdirSync(shotsDir, { recursive: true });
  fs.writeFileSync(path.join(shotsDir, "older.png"), "old");
  return sleep(750).then(() => fs.writeFileSync(path.join(shotsDir, "newest.png"), "new"));
}
function cleanupFixtures() {
  for (const p of [lab, archiveDir, shotsDir, ocrProfile, domProfile]) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }
}
async function preOpenApps() {
  const cmds = [
    "Start-Process calc.exe",
    "Start-Process mspaint.exe",
    "Start-Process explorer.exe 'shell:AppsFolder\\Microsoft.WindowsAlarms_8wekyb3d8bbwe!App'",
    "Start-Process explorer.exe",
  ];
  for (const c of cmds) cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", c], { windowsHide: true, timeout: 7000 });
  await sleep(3200);
  const names = (desktop().windows || []).map((w) => `${w.process}:${w.title}`);
  return names;
}
async function launchEdgeFixture(profileDir, port) {
  killEdgeProfile(profileDir);
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  const args = ["--user-data-dir=" + profileDir, "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-background-networking", "--disable-features=msEdgeFirstRunExperience,EdgeSignin,msEdgeSyncPromo", ...(port ? ["--remote-debugging-port=" + port] : []), "--new-window", edgeFixtureUrl];
  const child = cp.spawn(edge, args, { stdio: "ignore" });
  child.unref();
  if (port) {
    for (let i = 0; i < 60; i++) {
      await sleep(300);
      try { const r = await fetch("http://127.0.0.1:" + port + "/json/version"); if (r.ok) break; } catch {}
    }
  }
  const w = await waitWin(/msedge/i, /Heldout Workspace/i, 20000);
  if (!w?.hwnd) throw Error("Edge fixture window did not open");
  await sleep(800);
  return w;
}
async function closeEdgeFixture() {
  await closeMatching(/msedge/i, /Heldout Workspace/i);
  killEdgeProfile(ocrProfile);
  killEdgeProfile(domProfile);
  await sleep(300);
}

function listFilesRec(dir) {
  const outFiles = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) outFiles.push(...listFilesRec(full));
    else if (e.isFile()) outFiles.push(path.relative(dir, full));
  }
  return outFiles;
}
async function verifyIndependent(spec, reply) {
  const text = String(reply || "");
  const retryProbe = async (fn) => {
    let r = await fn();
    if (r && r.ok) return r;
    await sleep(450);
    const r2 = await fn();
    return r2 && r2.ok ? r2 : { ...(r || {}), retry: r2 };
  };
  switch (spec.kind) {
    case "uia_selected": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 5000);
      if (!w) return { ok: false, error: "window not found" };
      const p = await retryProbe(async () => { const q = probe(w.hwnd, "selected", spec.name); return { ok: q.selected === true, q }; });
      return { ok: p.ok === true, detail: p.q || p };
    }
    case "uia_exists": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 5000);
      if (!w) return { ok: false, error: "window not found" };
      const p = await retryProbe(async () => { const q = probe(w.hwnd, "exists", spec.name); return { ok: q.exists === true, q }; });
      return { ok: p.ok === true && (!spec.replyRe || new RegExp(spec.replyRe, "i").test(text)), detail: p.q || p };
    }
    case "uia_toggle": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 5000);
      if (!w) return { ok: false, error: "window not found" };
      const p = await retryProbe(async () => { const q = probe(w.hwnd, "toggle", spec.name); return { ok: q.exists === true && String(q.state || "").toLowerCase() === String(spec.state).toLowerCase(), q }; });
      return { ok: p.ok === true, detail: p.q || p };
    }
    case "uia_expanded": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 5000);
      if (!w) return { ok: false, error: "window not found" };
      const p = await retryProbe(async () => { const q = probe(w.hwnd, "expanded", spec.name); return { ok: q.exists === true && String(q.state || "").toLowerCase() === String(spec.state).toLowerCase(), q }; });
      return { ok: p.ok === true, detail: p.q || p };
    }
    case "uia_value": {
      const w = await waitWin(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 5000);
      if (!w) return { ok: false, error: "window not found" };
      const p = await retryProbe(async () => { const q = probe(w.hwnd, "value", spec.edit); const v = String(q.value || ""); return { ok: q.found === true && (spec.contains ? v.toLowerCase().includes(String(spec.contains).toLowerCase()) : v === spec.equals), q }; });
      return { ok: p.ok === true, detail: p.q || p };
    }
    case "foreground": {
      const w = await waitFg(new RegExp(spec.proc, "i"), new RegExp(spec.title, "i"), 5000);
      const fg = fgWindow();
      return { ok: Boolean(w), detail: fg ? { process: fg.process, title: fg.title } : null };
    }
    case "edge_address": {
      let w = null;
      for (let i = 0; i < 20; i++) { const f = fgWindow(); if (f && /msedge/i.test(f.process || "")) { w = f; break; } await sleep(200); }
      if (!w) w = findWin(/msedge/i, /.*/);
      if (!w) return { ok: false, error: "no Edge window" };
      const p = await retryProbe(async () => { const q = probe(w.hwnd, "value", "Address and search bar"); const v = String(q.value || (q.found === false ? "" : "")); const ok = q.found === true && v.toLowerCase().includes(String(spec.contains).toLowerCase()); return { ok, q }; });
      return { ok: p.ok === true, detail: p.q || p };
    }
    case "edge_title": {
      const end = Date.now() + 7000;
      do {
        const w = findWin(/msedge/i, new RegExp(spec.regex, "i"));
        if (w?.hwnd) return { ok: true, detail: { title: sanitize(w.title), foreground: (fgWindow() || {}).title ? true : false } };
        await sleep(250);
      } while (Date.now() < end);
      return { ok: false, error: "Edge title did not match " + spec.regex };
    }
    case "edge_title_absent": {
      await sleep(1200);
      const all = (desktop().windows || []).filter((w) => /msedge/i.test(w.process || ""));
      const hit = all.find((w) => new RegExp(spec.regex, "i").test(w.title || ""));
      const rightPage = all.some((w) => new RegExp(spec.fixtureTitle || "Heldout Workspace", "i").test(w.title || ""));
      return { ok: !hit && rightPage, detail: { edgeTitles: all.map((w) => sanitize(w.title)), fixtureOpen: rightPage, forbiddenMatch: hit ? sanitize(hit.title) : null } };
    }
    case "file_choose": {
      const dir = spec.folder === "Archive" ? archiveDir : spec.folder === "Shots" ? shotsDir : path.join(lab, spec.folder);
      const files = fs.readdirSync(dir).filter((f) => new RegExp("\\." + spec.kindName + "$", "i").test(f)).map((f) => { const s = fs.statSync(path.join(dir, f)); return { f, size: s.size, time: s.birthtimeMs || s.mtimeMs, mtime: s.mtimeMs }; });
      const ranked = [...files].sort((a, b) => /largest|smallest/.test(spec.rank) ? (spec.rank === "smallest" ? a.size - b.size : b.size - a.size) : (spec.rank === "latest" ? (b.time - a.time) || (b.mtime - a.mtime) : (a.time - b.time)));
      const expected = ranked[0]?.f;
      return { ok: expected === spec.expect && text.includes(spec.expect), detail: { expected, files: files.map((x) => [x.f, x.size, Math.round(x.time)]) } };
    }
    case "folder_summary": {
      const dir = spec.folder === "Archive" ? archiveDir : spec.folder === "Shots" ? shotsDir : path.join(lab, spec.folder);
      const all = fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile());
      const counts = {};
      for (const f of all) { const e = path.extname(f).slice(1).toLowerCase(); counts[e] = (counts[e] || 0) + 1; }
      const ok = all.length === spec.files && Object.entries(spec.groups).every(([k, n]) => counts[k] === n && text.includes(n + " " + k)) && text.includes(spec.files + " files");
      return { ok, detail: { all, counts } };
    }
    case "organize": {
      const dir = path.join(lab, spec.folder);
      const rootFiles = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
      const dirs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
      const rec = listFilesRec(dir);
      const ok = new RegExp("Organized " + spec.count + " files").test(text) && rootFiles.length === 0 && rec.length === spec.count && dirs.length > 0;
      return { ok, detail: { rootFiles, dirs, recursiveCount: rec.length } };
    }
    case "research": {
      const detail = {};
      let ok = true;
      for (const p of spec.packages) {
        let version = null;
        try {
          const url = p.registry === "npm" ? "https://registry.npmjs.org/" + p.name + "/latest" : "https://pypi.org/pypi/" + p.name + "/json";
          const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
          const data = await res.json();
          version = p.registry === "npm" ? data.version : data?.info?.version;
        } catch (e) { detail[p.name] = { error: String(e.message || e) }; ok = false; continue; }
        const hit = Boolean(version) && text.includes(p.name) && text.includes(String(version));
        detail[p.name] = { registry: p.registry, version, hit };
        if (!hit) ok = false;
      }
      return { ok, detail };
    }
    case "code_run": {
      const file = path.join(lab, spec.filename);
      if (!fs.existsSync(file)) return { ok: false, error: "output file missing" };
      const src = fs.readFileSync(file, "utf8").slice(0, 500);
      const runner = spec.runner || "node";
      const r = cp.spawnSync(runner, [file], { windowsHide: true, encoding: "utf8", timeout: 12000 });
      const stdout = String(r.stdout || "").trim().slice(0, 200);
      const ok = r.status === 0 && stdout.includes(String(spec.expect));
      return { ok, detail: { file: path.basename(file), bytes: fs.statSync(file).size, stdout, status: r.status, stderr: String(r.stderr || "").slice(0, 120), sourceHasPrint: /print\s*\(|console\.log\s*\(/.test(src) } };
    }
    case "multi": {
      const detail = [];
      let ok = true;
      for (const check of spec.checks) {
        const r = await verifyIndependent(check, reply);
        detail.push({ kind: check.kind, name: check.name, ok: r.ok, detail: r.detail || r.error || null });
        if (!r.ok) ok = false;
      }
      return { ok, detail };
    }
    default:
      return { ok: false, error: "unknown verifier kind" };
  }
}

const wait = async (fn, max = 12000) => { const start = Date.now(); do { const value = await fn(); if (value) return value; await sleep(40); } while (Date.now() - start < max); throw Error("Timed out waiting for UI"); };
function systemSample() {
  try {
    const r = cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-Process node,electron -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum | Select-Object Count,Sum | ConvertTo-Json -Compress"], { windowsHide: true, encoding: "utf8", timeout: 6000 });
    const v = JSON.parse(String(r.stdout || "{}").trim());
    return { count: v.Count ?? 0, totalWsMiB: Math.round(Number(v.Sum || 0) / 1048576) };
  } catch { return null; }
}

async function main() {
  const started = Date.now();
  closeTestApps();
  await sleep(500);
  const d0 = desktop();
  const preexistingEdge = new Set((d0.windows || []).filter((w) => /msedge/i.test(w.process || "")).map((w) => w.hwnd));
  if (!preexistingEdge.size) killEdgeAll();
  await setupFixtures();
  const preopened = await preOpenApps();
  fs.mkdirSync(outDir, { recursive: true });
  const rows = [];
  const summary = { run, startedAt: new Date(started).toISOString(), preexistingEdge: preexistingEdge.size, preopened, cases: cases.length, systemStart: systemSample() };

  const win = await wait(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/orb")), 45000);
  const wc = win.webContents, js = (code) => wc.executeJavaScript(code);
  const input = "main.orb-surface form input[placeholder*='Ask']";
  const coords = (sel) => js("(()=>{const el=document.querySelector(" + JSON.stringify(sel) + ");if(!el)return null;const b=el.getBoundingClientRect();return b.width>0&&b.height>0?{x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)}:null})()");
  const click = async (sel) => { const point = await wait(() => coords(sel), 10000); for (const type of ["mouseMove", "mouseDown", "mouseUp"]) wc.sendInputEvent({ type, ...point, button: "left", clickCount: 1 }); };
  await wait(async () => (await coords(input)) || (await coords(".island-glass canvas")), 30000);
  console.log("ready", win.isVisible(), win.getBounds());
  const sample = () => { const ps = app.getAppMetrics(); return { count: ps.length, wsMiB: Math.round(ps.reduce((a, v) => a + v.memory.workingSetSize, 0) / 1024), cpu: ps.reduce((a, v) => a + v.cpu.percentCPUUsage, 0).toFixed(1) }; };

  const edgePhase = { current: null };
  let serial = 0;
  for (const c of cases) {
    const row = { id: run + "-" + (++serial), category: c.category, prompt: sanitize(c.prompt), started: Date.now() };
    try {
      if (c.fixture === "ocr") {
        if (edgePhase.current) await closeEdgeFixture();
        await launchEdgeFixture(ocrProfile, null);
        row.fixture = "OCR Edge fixture (no CDP)";
        edgePhase.current = "ocr";
      }
      if (c.fixture === "dom") {
        if (edgePhase.current !== "dom") {
          if (edgePhase.current) await closeEdgeFixture();
          await launchEdgeFixture(domProfile, 9222);
          row.fixture = "DOM Edge fixture (CDP 9222)";
          edgePhase.current = "dom";
        }
      }
      win.focus(); wc.focus();
      if (!(await coords(input))) await click(".island-glass canvas");
      await wait(() => coords(input), 5000);
      await js("document.querySelector(" + JSON.stringify(input) + ").focus()");
      await wait(() => js("document.activeElement.matches(" + JSON.stringify(input) + ")"), 2200);
      const instruction = c.prompt.replaceAll("%LAB%", lab).replaceAll("%ARCHIVE%", archiveName).replaceAll("%SHOTS%", shotsName).replaceAll("%TIDY%", organizeDir);
      await wc.insertText(instruction);
      await wait(() => js("document.activeElement.value===" + JSON.stringify(instruction)), 2500);
      const before = await js("Object.keys(window.__jarvisResponses||{})");
      row.submitted = Date.now();
      await js("document.activeElement.form.requestSubmit()");
      row.accepted = await js("!document.querySelector(" + JSON.stringify(input) + ")?.value");
      const r = await wait(() => js("Object.values(window.__jarvisResponses||{}).find(x=>!" + JSON.stringify(before) + ".includes(x.requestId))||null"), 95000);
      row.ms = Date.now() - row.submitted;
      row.reply = sanitize(String(r.content || "").replace(/(Visible text · )[^\n]*/ig, "$1[withheld]"));
      row.route = r.synapse?.decision;
      row.tools = r.synapse?.tools;
      row.claim = r.synapse?.verified;
      row.calls = r.synapse?.apiCalls ?? null;
      row.models = Array.isArray(r.synapse?.models) ? r.synapse.models.length : 0;
      row.evidence = r.synapse?.evidence || [];
      row.failures = r.synapse?.failures || [];
      row.failedObjectives = r.synapse?.failedObjectives || [];
      row.unresolvedObjectives = r.synapse?.unresolvedObjectives || [];
      row.recovered = row.evidence.some((e) => /^Recovered interaction after environment change/.test(String(e)));
      row.userIntervention = /Which one\?|Which folder|Name one exact|Could not match|No free provider/i.test(row.reply);
      await sleep(c.waitMs ?? 350);
      const v = await verifyIndependent(c.verify, row.reply);
      row.independent = v;
      row.expectNoClaim = Boolean(c.expectNoClaim);
      row.pass = c.expectNoClaim
        ? row.claim === false && v.ok === true && (row.failedObjectives.length > 0 || row.failures.length > 0 || row.unresolvedObjectives.length > 0)
        : row.failedObjectives.length === 0 && row.claim === true && v.ok === true;
      row.electron = sample();
      if (edgePhase.current && c.fixture && c.closeFixture) { await closeEdgeFixture(); edgePhase.current = null; }
      if (c.cleanup === "edge") { await closeMatching(/msedge/i, /.*/); killEdgeAll(); await sleep(350); }
    } catch (e) {
      row.error = sanitize(e.message || String(e));
      row.ms = row.submitted ? Date.now() - row.submitted : null;
      row.pass = false;
    }
    rows.push(row);
    fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
    console.log(row.id, row.pass ? "PASS" : "FAIL", row.category, row.ms, row.route || row.error || "", row.reply ? JSON.stringify(row.reply.slice(0, 80)) : "");
    if (!row.submitted && row.error) break;
    await sleep(220);
  }
  // Final cleanup of test windows and fixtures; never touch Notepad/Chrome.
  closeTestApps();
  await closeEdgeFixture();
  await sleep(500);
  cleanupFixtures();
  summary.systemEnd = systemSample();
  summary.finishedAt = new Date().toISOString();
  summary.totalMs = Date.now() - started;
  summary.passed = rows.filter((r) => r.pass).length;
  summary.failed = rows.filter((r) => !r.pass).length;
  summary.passRate = rows.length ? Number((summary.passed / rows.length).toFixed(3)) : 0;
  summary.latency = (() => { const ms = rows.filter((r) => r.pass && typeof r.ms === "number").map((r) => r.ms).sort((a, b) => a - b); return { n: ms.length, min: ms[0] ?? null, median: ms.length ? ms[Math.floor(ms.length / 2)] : null, max: ms[ms.length - 1] ?? null, mean: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null }; })();
  summary.modelCalls = rows.reduce((a, r) => a + (Number(r.models) || 0), 0);
  summary.apiCalls = rows.reduce((a, r) => a + (Number(r.calls) || 0), 0);
  summary.electronWsMiBMax = Math.max(0, ...rows.map((r) => Number(r.electron?.wsMiB) || 0));
  summary.recoveryInRun = rows.filter((r) => r.recovered).length;
  summary.userInterventionTasks = rows.filter((r) => r.userIntervention || r.error).length;
  summary.byCategory = {};
  for (const r of rows) { const b = summary.byCategory[r.category] || (summary.byCategory[r.category] = { pass: 0, fail: 0 }); b[r.pass ? "pass" : "fail"]++; }
  fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
  console.log("SUMMARY", JSON.stringify(summary));
}
app.whenReady().then(main).catch((e) => { console.error("RUNNER ERROR", e.stack || e.message); try { fs.writeFileSync(out, JSON.stringify({ error: String(e.stack || e.message) }, null, 2)); } catch {} }).finally(() => app.exit(0));
