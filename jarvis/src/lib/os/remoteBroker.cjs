// Phone remote broker — a tiny express server on port 3311 that your phone
// talks to over Wi-Fi. jarvis's web app generates a QR code containing
// http://<LAN-IP>:3311/remote (a self-contained control page), the phone
// opens it, and the remote drives the native input module: full trackpad,
// keyboard, media, volume, lock, and app launching.
//
// Zero new dependencies: express is already in package.json.

const express = require("express");
const os = require("os");
const fs = require("fs");
const nodePath = require("path");
const { exec } = require("child_process");

const input = require("./input.cjs");
const { APPS } = require("./apps.cjs");

const PORT = Number(process.env.JARVIS_REMOTE_PORT) || 3311;
const { randomBytes, randomInt, randomUUID } = require("node:crypto");
const invitations = new Map();
const devices = new Map();
const discovery = require("./remoteDiscovery.cjs").responder(devices, PORT);

// Paired phones must survive a restart, or every `npm run dev` would force a
// re-pair. The file holds tokens only — nothing readable about the phone.
const DEVICE_FILE = process.env.JARVIS_REMOTE_DEVICE_FILE || [
  nodePath.join(__dirname, "../../../.jarvis-remote-devices.json"),
  nodePath.join(process.cwd(), ".jarvis-remote-devices.json"),
].find((p) => fs.existsSync(p)) || nodePath.join(process.cwd(), ".jarvis-remote-devices.json");

try {
  const saved = JSON.parse(fs.readFileSync(DEVICE_FILE, "utf8"));
  for (const [token, device] of Object.entries(saved)) {
    if (device && device.scope) devices.set(token, device);
  }
} catch (e) {
  /* first run */
}

function saveDevices() {
  try {
    fs.writeFileSync(DEVICE_FILE, JSON.stringify(Object.fromEntries(devices), null, 2));
  } catch (e) {
    console.warn("[RemoteBroker] could not save paired devices:", e.message);
  }
}
function invite(scope) {
  const now = Date.now();
  for (const [key, entry] of invitations) if (entry.until <= now) invitations.delete(key);
  let key;
  if (scope === "remote") {
    // A six-digit code is short enough to type on a phone. It is single use
    // and lives five minutes, and only the desktop panel can mint one.
    do {
      key = String(randomInt(100000, 1000000));
    } while (invitations.has(key));
  } else {
    key = randomBytes(32).toString("hex");
  }
  invitations.set(key, { scope, until: now + 300000 });
  return key;
}
function pair(req, res, scope) {
  const key = req.path.split("/")[2];
  const invitation = invitations.get(key);
  if (!invitation || invitation.scope !== scope || invitation.until <= Date.now()) return false;
  invitations.delete(key);
  const token = randomBytes(32).toString("hex");
  devices.set(token, { id: randomUUID(), scope, address: req.socket.remoteAddress, pairedAt: new Date().toISOString() });
  saveDevices();
  res.cookie("jarvis_" + scope, token, { httpOnly: true, sameSite: "strict", path: "/" });
  return token;
}
function hasDevice(req, scope) {
  const token = (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith("jarvis_" + scope + "="))?.split("=")[1];
  return devices.get(token)?.scope === scope;
}
function listDevices() { return [...devices.values()]; }
function revokeDevice(id) {
  for (const [token, device] of devices) {
    if (device.id === id) {
      const removed = devices.delete(token);
      saveDevices();
      return removed;
    }
  }
  return false;
}
let desktopPort;
function teleportUrl(port, id, scanner) {
  desktopPort = port;
  const url = new URL(`http://${lanIP()}:${PORT}/beam/${invite("beam")}`);
  if (id) url.searchParams.set("id", id);
  if (scanner) url.searchParams.set("tab", "scanner");
  return url.href;
}
const pairingUrl = () => `http://${lanIP()}:${PORT}/pair/${invite("remote")}`;
const app = express();
// Origins the installed APK uses to load its own bundle. They still need a
// paired bearer token for every API call, so this is not an open door.
const NATIVE_ORIGINS = new Set(["https://localhost", "capacitor://localhost", "http://localhost"]);

// Every IPv4 address this machine owns. The host check must accept all of
// them: a laptop with Wi-Fi plus a VPN or Hyper-V adapter can hand the phone
// an address that lanIP() does not pick first.
const PUBLIC_HOST = String(process.env.JARVIS_RELAY_PUBLIC_HOST || "")
  .replace(/^https?:\/\//i, "")
  .replace(/\/.*$/, "")
  .toLowerCase();

function localAddresses() {
  const set = new Set(["127.0.0.1", "localhost"]);
  if (PUBLIC_HOST) set.add(PUBLIC_HOST);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) if (i && i.family === "IPv4") set.add(i.address);
  }
  return set;
}

app.use((req, res, next) => {
  const host = String(req.headers.host || "");
  const hostName = host.replace(/:\d+$/, "").toLowerCase();
  const localHost = [`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`].includes(host);
  const origin = req.headers.origin || "";
  const nativeOrigin = NATIVE_ORIGINS.has(origin) || (PUBLIC_HOST && origin === `https://${PUBLIC_HOST}`);
  if (!localHost && !localAddresses().has(hostName)) return res.sendStatus(403);
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  if (nativeOrigin) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Allow-Credentials", "true");
    res.set("Access-Control-Allow-Headers", "content-type,authorization");
    res.set("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.set("Vary", "Origin");
    if (req.method === "OPTIONS") return res.sendStatus(204);
  }
  if (origin && origin !== `http://${host}` && !nativeOrigin) return res.sendStatus(403);
  if (req.method === "GET" && req.path === "/api/discovery") return discovery.http(req, res);
  if (req.method === "GET" && req.path.startsWith("/beam/")) {
    if (!pair(req, res, "beam")) return res.status(403).send("Open a fresh pairing QR on the desktop.");
    const params = new URLSearchParams();
    if (typeof req.query.id === "string") params.set("id", req.query.id);
    if (req.query.tab === "scanner") params.set("tab", "scanner");
    return res.redirect("/teleport?" + params);
  }
  const beamApi = req.path === "/api/teleport" || req.path === "/api/room-scanner";
  const beamAsset = req.path === "/teleport" || /^\/_next\/static\/[A-Za-z0-9_./-]+$/.test(req.path);
  if ((beamAsset && req.method === "GET") || (beamApi && ["GET", "POST"].includes(req.method))) {
    if (!desktopPort || !hasDevice(req, "beam") || req.path.split("/").includes("..")) return res.sendStatus(403);
    const upstream = require("node:http").request({
      hostname: "127.0.0.1", port: desktopPort, path: req.originalUrl, method: req.method,
      headers: { "content-type": req.get("content-type") || "application/octet-stream" },
    }, incoming => {
      res.status(incoming.statusCode || 502);
      for (const name of ["content-type", "content-encoding", "content-security-policy"]) {
        if (incoming.headers[name]) res.set(name, incoming.headers[name]);
      }
      incoming.pipe(res);
    });
    upstream.on("error", () => { if (!res.headersSent) res.sendStatus(502); else res.end(); });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
    return;
  }
  if (req.method === "GET" && req.path.startsWith("/pair/")) {
    const token = pair(req, res, "remote");
    if (!token) return res.status(403).send("Open a fresh pairing QR on the desktop.");
    const wantsJson = req.query.json === "1" || /application\/json/.test(req.get("accept") || "");
    if (wantsJson) return res.json({ success: true, token, url: `http://${lanIP()}:${PORT}/remote` });
    return res.redirect("/remote");
  }
  // The APK cannot hold a cookie across origins, so it sends the paired token
  // as a bearer header. Same device store, same revoke path.
  // Images and audio are loaded by <img>/<audio>, which cannot set a header,
  // so those URLs carry the same token in the query string.
  const bearer = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "") || String(req.query.token || "");
  const paired = hasDevice(req, "remote") || (Boolean(bearer) && devices.get(bearer)?.scope === "remote");
  if (!paired && !(isLocal(req) && localHost && !req.headers.origin && !req.headers["sec-fetch-site"])) {
    return res.status(403).send("Scan the pairing QR in the JARVIS Phone Remote panel.");
  }
  const cookie = (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith("jarvis_remote="))?.slice(14);
  const client = devices.get(bearer)?.scope === "remote" ? devices.get(bearer) : devices.get(cookie);
  req.remoteId = client?.scope === "remote" ? client.id : null;
  next();
});
app.use("/api/continuity/action",express.json({limit:"3mb"}));
app.use("/api/pc/clipboard-sync",express.json({limit:"30mb"}));
app.use(express.json());

function lanIP() {
  // A disconnected virtual adapter may be first after sleep or a Wi-Fi change.
  // Prefer a routable physical interface for pairing, never a link-local IP.
  const choices=[];
  for(const [name,list] of Object.entries(os.networkInterfaces())){
    for(const i of list||[]){
      if(i.family!=="IPv4"||i.internal||i.address.startsWith("169.254."))continue;
      const priority=/tailscale|virtual|vpn|wsl|docker|vmware|hyper-v|zerotier/i.test(name)?1:
        /wi-?fi|wlan|wireless/i.test(name)?100:/ethernet/i.test(name)?80:50;
      choices.push({address:i.address,priority});
    }
  }
  return choices.sort((a,b)=>b.priority-a.priority)[0]?.address||"localhost";
}

// Health/identity — the remote page checks this to show the right title.
app.get("/api/info", (req, res) => {
  res.json({ app: "jarvis-remote", host: os.hostname(), ip: lanIP() });
});

// ── Find-my-phone: the PC raises a ping, the phone page rings ───────────────
//
// A ping is STICKY: it keeps ringing until the phone acknowledges it (or the
// window expires). Android freezes background tabs, so a short window meant a
// ring could be missed entirely if the screen was off when it was raised.
const PING_WINDOW_MS = 120_000;
let lastPingAt = 0;
let lastPingAckAt = 0;
let lastPhonePollAt = 0; // last contact from a real client (not this machine)

function isLocal(req) {
  const ip = req.socket.remoteAddress || "";
  return ip === "::1" || ip === "127.0.0.1" || ip.startsWith("::ffff:127.") || ip === "::ffff:127.0.0.1";
}

app.post("/api/ping", (req, res) => {
  lastPingAt = Date.now();
  lastPingAckAt = 0;
  res.json({ success: true, at: lastPingAt, windowMs: PING_WINDOW_MS });
});

app.get("/api/ping", (req, res) => {
  if (!isLocal(req)) lastPhonePollAt = Date.now();
  const ageMs = lastPingAt ? Date.now() - lastPingAt : Infinity;
  const expired = !Number.isFinite(ageMs) || ageMs > PING_WINDOW_MS;
  const acked = lastPingAckAt >= lastPingAt && lastPingAckAt > 0;
  res.json({
    success: true,
    ringing: !expired && !acked,
    at: lastPingAt,
    ageMs: Number.isFinite(ageMs) ? ageMs : null,
    windowMs: PING_WINDOW_MS,
  });
});

// The phone confirms it is actually ringing — stops the sticky ping.
app.post("/api/ping/ack", (req, res) => {
  lastPingAckAt = Date.now();
  res.json({ success: true, at: lastPingAckAt });
});

// ── Presence beacon: the phone reports itself, and its real LAN IP is read
//    from the socket so JARVIS can match it to the scanned device and label it.
//
//    `rssi` is optional and honest: a browser cannot read Wi-Fi RSSI, so it is
//    only ever filled in by a client that can (an Android automation posting
//    the real dBm to this endpoint). Without it the beacon still proves
//    presence and reports link RTT, which is a real measurement too.
const beacons = new Map(); // ip -> { ip, beaconId, model, label, rttMs, rssi, ..., at }
const BEACON_TTL_MS = 60_000;

function numOrNull(v) {
  return Number.isFinite(Number(v)) ? Number(v) : null;
}

app.post("/api/beacon", (req, res) => {
  const ip = req.socket.remoteAddress || "";
  const b = req.body || {};
  const rssi = numOrNull(b.rssi);
  beacons.set(ip, {
    ip,
    beaconId: b.beaconId ? String(b.beaconId).slice(0, 48) : "",
    model: b.model ? String(b.model).slice(0, 40) : null,
    label: b.label ? String(b.label).slice(0, 40) : null,
    platform: b.platform ? String(b.platform).slice(0, 40) : null,
    connection: b.connection ? String(b.connection).slice(0, 24) : null,
    downlinkMbps: numOrNull(b.downlinkMbps),
    rttMs: numOrNull(b.rttMs),
    // dBm is always negative — anything else is not a radio reading.
    rssi: rssi != null && rssi < 0 && rssi > -120 ? rssi : null,
    battery: numOrNull(b.battery),
    batteryCharging: typeof b.batteryCharging === "boolean" ? b.batteryCharging : null,
    at: Date.now(),
  });
  res.json({ success: true, ip });
});

// Beacon mode turned off on the phone → drop it immediately.
app.delete("/api/beacon", (req, res) => {
  beacons.delete(req.socket.remoteAddress || "");
  res.json({ success: true });
});

app.get("/api/beacon", (req, res) => {
  if (!isLocal(req)) lastPhonePollAt = Date.now();
  const now = Date.now();
  const fresh = [...beacons.values()]
    .filter((b) => now - b.at < BEACON_TTL_MS)
    .map((b) => ({ ...b, ageMs: now - b.at }));
  res.json({ success: true, beacons: fresh, ttlMs: BEACON_TTL_MS });
});

// Is a phone actually connected to this broker right now? Used by the proximity
// panel so "my phone never rang" is diagnosable instead of a silent mystery.
app.get("/api/status", (req, res) => {
  const now = Date.now();
  const pollAgeMs = lastPhonePollAt ? now - lastPhonePollAt : null;
  res.json({
    success: true,
    host: os.hostname(),
    ip: lanIP(),
    port: PORT,
    url: `http://${lanIP()}:${PORT}/remote`,
    // The remote page polls every 1.5s, so a poll in the last 15s means connected.
    phoneConnected: pollAgeMs != null && pollAgeMs < 15_000,
    lastPhonePollMs: pollAgeMs,
    beaconCount: [...beacons.values()].filter((b) => now - b.at < BEACON_TTL_MS).length,
    ringing: lastPingAt > lastPingAckAt && now - lastPingAt < PING_WINDOW_MS,
  });
});

// Media + volume commands.
app.post("/api/media", (req, res) => {
  const { action } = req.body || {};
  try {
    const r = input.sendMediaKey(String(action || ""));
    res.json({ success: true, ...r });
  } catch (e) {
    res.status(400).json({ success: false, error: String(e) });
  }
});

// Volume: explicit level 0..100 (precise Core Audio path).
app.post("/api/volume", (req, res) => {
  const level = Number(req.body && req.body.level);
  try {
    const { setMasterVolume } = require("./volume.cjs");
    const r = setMasterVolume(level);
    res.json({ success: true, ...r });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});

// Lock the PC from the couch.
app.post("/api/lock", (req, res) => {
  try {
    const r = input.lockWorkstation();
    res.json({ success: true, ...r });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});

// ─── Trackpad / keyboard endpoints ─────────────────────────────────────────

// Relative cursor move (phone touch deltas → cursor pixels).
app.post("/api/mouse/move", (req, res) => {
  const { dx, dy } = req.body || {};
  try {
    const r = input.moveMouseRelative(Number(dx) || 0, Number(dy) || 0);
    res.json({ success: true, ...r });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});

// Click / drag press / drag release.
app.post("/api/mouse/click", (req, res) => {
  try {
    const r = input.clickMouse(req.body?.button === "right" ? "right" : "left");
    res.json({ success: true, ...r });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});
app.post("/api/mouse/down", (req, res) => {
  try {
    res.json({ success: true, ...input.mouseDown(req.body?.button === "right" ? "right" : "left") });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});
app.post("/api/mouse/up", (req, res) => {
  try {
    res.json({ success: true, ...input.mouseUp(req.body?.button === "right" ? "right" : "left") });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});

// Wheel scroll — dy/dx in wheel notches (±120 raw each).
app.post("/api/mouse/scroll", (req, res) => {
  const dy = Number(req.body?.dy) || 0;
  const dx = Number(req.body?.dx) || 0;
  try {
    res.json({ success: true, ...input.scrollWheel(dy, dx) });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});

// Key chord — "alt+tab", "ctrl+w", "win", "enter", ...
app.post("/api/key", (req, res) => {
  try {
    const r = input.keyChord(String(req.body?.keys || ""));
    res.json({ success: true, ...r });
  } catch (e) {
    res.status(400).json({ success: false, error: String(e) });
  }
});

// Type unicode text into the focused window.
app.post("/api/type", (req, res) => {
  try {
    const r = input.typeText(String(req.body?.text ?? "").slice(0, 1000));
    res.json({ success: true, ...r });
  } catch (e) {
    res.status(500).json({ success: false, error: String(e) });
  }
});

// Launch apps — explicit allowlist only, never raw shell from the phone.
app.get("/api/apps", (req, res) => {
  res.json({ success: true, apps: Object.entries(APPS).map(([id, a]) => ({ id, label: a.label })) });
});
function launchApp(id) {
  const app = Object.hasOwn(APPS, id) && APPS[id];
  if (!app) return Promise.reject(new Error("unknown app"));
  return new Promise((resolve, reject) => {
    exec(app.cmd, { windowsHide: true, timeout: 10000 }, err => err ? reject(err) : resolve(app.label));
  });
}
app.post("/api/apps", (req, res) => {
  const id = String(req.body?.id || "");
  if (!Object.hasOwn(APPS, id)) return res.status(400).json({ success: false, error: "unknown app" });
  launchApp(id).then(() => res.json({ success: true, launched: id }))
    .catch(() => res.status(500).json({ success: false, error: "launch failed" }));
});

// ─── Phone app + its API ─────────────────────────────────
// The UI lives in jarvis/phone-app, so the same files bundle into the APK.
let phoneApi;
try {
  phoneApi = require("./phoneApi.cjs");
} catch (e) {
  phoneApi = require(require("path").join(process.cwd(), "src", "lib", "os", "phoneApi.cjs"));
}
const continuity = require("./continuity.cjs").mount(app, { listDevices, input, apps: APPS, launchApp });
phoneApi.mount(app, { input, apps: APPS, launchApp, continuity });
const pointerChannel=require("./pointerChannel.cjs").mount(app,{
  input, devices, origins:NATIVE_ORIGINS, bounds:require("./liveRtc.cjs").bounds
});
const portalService=require("./portalService.cjs").mount(app,{
  continuity
});
const relayService=require("./relayService.cjs").mount(app,{
  devices, origins:NATIVE_ORIGINS, continuity, portal:portalService
});

let startup;
function startBroker() {
  if (startup) return startup;
  startup = new Promise((resolve) => {
    const server = app.listen(PORT, "0.0.0.0", () => {
      discovery.listen(server);
      console.log(`[RemoteBroker] listening on ${lanIP()}:${PORT}`);
      resolve({ port: PORT, ip: lanIP() });
    });
    pointerChannel.attach(server);
    server.on("upgrade", (req, socket, head) => {
      relayService.handleUpgrade(req, socket, head);
    });
    server.once("close", () => { relayService.closeAll(); portalService.closeAll(); });
    server.on("error", (e) => {
      startup = undefined;
      console.error("[RemoteBroker] failed:", e.message);
      resolve(null);
    });
  });
  return startup;
}

module.exports = { startBroker, pairingUrl, teleportUrl, listDevices, revokeDevice, lanIP, PORT };

if (require.main === module) {
  startBroker();
}
