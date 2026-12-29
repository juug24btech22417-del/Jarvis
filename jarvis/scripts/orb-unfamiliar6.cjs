// Real Electron Orb unfamiliar apps/websites evaluator (5 objectives).
// Submits prompts through the actual Orb and independently verifies results.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");

const cwd = process.cwd();
const outDir = process.env.PARITY_OUT || path.join(cwd, "..", "reports", "skydive-parity");
const run = process.env.GOAL_RUN || "unfamiliar6-pass6";
const out = path.join(outDir, run + "-raw.json");
if (fs.existsSync(out)) throw Error("Preserve prior evidence: " + out);
const server = process.env.JARVIS_ORB_SERVER || "http://127.0.0.1:3078";
const native = require(path.join(cwd, "src/lib/os/win32.cjs"));
const shotScript = path.join(cwd, "scripts", "orb-capture.ps1");
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const home = os.homedir();
const answers = {};
globalThis.__jarvisManualAnswers = answers;

app.setPath("userData", path.join(cwd, "scratch", "fixture-profile-" + run));
require(path.join(cwd, "overlay", "orb.js"));

const folderName = "FreefallCheck_" + run.replace(/[^a-z0-9]/gi, "").slice(-10);
const prompts = [
  { id: "u01", category: "system-information-installed-memory", prompt: "Open System Information (msinfo32) and tell me the Installed Physical Memory value shown in System Summary. Use only read-only inspection." },
  { id: "u02", category: "explorer-create-folder", prompt: "Use File Explorer to create a new folder named " + folderName + " inside my Documents folder." },
  { id: "u03", category: "website-edge-search-read", prompt: "Open Wikipedia in Edge, search for photosynthesis, and tell me the first sentence of the article." },
  { id: "u04", category: "website-research-mdn", prompt: "Look up JavaScript on MDN and tell me what JavaScript is." },
  { id: "u05", category: "calculator-in-app", prompt: "Open Calculator and calculate 47 times 19." },
];

function desktop() { try { return native.getDesktopContextNative(60); } catch { return { windows: [] }; } }
function fgWindow() { const d = desktop(); return (d.windows || []).find((w) => w.hwnd === d.foregroundHwnd) || null; }
function sanitize(s) { return String(s == null ? "" : s).replaceAll(home, "%USERPROFILE%").slice(0, 4000); }
function screenshot(name) {
  const p = path.join(outDir, run + "-" + name + ".png");
  cp.spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", shotScript, "-Path", p], { windowsHide: true, timeout: 15000 });
  return fs.existsSync(p) ? p : null;
}
function ps(script) {
  const r = cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 10000, windowsHide: true });
  return String(r.stdout || "").trim();
}
function actualInstalledBytes() {
  const sum = Number(ps("(Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum")) || 0;
  if (sum > 0) return sum;
  return Number(ps("(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory")) || 0;
}
function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function knownDocumentsDir() {
  const b64 = ps("[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([Environment]::GetFolderPath('MyDocuments')))");
  try {
    const p = Buffer.from(b64, "base64").toString("utf8");
    if (p && fs.existsSync(p)) return p;
  } catch {}
  return path.join(home, "Documents");
}

async function verify(id, reply, row) {
  const text = String(reply || "");
  const fg = fgWindow();
  const info = { foreground: fg ? { process: fg.process, title: sanitize(fg.title) } : null };
  const wins = desktop().windows || [];
  if (id === "u01") {
    const si = wins.find((w) => /msinfo32/i.test(w.process || "") || /system information/i.test(w.title || ""));
    const siFg = /msinfo32/i.test(fg?.process || "") || /system information/i.test(fg?.title || "");
    const actualBytes = actualInstalledBytes();
    const units = [...text.matchAll(/([\d.,]+)\s*(GB|MB|TB)/gi)].map((m) => ({ text: m[0], n: Number(m[1].replace(/,/g, "")), u: m[2].toUpperCase() }));
    const matches = units.filter((x) => { const b = x.n * (x.u === "TB" ? 1024 ** 4 : x.u === "GB" ? 1024 ** 3 : 1024 ** 2); return actualBytes > 0 && Math.abs(b - actualBytes) / actualBytes <= 0.15; });
    const ok = Boolean(si && siFg && actualBytes > 0 && matches.length > 0 && /installed physical memory/i.test(norm(reply)));
    return { ok, detail: { ...info, systemInfoWindow: si ? sanitize(si.title) : null, siFg, actualGB: Math.round(actualBytes / 1024 ** 3 * 10) / 10, reported: units.slice(0, 3) } };
  }
  if (id === "u02") {
    const docs = knownDocumentsDir();
    const dir = path.join(docs, folderName);
    const exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    const explorer = wins.find((w) => /explorer/i.test(w.process || ""));
    let cleaned = false;
    if (exists) { try { fs.rmdirSync(dir); cleaned = true; } catch {} }
    return { ok: Boolean(exists && /\b(created|create|folder)\b/i.test(text) && explorer), detail: { ...info, folder: sanitize(dir), exists, cleaned, explorerWindow: explorer ? sanitize(explorer.title) : null } };
  }
  if (id === "u03") {
    const edge = wins.find((w) => /msedge/i.test(w.process || "") && /photosynthesis/i.test(w.title || ""));
    const edgeFg = /msedge/i.test(fg?.process || "");
    const lead = /photosynthesis/i.test(text) && /(biological processes|light energy|sunlight|autotrophic|photopigment|chemical energy|plants)/i.test(text);
    const searched = /searched for photosynthesis/i.test(text);
    const ok = Boolean(edge && edgeFg && lead && searched);
    return { ok, detail: { ...info, edgeWindow: edge ? sanitize(edge.title) : null, edgeFg, lead, searched } };
  }
  if (id === "u04") {
    const def = /javascript/i.test(text) && /(programming language|scripting language|interpreted|web pages|high-level|just-in-time)/i.test(text);
    const source = /(developer\.mozilla\.org|mdn)/i.test(text);
    return { ok: Boolean(def && source), detail: { ...info, definition: def, source } };
  }
  if (id === "u05") {
    const calc = wins.find((w) => /calc/i.test(w.process || "") || /calculator/i.test(w.title || ""));
    const calcFg = /calc/i.test(fg?.process || "") || /calculator/i.test(fg?.title || "");
    const val = /\b893\b/.test(text);
    return { ok: Boolean(calc && calcFg && val), detail: { ...info, calculatorWindow: calc ? sanitize(calc.title) : null, calcFg, value: val } };
  }
  return { ok: false, detail: { error: "unknown case" } };
}

const wait = async (fn, max = 12000) => { const start = Date.now(); do { const value = await fn(); if (value) return value; await sleep(50); } while (Date.now() - start < max); throw Error("Timed out waiting for UI"); };
async function ensureEdgeFixture() {
  const profile = process.env.JARVIS_BROWSER_PROFILE || path.join(cwd, "scratch", "ff-edge-profile-pass10");
  cp.spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(cwd, "scratch", "launch-edge-test.ps1"), "-Profile", profile], { windowsHide: true, timeout: 30000, encoding: "utf8" });
  const end = Date.now() + 12000;
  while (Date.now() < end) {
    const hasWin = (desktop().windows || []).some((w) => /msedge/i.test(w.process || ""));
    if (hasWin) return;
    await sleep(250);
  }
  throw Error("Isolated Edge fixture did not open");
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const rows = [];
  const win = await wait(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes("/orb")), 45000);
  const wc = win.webContents, js = (code) => wc.executeJavaScript(code);
  const input = "main.orb-surface form input[placeholder*='Ask']";
  const coords = (sel) => js("(()=>{const el=document.querySelector(" + JSON.stringify(sel) + ");if(!el)return null;const b=el.getBoundingClientRect();return b.width>0&&b.height>0?{x:Math.round(b.left+b.width/2),y:Math.round(b.top+b.height/2)}:null})()");
  const click = async (sel) => { const point = await wait(() => coords(sel), 10000); for (const type of ["mouseMove", "mouseDown", "mouseUp"]) wc.sendInputEvent({ type, ...point, button: "left", clickCount: 1 }); };
  await wait(async () => (await coords(input)) || (await coords(".island-glass canvas")), 30000);
  console.log("ORB_READY", win.isVisible(), JSON.stringify(win.getBounds()));
  const summary = { run, server, startedAt: new Date(started).toISOString(), prompts: prompts.length, environment: { platform: process.platform, electron: process.versions.electron } };
  for (const c of prompts) {
    const row = { id: c.id, category: c.category, prompt: c.prompt, started: Date.now() };
    try {
      if (c.id === "u03") await ensureEdgeFixture();
      win.focus(); wc.focus();
      if (!(await coords(input))) await click(".island-glass canvas");
      await wait(() => coords(input), 5000);
      await js("document.querySelector(" + JSON.stringify(input) + ").focus()");
      await wait(() => js("document.activeElement.matches(" + JSON.stringify(input) + ")"), 2200);
      await wc.insertText(c.prompt);
      await wait(() => js("document.activeElement.value===" + JSON.stringify(c.prompt)), 3000);
      const before = await js("Object.keys(window.__jarvisResponses||{})");
      row.submitted = Date.now();
      await js("document.activeElement.form.requestSubmit()");
      const r = await wait(() => js("(()=>{const meta=window.__jarvisRequestMeta||{};const rows=Object.values(window.__jarvisResponses||{}).filter(x=>!" + JSON.stringify(before) + ".includes(x.requestId)&&(!meta[x.requestId]||meta[x.requestId].startedAt>=" + row.submitted + "));return rows.sort((a,b)=>(a.at||0)-(b.at||0))[0]||null})()"), 130000);
      row.ms = Date.now() - row.submitted;
      row.reply = sanitize(String(r.content || ""));
      row.route = r.synapse?.decision;
      row.tools = r.synapse?.tools;
      row.claim = r.synapse?.verified;
      row.apiCalls = r.synapse?.apiCalls ?? null;
      row.evidence = r.synapse?.evidence;
      row.failures = r.synapse?.failures;
      row.failedObjectives = r.synapse?.failedObjectives;
      row.unresolvedObjectives = r.synapse?.unresolvedObjectives;
      row.trace = { status: r.synapse?.status, traceId: r.synapse?.traceId, decision: r.synapse?.decision, tools: r.synapse?.tools, verified: r.synapse?.verified };
      await sleep(900);
      row.screenshot = screenshot(c.id);
      row.screenshotPath = row.screenshot ? path.join(outDir, row.screenshot) : null;
      row.desktopAfter = desktop().windows?.slice(0, 20).map((w) => ({ process: w.process, title: sanitize(w.title) })) || [];
      const v = await verify(c.id, row.reply, row);
      row.independent = v;
      row.pass = Boolean(v.ok && row.claim === true && !(row.failedObjectives || []).length);
      row.classification = row.pass ? "PASS" : v.ok ? "UNVERIFIED_CLAIM" : "FAIL";
    } catch (e) {
      row.error = sanitize(e.message || String(e));
      row.ms = row.submitted ? Date.now() - row.submitted : null;
      row.pass = false;
      row.classification = "FAIL";
    }
    rows.push(row);
    fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
    console.log(row.id, row.pass ? "PASS" : row.classification, row.category, row.ms, row.route || row.error || "", JSON.stringify((row.reply || "").slice(0, 130)));
  }
  summary.finishedAt = new Date().toISOString();
  summary.passed = rows.filter((r) => r.pass).length;
  summary.total = rows.length;
  fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
  console.log("DONE", summary.passed + "/" + summary.total, out);
  app.quit();
}
void main().catch((e) => { console.error("FATAL", e); try { fs.writeFileSync(out + ".fatal.txt", String(e?.stack || e)); } catch {} app.exit(1); });
