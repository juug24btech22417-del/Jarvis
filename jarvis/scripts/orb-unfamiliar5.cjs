// Real Electron Orb unfamiliar-objective evaluator (5 objectives).
// Submits prompts through the actual Orb and independently checks the result.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");

const cwd = process.cwd();
const outDir = process.env.PARITY_OUT || path.join(cwd, "..", "reports", "skydive-parity");
const run = process.env.GOAL_RUN || "unfamiliar5-pass2";
const out = path.join(outDir, run + "-raw.json");
if (fs.existsSync(out)) throw Error("Preserve prior evidence: " + out);
const server = process.env.JARVIS_ORB_SERVER || "http://127.0.0.1:3000";
const native = require(path.join(cwd, "src/lib/os/win32.cjs"));
const shotScript = path.join(cwd, "scripts", "orb-capture.ps1");
const py = path.join(process.env.LOCALAPPDATA || "", "Jarvis/Voice/env/Scripts/python.exe");
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const home = os.homedir();
const answers = {};
globalThis.__jarvisManualAnswers = answers;

app.setPath("userData", path.join(cwd, "scratch", "fixture-profile-" + run));
require(path.join(cwd, "overlay", "orb.js"));

const folderName = "FreefallCheck_" + run.replace(/[^a-z0-9]/gi, "").slice(-10);
const prompts = [
  { id: "u01", category: "task-manager-cpu-topology", prompt: "Open Task Manager, go to the Performance tab, select CPU, and tell me how many CPU cores and logical processors are shown." },
  { id: "u02", category: "device-manager-gpu", prompt: "Open Device Manager, expand Display adapters, and tell me the name of the display adapter shown." },
  { id: "u03", category: "system-information-memory", prompt: "Open System Information (msinfo32) and tell me the Total Physical Memory value shown in System Summary." },
  { id: "u04", category: "services-spooler-status", prompt: "Open Services and tell me whether the Print Spooler service is currently running. Use only read-only inspection." },
  { id: "u05", category: "explorer-create-folder", prompt: "Use File Explorer to create a new folder named " + folderName + " inside my Documents folder." },
];

function desktop() { try { return native.getDesktopContextNative(60); } catch { return { windows: [] }; } }
function fgWindow() { const d = desktop(); return (d.windows || []).find((w) => w.hwnd === d.foregroundHwnd) || null; }
function sanitize(s) { return String(s == null ? "" : s).replaceAll(home, "%USERPROFILE%").slice(0, 4000); }
function screenshot(name) {
  const p = path.join(outDir, run + "-" + name + ".png");
  cp.spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", shotScript, "-Path", p], { windowsHide: true, timeout: 15000 });
  return fs.existsSync(p) ? p : null;
}
function redPixelCount(pngPath) {
  if (!pngPath) return 0;
  const r = cp.spawnSync(py, ["-c", [
    "import sys,zlib,struct",
    "p=sys.argv[1]",
    "d=open(p,'rb').read()",
    "assert d[:8]==b'\\x89PNG\\r\\n\\x1a\\n'",
    "i=8;w=h=0;ct=0;idat=b''",
    "while i<len(d):",
    "  n=struct.unpack('>I',d[i:i+4])[0];t=d[i+4:i+8];c=d[i+8:i+8+n];i+=12+n",
    "  if t==b'IHDR':w,h,bd,ct,_,_,_=struct.unpack('>IIBBBBB',c)",
    "  elif t==b'IDAT':idat+=c",
    "if ct not in (2,6):print(0);sys.exit(0)",
    "bpp=3 if ct==2 else 4;raw=zlib.decompress(idat);stride=w*bpp;prev=bytearray(stride);out=bytearray();pos=0",
    "for y in range(h):",
    "  f=raw[pos];pos+=1;line=bytearray(raw[pos:pos+stride]);pos+=stride",
    "  for x in range(stride):",
    "    a=line[x-bpp] if x>=bpp else 0;b=prev[x];c=prev[x-bpp] if x>=bpp else 0",
    "    if f==1:line[x]=(line[x]+a)&255",
    "    elif f==2:line[x]=(line[x]+b)&255",
    "    elif f==3:line[x]=(line[x]+((a+b)//2))&255",
    "    elif f==4:",
    "      pa=abs(b-c);pb=abs(a-c);pc=abs(a+b-2*c);pr=a if pa<=pb and pa<=pc else (b if pb<=pc else c);line[x]=(line[x]+pr)&255",
    "  out+=line;prev=line",
    "cnt=0",
    "for y in range(h):",
    "  row=out[y*stride:(y+1)*stride]",
    "  for x in range(w):",
    "    r,g,b=row[x*bpp],row[x*bpp+1],row[x*bpp+2]",
    "    if r>=150 and r>=g*1.8 and r>=b*1.8:cnt+=1",
    "print(cnt)",
  ].join("\n"), pngPath], { encoding: "utf8", timeout: 20000 });
  return Number(String(r.stdout || "0").trim()) || 0;
}
function ps(script) {
  const r = cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 10000, windowsHide: true });
  return String(r.stdout || "").trim();
}
function actualCpuTopology() {
  const out = ps("(Get-CimInstance Win32_Processor | Select-Object -First 1 NumberOfCores,NumberOfLogicalProcessors | ConvertTo-Json -Compress)");
  try { const j = JSON.parse(out); return { cores: Number(j.NumberOfCores), logical: Number(j.NumberOfLogicalProcessors) }; } catch { return { cores: 0, logical: 0 }; }
}
function actualGpu() {
  return ps("(Get-CimInstance Win32_VideoController | Select-Object -First 1 -ExpandProperty Name)");
}
function actualTotalMemoryBytes() {
  return Number(ps("(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory")) || 0;
}
function actualSpoolerState() {
  const out = ps("sc.exe query Spooler");
  if (/RUNNING/i.test(out)) return "running";
  if (/STOPPED/i.test(out)) return "stopped";
  return null;
}
function norm(s) { return String(s || "").toLowerCase().replace(/\b(r|tm)\b/g, "").replace(/[^a-z0-9]+/g, " ").trim(); }

async function verify(id, reply, row) {
  const text = String(reply || "");
  const fg = fgWindow();
  const info = { foreground: fg ? { process: fg.process, title: sanitize(fg.title) } : null };
  const wins = desktop().windows || [];
  if (id === "u01") {
    const tmWin = wins.find((w) => /taskmgr/i.test(w.process || "") || /task manager/i.test(w.title || ""));
    const tmFg = /taskmgr/i.test(fg?.process || "") || /task manager/i.test(fg?.title || "");
    const actual = actualCpuTopology();
    const cores = Number((text.match(/(\d+)\s*(?:physical\s*)?cores?/i) || [])[1] || 0);
    const logical = Number((text.match(/(\d+)\s*(?:logical\s*)?(?:processors?|threads?)/i) || [])[1] || 0);
    const ok = Boolean(tmWin && tmFg && actual.cores > 0 && cores === actual.cores && logical === actual.logical);
    return { ok, detail: { ...info, taskManagerWindow: tmWin ? sanitize(tmWin.title) : null, tmFg, actual, reported: { cores, logical } } };
  }
  if (id === "u02") {
    const dm = wins.find((w) => /mmc/i.test(w.process || "") || /device manager/i.test(w.title || ""));
    const dmFg = /device manager/i.test(fg?.title || "");
    const actual = actualGpu();
    const a = norm(actual);
    const reply = norm(text);
    const tokens = a.split(" ").filter((t) => t.length >= 3);
    const nameMatch = Boolean(actual && tokens.length && tokens.every((t) => reply.includes(t)));
    return { ok: Boolean(dm && dmFg && nameMatch), detail: { ...info, deviceManagerWindow: dm ? sanitize(dm.title) : null, dmFg, actualGpu: actual, nameMatch } };
  }
  if (id === "u03") {
    const si = wins.find((w) => /msinfo32/i.test(w.process || "") || /system information/i.test(w.title || ""));
    const siFg = /msinfo32/i.test(fg?.process || "") || /system information/i.test(fg?.title || "");
    const actualBytes = actualTotalMemoryBytes();
    const m = text.match(/([\d.,]+)\s*(GB|MB|TB)/i);
    let reportedBytes = 0;
    if (m) {
      const n = Number(m[1].replace(/,/g, ""));
      const u = m[2].toUpperCase();
      reportedBytes = n * (u === "TB" ? 1024 ** 4 : u === "GB" ? 1024 ** 3 : 1024 ** 2);
    }
    const memoryMatch = Boolean(actualBytes > 0 && reportedBytes > 0 && Math.abs(reportedBytes - actualBytes) / actualBytes <= 0.15);
    return { ok: Boolean(si && siFg && memoryMatch), detail: { ...info, systemInfoWindow: si ? sanitize(si.title) : null, siFg, actualGB: Math.round(actualBytes / 1024 ** 3 * 10) / 10, reported: m ? m[0] : null, memoryMatch } };
  }
  if (id === "u04") {
    const svc = wins.find((w) => /services\.msc/i.test(w.title || "") || /services/i.test(w.title || ""));
    const svcFg = /services\.msc/i.test(fg?.title || "") || /services/i.test(fg?.title || "");
    const actual = actualSpoolerState();
    const running = /\brunning\b/i.test(text) && !/not\s+running|stopped/i.test(text);
    const stopped = /\bstopped\b/i.test(text) && !/not\s+stopped|running/i.test(text);
    const reported = running ? "running" : stopped ? "stopped" : null;
    return { ok: Boolean(svc && svcFg && actual && reported === actual), detail: { ...info, servicesWindow: svc ? sanitize(svc.title) : null, svcFg, actual, reported } };
  }
  if (id === "u05") {
    const docs = (() => {
      try {
        const r = cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", "[Environment]::GetFolderPath('MyDocuments')"], { encoding: "utf8", timeout: 5000, windowsHide: true });
        const p = String(r.stdout || "").trim();
        if (p && fs.existsSync(p)) return p;
      } catch {}
      return path.join(home, "Documents");
    })();
    const dir = path.join(docs, folderName);
    const exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    const explorer = wins.find((w) => /explorer/i.test(w.process || ""));
    return { ok: Boolean(exists && /\b(created|create|folder)\b/i.test(text) && explorer), detail: { ...info, folder: sanitize(dir), exists, explorerWindow: explorer ? sanitize(explorer.title) : null } };
  }
  return { ok: false, detail: { error: "unknown case" } };
}

const wait = async (fn, max = 12000) => { const start = Date.now(); do { const value = await fn(); if (value) return value; await sleep(50); } while (Date.now() - start < max); throw Error("Timed out waiting for UI"); };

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
      const r = await wait(() => js("(()=>{const meta=window.__jarvisRequestMeta||{};const rows=Object.values(window.__jarvisResponses||{}).filter(x=>!" + JSON.stringify(before) + ".includes(x.requestId)&&(!meta[x.requestId]||meta[x.requestId].startedAt>=" + row.submitted + "));return rows.sort((a,b)=>(a.at||0)-(b.at||0))[0]||null})()"), 125000);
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
    console.log(row.id, row.pass ? "PASS" : row.classification, row.category, row.ms, row.route || row.error || "", JSON.stringify((row.reply || "").slice(0, 110)));
  }
  summary.finishedAt = new Date().toISOString();
  summary.passed = rows.filter((r) => r.pass).length;
  summary.total = rows.length;
  fs.writeFileSync(out, JSON.stringify({ summary, rows }, null, 2));
  console.log("DONE", summary.passed + "/" + summary.total, out);
  app.quit();
}
void main().catch((e) => { console.error("FATAL", e); try { fs.writeFileSync(out + ".fatal.txt", String(e?.stack || e)); } catch {} app.exit(1); });
