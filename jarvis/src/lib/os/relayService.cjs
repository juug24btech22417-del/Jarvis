// JARVIS Relay — real-time bidirectional calling service.
// Mounted inside remoteBroker.cjs on the existing authenticated broker port (3311).
//
// Zero paid APIs:
//   - Signaling & event stream: authenticated WebSocket (/ws/relay) with short-lived single-use tickets.
//   - TTS upgrade: optional edge-tts (British male en-GB-RyanNeural), automatic fallback to on-device offline TTS.
//   - Intelligence: reuses the existing /api/remote/command route (Jarvis router + Synapse + freePolicy).
//   - Audio privacy: raw call audio is never recorded by default.

const { WebSocketServer, WebSocket } = require("ws");
const { randomBytes, randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const APP_BASE = process.env.JARVIS_APP_URL || "http://127.0.0.1:3000";
const TICKET_TTL_MS = 15_000;
const RING_TIMEOUT_MS = 45_000;
const MAX_HISTORY = 200;
const MAX_AUDIT = 300;
const MAX_CALL_DURATION_MS = 2 * 60 * 60 * 1000;

const DATA_DIR = process.env.JARVIS_RELAY_DATA_DIR || process.cwd();
const HISTORY_FILE = path.join(DATA_DIR, ".jarvis-relay-history.json");
const PREFS_FILE = path.join(DATA_DIR, ".jarvis-relay-prefs.json");

const DEFAULT_PREFS = {
  proactiveEnabled: true,
  callOnImportant: true,
  callOnCritical: true,
  callOnApproval: true,
  quietHoursEnabled: true,
  quietStart: "23:00",
  quietEnd: "07:00",
  criticalBypassesQuiet: true,
  cooldownSeconds: 180,
  maxRetries: 2,
  keepTranscripts: true,
  voice: "en-GB-RyanNeural",
  speakingRate: 1.0,
  ttsMode: "auto", // "auto" | "edge" | "native"
  batterySaver: false,
  reducedMotion: false,
  ringtoneLabel: "Jarvis Pulse",
};

const PRIORITY_VALUES = new Set(["low", "normal", "important", "critical", "approval_required"]);

// Short-phrase normalization for natural British assistant speech.
function normalizeForSpeech(raw) {
  let s = String(raw || "")
    .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
    .replace(/<function=[\s\S]*?<\/function>/gi, "")
    .replace(/<\/?[a-z_][^>]*>/gi, "")
    .replace(/```[\s\S]*?```/g, "I have prepared a code snippet on your screen.")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  // Pronunciation dictionary for common engineering acronyms
  const dict = [
    [/\bAPI\b/g, "A P I"],
    [/\bAPIs\b/g, "A P Is"],
    [/\bURL\b/g, "U R L"],
    [/\bCPU\b/g, "C P U"],
    [/\bRAM\b/g, "RAM"],
    [/\bGPU\b/g, "G P U"],
    [/\bUI\b/g, "U I"],
    [/\bUX\b/g, "U X"],
    [/\bCLI\b/g, "C L I"],
    [/\bPDF\b/g, "P D F"],
    [/\bJSON\b/g, "jay-son"],
    [/\bSQL\b/g, "sequel"],
    [/\bTTS\b/g, "T T S"],
    [/\bSTT\b/g, "S T T"],
    [/\bVAD\b/g, "V A D"],
    [/\bADB\b/g, "A D B"],
    [/\bAPK\b/g, "A P K"],
    [/\bSDK\b/g, "S D K"],
    [/\bWS\b/g, "WebSocket"],
    [/\bLLM\b/g, "L L M"],
    [/\bONNX\b/g, "onix"],
    [/\bTCP\b/g, "T C P"],
    [/\bHTTP\b/g, "H T T P"],
    [/\bHTTPS\b/g, "H T T P S"],
    [/\bVoIP\b/g, "voip"],
    [/\bFCM\b/g, "F C M"],
    [/\bOAuth\b/g, "oh-auth"],
    [/\bTypeScript\b/g, "Type Script"],
    [/\bJavaScript\b/g, "Java Script"],
    [/\bWebRTC\b/g, "Web R T C"],
    [/\bTailscale\b/g, "Tail scale"],
    [/\bnpm\b/g, "N P M"],
    [/\bGitHub\b/g, "Git Hub"],
    [/\bJARVIS\b/g, "Jarvis"],
    [/\bJ\.A\.R\.V\.I\.S\.?/g, "Jarvis"],
  ];
  for (const [re, rep] of dict) s = s.replace(re, rep);
  return s;
}

// Tier 0 deterministic local reflexes (0 ms LLM latency).
function tryLocalReflex(text, callState) {
  const t = String(text || "").trim().toLowerCase().replace(/[.,!?]+$/g, "");
  if (!t) return null;
  if (/^(?:hey|hi|hello|yo|good (?:morning|afternoon|evening)|jarvis|hey jarvis|hi jarvis|hello jarvis)$/.test(t)) {
    return { kind: "greeting", reply: "Hello Dhruv, I can hear you clearly. How can I help?" };
  }
  if (/^(?:can you hear me|do you hear me|are you there|you there|testing|test|hello\?|mic check)$/.test(t)) {
    return { kind: "check", reply: "Yes, loud and clear. Go ahead." };
  }
  if (/^(?:how are you|how's it going|how are things)$/.test(t)) {
    return { kind: "smalltalk", reply: "All systems are responsive and ready. What would you like me to do?" };
  }
  if (/^(?:end|hang ?up|stop|finish|bye|goodbye)(?: the)?(?: call)?$/.test(t)) {
    return { kind: "end_call", reply: "Very well. Ending the call now. Your background tasks will continue." };
  }
  if (/^(?:stop speaking|be quiet|quiet|shh|shut up|pause speaking|hold on|wait)$/.test(t)) {
    return { kind: "interrupt", reply: "Understood." };
  }
  if (/^(?:mute|mute yourself|mute mic|mute microphone)$/.test(t)) {
    return { kind: "mute", reply: "Microphone muted." };
  }
  if (/^(?:unmute|unmute yourself|unmute mic|unmute microphone)$/.test(t)) {
    return { kind: "unmute", reply: "Microphone unmuted." };
  }
  if (/^(?:repeat|repeat that|say that again|pardon|what did you say)$/.test(t)) {
    const last = callState?.lastJarvisText || "I haven't said anything yet during this call.";
    return { kind: "repeat", reply: last };
  }
  if (/^(?:status|what'?s the (?:task )?status|what is the (?:task )?status|task status|any updates?)$/.test(t)) {
    const reason = callState?.reason ? `Current call context: ${callState.reason}. ` : "";
    return { kind: "status", reply: `${reason}Connection is active and ready for instructions.` };
  }
  return null;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch (e) {
    console.warn("[Relay] failed to persist", path.basename(file), e.message);
  }
}

function isQuietHours(prefs, now = new Date()) {
  if (!prefs.quietHoursEnabled) return false;
  const parse = (hhmm) => {
    const [h, m] = String(hhmm || "00:00").split(":").map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
  };
  const cur = now.getHours() * 60 + now.getMinutes();
  const start = parse(prefs.quietStart);
  const end = parse(prefs.quietEnd);
  if (start === end) return false;
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

function splitSentences(text) {
  const clean = String(text || "").trim();
  if (!clean) return [];
  const parts = clean.match(/[^.!?\n]+[.!?\n]*/g) || [clean];
  return parts.map((p) => p.trim()).filter(Boolean);
}

function summarizeCall(call) {
  if (!call) return "";
  const turns = call.transcript || [];
  if (turns.length === 0) return call.reason || "No conversation recorded.";
  const jarvisLast = [...turns].reverse().find((t) => t.role === "jarvis");
  const userCount = turns.filter((t) => t.role === "user").length;
  const lead = call.reason ? `${call.reason}. ` : "";
  if (jarvisLast) {
    return `${lead}${userCount} turn${userCount === 1 ? "" : "s"}. Last update: ${jarvisLast.text.slice(0, 140)}`;
  }
  return `${lead}${userCount} turn${userCount === 1 ? "" : "s"} completed.`;
}

function isLoopbackReq(req) {
  const addr = String(req.socket?.remoteAddress || "");
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function mount(app, { devices, origins }) {
  let prefs = { ...DEFAULT_PREFS, ...readJson(PREFS_FILE, {}) };
  let history = readJson(HISTORY_FILE, []);
  if (!Array.isArray(history)) history = [];
  const auditLog = [];
  const tickets = new Map();
  const dedupMap = new Map(); // dedupKey -> timestamp
  const seenNonces = new Map(); // nonce -> timestamp
  const rateBuckets = new Map(); // deviceId -> { count, resetAt }
  const wsClients = new Map(); // clientId -> { ws, deviceId, seq }
  const activeControllers = new Map(); // callId -> AbortController

  let currentCall = null;
  let ringTimer = null;
  let maxDurationTimer = null;
  let edgeTtsAvailable = null; // null = unchecked, true/false

  const paired = (id) => id && [...devices.values()].some((d) => d.id === id && d.scope === "remote");

  function audit(event, detail = {}) {
    const entry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      event,
      ...detail,
    };
    auditLog.unshift(entry);
    if (auditLog.length > MAX_AUDIT) auditLog.length = MAX_AUDIT;
  }

  function rateOk(key, limit = 60, windowMs = 60_000) {
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= limit;
  }

  function checkNonce(nonce) {
    if (!nonce || typeof nonce !== "string") return true; // optional for HTTP without header
    const now = Date.now();
    for (const [k, ts] of seenNonces) {
      if (now - ts > 120_000) seenNonces.delete(k);
    }
    if (seenNonces.has(nonce)) return false;
    seenNonces.set(nonce, now);
    return true;
  }

  function broadcast(type, payload = {}) {
    const msg = JSON.stringify({
      type,
      at: Date.now(),
      callId: currentCall?.id || null,
      state: currentCall?.state || "idle",
      ...payload,
    });
    for (const [cid, client] of wsClients) {
      if (client.ws.readyState === WebSocket.OPEN && client.ws.bufferedAmount < 512_000) {
        try {
          client.ws.send(msg);
        } catch {
          wsClients.delete(cid);
        }
      }
    }
  }

  function clearCallTimers() {
    if (ringTimer) {
      clearTimeout(ringTimer);
      ringTimer = null;
    }
    if (maxDurationTimer) {
      clearTimeout(maxDurationTimer);
      maxDurationTimer = null;
    }
  }

  function publicCall(call) {
    if (!call) return null;
    return {
      id: call.id,
      direction: call.direction,
      state: call.state,
      priority: call.priority,
      reason: call.reason,
      summary: call.summary || "",
      taskId: call.taskId || null,
      openingLine: call.openingLine || "",
      startedAt: call.startedAt,
      answeredAt: call.answeredAt || null,
      endedAt: call.endedAt || null,
      durationMs: call.answeredAt ? (call.endedAt || Date.now()) - call.answeredAt : 0,
      lastJarvisText: call.lastJarvisText || "",
      transcriptCount: (call.transcript || []).length,
      transcript: prefs.keepTranscripts ? (call.transcript || []).slice(-60) : [],
      followUps: call.followUps || [],
    };
  }

  function finalizeCall(status, reasonNote) {
    if (!currentCall) return null;
    clearCallTimers();
    const ctrl = activeControllers.get(currentCall.id);
    if (ctrl) {
      ctrl.abort();
      activeControllers.delete(currentCall.id);
    }
    const call = currentCall;
    call.endedAt = Date.now();
    call.durationMs = call.answeredAt ? Math.max(0, call.endedAt - call.answeredAt) : 0;
    call.state = status;
    call.summary = call.summary || summarizeCall(call);
    if (reasonNote) call.endReason = reasonNote;

    const record = {
      id: call.id,
      direction: call.direction,
      status,
      priority: call.priority,
      reason: call.reason,
      taskId: call.taskId || null,
      startedAt: call.startedAt,
      answeredAt: call.answeredAt || null,
      endedAt: call.endedAt,
      durationMs: call.durationMs,
      summary: call.summary,
      endReason: call.endReason || "",
      transcript: prefs.keepTranscripts ? (call.transcript || []).slice(-100) : [],
      followUps: call.followUps || [],
    };
    history.unshift(record);
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
    writeJson(HISTORY_FILE, history);

    currentCall = null;
    audit("call.ended", { callId: record.id, status, durationMs: record.durationMs });
    broadcast("call.ended", { call: record, status, reason: record.endReason });
    return record;
  }

  function appendTranscript(role, text) {
    if (!currentCall || !text) return;
    const clean = String(text).trim().slice(0, 4000);
    if (!clean) return;
    currentCall.transcript.push({ role, text: clean, at: Date.now() });
    if (currentCall.transcript.length > 160) currentCall.transcript.shift();
    if (role === "jarvis") currentCall.lastJarvisText = clean;
  }

  function shouldAllowProactiveCall({ priority, dedupKey }) {
    if (!prefs.proactiveEnabled) return { allow: false, reason: "Proactive calling is disabled." };
    const p = PRIORITY_VALUES.has(priority) ? priority : "normal";
    if (p === "low" || p === "normal") {
      return { allow: false, reason: `Priority '${p}' routes to notification only.` };
    }
    if (p === "important" && !prefs.callOnImportant) {
      return { allow: false, reason: "Important-priority calls are disabled in preferences." };
    }
    if (p === "critical" && !prefs.callOnCritical) {
      return { allow: false, reason: "Critical-priority calls are disabled in preferences." };
    }
    if (p === "approval_required" && !prefs.callOnApproval) {
      return { allow: false, reason: "Approval calls are disabled in preferences." };
    }
    if (isQuietHours(prefs) && !(p === "critical" && prefs.criticalBypassesQuiet)) {
      return { allow: false, reason: "Quiet hours active; downgraded to notification." };
    }
    if (dedupKey) {
      const lastAt = dedupMap.get(dedupKey) || 0;
      const cooldownMs = Math.max(10, Number(prefs.cooldownSeconds) || 180) * 1000;
      if (Date.now() - lastAt < cooldownMs) {
        return { allow: false, reason: "Duplicate event suppressed by cooldown window." };
      }
    }
    return { allow: true };
  }

  // ── WebSocket server attached to the existing broker HTTP server ──────────
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });

  function handleUpgrade(req, socket, head) {
    const reqPath = String(req.url || "").split("?")[0];
    if (reqPath !== "/ws/relay") return false;
    const origin = req.headers.origin || "";
    const host = req.headers.host || "";
    if (origin && !origins.has(origin) && origin !== `http://${host}`) {
      socket.destroy();
      return true;
    }
    socket.setNoDelay(true);
    wss.handleUpgrade(req, socket, head, (ws) => onSocket(ws));
    return true;
  }

  function onSocket(ws) {
    const cid = randomUUID();
    let deviceId = null;
    let lastSeq = 0;

    const authTimer = setTimeout(() => {
      if (!deviceId) ws.close(4001, "Ticket timeout");
    }, 6000);
    authTimer.unref?.();

    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.ping(); } catch {}
      }
    }, 20_000);
    pingTimer.unref?.();

    function cleanup() {
      clearTimeout(authTimer);
      clearInterval(pingTimer);
      wsClients.delete(cid);
    }

    ws.on("error", cleanup);
    ws.on("close", cleanup);
    ws.on("message", (raw, binary) => {
      if (binary) return ws.close(4003, "Text JSON expected");
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;

      if (!deviceId) {
        const ticket = typeof msg.ticket === "string" ? msg.ticket : "";
        const entry = tickets.get(ticket);
        tickets.delete(ticket);
        if (!entry || entry.expires < Date.now() || (entry.deviceId && !paired(entry.deviceId))) {
          return ws.close(4001, "Invalid ticket");
        }
        deviceId = entry.deviceId || "loopback";
        clearTimeout(authTimer);
        wsClients.set(cid, { ws, deviceId });
        ws.send(JSON.stringify({
          type: "relay.ready",
          at: Date.now(),
          call: publicCall(currentCall),
          prefs: {
            voice: prefs.voice,
            speakingRate: prefs.speakingRate,
            ttsMode: prefs.ttsMode,
            batterySaver: prefs.batterySaver,
            reducedMotion: prefs.reducedMotion,
          },
        }));
        return;
      }

      if (deviceId !== "loopback" && !paired(deviceId)) {
        return ws.close(4001, "Device revoked");
      }

      if (Number.isSafeInteger(msg.seq)) {
        if (msg.seq <= lastSeq) return; // replay protection
        lastSeq = msg.seq;
      }

      const kind = String(msg.type || "");
      if (kind === "ping") {
        ws.send(JSON.stringify({ type: "pong", at: Date.now() }));
      } else if (kind === "call.accept" && currentCall?.state === "incoming") {
        acceptCurrentCall(deviceId);
      } else if (kind === "call.decline" && currentCall?.state === "incoming") {
        finalizeCall("declined", "Declined on phone");
      } else if (kind === "call.end" && currentCall) {
        finalizeCall("ended", "Ended by user");
      } else if (kind === "call.interrupt" && currentCall) {
        const ctrl = activeControllers.get(currentCall.id);
        if (ctrl) ctrl.abort();
        currentCall.state = "interrupted";
        broadcast("call.interrupted", { reason: msg.reason || "barge-in" });
      } else if (kind === "call.state" && currentCall && typeof msg.state === "string") {
        const allowed = new Set(["listening", "understanding", "thinking", "speaking", "executing", "multitasking", "approval", "reconnecting", "connected", "error"]);
        if (allowed.has(msg.state)) {
          currentCall.state = msg.state;
          broadcast("call.state", { state: msg.state });
        }
      }
    });
  }

  function acceptCurrentCall(actor) {
    if (!currentCall) return null;
    clearCallTimers();
    currentCall.state = "connected";
    currentCall.answeredAt = Date.now();
    maxDurationTimer = setTimeout(() => {
      finalizeCall("ended", "Maximum call duration reached");
    }, MAX_CALL_DURATION_MS);
    maxDurationTimer.unref?.();
    audit("call.accepted", { callId: currentCall.id, actor });
    broadcast("call.accepted", { call: publicCall(currentCall) });
    if (currentCall.openingLine) {
      appendTranscript("jarvis", currentCall.openingLine);
      broadcast("call.opening", { text: currentCall.openingLine });
    }
    return publicCall(currentCall);
  }

  // ── Edge-TTS helper (zero paid API, British male voice) ───────────────────
  async function checkEdgeTts() {
    if (edgeTtsAvailable !== null) return edgeTtsAvailable;
    return new Promise((resolve) => {
      const p = spawn("python", ["-c", "import edge_tts"], { windowsHide: true, timeout: 4000 });
      p.on("close", (code) => {
        edgeTtsAvailable = code === 0;
        resolve(edgeTtsAvailable);
      });
      p.on("error", () => {
        edgeTtsAvailable = false;
        resolve(false);
      });
    });
  }

  // ── Auth middleware helper ────────────────────────────────────────────────
  function requireRelayAuth(req, res) {
    const nonce = req.get("x-relay-nonce");
    if (nonce && !checkNonce(nonce)) {
      res.status(409).json({ success: false, error: "Replay detected" });
      return false;
    }
    if (isLoopbackReq(req) && !req.headers.origin) return true;
    if (!paired(req.remoteId)) {
      res.sendStatus(403);
      return false;
    }
    if (!rateOk(req.remoteId, 120, 60_000)) {
      res.status(429).json({ success: false, error: "Rate limit exceeded" });
      return false;
    }
    return true;
  }

  // ── HTTP Routes ───────────────────────────────────────────────────────────
  app.get("/api/relay/status", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    res.json({
      success: true,
      call: publicCall(currentCall),
      connectedClients: wsClients.size,
      quietHoursActive: isQuietHours(prefs),
      prefs,
      historyCount: history.length,
    });
  });

  app.get("/api/relay/incoming-poll", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const incoming = currentCall && currentCall.state === "incoming" ? publicCall(currentCall) : null;
    res.json({
      success: true,
      incoming,
      active: currentCall && currentCall.state !== "incoming" ? { id: currentCall.id, state: currentCall.state } : null,
    });
  });

  app.post("/api/relay/ticket", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const ticket = randomBytes(24).toString("hex");
    const deviceId = req.remoteId || null;
    tickets.set(ticket, { deviceId, expires: Date.now() + TICKET_TTL_MS });
    setTimeout(() => tickets.delete(ticket), TICKET_TTL_MS).unref?.();
    res.json({ success: true, ticket, expiresInMs: TICKET_TTL_MS, path: "/ws/relay" });
  });

  app.post("/api/relay/call/start", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    if (currentCall && currentCall.state !== "incoming") {
      return res.json({ success: true, call: publicCall(currentCall), resumed: true });
    }
    if (currentCall && currentCall.state === "incoming") {
      return res.json({ success: true, call: acceptCurrentCall(req.remoteId || "phone"), resumed: true });
    }
    const call = {
      id: randomUUID(),
      direction: "outgoing",
      state: "connecting",
      priority: "normal",
      reason: String(req.body?.reason || "Voice call with Jarvis").slice(0, 240),
      taskId: typeof req.body?.taskId === "string" ? req.body.taskId.slice(0, 120) : null,
      openingLine: "",
      startedAt: Date.now(),
      answeredAt: Date.now(),
      transcript: [],
      followUps: [],
      lastJarvisText: "",
    };
    currentCall = call;
    call.state = "connected";
    maxDurationTimer = setTimeout(() => {
      finalizeCall("ended", "Maximum call duration reached");
    }, MAX_CALL_DURATION_MS);
    maxDurationTimer.unref?.();
    audit("call.outgoing.started", { callId: call.id, deviceId: req.remoteId || "loopback" });
    broadcast("call.started", { call: publicCall(call) });
    res.json({ success: true, call: publicCall(call) });
  });

  app.post("/api/relay/call/trigger", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const priority = PRIORITY_VALUES.has(req.body?.priority) ? req.body.priority : "important";
    const reason = String(req.body?.reason || "Jarvis has an update for you.").slice(0, 240);
    const openingLine = String(req.body?.openingLine || reason).slice(0, 800);
    const taskId = typeof req.body?.taskId === "string" ? req.body.taskId.slice(0, 120) : null;
    const dedupKey = req.body?.dedupKey
      ? String(req.body.dedupKey).slice(0, 160)
      : createHash("sha256").update(`${priority}:${taskId || ""}:${reason}`).digest("hex").slice(0, 24);
    const force = Boolean(req.body?.force);

    if (!force) {
      const decision = shouldAllowProactiveCall({ priority, dedupKey });
      if (!decision.allow) {
        audit("call.suppressed", { priority, reason: decision.reason, dedupKey });
        return res.json({ success: true, initiated: false, notifiedOnly: true, reason: decision.reason });
      }
    }
    if (currentCall) {
      return res.json({ success: true, initiated: false, busy: true, call: publicCall(currentCall) });
    }

    dedupMap.set(dedupKey, Date.now());
    const call = {
      id: randomUUID(),
      direction: "incoming",
      state: "incoming",
      priority,
      reason,
      taskId,
      openingLine,
      startedAt: Date.now(),
      answeredAt: null,
      transcript: [],
      followUps: Array.isArray(req.body?.followUps) ? req.body.followUps.slice(0, 6) : [],
      lastJarvisText: "",
    };
    currentCall = call;

    ringTimer = setTimeout(() => {
      if (currentCall?.id === call.id && currentCall.state === "incoming") {
        finalizeCall("missed", "No answer before ring timeout");
      }
    }, RING_TIMEOUT_MS);
    ringTimer.unref?.();

    audit("call.incoming.triggered", { callId: call.id, priority, taskId });
    broadcast("call.incoming", { call: publicCall(call) });
    res.json({ success: true, initiated: true, call: publicCall(call), wsRecipients: wsClients.size });
  });

  app.post("/api/relay/call/accept", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    if (!currentCall) return res.status(404).json({ success: false, error: "No incoming call" });
    if (currentCall.state !== "incoming") return res.json({ success: true, call: publicCall(currentCall) });
    res.json({ success: true, call: acceptCurrentCall(req.remoteId || "phone") });
  });

  app.post("/api/relay/call/decline", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    if (!currentCall) return res.json({ success: true, ended: false });
    const record = finalizeCall("declined", "Declined on phone");
    res.json({ success: true, call: record });
  });

  app.post("/api/relay/call/end", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    if (!currentCall) return res.json({ success: true, ended: false });
    const record = finalizeCall("ended", String(req.body?.reason || "Ended by user").slice(0, 120));
    res.json({ success: true, call: record });
  });

  app.post("/api/relay/call/interrupt", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    if (!currentCall) return res.json({ success: true, interrupted: false });
    const ctrl = activeControllers.get(currentCall.id);
    if (ctrl) {
      ctrl.abort();
      activeControllers.delete(currentCall.id);
    }
    currentCall.state = "interrupted";
    audit("call.interrupted", { callId: currentCall.id });
    broadcast("call.interrupted", { reason: "user_barge_in" });
    res.json({ success: true, interrupted: true });
  });

  // Streaming conversational turn: Tier 0 local reflex → existing /api/remote/command
  app.post("/api/relay/turn", async (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const text = String(req.body?.text || "").trim().slice(0, 2000);
    if (!text) return res.status(400).json({ success: false, error: "Empty utterance" });

    if (!currentCall) {
      currentCall = {
        id: randomUUID(),
        direction: "outgoing",
        state: "connected",
        priority: "normal",
        reason: "Voice call with Jarvis",
        taskId: null,
        openingLine: "",
        startedAt: Date.now(),
        answeredAt: Date.now(),
        transcript: [],
        followUps: [],
        lastJarvisText: "",
      };
    }

    const call = currentCall;
    const t0 = Date.now();
    // Abort any obsolete in-flight generation for this call (barge-in guarantee).
    const prev = activeControllers.get(call.id);
    if (prev) prev.abort();
    const ctrl = new AbortController();
    activeControllers.set(call.id, ctrl);

    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Accel-Buffering", "no");

    const sendLine = (obj) => {
      if (!res.writableEnded) res.write(JSON.stringify(obj) + "\n");
    };

    appendTranscript("user", text);
    broadcast("call.transcript", { role: "user", text });

    // Tier 0: deterministic local reflex
    const reflex = tryLocalReflex(text, call);
    if (reflex) {
      const normalized = normalizeForSpeech(reflex.reply);
      if (reflex.kind !== "repeat") appendTranscript("jarvis", reflex.reply);
      const latencyMs = Date.now() - t0;
      sendLine({ type: "meta", tier: 0, kind: reflex.kind, latencyMs });
      sendLine({ type: "chunk", text: reflex.reply, speakText: normalized });
      sendLine({ type: "done", fullText: reflex.reply, tier: 0, action: reflex.kind, latencyMs });
      broadcast("call.state", { state: "speaking" });
      broadcast("call.transcript", { role: "jarvis", text: reflex.reply });
      if (reflex.kind === "end_call") {
        finalizeCall("ended", "Ended by voice command");
      }
      activeControllers.delete(call.id);
      return res.end();
    }

    // Route through the existing Jarvis command & Synapse infrastructure
    call.state = "thinking";
    broadcast("call.state", { state: "thinking" });
    sendLine({ type: "state", state: "thinking" });

    try {
      const r = await fetch(`${APP_BASE}/api/remote/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          target: req.body?.target === "orb" ? "orb" : "command",
        }),
        signal: ctrl.signal,
      });
      const data = await r.json().catch(() => null);
      if (ctrl.signal.aborted) {
        sendLine({ type: "cancelled" });
        return res.end();
      }
      let replyText = String(data?.reply || "").trim();
      if (!replyText && data?.chat) {
        const chatRes = await fetch(`${APP_BASE}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: [
              ...(call.transcript || []).slice(-10).map((t) => ({
                role: t.role === "jarvis" ? "assistant" : "user",
                content: t.text,
              })),
            ],
            channel: "phone",
            stream: false,
          }),
          signal: ctrl.signal,
        });
        const raw = await chatRes.text().catch(() => "");
        if (ctrl.signal.aborted) {
          sendLine({ type: "cancelled" });
          return res.end();
        }
        if (raw.trim().startsWith("{")) {
          try {
            const j = JSON.parse(raw);
            replyText = String(j.content || j.reply || j.choices?.[0]?.message?.content || "").trim();
          } catch {}
        } else if (raw.includes("data:")) {
          let acc = "";
          for (const line of raw.split(/\r?\n/)) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            try {
              const j = JSON.parse(payload);
              const d = j.choices?.[0]?.delta?.content ?? j.content;
              if (typeof d === "string") acc += d;
            } catch {}
          }
          replyText = acc.trim();
        } else {
          replyText = raw.trim();
        }
        replyText = replyText
          .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "")
          .replace(/<function=[\s\S]*?<\/function>/gi, "")
          .replace(/<\/?(?:parameter|tool_call|function)[^>]*>/gi, "")
          .trim()
          .slice(0, 700);
      }
      if (!replyText) {
        replyText = "I heard you, Dhruv, but the desktop intelligence returned no reply just now.";
      }

      const sentences = splitSentences(replyText);
      const firstMs = Date.now() - t0;
      sendLine({ type: "meta", tier: 1, latencyMs: firstMs, power: data?.power || null, view: data?.view || null });
      call.state = "speaking";
      broadcast("call.state", { state: "speaking" });

      for (const sentence of sentences) {
        if (ctrl.signal.aborted) {
          sendLine({ type: "cancelled" });
          return res.end();
        }
        sendLine({ type: "chunk", text: sentence, speakText: normalizeForSpeech(sentence) });
      }
      appendTranscript("jarvis", replyText);
      broadcast("call.transcript", { role: "jarvis", text: replyText });
      sendLine({ type: "done", fullText: replyText, tier: 1, latencyMs: Date.now() - t0 });
      audit("call.turn", { callId: call.id, tier: 1, latencyMs: Date.now() - t0 });
    } catch (err) {
      if (ctrl.signal.aborted) {
        sendLine({ type: "cancelled" });
      } else {
        const fallback = "I heard you clearly, Dhruv, but the main Jarvis desktop server on port 3000 is not running right now. I can handle quick call commands until it is started.";
        appendTranscript("jarvis", fallback);
        broadcast("call.transcript", { role: "jarvis", text: fallback });
        sendLine({ type: "chunk", text: fallback, speakText: normalizeForSpeech(fallback) });
        sendLine({ type: "done", fullText: fallback, tier: 3, error: String(err?.message || err), latencyMs: Date.now() - t0 });
        audit("call.turn", { callId: call.id, tier: 3, reason: "desktop_unreachable", latencyMs: Date.now() - t0 });
        broadcast("call.state", { state: "speaking" });
      }
    } finally {
      if (activeControllers.get(call.id) === ctrl) activeControllers.delete(call.id);
      if (!res.writableEnded) res.end();
    }
  });

  // Zero-cost phrase-level TTS using edge-tts (British male), graceful fallback to native Android TTS
  app.post("/api/relay/tts", async (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    if (prefs.ttsMode === "native") {
      return res.status(204).set("X-Relay-TTS-Fallback", "native").end();
    }
    const text = normalizeForSpeech(req.body?.text || "").slice(0, 600);
    if (!text) return res.status(400).json({ success: false, error: "Empty text" });

    const ok = await checkEdgeTts();
    if (!ok) {
      return res.status(204).set("X-Relay-TTS-Fallback", "native").end();
    }

    const voice = String(req.body?.voice || prefs.voice || "en-GB-RyanNeural");
    if (!/^[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+Neural$/.test(voice)) {
      return res.status(400).json({ success: false, error: "Invalid voice" });
    }
    const rateNum = Math.max(0.7, Math.min(1.4, Number(req.body?.rate || prefs.speakingRate || 1.0)));
    const ratePct = Math.round((rateNum - 1) * 100);
    const rateArg = `${ratePct >= 0 ? "+" : ""}${ratePct}%`;

    const py = [
      "import sys, asyncio, edge_tts",
      "async def main():",
      "    comm = edge_tts.Communicate(sys.argv[1], sys.argv[2], rate=sys.argv[3])",
      "    async for chunk in comm.stream():",
      "        if chunk['type'] == 'audio': sys.stdout.buffer.write(chunk['data'])",
      "asyncio.run(main())",
    ].join("\n");

    const proc = spawn("python", ["-c", py, text, voice, rateArg], { windowsHide: true });
    let started = false;
    const timeout = setTimeout(() => { try { proc.kill(); } catch {} }, 8000);
    req.on("close", () => {
      clearTimeout(timeout);
      try { proc.kill(); } catch {}
    });
    proc.stdout.on("data", (chunk) => {
      if (!started) {
        started = true;
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", "X-Relay-TTS-Engine": "edge-tts" });
      }
      res.write(chunk);
    });
    proc.on("close", (code) => {
      clearTimeout(timeout);
      if (!started) {
        if (!res.headersSent) res.status(204).set("X-Relay-TTS-Fallback", "native").end();
      } else {
        if (!res.writableEnded) res.end();
      }
      if (code !== 0) edgeTtsAvailable = null; // allow re-check later
    });
    proc.on("error", () => {
      clearTimeout(timeout);
      edgeTtsAvailable = false;
      if (!res.headersSent) res.status(204).set("X-Relay-TTS-Fallback", "native").end();
    });
  });

  app.get("/api/relay/history", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    res.json({ success: true, history: history.slice(0, limit) });
  });

  app.delete("/api/relay/history/:id", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const id = req.params.id;
    if (id === "all") {
      history = [];
    } else {
      history = history.filter((h) => h.id !== id);
    }
    writeJson(HISTORY_FILE, history);
    res.json({ success: true, count: history.length });
  });

  app.get("/api/relay/prefs", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    res.json({ success: true, prefs });
  });

  app.post("/api/relay/prefs", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const b = req.body || {};
    const next = { ...prefs };
    for (const k of [
      "proactiveEnabled", "callOnImportant", "callOnCritical", "callOnApproval",
      "quietHoursEnabled", "criticalBypassesQuiet", "keepTranscripts",
      "batterySaver", "reducedMotion",
    ]) {
      if (typeof b[k] === "boolean") next[k] = b[k];
    }
    for (const k of ["quietStart", "quietEnd"]) {
      if (typeof b[k] === "string" && /^\d{2}:\d{2}$/.test(b[k])) next[k] = b[k];
    }
    if (typeof b.cooldownSeconds === "number" && b.cooldownSeconds >= 10 && b.cooldownSeconds <= 3600) {
      next.cooldownSeconds = Math.round(b.cooldownSeconds);
    }
    if (typeof b.maxRetries === "number" && b.maxRetries >= 0 && b.maxRetries <= 5) {
      next.maxRetries = Math.round(b.maxRetries);
    }
    if (typeof b.speakingRate === "number" && b.speakingRate >= 0.7 && b.speakingRate <= 1.4) {
      next.speakingRate = Number(b.speakingRate.toFixed(2));
    }
    if (typeof b.voice === "string" && /^[a-z]{2}-[A-Z]{2}-[A-Za-z0-9]+Neural$/.test(b.voice)) {
      next.voice = b.voice;
    }
    if (["auto", "edge", "native"].includes(b.ttsMode)) next.ttsMode = b.ttsMode;
    if (typeof b.ringtoneLabel === "string") next.ringtoneLabel = b.ringtoneLabel.slice(0, 40);

    prefs = next;
    writeJson(PREFS_FILE, prefs);
    audit("prefs.updated", { deviceId: req.remoteId || "loopback" });
    broadcast("prefs.updated", { prefs });
    res.json({ success: true, prefs });
  });

  app.post("/api/relay/fcm/register", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    const token = String(req.body?.token || "").trim().slice(0, 400);
    if (!token) return res.status(400).json({ success: false, error: "Missing token" });
    audit("fcm.registered", { deviceId: req.remoteId || "loopback", tokenLen: token.length });
    res.json({ success: true, note: "Optional FCM push token accepted. Server credentials are never embedded in the APK." });
  });

  app.get("/api/relay/audit", (req, res) => {
    if (!requireRelayAuth(req, res)) return;
    res.json({ success: true, audit: auditLog.slice(0, 100) });
  });

  return {
    handleUpgrade,
    broadcast,
    normalizeForSpeech,
    tryLocalReflex,
    getStatus: () => ({ call: publicCall(currentCall), clients: wsClients.size }),
    closeAll: () => {
      clearCallTimers();
      for (const ctrl of activeControllers.values()) ctrl.abort();
      for (const client of wsClients.values()) {
        try { client.ws.terminate(); } catch {}
      }
      wsClients.clear();
    },
  };
}

module.exports = { mount, normalizeForSpeech, tryLocalReflex };
