// JARVIS Portal — Real-time interactive Android mirroring & control bridge.
// Powered by scrcpy (https://github.com/Genymobile/scrcpy) + ADB over USB,
// Wi-Fi, or Tailscale. Mounted inside remoteBroker.cjs (port 3311) behind
// existing authentication — zero extra ports, zero paid APIs, zero raw shell.

const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const APP_ALIASES = {
  whatsapp: "com.whatsapp",
  youtube: "com.google.android.youtube",
  spotify: "com.spotify.music",
  chrome: "com.android.chrome",
  instagram: "com.instagram.android",
  telegram: "org.telegram.messenger",
  settings: "com.android.settings",
  camera: "com.sec.android.app.camera",
  gallery: "com.sec.android.gallery3d",
  notes: "com.samsung.android.app.notes",
  "samsung notes": "com.samsung.android.app.notes",
  maps: "com.google.android.apps.maps",
  gmail: "com.google.android.gm",
  jarvis: "com.starkindustries.jarvis",
  tailscale: "com.tailscale.ipn",
  phone: "com.samsung.android.dialer",
  messages: "com.google.android.apps.messaging",
};

const SERIAL_RE = /^[A-Za-z0-9._:-]{3,80}$/;
const HOST_PORT_RE = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{2,5}))?$/;

function runFile(cmd, args, timeout = 7000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
        error: err ? err.message : null,
      });
    });
  });
}

function parseAdbDevices(raw) {
  const devices = [];
  for (const line of String(raw || "").split(/\r?\n/).slice(1)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const serial = parts[0];
    const state = parts[1] || "unknown";
    const modelMatch = trimmed.match(/model:([^\s]+)/);
    const productMatch = trimmed.match(/product:([^\s]+)/);
    const isWireless = /^\d+\.\d+\.\d+\.\d+:\d+$/.test(serial) || serial.includes("_adb-tls-connect");
    const isTailscale = /^100\.\d+\.\d+\.\d+/.test(serial);
    devices.push({
      serial,
      state,
      model: modelMatch ? modelMatch[1].replace(/_/g, " ") : serial,
      product: productMatch ? productMatch[1] : "",
      transport: isTailscale ? "tailscale" : isWireless ? "wifi" : "usb",
    });
  }
  return devices;
}

function parseBattery(raw) {
  const level = raw.match(/^\s*level:\s*(\d+)/m);
  const ac = /^\s*AC powered:\s*true/m.test(raw);
  const usb = /^\s*USB powered:\s*true/m.test(raw);
  const wireless = /^\s*Wireless powered:\s*true/m.test(raw);
  const statusMatch = raw.match(/^\s*status:\s*(\d+)/m);
  return {
    level: level ? Number(level[1]) : null,
    charging: ac || usb || wireless || (statusMatch ? Number(statusMatch[1]) === 2 : false),
    source: ac ? "ac" : usb ? "usb" : wireless ? "wireless" : "battery",
  };
}

function parseResolution(raw) {
  const override = raw.match(/Override size:\s*(\d+x\d+)/i);
  const physical = raw.match(/Physical size:\s*(\d+x\d+)/i);
  return (override && override[1]) || (physical && physical[1]) || null;
}

function mount(app, { continuity } = {}) {
  let scrcpyProc = null;
  let session = null;
  let scrcpyVersion = null;
  let scrcpyAvailable = null;

  async function detectScrcpy() {
    if (scrcpyAvailable !== null) return { available: scrcpyAvailable, version: scrcpyVersion };
    const res = await runFile("scrcpy", ["--version"], 5000);
    if (res.ok) {
      scrcpyAvailable = true;
      const m = res.stdout.match(/scrcpy\s+([\d.]+)/i);
      scrcpyVersion = m ? m[1] : "installed";
    } else {
      scrcpyAvailable = false;
      scrcpyVersion = null;
    }
    return { available: scrcpyAvailable, version: scrcpyVersion };
  }

  async function listDevices() {
    const res = await runFile("adb", ["devices", "-l"], 6000);
    if (!res.ok) return [];
    return parseAdbDevices(res.stdout);
  }

  // Zero-USB auto-discovery via Android's built-in ADB mDNS service.
  // Works for both legacy tcpip (_adb._tcp) and Android 11+ Wireless Debugging (_adb-tls-connect._tcp).
  async function discoverMdnsEndpoints() {
    const res = await runFile("adb", ["mdns", "services"], 5000);
    if (!res.ok) return [];
    const found = [];
    for (const line of String(res.stdout || "").split(/\r?\n/)) {
      const m = line.match(/(\S+)\s+(_adb(?:-tls-connect)?\._tcp)\s+(\d{1,3}(?:\.\d{1,3}){3}:\d{2,5})/);
      if (m) found.push({ name: m[1], serviceType: m[2], address: m[3] });
    }
    return found;
  }

  async function autoConnectWireless() {
    const devs = await listDevices();
    const ready = devs.find((d) => d.state === "device");
    if (ready) return { connected: true, serial: ready.serial, method: "already_connected" };
    const endpoints = await discoverMdnsEndpoints();
    for (const ep of endpoints) {
      const r = await runFile("adb", ["connect", ep.address], 6000);
      if (r.ok && /connected to/i.test(r.stdout + r.stderr)) {
        return { connected: true, serial: ep.address, method: "mdns", serviceType: ep.serviceType };
      }
    }
    return { connected: false, serial: null, discovered: endpoints.length };
  }

  async function resolveSerial(requested) {
    if (requested && SERIAL_RE.test(requested)) return requested;
    let devs = await listDevices();
    let ready = devs.find((d) => d.state === "device");
    if (!ready) {
      const auto = await autoConnectWireless();
      if (auto.connected && auto.serial) return auto.serial;
      devs = await listDevices();
      ready = devs.find((d) => d.state === "device");
    }
    return ready ? ready.serial : null;
  }

  async function getDeviceInfo(serial) {
    if (!serial) return null;
    const [batt, size, power, wlan] = await Promise.all([
      runFile("adb", ["-s", serial, "shell", "dumpsys", "battery"], 4000),
      runFile("adb", ["-s", serial, "shell", "wm", "size"], 4000),
      runFile("adb", ["-s", serial, "shell", "dumpsys", "power"], 4000),
      runFile("adb", ["-s", serial, "shell", "ip", "-4", "addr", "show", "wlan0"], 4000),
    ]);
    const ipMatch = wlan.stdout.match(/inet\s+(\d+\.\d+\.\d+\.\d+)/);
    const awake = /mWakefulness=Awake|Display Power:\s*state=ON/i.test(power.stdout);
    const locked = /isStatusBarKeyguard=true|mDreamingLockscreen=true/i.test(power.stdout);
    return {
      serial,
      battery: batt.ok ? parseBattery(batt.stdout) : null,
      resolution: size.ok ? parseResolution(size.stdout) : null,
      ip: ipMatch ? ipMatch[1] : null,
      awake,
      locked,
    };
  }

  function stopSession() {
    if (!scrcpyProc) {
      session = null;
      return { stopped: false, alreadyStopped: true };
    }
    const prev = session;
    try {
      scrcpyProc.kill();
    } catch {}
    scrcpyProc = null;
    session = null;
    return { stopped: true, previous: prev };
  }

  async function startSession(opts = {}) {
    const tool = await detectScrcpy();
    if (!tool.available) {
      return { ok: false, error: "scrcpy is not installed or not on PATH." };
    }
    const serial = await resolveSerial(opts.serial);
    if (!serial) {
      return { ok: false, error: "No authorized Android device connected. Connect via USB or Wireless ADB." };
    }
    if (scrcpyProc && session?.serial === serial) {
      return { ok: true, alreadyRunning: true, session };
    }
    if (scrcpyProc) stopSession();

    const maxSize = Math.min(2560, Math.max(480, Number(opts.maxSize) || 1280));
    const maxFps = Math.min(60, Math.max(15, Number(opts.maxFps) || 60));
    const bitrate = /^[1-9]\d{0,2}[MK]$/i.test(String(opts.bitrate || "")) ? String(opts.bitrate) : "8M";
    const audio = opts.audio !== false;
    // Default borderless=false so the window has native Windows move, resize, snap, minimize, and maximize.
    const borderless = opts.borderless === true;
    const alwaysOnTop = opts.alwaysOnTop !== false;
    const landscape = Boolean(opts.landscape);

    // Ensure drag-and-drop target directory exists before scrcpy launches.
    await runFile("adb", ["-s", serial, "shell", "mkdir", "-p", "/sdcard/Download/Jarvis"], 4000);

    const args = [
      "-s", serial,
      "--window-title", "Jarvis Portal",
      "--max-size", String(maxSize),
      "--max-fps", String(maxFps),
      "--video-bit-rate", bitrate,
      "--push-target", "/sdcard/Download/Jarvis/",
      "--stay-awake",
    ];
    if (!audio) args.push("--no-audio");
    if (borderless) args.push("--window-borderless");
    if (alwaysOnTop) args.push("--always-on-top");
    if (landscape) args.push("--orientation", "90");
    if (opts.turnScreenOff === true) args.push("--turn-screen-off");
    if (Number.isFinite(Number(opts.windowWidth)) && Number(opts.windowWidth) >= 240) {
      args.push("--window-width", String(Math.round(Number(opts.windowWidth))));
    }
    if (Number.isFinite(Number(opts.windowHeight)) && Number(opts.windowHeight) >= 360) {
      args.push("--window-height", String(Math.round(Number(opts.windowHeight))));
    }

    const proc = spawn("scrcpy", args, { windowsHide: false, stdio: ["ignore", "pipe", "pipe"] });
    scrcpyProc = proc;
    const startedAt = Date.now();
    session = {
      serial,
      pid: proc.pid,
      startedAt,
      maxSize,
      maxFps,
      bitrate,
      audio,
      landscape,
      borderless,
      alwaysOnTop,
    };

    let lastStderr = "";
    const handleScrcpyOutput = (chunk) => {
      const txt = chunk.toString("utf8");
      // scrcpy prints pushed destination paths to stdout/stderr on drag-and-drop.
      // Trigger MediaScanner so dropped photos/videos appear immediately in Gallery.
      const pushed = txt.match(/\/sdcard\/Download\/Jarvis\/([^\r\n"]+)/g);
      if (pushed) {
        for (const remotePath of pushed) {
          const clean = remotePath.trim();
          const name = path.posix.basename(clean);
          if (session) session.lastDropped = { fileName: name, at: Date.now() };
          runFile("adb", [
            "-s", serial, "shell", "am", "broadcast",
            "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
            "-d", `file://${clean}`,
          ], 4000).catch(() => {});
        }
      }
    };
    proc.stdout.on("data", handleScrcpyOutput);
    proc.stderr.on("data", (d) => {
      handleScrcpyOutput(d);
      lastStderr = (lastStderr + d.toString("utf8")).slice(-600);
    });
    proc.on("exit", (code) => {
      if (scrcpyProc === proc) {
        scrcpyProc = null;
        session = null;
      }
      if (code && code !== 0) {
        console.warn("[Portal] scrcpy exited", code, lastStderr.trim());
      }
    });
    proc.on("error", () => {
      if (scrcpyProc === proc) {
        scrcpyProc = null;
        session = null;
      }
    });

    return { ok: true, session };
  }

  async function runAction(body = {}) {
    const action = String(body.action || "").trim().toLowerCase();
    const serial = await resolveSerial(body.serial);
    if (!serial) return { ok: false, error: "No authorized Android device connected." };

    switch (action) {
      case "home":
        await runFile("adb", ["-s", serial, "shell", "input", "keyevent", "KEYCODE_HOME"], 4000);
        return { ok: true, action };
      case "back":
        await runFile("adb", ["-s", serial, "shell", "input", "keyevent", "KEYCODE_BACK"], 4000);
        return { ok: true, action };
      case "recents":
        await runFile("adb", ["-s", serial, "shell", "input", "keyevent", "KEYCODE_APP_SWITCH"], 4000);
        return { ok: true, action };
      case "power":
        await runFile("adb", ["-s", serial, "shell", "input", "keyevent", "KEYCODE_POWER"], 4000);
        return { ok: true, action };
      case "wakeup":
        await runFile("adb", ["-s", serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP"], 4000);
        return { ok: true, action };
      case "rotate": {
        const cur = await runFile("adb", ["-s", serial, "shell", "settings", "get", "system", "user_rotation"], 4000);
        const next = String(cur.stdout || "").trim() === "1" ? "0" : "1";
        await runFile("adb", ["-s", serial, "shell", "settings", "put", "system", "accelerometer_rotation", "0"], 4000);
        await runFile("adb", ["-s", serial, "shell", "settings", "put", "system", "user_rotation", next], 4000);
        return { ok: true, action, rotation: next === "1" ? "landscape" : "portrait" };
      }
      case "landscape":
      case "portrait": {
        const val = action === "landscape" ? "1" : "0";
        await runFile("adb", ["-s", serial, "shell", "settings", "put", "system", "accelerometer_rotation", "0"], 4000);
        await runFile("adb", ["-s", serial, "shell", "settings", "put", "system", "user_rotation", val], 4000);
        return { ok: true, action, rotation: action };
      }
      case "open_app": {
        const raw = String(body.app || "").trim().toLowerCase();
        const pkg = APP_ALIASES[raw] || (/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(raw) ? raw : "");
        if (!pkg) return { ok: false, error: `Unknown or invalid app: ${raw || "(empty)"}` };
        const res = await runFile("adb", ["-s", serial, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], 6000);
        return { ok: res.ok && !/No activities found/i.test(res.stdout + res.stderr), action, app: raw, package: pkg };
      }
      case "text": {
        const txt = String(body.text || "").slice(0, 300);
        if (!txt) return { ok: false, error: "Empty text" };
        // adb shell input text expects spaces encoded as %s and restricted safe chars
        const safe = txt.replace(/[^A-Za-z0-9 .,!?@#_:;'"/()+-]/g, "").replace(/ /g, "%s");
        await runFile("adb", ["-s", serial, "shell", "input", "text", safe], 5000);
        return { ok: true, action, length: safe.length };
      }
      case "tap": {
        const x = Math.round(Number(body.x));
        const y = Math.round(Number(body.y));
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 6000 || y > 6000) {
          return { ok: false, error: "Invalid tap coordinates" };
        }
        await runFile("adb", ["-s", serial, "shell", "input", "tap", String(x), String(y)], 4000);
        return { ok: true, action, x, y };
      }
      case "swipe": {
        const x1 = Math.round(Number(body.x1));
        const y1 = Math.round(Number(body.y1));
        const x2 = Math.round(Number(body.x2));
        const y2 = Math.round(Number(body.y2));
        const dur = Math.min(2000, Math.max(80, Math.round(Number(body.durationMs) || 300)));
        if ([x1, y1, x2, y2].some((n) => !Number.isFinite(n) || n < 0 || n > 6000)) {
          return { ok: false, error: "Invalid swipe coordinates" };
        }
        await runFile("adb", ["-s", serial, "shell", "input", "swipe", String(x1), String(y1), String(x2), String(y2), String(dur)], 5000);
        return { ok: true, action };
      }
      case "screenshot": {
        const outDir = path.join(os.homedir(), "Pictures", "Jarvis Portal");
        fs.mkdirSync(outDir, { recursive: true });
        const fileName = `portal-${Date.now()}.png`;
        const fullPath = path.join(outDir, fileName);
        const remotePath = "/sdcard/Download/jarvis_portal_tmp.png";
        await runFile("adb", ["-s", serial, "shell", "screencap", "-p", remotePath], 7000);
        const pulled = await runFile("adb", ["-s", serial, "pull", remotePath, fullPath], 7000);
        runFile("adb", ["-s", serial, "shell", "rm", "-f", remotePath], 3000).catch(() => {});
        if (!pulled.ok || !fs.existsSync(fullPath)) {
          return { ok: false, error: "Could not capture phone screenshot." };
        }
        return { ok: true, action, path: fullPath, fileName };
      }
      default:
        return { ok: false, error: `Unsupported portal action: ${action}` };
    }
  }

  // ── HTTP Routes (mounted behind remoteBroker auth) ────────────────────────
  app.get("/api/portal/status", async (req, res) => {
    const [tool, devices] = await Promise.all([detectScrcpy(), listDevices()]);
    const active = devices.find((d) => d.state === "device");
    const info = active ? await getDeviceInfo(active.serial) : null;
    res.json({
      success: true,
      scrcpy: tool,
      running: Boolean(scrcpyProc && session),
      session,
      devices,
      activeDevice: info,
    });
  });

  app.post("/api/portal/start", async (req, res) => {
    const result = await startSession(req.body || {});
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post("/api/portal/stop", (req, res) => {
    res.json({ success: true, ...stopSession() });
  });

  app.post("/api/portal/reconnect", async (req, res) => {
    const prevOpts = session ? { ...session } : {};
    stopSession();
    const result = await startSession({ ...prevOpts, ...(req.body || {}) });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post("/api/portal/auto-connect", async (req, res) => {
    const result = await autoConnectWireless();
    res.status(result.connected ? 200 : 404).json({ success: result.connected, ...result });
  });

  app.post("/api/portal/wireless", async (req, res) => {
    const raw = String(req.body?.address || "").trim();
    const m = raw.match(HOST_PORT_RE);
    if (!m) return res.status(400).json({ success: false, error: "Use IP or IP:PORT format." });
    const addr = `${m[1]}:${m[2] || "5555"}`;
    const r = await runFile("adb", ["connect", addr], 8000);
    const ok = r.ok && /connected to/i.test(r.stdout + r.stderr);
    res.status(ok ? 200 : 400).json({ success: ok, address: addr, output: (r.stdout + r.stderr).trim() });
  });

  // One-step wireless ADB bootstrap (run while USB is plugged in once per phone reboot).
  app.post("/api/portal/enable-wireless", async (req, res) => {
    const serial = await resolveSerial(req.body?.serial);
    if (!serial) return res.status(400).json({ success: false, error: "No authorized Android device connected." });
    const info = await getDeviceInfo(serial);
    const ip = info?.ip;
    if (!ip) return res.status(400).json({ success: false, error: "Phone is not connected to Wi-Fi." });
    await runFile("adb", ["-s", serial, "tcpip", "5555"], 6000);
    await new Promise((r) => setTimeout(r, 1200));
    const addr = `${ip}:5555`;
    const r = await runFile("adb", ["connect", addr], 8000);
    const ok = r.ok && /connected to/i.test(r.stdout + r.stderr);
    res.status(ok ? 200 : 400).json({
      success: ok,
      address: addr,
      ip,
      note: ok ? "Wireless ADB enabled. You can unplug USB now." : (r.stdout + r.stderr).trim(),
    });
  });

  app.post("/api/portal/action", async (req, res) => {
    const result = await runAction(req.body || {});
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post("/api/portal/send-file", async (req, res) => {
    const filePath = String(req.body?.path || "").trim();
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return res.status(400).json({ success: false, error: "File not found." });
    }
    const serial = await resolveSerial(req.body?.serial);
    if (!serial) return res.status(400).json({ success: false, error: "No authorized Android device connected." });
    const safeName = path.basename(filePath).replace(/[/\\\x00-\x1f]/g, "_");
    await runFile("adb", ["-s", serial, "shell", "mkdir", "-p", "/sdcard/Download/Jarvis"], 4000);
    const pushed = await runFile("adb", ["-s", serial, "push", filePath, `/sdcard/Download/Jarvis/${safeName}`], 60000);
    if (pushed.ok) {
      await runFile("adb", [
        "-s", serial, "shell", "am", "broadcast",
        "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE",
        "-d", `file:///sdcard/Download/Jarvis/${safeName}`,
      ], 4000).catch(() => {});
    }
    res.status(pushed.ok ? 200 : 500).json({
      success: pushed.ok,
      fileName: safeName,
      destination: `/sdcard/Download/Jarvis/${safeName}`,
      output: (pushed.stdout + pushed.stderr).trim(),
    });
  });

  app.get("/api/portal/screenshot", async (req, res) => {
    const serial = await resolveSerial(String(req.query.serial || ""));
    if (!serial) return res.status(404).send("No device");
    const proc = spawn("adb", ["-s", serial, "exec-out", "screencap", "-p"], { windowsHide: true });
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
    proc.stdout.pipe(res);
    proc.on("error", () => { if (!res.headersSent) res.sendStatus(500); else res.end(); });
    req.on("close", () => { try { proc.kill(); } catch {} });
  });

  return {
    startSession,
    stopSession,
    runAction,
    listDevices,
    getDeviceInfo,
    discoverMdnsEndpoints,
    autoConnectWireless,
    getStatus: () => ({ running: Boolean(scrcpyProc && session), session }),
    closeAll: () => stopSession(),
  };
}

module.exports = { mount, parseAdbDevices, parseBattery, parseResolution, APP_ALIASES };
