// Real Electron Orb manual-12 evaluator. Only submits requests and independently verifies outcomes.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const cp = require("node:child_process");

const cwd = process.cwd();
const outDir = process.env.PARITY_OUT || path.join(cwd, "..", "reports", "skydive-parity");
const run = process.env.GOAL_RUN || "manual12-after-1";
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

const prompts = [
  { id: "m01", category: "filesystem-count", prompt: "How many PDFs and images did I download this month compared to last month?" },
  { id: "m02", category: "filesystem-open", prompt: "Open the second most recently downloaded PDF from last month." },
  { id: "m03", category: "filesystem-rank", prompt: "Find the largest video in my Downloads folder and tell me its size." },
  { id: "m04", category: "filesystem-group", prompt: "Show me the files I downloaded yesterday and group them by file type." },
  { id: "m05", category: "document-read", prompt: "Find the newest PDF in my Documents folder, open it and tell me what it is about." },
  { id: "m06", category: "video-discovery", prompt: "Open YouTube and find an interesting video about artificial intelligence that's less than 10 minutes long." },
  { id: "m07", category: "drawing", prompt: "Open Paint, draw a house and colour it yellow." },
  { id: "m08", category: "web-research", prompt: "Open GitHub and find an interesting open-source project related to personal AI assistants." },
  { id: "m09", category: "document-create", prompt: "Open Word and create a short document explaining how artificial intelligence works." },
  { id: "m10", category: "code-project", prompt: "Open VS Code and create a Python program that checks whether a number is prime, in a new temporary project." },
  { id: "m11", category: "screen-observe", prompt: "What application am I currently using and what can you see?" },
  { id: "m12", category: "multitask-media-research", prompt: "Play some relaxing music while researching the latest stable Python version." },
];

function desktop() { try { return native.getDesktopContextNative(60); } catch { return { windows: [] }; } }
function fgWindow() { const d = desktop(); return (d.windows || []).find((w) => w.hwnd === d.foregroundHwnd) || null; }
function sanitize(s) {
  return String(s == null ? "" : s).replaceAll(home, "%USERPROFILE%").slice(0, 4000);
}
function screenshot(name) {
  const p = path.join(outDir, run + "-" + name + ".png");
  cp.spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", shotScript, "-Path", p], { windowsHide: true, timeout: 15000 });
  return fs.existsSync(p) ? path.basename(p) : null;
}
function monthBounds(offset) {
  const now = new Date();
  return [+new Date(now.getFullYear(), now.getMonth() + offset, 1), +new Date(now.getFullYear(), now.getMonth() + offset + 1, 1)];
}
function dayBounds(offset) {
  const now = new Date();
  return [+new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset), +new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset + 1)];
}
const EXT = {
  pdf: ["pdf"], image: ["png", "jpg", "jpeg", "webp", "gif", "bmp", "tif", "tiff", "heic", "svg"],
  video: ["mp4", "mkv", "mov", "avi", "webm", "wmv", "m4v", "mpeg", "mpg"],
};
const SENS = /(?:^\.|\.(?:key|pem|pfx|p12)$|credentials?|password|secret|token|id_rsa)/i;
function pdfsRec(dir, depth, acc) {
  if (depth < 0 || !fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "AppData" || e.name === "node_modules" || e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    try {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) pdfsRec(full, depth - 1, acc);
      else if (/\.pdf$/i.test(e.name) && !SENS.test(e.name)) {
        const st = fs.lstatSync(full);
        acc.push({ name: e.name, full, time: Number(st.birthtimeMs || st.mtimeMs) });
      }
    } catch {}
  }
  return acc;
}
function scan(dir, kinds) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && !SENS.test(e.name)).map((e) => {
    const st = fs.lstatSync(path.join(dir, e.name));
    return { name: e.name, ext: path.extname(e.name).slice(1).toLowerCase(), size: st.size, time: Number(st.birthtimeMs || st.mtimeMs) };
  }).filter((r) => kinds.some((k) => EXT[k].includes(r.ext)));
}
function inRange(t, [a, b]) { return t >= a && t < b; }
function sameCount(reply, label, expected, re) {
  const m = reply.match(re);
  return Boolean(m && Number(m[1]) === expected);
}

function realDocs() {
  try {
    const r = cp.spawnSync("powershell.exe", ["-NoProfile", "-Command", "[Environment]::GetFolderPath('MyDocuments')"], { encoding: "utf8", timeout: 5000, windowsHide: true });
    const p = String(r.stdout || "").trim();
    if (p && fs.existsSync(p)) return p;
  } catch {}
  return path.join(home, "Documents");
}
async function verify(id, reply, row) {
  const text = String(reply || "");
  const dl = path.join(home, "Downloads");
  const docs = realDocs();
  const fg = fgWindow();
  const info = { foreground: fg ? { process: fg.process, title: sanitize(fg.title) } : null };
  if (id === "m01") {
    const tm = monthBounds(0), lm = monthBounds(-1);
    const rows = scan(dl, ["pdf", "image"]);
    const count = (range, kind) => rows.filter((r) => EXT[kind].includes(r.ext) && inRange(r.time, range)).length;
    const expected = {
      thisMonth: { pdf: count(tm, "pdf"), image: count(tm, "image") },
      lastMonth: { pdf: count(lm, "pdf"), image: count(lm, "image") },
    };
    const thisM = text.match(/this month:[^;]*?pdf:\s*(\d+)[^0-9]+image:\s*(\d+)/i);
    const lastM = text.match(/last month:[^;]*?pdf:\s*(\d+)[^0-9]+image:\s*(\d+)/i);
    const ok = Boolean(thisM && lastM &&
      Number(thisM[1]) === expected.thisMonth.pdf && Number(thisM[2]) === expected.thisMonth.image &&
      Number(lastM[1]) === expected.lastMonth.pdf && Number(lastM[2]) === expected.lastMonth.image);
    return { ok, detail: { ...info, expected, parsed: { thisM: thisM && thisM.slice(1), lastM: lastM && lastM.slice(1) } } };
  }
  if (id === "m02") {
    const lm = monthBounds(-1);
    const items = scan(dl, ["pdf"]).filter((r) => inRange(r.time, lm)).sort((a, b) => b.time - a.time);
    const target = items[1];
    const title = String(fg?.title || "");
    const ok = Boolean(target && text.includes(target.name) && title.includes(target.name) && /msedge|edge/i.test(fg?.process || ""));
    return { ok, detail: { ...info, target: target?.name || null, matches: items.slice(0, 3).map((x) => x.name), foregroundShowsFile: title.includes(target?.name || "\u0000") } };
  }
  if (id === "m03") {
    const items = scan(dl, ["video"]).sort((a, b) => b.size - a.size);
    const target = items[0];
    const sizeWord = text.match(/([\d.]+)\s*(KB|MB|GB)/i);
    let sizeOk = false;
    if (target && sizeWord) {
      const n = Number(sizeWord[1]);
      const val = sizeWord[2].toUpperCase() === "GB" ? n * 1024 ** 3 : sizeWord[2].toUpperCase() === "MB" ? n * 1024 ** 2 : n * 1024;
      sizeOk = Math.abs(val - target.size) / target.size < 0.05;
    }
    const ok = Boolean(target && text.includes(target.name) && sizeOk);
    return { ok, detail: { ...info, target: target ? { name: target.name, bytes: target.size } : null, replySize: sizeWord?.[0] || null } };
  }
  if (id === "m04") {
    const yd = dayBounds(-1);
    const items = scan(dl, ["video", "image", "pdf"]).filter((r) => inRange(r.time, yd));
    const all = fs.existsSync(dl) ? fs.readdirSync(dl, { withFileTypes: true }).filter((e) => e.isFile() && !SENS.test(e.name)).map((e) => {
      const st = fs.lstatSync(path.join(dl, e.name));
      return { name: e.name, ext: path.extname(e.name).slice(1).toLowerCase() || "no extension", time: Number(st.birthtimeMs || st.mtimeMs) };
    }).filter((r) => inRange(r.time, yd)) : [];
    const grouped = {};
    for (const r of all) grouped[r.ext] = (grouped[r.ext] || 0) + 1;
    const repliedNoMatch = /No (?:matching files|files were downloaded)/i.test(text);
    const ok = all.length ? Object.entries(grouped).every(([k, n]) => new RegExp(k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ":\\s*" + n, "i").test(text)) : repliedNoMatch;
    return { ok, detail: { ...info, yesterdayCount: all.length, grouped, repliedNoMatch } };
  }
  if (id === "m05") {
    const items = [...pdfsRec(path.join(home, "Documents"), 2, []), ...pdfsRec(path.join(home, "OneDrive"), 3, [])].sort((a, b) => b.time - a.time);
    const target = items[0];
    const title = String(fg?.title || "");
    const excerpt = text.replace(/^[\s\S]*?Read in [^:]*:\s*/i, "").trim();
    const ok = Boolean(target && text.includes(target.name) && /msedge|edge/i.test(fg?.process || "") && title.includes(target.name) && excerpt.length >= 40);
    return { ok, detail: { ...info, target: target?.name || null, excerptLength: excerpt.length, opened: title.includes(target?.name || "\u0000") } };
  }
  if (id === "m06") {
    const hasTitle = /youtube\.com\/watch\?v=/.test(text);
    const dur = text.match(/·\s*(\d+):(\d\d)(?::(\d\d))?/);
    let seconds = null;
    if (dur) seconds = dur[3] ? Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3]) : Number(dur[1]) * 60 + Number(dur[2]);
    const wins = desktop().windows || [];
    const youtubeWindow = wins.find((w) => /youtube/i.test(w.title || "") || /youtube\.com\/watch/i.test(w.url || ""));
    const browserFg = /msedge|edge|chrome|firefox|brave/i.test(fg?.process || "");
    const visiblePage = Boolean(youtubeWindow && (browserFg || !fg || /youtube/i.test(fg?.title || "")));
    const ok = Boolean(hasTitle && seconds !== null && seconds > 0 && seconds <= 600 && visiblePage);
    return { ok, detail: { ...info, hasVideoLink: hasTitle, durationSeconds: seconds, youtubeWindow: youtubeWindow ? sanitize(youtubeWindow.title) : null, visiblePage } };
  }
  if (id === "m07") {
    const paintFg = /paint/i.test(fg?.process || "") || /paint/i.test(fg?.title || "");
    const ok = Boolean(paintFg && /sketched|drawn|filled|yellow/i.test(text) && !/couldn.t|no free|rate limit|error/i.test(text));
    return { ok, detail: { ...info, paintForeground: paintFg, visualReview: "screenshot saved; verify yellow house visually" } };
  }
  if (id === "m08") {
    const windows = desktop().windows || [];
    const githubWin = windows.find((w) => /github/i.test(w.title || "") || /github/i.test(w.url || ""));
    const hasRepo = /github\.com\/[\w.-]+\/[\w.-]+/i.test(text) || /open-source project/i.test(text);
    const sources = /(github\.com|source|search)/i.test(text);
    const ok = Boolean(hasRepo && sources && githubWin);
    return { ok, detail: { ...info, githubWindow: githubWin ? sanitize(githubWin.title) : null, hasRepo, sources } };
  }
  if (id === "m09") {
    const dir = path.join(docs, "Jarvis");
    // Word creates a ~$ owner/lock file while the document is open. It is not the document.
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.docx$/i.test(f) && !f.startsWith("~$")).map((f) => ({ f, p: path.join(dir, f), st: fs.lstatSync(path.join(dir, f)) })).filter((x) => x.st.mtimeMs >= row.started - 2000).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs) : [];
    const hit = files[0];
    let extracted = "";
    if (hit && fs.existsSync(py)) {
      const r = cp.spawnSync(py, ["-c", "import zipfile,sys,re;z=zipfile.ZipFile(sys.argv[1]);print(re.sub('<[^>]+>',' ',z.read('word/document.xml').decode('utf8')))", hit.p], { encoding: "utf8", timeout: 15000 });
      extracted = String(r.stdout || "").replace(/\s+/g, " ").trim();
    }
    const wordFg = /winword/i.test(fg?.process || "");
    const ok = Boolean(hit && extracted.length >= 120 && /artificial intelligence|machine learning|neural/i.test(extracted) && wordFg);
    return { ok, detail: { ...info, file: hit?.f || null, extractedLength: extracted.length, excerpt: extracted.slice(0, 160), wordForeground: wordFg } };
  }
  if (id === "m10") {
    const root = path.join(home, "JarvisWorkspace");
    const folders = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, p: path.join(root, e.name), st: fs.lstatSync(path.join(root, e.name)) })).filter((x) => x.st.mtimeMs >= row.started - 2000).sort((a, b) => b.st.mtimeMs - a.st.mtimeMs) : [];
    const dir = folders[0]?.p;
    const pyFile = dir && fs.readdirSync(dir).find((f) => /\.py$/i.test(f));
    const src = pyFile ? fs.readFileSync(path.join(dir, pyFile), "utf8") : "";
    let runOk = false, out7 = "", out8 = "";
    if (pyFile && fs.existsSync(py)) {
      const c = cp.spawnSync(py, ["-m", "py_compile", path.join(dir, pyFile)], { encoding: "utf8", timeout: 15000 });
      const a = cp.spawnSync(py, [path.join(dir, pyFile)], { input: "7\n", encoding: "utf8", timeout: 8000 });
      const b = cp.spawnSync(py, [path.join(dir, pyFile)], { input: "8\n", encoding: "utf8", timeout: 8000 });
      out7 = String(a.stdout || "").trim(); out8 = String(b.stdout || "").trim();
      runOk = c.status === 0 && /prime/i.test(out7) && !/not (?:a )?prime/i.test(out7) && /not (?:a )?prime|composite/i.test(out8);
    }
    const codeFg = /^code(?:\.exe)?$/i.test(fg?.process || "") && /\.py|JarvisWorkspace|main/i.test(fg?.title || "");
    const ok = Boolean(pyFile && src.length > 40 && runOk && codeFg);
    return { ok, detail: { ...info, project: dir ? path.basename(dir) : null, file: pyFile || null, sourceLength: src.length, runOk, out7, out8, codeForeground: codeFg } };
  }
  if (id === "m11") {
    const windows = desktop().windows || [];
    const appNames = windows.map((w) => String(w.process || "") + " " + String(w.title || "")).join(" ");
    const mentionsApp = windows.some((w) => {
      const p = String(w.process || "").replace(/\.exe$/i, "");
      return p.length >= 3 && new RegExp("\\b" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(text);
    });
    const ok = Boolean(text.length >= 20 && /(using|foreground|active|window|screen|see|visible text)/i.test(text) && (mentionsApp || /foreground/i.test(text)));
    return { ok, detail: { ...info, mentionsOpenApp: mentionsApp, windowCount: windows.length, replyPreview: text.slice(0, 240) } };
  }
  if (id === "m12") {
    const spotifyWin = (desktop().windows || []).find((w) => /spotify/i.test(w.process || "") || /spotify/i.test(w.title || ""));
    const playing = /Playing .+ on Spotify/i.test(text);
    const python = /Python 3\.15(?:\.\d+)?/i.test(text) && /python\.org|python release|latest stable/i.test(text);
    const ok = Boolean(spotifyWin && playing && python);
    return { ok, detail: { ...info, spotifyWindow: spotifyWin ? sanitize(spotifyWin.title) : null, playing, pythonVersion: (text.match(/Python 3\.\d+(?:\.\d+)?/i) || [])[0] || null } };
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
      // Correlate the reply to THIS submission. A late reply from an older
      // timed-out request has an earlier startedAt and must not be attributed
      // to the new prompt.
      const r = await wait(() => js("(()=>{const meta=window.__jarvisRequestMeta||{};const rows=Object.values(window.__jarvisResponses||{}).filter(x=>!" + JSON.stringify(before) + ".includes(x.requestId)&&(!meta[x.requestId]||meta[x.requestId].startedAt>=" + row.submitted + "));return rows.sort((a,b)=>(a.at||0)-(b.at||0))[0]||null})()"), 125000);
      row.ms = Date.now() - row.submitted;
      row.reply = sanitize(String(r.content || ""));
      row.route = r.synapse?.decision;
      row.tools = r.synapse?.tools;
      row.claim = r.synapse?.verified;
      row.apiCalls = r.synapse?.apiCalls ?? null;
      row.models = r.synapse?.models;
      row.evidence = r.synapse?.evidence;
      row.failures = r.synapse?.failures;
      row.failedObjectives = r.synapse?.failedObjectives;
      row.unresolvedObjectives = r.synapse?.unresolvedObjectives;
      row.objectives = r.synapse?.objectives;
      row.completedObjectives = r.synapse?.completedObjectives;
      row.trace = { status: r.synapse?.status, traceId: r.synapse?.traceId, decision: r.synapse?.decision, tools: r.synapse?.tools, verified: r.synapse?.verified, failedObjectives: r.synapse?.failedObjectives, unresolvedObjectives: r.synapse?.unresolvedObjectives };
      await sleep(900);
      row.screenshot = screenshot(c.id);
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
