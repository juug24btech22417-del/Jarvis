// Phone API — everything the phone app needs beyond the original pad:
// live screen, system readout, text commands, tasks, power, files, audio.
//
// Mounted by remoteBroker.cjs on the same port and behind the same pairing
// cookie, so the phone never needs a second port or a second login.

const path = require("path");
const fs = require("fs");
const os = require("os");
const remoteFiles = require("./remoteFiles.cjs");
const { exec, spawn } = require("child_process");

// __dirname can point into .next when the app bundles this file, so the app
// folder is resolved from a few real candidates.
const PHONE_DIR = [
  path.join(__dirname, "../../../phone-app"),
  path.join(process.cwd(), "phone-app"),
].find((dir) => fs.existsSync(path.join(dir, "index.html"))) || path.join(process.cwd(), "phone-app");
const APP_BASE = process.env.JARVIS_APP_URL || "http://127.0.0.1:3000";

const MIME = {
  ".wasm": "application/wasm",
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

// Channel note only. The route adds its own JARVIS persona when no
// systemPrompt is sent, so the phone speaks with the laptop's voice.
const PHONE_CHANNEL = [
  "Channel: a phone remote for the laptop you run on.",
  "Plain text only. No markdown tables, no tool XML, no reasoning.",
  "Keep answers under 700 characters unless asked for detail.",
].join(" ");

// The chat route can stream a raw tool call when the model decides to use one.
// The phone must never show that XML.
function cleanReply(text) {
  return String(text || "")
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<function=[\s\S]*?<\/function>/gi, "")
    .replace(/<\/?(?:parameter|tool_call|function)[^>]*>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function history(req) {
  const sessions = globalThis.__jarvisRemoteHistories ??= new Map();
  if (!sessions.has(req.remoteId)) sessions.set(req.remoteId, []);
  return sessions.get(req.remoteId);
}

/* The chat route answers as JSON, as SSE, or as a whole buffered SSE body. */
function extractReply(raw, contentType) {
  const text = String(raw || "").trim();
  if (!text) return "";
  if (text.startsWith("{")) {
    try {
      const json = JSON.parse(text);
      if (typeof json.content === "string") return json.content;
      if (typeof json.reply === "string") return json.reply;
      if (json.choices && json.choices[0] && json.choices[0].message) {
        return json.choices[0].message.content || "";
      }
    } catch (e) {
      /* not plain JSON — fall through to SSE */
    }
  }
  if (text.includes("data:")) {
    let out = "";
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload);
        const delta = json.choices && json.choices[0] && json.choices[0].delta;
        if (delta && typeof delta.content === "string") out += delta.content;
        else if (typeof json.content === "string") out += json.content;
      } catch (e) {
        /* keep the raw delta out of the reply */
      }
    }
    if (out.trim()) return out;
  }
  return text;
}

/* ── Cached system sample: fsSize + processes are too slow for 2s polling. ── */
const cache = { at: 0, data: null };
let sampling;
let details, refreshingDetails;
function systemDetails(si, now) {
  // Windows hardware/process queries can take longer than a chart interval.
  // Reuse the latest complete set while the next one is collected.
  if (!refreshingDetails && (!details || now - details.at > 12000)) {
    refreshingDetails = Promise.all([
      si.fsSize().catch(() => []),
      si.cpuTemperature().catch(() => ({})),
      si.processes().catch(() => ({ list: [] })),
      si.battery().catch(() => ({})),
      si.graphics().catch(() => ({ displays: [] })),
    ]).then(values => {
      details = { at: Date.now(), values };
      return values;
    }).finally(() => { refreshingDetails = null; });
  }
  return details ? details.values : refreshingDetails;
}
function sampleSystem() {
  if (!sampling) sampling = readSystem().finally(() => { sampling = null; });
  return sampling;
}
async function readSystem() {
  const now = Date.now();
  if (cache.data && now - cache.at < 2000) return cache.data;
  const si = require("systeminformation");
  const [load, mem, net, time, [fsSize, temp, procs, battery, graphics]] = await Promise.all([
    si.currentLoad(),
    si.mem(),
    si.networkStats("*").catch(() => []),
    si.time(),
    systemDetails(si, now),
  ]);

  const mainDisk = (fsSize || []).find((d) => d.mount && d.size) || {};
  const rate = key => net.reduce((sum, adapter) => sum + Math.max(0, Number(adapter[key]) || 0), 0);
  const display = (graphics.displays || [])[0] || {};
  const list = (procs.list || [])
    .filter((p) => !/^system idle process$|^idle$/i.test(p.name || ""))
    .slice()
    .sort((a, b) => (b.cpu || 0) - (a.cpu || 0))
    .slice(0, 6)
    .map((p) => ({ name: p.name || "?", cpu: p.cpu || 0, memRss: (p.memRss || 0) }));

  cache.at = Date.now();
  cache.data = {
    cpu: load.currentLoad || 0,
    memUsed: mem.active || mem.used || 0,
    memTotal: mem.total || 1,
    diskUsedPct: mainDisk.use || 0,
    disks: fsSize || [],
    cpuTemp: temp.main > 0 ? temp.main : null,
    sampledAt: cache.at,
    rxSec: rate("rx_sec"),
    txSec: rate("tx_sec"),
    uptimeSec: time.uptime || os.uptime(),
    batteryPct: battery.hasBattery ? battery.percent : null,
    procs: list,
    screen: display.currentResX ? display.currentResX + "x" + display.currentResY : null,
    latencyMs: 0,
    host: os.hostname(),
  };
  return cache.data;
}

function findFiles(dirs, ext) {
  const out = [];
  for (const dir of dirs) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || remoteFiles.blocked.test(entry.name)) continue;
      if (ext && path.extname(entry.name).toLowerCase() !== "." + ext.toLowerCase()) continue;
      const full = path.join(dir, entry.name);
      try {
        const st = fs.statSync(full);
        out.push({ name: entry.name, size: st.size, at: st.mtimeMs, dir });
      } catch (e) {
        /* skip unreadable */
      }
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

function safeDirs() {
  const home = os.homedir();
  return ["Downloads", "Documents", "Desktop"].map((d) => path.join(home, d));
}

/* Deterministic answers for the questions the phone asks most often. */
function gbStr(bytes) {
  return (bytes / 1024 ** 3).toFixed(1) + " GB";
}

async function liveFacts() {
  try {
    const s = await sampleSystem();
    return (
      "Live laptop numbers right now: CPU " + Math.round(s.cpu) + "%, RAM " +
      gbStr(s.memUsed) + " of " + gbStr(s.memTotal) + " used, disk " +
      Math.round(s.diskUsedPct) + "% full, uptime " + Math.floor(s.uptimeSec / 3600) +
      "h" + (s.batteryPct != null ? ", battery " + s.batteryPct + "%" : "") + "."
    );
  } catch (e) {
    return "";
  }
}

async function answerSystemQuestion(text) {
  const t = text.toLowerCase();
  const asksSystem = /\b(ram|memory|cpu|processor|disk|storage|battery|uptime|how long has|system info|specs)\b/.test(t);
  if (!asksSystem) return null;
  // Anything with a verb (open, run, delete, send) is a task, not a question.
  if (/\b(open|launch|run|start|close|delete|send|download|play|lock|restart|shutdown)\b/.test(t)) return null;
  const s = await sampleSystem();
  const parts = [];
  if (/\b(ram|memory)\b/.test(t)) {
    parts.push("RAM: " + gbStr(s.memUsed) + " used of " + gbStr(s.memTotal) + " (" + Math.round((s.memUsed / s.memTotal) * 100) + "%).");
  }
  if (/\b(cpu|processor)\b/.test(t)) parts.push("CPU load: " + Math.round(s.cpu) + "%.");
  if (/\b(disk|storage)\b/.test(t)) parts.push("Disk: " + Math.round(s.diskUsedPct) + "% full.");
  if (/\bbattery\b/.test(t)) parts.push(s.batteryPct != null ? "Battery: " + s.batteryPct + "%." : "No battery reading.");
  if (/\b(uptime|how long)\b/.test(t)) parts.push("Uptime: " + Math.floor(s.uptimeSec / 3600) + " hours.");
  if (!parts.length) {
    parts.push(
      "CPU " + Math.round(s.cpu) + "%, RAM " + gbStr(s.memUsed) + "/" + gbStr(s.memTotal) +
      ", disk " + Math.round(s.diskUsedPct) + "%, uptime " + Math.floor(s.uptimeSec / 3600) + "h."
    );
  }
  const top = (s.procs || []).slice(0, 3).map((p) => p.name).join(", ");
  return parts.join(" ") + (top ? " Top load: " + top + "." : "");
}

function ffmpegArgsForAudio(device) {
  return [
    "-hide_banner", "-loglevel", "error",
    "-f", "dshow", "-i", "audio=" + device,
    "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k",
    "-f", "mp3", "pipe:1",
  ];
}

module.exports = {
  PHONE_DIR,
  mount(app, ctx) {
    const input = ctx.input;
    const appNames = new Map([["google chrome", "chrome"], ["file explorer", "explorer"],
      ["windows explorer", "explorer"], ["note pad", "notepad"], ["spot ify", "spotify"]]);
    for (const [id, app] of Object.entries(ctx.apps)) {
      appNames.set(id, id);
      appNames.set(app.label.toLowerCase(), id);
    }

    /* ── Live screen (MJPEG) ─────────────────────────────────── */
    const rtc = require("./liveRtc.cjs");
    rtc.mount(app);
    app.get("/api/pc/stream", (req, res) => {
      const fps = Math.min(24, Math.max(1, Number(req.query.fps) || 15));
      const width = Math.min(1920, Math.max(480, Number(req.query.w) || 1024));
      res.set({
        "Content-Type": "multipart/x-mixed-replace; boundary=jarvisframe",
        "Cache-Control": "no-store, no-cache, must-revalidate",
        Connection: "close",
      });
      const proc = spawn(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error",
          "-f", "gdigrab", "-draw_mouse", "1", "-framerate", String(fps), "-i", "desktop",
          "-vf", "scale=" + width + ":-2",
          "-q:v", "6", "-flush_packets", "1", "-f", "mjpeg", "pipe:1",
        ],
        { windowsHide: true }
      );
      proc.stderr.resume();
      let buf = Buffer.alloc(0);
      const SOI = Buffer.from([0xff, 0xd8]);
      const EOI = Buffer.from([0xff, 0xd9]);
      proc.stdout.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        let start = buf.indexOf(SOI);
        while (start >= 0) {
          const end = buf.indexOf(EOI, start + 2);
          if (end < 0) break;
          const frame = buf.subarray(start, end + 2);
          buf = buf.subarray(end + 2);
          if (frame.length > 512 && !res.writableNeedDrain && !res.destroyed) {
            res.write("--jarvisframe\r\nContent-Type: image/jpeg\r\nContent-Length: " + frame.length + "\r\n\r\n");
            res.write(frame);
            res.write("\r\n");
          }
          start = buf.indexOf(SOI);
        }
        if (buf.length > 8_000_000) buf = Buffer.alloc(0);
      });
      const end = (error) => {
        if (res.destroyed || res.writableEnded) return;
        if (!res.headersSent) res.status(503).type("json").json({ success: false, error });
        else res.end();
      };
      proc.on("error", () => end("ffmpeg missing"));
      proc.on("close", () => end("capture failed"));
      res.on("close", () => proc.kill());
    });

    /* ── Single frame ────────────────────────────────────────── */
    app.get("/api/pc/frame", (req, res) => {
      const proc = spawn(
        "ffmpeg",
        // 1280 wide and q5 keeps a frame near 100 KB, which a phone can pull
        // several times a second over Wi-Fi.
        ["-hide_banner", "-loglevel", "error", "-f", "gdigrab", "-i", "desktop",
         "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "5", "-f", "mjpeg", "pipe:1"],
        { windowsHide: true }
      );
      const parts = [];
      proc.stderr.resume();
      res.on("close", () => proc.kill());
      proc.stdout.on("data", (c) => parts.push(c));
      proc.on("close", () => {
        if (res.destroyed || res.writableEnded) return;
        const body = Buffer.concat(parts);
        if (!body.length) return res.status(500).json({ success: false, error: "capture failed" });
        res.set("Cache-Control", "no-store").type("image/jpeg").send(body);
      });
      proc.on("error", () => {
        if (!res.destroyed) res.status(503).json({ success: false, error: "ffmpeg missing" });
      });
    });

    /* ── Tap: normalized point → real click ──────────────────── */
    app.post("/api/pc/tap", (req, res) => {
      const nx = Number(req.body && req.body.nx);
      const ny = Number(req.body && req.body.ny);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
        return res.status(400).json({ success: false, error: "nx/ny required" });
      }
      try {
        const s = input.getMouseState();
        const area = req.body.session ? rtc.bounds(req.remoteId,req.body.session)
          : {x:0,y:0,width:s.screenWidth,height:s.screenHeight};
        const x = area.x + Math.round(Math.max(0, Math.min(1, nx)) * (area.width - 1));
        const y = area.y + Math.round(Math.max(0, Math.min(1, ny)) * (area.height - 1));
        input.moveMouse(x, y);
        if(req.body.moveOnly!==true)input.clickMouse("left");
        res.json({ success: true, x, y });
      } catch (e) {
        res.status(500).json({ success: false, error: String(e) });
      }
    });

    /* ── System readout ──────────────────────────────────────── */
    app.get("/api/pc/system", async (req, res) => {
      try {
        const data = await sampleSystem();
        let volume = null;
        try { volume = require("./volume.cjs").getMasterVolume(); } catch { /* no playback device */ }
        res.json({ success: true, ...data, volume });
      } catch (e) {
        res.status(500).json({ success: false, error: String(e) });
      }
    });

    /* ── Text command → the same chat lane Telegram uses ─────── */
    app.post("/api/pc/command", async (req, res) => {
      const text = String((req.body && req.body.text) || "").trim().slice(0, 2000);
      if (!text) return res.status(400).json({ success: false, error: "empty command" });
      if (req.body.target === "orb") {
        if (!req.remoteId) return res.status(403).json({ success:false, error:"Pair this phone first." });
        if (String(req.body.text).trim().length > 2000) return res.json({success:true,problem:true,reply:"That command is too long. Shorten it and try again."});
        try {
          const response = await fetch(APP_BASE + "/api/remote/command", {
            method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({text,target:"orb"}), signal:AbortSignal.timeout(98000)
          });
          if (!response.ok) throw Error();
          const result = await response.json();
          if (!result.reply) throw Error();
          return res.json({success:true,source:"orb",reply:result.reply,problem:!!result.problem});
        } catch {
          return res.json({success:true,problem:true,reply:"Lost contact with the Orb. Check the laptop before repeating this command."});
        }
      }
      const h = history(req);
      try {
        const handoff = await ctx.continuity.command(text, req.remoteId, h);
        if (handoff) return res.json({ success: true, ...handoff });
      } catch (error) {
        return res.json({ success: true, reply: error.message, problem: true });
      }
      h.push({ role: "user", content: text });
      if (h.length > 24) h.splice(0, h.length - 24);

      // Only dispatch a whole launch request for a known app. Never pass
      // the transcript to the shell or treat a question as a launch.
      const words = text.toLowerCase().replace(/[.,!?]/g, "").replace(/\s+/g, " ").trim();
      const launch = /^(?:(?:hey )?jarvis )?(?:can you |could you )?(?:please )?(?:open|start|launch) (?:the )?(.+?)(?: app)?(?: on (?:my |the )?(?:laptop|computer|pc))?(?: please)?$/.exec(words);
      const id = launch && appNames.get(launch[1]);
      if (id) {
        try {
          const name = await ctx.launchApp(id);
          const reply = "Opening " + name + " on your laptop.";
          h.push({ role: "assistant", content: reply });
          return res.json({ success: true, reply, source: "launcher" });
        } catch {
          return res.status(503).json({ success: false, error: "launch failed" });
        }
      }

      // Straight system questions get a real number, not a guess.
      const local = await answerSystemQuestion(text).catch(() => undefined);
      if (local === undefined) return res.status(503).json({ success: false, error: "stats unavailable" });
      if (local) {
        h.push({ role: "assistant", content: local });
        return res.json({ success: true, reply: local, source: "system" });
      }

      try {
        const routed = await fetch(APP_BASE + "/api/remote/command", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }), signal: AbortSignal.timeout(105000),
        });
        if (!routed.ok) throw new Error("desktop unavailable");
        const result = await routed.json();
        if (!result.chat) {
          h.push({ role: "assistant", content: result.reply });
          return res.json({ success: true, ...result, source: "desktop" });
        }
        const facts = cache.data ? await liveFacts() : "";
        const r = await fetch(APP_BASE + "/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [{ role: "system", content: PHONE_CHANNEL + " " + facts }].concat(h.slice(-16)),
          }),
          signal: AbortSignal.timeout(180000),
        });
        const raw = await r.text();
        if (!r.ok) {
          return res.status(502).json({ success: false, error: "chat " + r.status + ": " + raw.slice(0, 120) });
        }
        const reply = cleanReply(extractReply(raw, r.headers.get("content-type"))) || "(no reply)";
        h.push({ role: "assistant", content: reply });
        res.json({ success: true, reply });
      } catch (e) {
        res.status(502).json({ success: false, error: "chat unreachable: " + String(e.message || e) });
      }
    });

    /* ── Insert text at the laptop cursor (phone voice typing / clipboard) ── */
    app.post("/api/pc/insert", async (req, res) => {
      const raw = req.body || {};
      // Keep whitespace: streamed speech deltas can start with a space.
      const text = String(raw.text || "").slice(0, 4000);
      const backspaces = Math.max(0, Math.min(400, Math.floor(Number(raw.backspaces) || 0)));
      if (!text.trim() && !backspaces) return res.status(400).json({ success: false, error: "Nothing to insert." });
      try {
        const r = await fetch(APP_BASE + "/api/clipboard/insert", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, cursor: true, backspaces }), signal: AbortSignal.timeout(9000),
        });
        const data = await r.json().catch(() => ({}));
        if (data.ok) return res.json({ success: true, method: data.method || "cursor", title: data.title || "" });
        return res.status(200).json({ success: false, error: data.error || "Focus the app where you want the text, then try again." });
      } catch (e) {
        res.status(502).json({ success: false, error: "Jarvis on the laptop is unavailable. Open Jarvis and retry." });
      }
    });

    // Automatic clipboard sync: the phone sends its current clipboard text and
    // gets back either the laptop clipboard (set:true) or confirms that the
    // phone copy was written to the laptop clipboard.
    app.post("/api/pc/clipboard-sync", async (req, res) => {
      const raw = req.body || {};
      const kind = raw.kind === "image" ? "image" : raw.kind === "text" ? "text" : "none";
      const data = typeof raw.data === "string" ? raw.data : "";
      const mime = typeof raw.mime === "string" ? raw.mime : "";
      if (data.length > 25000000) {
        return res.status(413).json({ success: false, error: "Clipboard content is too large to sync." });
      }
      try {
        const r = await fetch(APP_BASE + "/api/clipboard/sync", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, data, mime, reset: raw.reset === true }),
          signal: AbortSignal.timeout(15000),
        });
        const data2 = await r.json().catch(() => ({}));
        if (!r.ok || !data2.ok) return res.status(200).json({ success: false, error: data2.error || "Clipboard sync unavailable." });
        return res.json({
          success: true,
          set: !!data2.set,
          kind: data2.kind === "image" ? "image" : data2.kind === "text" ? "text" : "none",
          data: typeof data2.data === "string" ? data2.data : "",
          mime: typeof data2.mime === "string" ? data2.mime : "",
        });
      } catch {
        return res.status(502).json({ success: false, error: "Clipboard sync unavailable." });
      }
    });

    app.get("/api/pc/history", (req, res) => res.json({ success: true, messages: history(req) }));
    app.post("/api/pc/history", (req, res) => {
      const item = ctx.continuity.find(req.remoteId, req.body?.id);
      if (!item || item.kind !== "chat" || item.from !== "desktop") return res.sendStatus(404);
      const h = history(req);
      h.splice(0, h.length, ...item.messages);
      res.json({ success: true, messages: h });
    });
    app.delete("/api/pc/history", (req, res) => {
      history(req).length = 0;
      res.json({ success: true });
    });

    /* ── Tasks (proxied to the app, no DB code here) ─────────── */
    app.get("/api/pc/tasks", async (req, res) => {
      try {
        const r = await fetch(APP_BASE + "/api/tasks", { signal: AbortSignal.timeout(15000) });
        const list = await r.json();
        if (!r.ok || !Array.isArray(list)) throw new Error("tasks unavailable");
        res.json(list);
      } catch (e) {
        res.status(502).json({ success: false, error: "tasks unreachable" });
      }
    });

    app.post("/api/pc/tasks", async (req, res) => {
      const body = req.body || {};
      const isPatch = body._method === "PATCH" || body.id && !body.title;
      try {
        const r = await fetch(APP_BASE + "/api/tasks", {
          method: isPatch ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(isPatch ? { id: body.id } : { title: String(body.title || "").slice(0, 200) }),
          signal: AbortSignal.timeout(15000),
        });
        const data = await r.json().catch(() => ({}));
        res.status(r.ok ? 200 : 502).json(data);
      } catch (e) {
        res.status(502).json({ success: false, error: "tasks unreachable" });
      }
    });

    /* ── Power ───────────────────────────────────────────────── */
    app.post("/api/pc/power", (req, res) => {
      const action = String((req.body && req.body.action) || "");
      const run = (cmd) =>
        new Promise((resolve) => exec(cmd, { windowsHide: true, timeout: 10000 }, (err, stdout, stderr) =>
          resolve({ err, out: String(stdout || "") + String(stderr || "") })
        ));
      (async () => {
        try {
          if (action === "lock") {
            input.lockWorkstation();
            return res.json({ success: true, message: "LAPTOP LOCKED" });
          }
          if (action === "sleep") {
            const result = await run("rundll32.exe powrprof.dll,SetSuspendState 0,1,0");
            if (result.err) throw result.err;
            return res.json({ success: true, message: "SLEEP SENT" });
          }
          if (action === "restart" || action === "shutdown") {
            const flag = action === "restart" ? "/r" : "/s";
            const r = await run('shutdown ' + flag + " /t 20 /c \"JARVIS remote\"");
            if (r.err) {
              return res.status(500).json({
                success: false,
                error: "Windows refused. JARVIS needs administrator rights. " + r.out.trim().slice(0, 80),
              });
            }
            return res.json({ success: true, message: action.toUpperCase() + " IN 20S" });
          }
          if (action === "cancel") {
            await run("shutdown /a");
            return res.json({ success: true, message: "CANCELLED" });
          }
          res.status(400).json({ success: false, error: "unknown action" });
        } catch (e) {
          res.status(500).json({ success: false, error: String(e) });
        }
      })();
    });

    /* ── Files ───────────────────────────────────────────────── */
    app.get("/api/pc/files", (req, res) => {
      const ext = String(req.query.ext || "").replace(/[^a-z0-9]/gi, "").slice(0, 8);
      const files = findFiles(safeDirs(), ext).map((f) => ({ name: f.name, folder: path.basename(f.dir), size: f.size, at: f.at }));
      res.json({ success: true, files: files.slice(0, 40) });
    });

    app.get("/api/pc/file", (req, res) => {
      const name = String(req.query.name || "");
      if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) {
        return res.status(400).send("bad name");
      }
      const hit = findFiles(safeDirs(), null).find((f) => f.name === name);
      if (!hit) return res.status(404).send("not found");
      res.download(path.join(hit.dir, hit.name));
    });

    /* ── Laptop audio → phone ────────────────────────────────── */
    app.get("/api/pc/audio/devices", (req, res) => {
      exec(
        "ffmpeg -hide_banner -list_devices true -f dshow -i dummy",
        { windowsHide: true, timeout: 8000 },
        (err, stdout, stderr) => {
          const text = String(stderr || "") + String(stdout || "");
          const devices = [];
          text.split(/\r?\n/).forEach((line) => {
            const m = line.match(/"([^"]+)"\s*\(audio\)/);
            if (m) devices.push(m[1]);
          });
          res.json({ success: true, devices, ffmpeg: !/not recognized|No such file/i.test(text) });
        }
      );
    });

    app.get("/api/pc/audio/stream", (req, res) => {
      const wanted = String(req.query.device || "").trim();
      exec(
        "ffmpeg -hide_banner -list_devices true -f dshow -i dummy",
        { windowsHide: true, timeout: 8000 },
        (err, stdout, stderr) => {
          const text = String(stderr || "") + String(stdout || "");
          const devices = [];
          text.split(/\r?\n/).forEach((line) => {
            const m = line.match(/"([^"]+)"\s*\(audio\)/);
            if (m) devices.push(m[1]);
          });
          const pick =
            wanted ||
            devices.find((d) => /stereo mix|loopback|what u hear|wave out/i.test(d)) ||
            "";
          if (!pick) {
            return res.status(503).json({
              success: false,
              error: "No loopback audio device. Enable Stereo Mix in Windows sound settings.",
              devices,
            });
          }
          const proc = spawn("ffmpeg", ffmpegArgsForAudio(pick), { windowsHide: true });
          res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
          proc.stdout.pipe(res);
          proc.on("error", () => { try { res.end(); } catch (e) {} });
          req.on("close", () => { try { proc.kill(); } catch (e) {} });
        }
      );
    });

    /* ── App shell (index.html + its 3 files) ────────────────── */
    app.get(["/", "/remote"], (req, res) => res.sendFile(path.join(PHONE_DIR, "index.html")));
    app.get("/:file", (req, res) => {
      const name = String(req.params.file || "");
      if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes("..")) return res.sendStatus(404);
      const full = path.join(PHONE_DIR, name);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return res.sendStatus(404);
      res.type(MIME[path.extname(name).toLowerCase()] || "application/octet-stream").sendFile(full);
    });
  },
};
